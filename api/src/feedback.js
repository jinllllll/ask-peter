// Visitor feedback that turns into eval data (POST /api/feedback): counts and fixed words only, never visitor text.
//
//   {mode: 'answer', ref, vote, reason?, quarantine?, question?}   👍/👎 on a released Ask answer (its signed label_ref)
//   {mode: 'turn', run_id, turn, vote, reason?, suggest?}         👍/👎 on a released turn of a live agent eval
//   {mode: 'dispute', run_id, turn, item, verdict}                "Disagree?" on a goal-checker verdict of a live run
//
// vote is 'up' or 'down'; a 👎 may name one fixed reason ('wrong': wrong or made up, 'unanswered': didn't answer the
// question, 'vague': too vague) and may suggest the answer as a test case. Any other field is refused (400).
// - An Ask suggestion is the existing "use my question as a test" (api/src/quarantine.js), under its rules: off unless
//   QUARANTINE_ENABLED=true, the question must be the one the reference was signed for, it is stored scrubbed in the
//   private quarantine table for Peter's review (tools/quarantine.mjs), and nothing is published by itself.
// - A live-eval turn has no visitor text: a suggestion is one row naming the run id and turn ('sg-<run>.<turn>'), whose
//   question and answer are in the private transcripts table (api/src/mock/store.js); tools/list_feedback.mjs lists it.
// - A turn must exist in the run (its row, or its transcript once the row is gone) with a released answer; a dispute
//   must name the last turn that asked its checklist item, in a run that has ended, with the verdict the checker gave.
//   A disputed verdict is never changed: Peter reviews disputes locally (tools/list_feedback.mjs).
//
// Rows (labels table, partition 'label', so labels.js maybePurge deletes them after RETENTION_DAYS by their day):
//   fb-<label ref rid>.1~<key>  / fbt-<run id>.<turn>~<key>   vote, reason ('' or a fixed word), suggest, day (+ judge or verdict)
//   dsp-<run id>.<turn>.<item>~<key>                          item, turn, verdict, day
//   dv-<run id>.<item>, sg-<run id>.<turn>                    one per disputed verdict / suggested turn: n, day, fixed words
// <key> is an HMAC (RATE_SALT) of the visitor cookie's random id with the run id and turn (and item), so a visitor has
// one rating per answer and one dispute per verdict (a new vote replaces theirs) and the id itself is never stored. A
// request without the cookie is issued one (api/src/visitor_cookie.js, only on a 2xx or 429) and keyed by it.
// Counters (same partition, same transaction): ~agg|feedback, ~agg|feedback-live (up, down, the reasons, suggested),
// ~agg|disputes (n, verdicts, per verdict) and per-day copies (~agg|day|<day>-…). Limits: countFeedback (per IP an hour
// and site-wide a day) and the same-origin JSON check of every POST; fails closed (503) when storage can't be reached.
import { createHmac } from 'node:crypto';
import { salt, dayKey, visitorHash, countFeedback, LIMITS } from './ratelimit.js';
import { clientIp, crossSiteBlocked, readBody, BodyTooLarge } from './client.js';
import { visitorFromRequest, cookieHeaders, issueCookie } from './visitor_cookie.js';
import { verifyLabelRef, labelTable, readRow, counterAction, conflict, purgeBriefly, PK, AGG, REASONS, RATING_FIELDS, DISPUTE_VERDICTS, DISPUTE_FIELDS } from './labels.js';
import { quarantineRequestError, stageCase, keepDays } from './quarantine.js';
import { STORE } from './mock/store.js';
import { pickState } from './mock/state.js';
import { turnTargets, MAX_TURNS } from './mock/core.js';
import { RUN_ID_RE } from './mock/token.js';

export { REASONS, DISPUTE_VERDICTS };
const MAX_BODY = 4096;   // a signed reference and an opted-in question (at most 600 characters) fit well under this
const ITEM_RE = /^[a-z_]{1,24}$/;
const KEYS = {
  answer: ['mode', 'ref', 'vote', 'reason', 'quarantine', 'question'],
  turn: ['mode', 'run_id', 'turn', 'vote', 'reason', 'suggest'],
  dispute: ['mode', 'run_id', 'turn', 'item', 'verdict'],
};

const API_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
const json = (status, body, headers = {}) => ({ status, jsonBody: body, headers: { ...API_HEADERS, ...issueCookie(status, headers) } });
const DISABLED = { error: 'disabled', message: 'Feedback is switched off right now.' };
const UNAVAILABLE = { error: 'unavailable', message: "Feedback can't be saved right now." };
const bad = (error, message, status = 400) => ({ error: { status, error, message } });

/**
 * The request body, schema-checked: { item } or { error: { status, error, message } }. Mode 'feedback' (the older
 * POST /api/label form) is the same as 'answer'.
 */
export function parseFeedback(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('bad_request', 'Send a JSON object.');
  const mode = body.mode === 'feedback' ? 'answer' : body.mode;
  if (!Object.hasOwn(KEYS, mode)) return bad('bad_mode', 'Mode must be answer, turn or dispute.');
  if (Object.keys(body).some(k => !KEYS[mode].includes(k))) return bad('bad_field', 'Unexpected field: feedback takes fixed choices only.');
  if (mode !== 'answer') {
    if (typeof body.run_id !== 'string' || !RUN_ID_RE.test(body.run_id)) return bad('bad_run', 'Unknown run.');
    if (!Number.isInteger(body.turn) || body.turn < 1 || body.turn > MAX_TURNS) return bad('bad_turn', 'Unknown turn.');
  }
  if (mode === 'dispute') {
    if (typeof body.item !== 'string' || !ITEM_RE.test(body.item)) return bad('bad_item', 'Unknown checklist item.');
    if (!DISPUTE_VERDICTS.includes(body.verdict)) return bad('bad_verdict', 'Verdict must be answered, missed or not_shown.');
    return { item: { mode, runId: body.run_id, turn: body.turn, item: body.item, verdict: body.verdict } };
  }
  if (body.vote !== 'up' && body.vote !== 'down') return bad('bad_vote', 'Vote must be up or down.');
  if (body.reason !== undefined && (body.vote !== 'down' || !REASONS.includes(body.reason))) return bad('bad_reason', 'A reason goes with a thumbs-down: wrong, unanswered or vague.');
  const base = { mode, vote: body.vote, reason: body.reason ?? '' };
  if (mode === 'turn') {
    if (body.suggest !== undefined && (body.suggest !== true || body.vote !== 'down')) return bad('bad_suggest', 'Only a thumbs-down can be suggested as a test case.');
    return { item: { ...base, runId: body.run_id, turn: body.turn, suggest: body.suggest === true } };
  }
  const ref = verifyLabelRef(body.ref);
  if (!ref) return bad('bad_ref', 'This answer can no longer be rated (live answers can be rated for 24 hours).');
  if (body.quarantine !== undefined && body.quarantine !== true) return bad('bad_quarantine', 'quarantine must be true or left out.');
  if (body.question !== undefined && body.quarantine !== true) return bad('bad_field', 'A question is sent only to keep it as a test.');
  return { item: { ...base, ref, turn: 1, quarantine: body.quarantine === true, question: body.question } };
}

/* ---------------- a live run's turns and verdicts ---------------- */

/** The run as stored (its row), or its private transcript once the row is gone; null when neither exists. */
export async function loadRun(runs, id) {
  const r = await runs.getRun(id);
  if (r) return pickState(r.state);
  const doc = await runs.getTranscript(id);
  return doc && typeof doc === 'object' && Array.isArray(doc.turns) ? doc : null;
}
const problem = (status, error, message) => ({ status, error, message });
/** Why this turn can't be rated (no such turn, its answer not recorded yet, or not released), or null. */
export function turnProblem(s, turn) {
  const t = s?.turns?.[turn - 1];
  if (!t) return problem(409, 'bad_turn', "That turn wasn't asked.");
  if (!t.answer) return problem(409, 'answer_pending', 'The answer is still being recorded.');
  if (t.answer.released !== true || t.answer.withheld === true) return problem(409, 'not_released', 'Only released answers can be rated.');
  return null;
}
/**
 * Why this verdict can't be disputed, or null: the run must have ended (its verdicts are final then), the turn must be
 * the last one that asked the item, and the item's verdict must be the one named.
 */
export function disputeProblem(s, { turn, item, verdict }) {
  if (!s || s.status === 'active') return problem(409, 'run_active', 'Verdicts can be disputed once the run ends.');
  const turns = Array.isArray(s.turns) ? s.turns : [];
  if (!turns[turn - 1]) return problem(409, 'bad_turn', "That turn wasn't asked.");
  const targets = turnTargets(turns);
  if (targets[turn - 1] !== item) return problem(409, 'wrong_item', "That turn didn't ask about this item.");
  if (targets.lastIndexOf(item) !== turn - 1) return problem(409, 'superseded', 'A later turn asked about this item again.');
  const r = (Array.isArray(s.results) ? s.results : []).find(x => x?.item === item);
  if (!r || r.status !== verdict) return problem(409, 'wrong_verdict', "That isn't this item's verdict.");
  return null;
}

/* ---------------- storage ---------------- */

/** The per-visitor part of a row key: an HMAC of the cookie id and what is rated, never the id itself. */
export const voterKey = (voter, ...parts) => createHmac('sha256', salt()).update(`feedback-voter|${voter}|${parts.join('|')}`).digest('hex').slice(0, 32);

/**
 * Stores one visitor's rating of one answer (kind 'answer') or live-eval turn ('turn'), replacing their earlier one.
 * `suggest` marks it suggested as a test case (it stays suggested). Returns 'new', 'changed' or 'same'.
 */
export async function putRating(t, { kind, ref, turn, voter, vote, reason = '', suggest = false, judge = null, verdict = null, now = new Date() }) {
  const live = kind === 'turn';
  const rowKey = `${live ? 'fbt' : 'fb'}-${ref}.${turn}~${voterKey(voter, ref, turn)}`;
  const agg = live ? 'feedback-live' : 'feedback';
  for (let i = 0; i < 8; i++) {
    const prev = await readRow(t, rowKey);
    const suggested = prev?.suggest === true || suggest;
    if (prev && prev.vote === vote && (prev.reason || '') === reason && (prev.suggest === true) === suggested) return 'same';
    const day = prev?.day ?? dayKey(now);
    const delta = {};
    const add = (k, d) => { if (k) delta[k] = (delta[k] ?? 0) + d; };
    add(vote, 1); add(reason, 1);
    if (prev) { add(prev.vote, -1); add(prev.reason, -1); }
    if (suggested && prev?.suggest !== true) add('suggested', 1);
    const entity = { partitionKey: PK, rowKey, mode: live ? 'feedback-turn' : 'feedback', vote, reason, suggest: suggested, day, ...(live ? { verdict: verdict ?? '' } : { judge: judge ?? '' }) };
    const keys = [AGG(agg), AGG(`day|${day}-${agg}`)];
    const sgKey = live && suggested && prev?.suggest !== true ? `sg-${ref}.${turn}` : null;
    const [counters, sg] = await Promise.all([Promise.all(keys.map(k => readRow(t, k))), sgKey ? readRow(t, sgKey) : null]);
    const sgRow = { partitionKey: PK, rowKey: sgKey, mode: 'suggestion', run_id: ref, turn, verdict: verdict ?? '', n: (sg?.n ?? 0) + 1, day: sg?.day ?? dayKey(now) };
    try {
      await t.submitTransaction([
        prev ? ['update', entity, 'Replace', { etag: prev.etag }] : ['create', entity],
        ...keys.map((k, j) => counterAction(counters[j], k, delta, RATING_FIELDS)),
        ...(sgKey ? [sg ? ['update', sgRow, 'Replace', { etag: sg.etag }] : ['create', sgRow]] : []),
      ]);
      return prev ? 'changed' : 'new';
    } catch (e) {
      if (conflict(e)) continue;
      throw e;
    }
  }
  throw new Error('feedback contention');
}

/** Stores one visitor's dispute of one verdict (once; again is 'same'). Returns 'new' or 'same'. */
export async function putDispute(t, { runId, turn, item, verdict, voter, now = new Date() }) {
  const rowKey = `dsp-${runId}.${turn}.${item}~${voterKey(voter, runId, turn, item)}`;
  const markKey = `dv-${runId}.${item}`;
  for (let i = 0; i < 8; i++) {
    if (await readRow(t, rowKey)) return 'same';
    const day = dayKey(now);
    const keys = [AGG('disputes'), AGG(`day|${day}-disputes`)];
    const [mark, ...counters] = await Promise.all([readRow(t, markKey), ...keys.map(k => readRow(t, k))]);
    const delta = { n: 1, ...(mark ? {} : { verdicts: 1, [verdict]: 1 }) };
    const markRow = { partitionKey: PK, rowKey: markKey, mode: 'dispute-verdict', run_id: runId, turn, item, verdict, n: (mark?.n ?? 0) + 1, day: mark?.day ?? day };
    try {
      await t.submitTransaction([
        ['create', { partitionKey: PK, rowKey, mode: 'dispute', turn, item, verdict, day }],
        mark ? ['update', markRow, 'Replace', { etag: mark.etag }] : ['create', markRow],
        ...keys.map((k, j) => counterAction(counters[j], k, delta, DISPUTE_FIELDS)),
      ]);
      return 'new';
    } catch (e) {
      if (conflict(e)) continue;
      throw e;
    }
  }
  throw new Error('dispute contention');
}

/* ---------------- the handler ---------------- */

/** POST /api/feedback, with storage, the run store, limits, staging and the clock injectable for tests. */
export function feedbackHandlers(over = {}) {
  const deps = {
    table: labelTable, runs: STORE, count: countFeedback, stage: stageCase, visitor: visitorFromRequest, now: () => Date.now(),
    enabled: () => process.env.LABELS_ENABLED !== 'false', purge: () => purgeBriefly(m => console.log(m)),
    ...over,
  };

  /** The whole request: the switch, same-origin JSON, the body, then handle(). */
  async function post(req, ctx) {
    if (!deps.enabled()) return json(503, DISABLED);
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    let body = null;
    try { body = JSON.parse(await readBody(req, MAX_BODY)); } catch (e) { if (e instanceof BodyTooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' }); }
    return handle(req, body, ctx);
  }

  /** A parsed body (POST /api/label's mode 'feedback' comes in here too, after its own checks). */
  async function handle(req, body, ctx) {
    const p = parseFeedback(body);
    if (p.error) return json(p.error.status, { error: p.error.error, message: p.error.message });
    const it = p.item;
    let visitor;
    try { visitor = deps.visitor(req, deps.now()); } catch { ctx?.error?.('visitor cookie unavailable'); return json(503, UNAVAILABLE); }
    const issued = cookieHeaders(visitor);
    const voter = visitor.id ?? visitor.newId;
    if (it.mode === 'answer' && it.quarantine) {
      const q = quarantineRequestError({ vote: it.vote, question: it.question }, it.ref);
      if (q) return json(q.status, { error: q.error, message: q.message });
    }
    const at = new Date(deps.now());
    const ip = clientIp(req).ip;
    try {
      const rl = await deps.count(ip, it.mode === 'dispute' ? 'dispute' : 'rating', at);
      if (!rl.ok) {
        return json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter, limits: { per_ip_per_hour: it.mode === 'dispute' ? LIMITS.disputesPerIpPerHour : LIMITS.ratingsPerIpPerHour } },
          { 'Retry-After': String(rl.retryAfter), ...issued });
      }
      let s = null;
      if (it.mode !== 'answer') {
        s = await loadRun(deps.runs, it.runId);
        if (!s) return json(404, { error: 'run_not_found', message: 'This run is no longer available.' });
        const why = it.mode === 'turn' ? turnProblem(s, it.turn) : disputeProblem(s, it);
        if (why) return json(why.status, { error: why.error, message: why.message, ...(why.error === 'answer_pending' ? { retry_after_ms: 1000 } : {}) });
      }
      const t = await deps.table();
      if (it.mode === 'dispute') {
        const stored = await putDispute(t, { ...it, voter, now: at });
        await deps.purge();
        return json(200, { ok: true, stored, message: 'Noted. Peter reviews disputes; a verdict is never changed automatically.' }, issued);
      }
      let suggest = it.mode === 'turn' && it.suggest, kept = null;
      if (it.mode === 'answer' && it.quarantine) {
        const q = await deps.stage({ visitor: visitorHash(ip, dayKey(at)), question: it.question, ref: it.ref, now: at });
        if (q.result === 'limited') {
          const stored = await putRating(t, { kind: 'answer', ref: it.ref.rid, turn: 1, voter, vote: it.vote, reason: it.reason, judge: it.ref.judge, now: at });
          return json(429, { error: 'quarantine_limited', limit: q.limit, retry_after_s: q.retryAfter, stored, message: 'Your vote is saved, but no more questions can be kept as tests today.' },
            { 'Retry-After': String(q.retryAfter), ...issued });
        }
        // Staged and already-staged look the same, so the reply says nothing about what others sent.
        suggest = true;
        kept = { kept: true, days: keepDays() };
      }
      const stored = it.mode === 'answer'
        ? await putRating(t, { kind: 'answer', ref: it.ref.rid, turn: 1, voter, vote: it.vote, reason: it.reason, suggest, judge: it.ref.judge, now: at })
        : await putRating(t, { kind: 'turn', ref: it.runId, turn: it.turn, voter, vote: it.vote, reason: it.reason, suggest, verdict: s.turns[it.turn - 1].verdict, now: at });
      await deps.purge();
      return json(200, {
        ok: true, stored, vote: it.vote, ...(it.reason ? { reason: it.reason } : {}), ...(it.mode === 'answer' ? { judge: it.ref.judge } : {}),
        ...(kept ? { quarantine: kept } : {}), ...(it.mode === 'turn' && suggest ? { suggested: true } : {}),
      }, issued);
    } catch (e) {
      ctx?.error?.('feedback store unavailable', e?.message);
      return json(503, UNAVAILABLE);
    }
  }

  return { post, handle, deps };
}

// The deployed handlers; tests replace their dependencies through FEEDBACK.deps.
export const FEEDBACK = feedbackHandlers();
