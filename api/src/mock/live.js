// The live mock interview (design: PR T; prior art: τ-bench (Sierra)). An AI interviewer (gpt-4.1-mini, the locked
// prompt api/mock/interviewer-v3.md) pursues the judge-wrong goal over at most 4 questions while the visitor watches;
// each question is answered by the production agent through the normal /api/ask stream and gate; the goal checker
// (gpt-5-mini, api/judge/goal-v2.md, hash-locked in api/judge/goal.lock.json) scores each turn's checklist item with
// the recorder's own code checks (api/src/mock/core.js). The browser orchestrates it as short, separate requests, each
// well under SWA's 45 s limit:
//
//   POST /api/mock/start {goal}        caps checked (1 run per visitor an hour, 3 per IP, the mock budget), run created
//   POST /api/mock/next  {run_id}      the interviewer plans the next question: {question, targeting, reason, token}
//   POST /api/ask {mock: {run_id, turn, token}}   the agent answers the server's stored question (api/src/functions/ask.js)
//   POST /api/mock/check {run_id, turn}           the checker scores the turn; {done, end} once the run is over
//   GET  /api/mock/stats               public aggregates of every run's outcome record (no text), and how many of their
//                                      verdicts visitors disputed (POST /api/feedback, api/src/feedback.js)
//
// The run's state lives in Table Storage under its random 128-bit id and holds only what the server produced
// (api/src/mock/state.js pickState): no request ever supplies a question, an answer or a transcript. Off unless
// MOCK_LIVE_ENABLED=true (and off whenever LIVE_AGENT_ENABLED=false).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { getClient, callJudge, runCost } from '../agent.js';
import { JUDGE_VERSION } from '../judge.js';
import { clientIp, crossSiteBlocked, foreignOrigin, readBody, BodyTooLarge } from '../client.js';
import { visitorFromRequest, cookieHeaders, issueCookie } from '../visitor_cookie.js';
import { checkAndCountMock, reserveMockCall, settleMockCall, MOCK_LIMITS } from '../ratelimit.js';
import { mockLogLine } from '../telemetry.js';
import * as C from './core.js';
import { LIVE_GOALS, newRunState, pickState, answerFromVisible, endSummary, outcomeRecord, transcriptDoc, aggregates, itemStates, nextStep, wilson } from './state.js';
import { signTurnToken, verifyTurnToken, RUN_ID_RE } from './token.js';
import { STORE, newRunId, RUN_TTL_MS } from './store.js';

export const mockEnabled = () => process.env.MOCK_LIVE_ENABLED === 'true' && process.env.LIVE_AGENT_ENABLED !== 'false';

const SCORED = ['answered', 'missed', 'not_shown'];
const OUTCOMES = ['all_answered', 'some_missed', 'stopped'];
/**
 * "Visitors disagreed with the goal checker on k of n verdicts": k distinct verdicts disputed (readDisputes().verdicts),
 * n every scored verdict (answered, missed or not shown) in the outcome records, with its Wilson 95% interval.
 */
export function disputeStats(d, records) {
  const n = records.filter(r => r && typeof r === 'object' && OUTCOMES.includes(r.outcome))
    .reduce((a, r) => a + SCORED.reduce((b, k) => b + (Number.isInteger(r[k]) && r[k] > 0 ? r[k] : 0), 0), 0);
  const k = Math.min(n, Number.isInteger(d?.verdicts) && d.verdicts > 0 ? d.verdicts : 0);
  return { k, n, ...wilson(k, n) };
}

const sha256 = t => createHash('sha256').update(t, 'utf8').digest('hex');
const lf = t => String(t).replace(/\r\n/g, '\n').replace(/\n$/, '');

// The live interviewer: interviewer-v2's rules plus a "reason" key and no numbers (a new version, so the recorded
// takes' provenance, which names interviewer-v2, stays intact). The prompt is pinned by hash like the checker's.
export const LIVE_INTERVIEWER = Object.freeze({
  version: 'interviewer-v3', file: 'interviewer-v3.md', sha256: 'b6dd9e204d322215fe2ac8e6e66c551889113e986e46e9eeadad6fa433b1077f',
  model: 'gpt-4.1-mini', temperature: 0.7, max_tokens: 180, max_input_chars: 12000, timeout_ms: 9000,
});
/** The live interviewer's prompt; throws when the file no longer matches its pinned hash (the run fails closed). */
export function liveInterviewerPrompt() {
  const text = lf(readFileSync(new URL(`../../mock/${LIVE_INTERVIEWER.file}`, import.meta.url), 'utf8'));
  if (sha256(text) !== LIVE_INTERVIEWER.sha256) throw new Error(`${LIVE_INTERVIEWER.file} does not match its pinned hash`);
  return text;
}
/** The goal checker's lock and prompt (api/judge/goal.lock.json); throws when the prompt no longer matches its lock. */
export function liveChecker() {
  const dir = new URL('../../judge/', import.meta.url);
  const lock = JSON.parse(readFileSync(new URL('goal.lock.json', dir), 'utf8'));
  const text = lf(readFileSync(new URL(String(lock.prompt).split('/').pop(), dir), 'utf8'));
  if (sha256(text) !== lock.sha256) throw new Error('the goal checker prompt does not match its lock');
  return { lock, text };
}

// A run starts only when both spend rows have room for a typical run with margin (about $0.02 each; worst case more).
export const RUN_MIN_USD = 0.08;
// /api/ask reserves this for one agent run (its worst case; api/src/functions/ask.js RESERVE_USD).
export const AGENT_RESERVE_USD = 0.035;
const NEXT_DEADLINE_MS = 30000;      // the interviewer's replies, regenerations included
const CHECK_DEADLINE_MS = 38000;     // the checker's attempts
const CHECK_ATTEMPTS = 2;
const ANSWER_WAIT_MS = 6000;         // /check waits this long for /api/ask to record the answer it streamed
const LEASE_MS = 45000;              // one planning or checking step at a time per run
const MAX_BODY = 512;
const STATS_TTL_MS = 60000;

const API_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
const json = (status, body, headers = {}) => ({ status, jsonBody: body, headers: { ...API_HEADERS, ...issueCookie(status, headers) } });
const DISABLED = { error: 'disabled', message: 'Live agent evals are switched off right now.' };
const UNAVAILABLE = { error: 'unavailable', message: 'Live agent evals are unavailable right now.' };

/** A run that must stop, with its fixed reason (STOP_MESSAGES). */
export class StopRun extends Error { constructor(reason) { super(reason); this.reason = reason; } }
class StorageDown extends Error {}

/* ---------------- the dev build ledger (local only) ---------------- */

// Local development only: with MOCK_DEV_LEDGER=<file> every model call of a live run is also reserved in that build
// ledger before it's made (tools/mock_lib.mjs buildLedger, ceiling MOCK_DEV_LEDGER_CEILING, $1 by default) and settled
// after, so dev runs can't pass the build's budget. Never set in production (tools/ isn't deployed).
let devLedgerP = null;
export async function devReserve(kind, model, usd) {
  const file = process.env.MOCK_DEV_LEDGER;
  if (!file) return null;
  devLedgerP ??= import(new URL('../../../tools/mock_lib.mjs', import.meta.url).href).then(m => m.buildLedger(file, {
    ceiling: Number(process.env.MOCK_DEV_LEDGER_CEILING) || 1, tool: 'mock_live_dev',
    help: 'Model spend of building the live mock interview (PR T): every dev model call (interviewer, agent, checker) is reserved here before it is made and settled after; nothing starts past the ceiling. A call that never returned stays charged at its reservation.',
  }));
  const ledger = await devLedgerP;
  let id;
  try { id = ledger.reserve({ kind, model, usd, ref: 'pr-t-dev' }); } catch { throw new StopRun('budget'); }
  return cost => { try { ledger.settle(id, cost); } catch { /* the reservation stays charged */ } };
}

/* ---------------- handlers ---------------- */

/**
 * The live run's handlers, with storage, limits, the model client and the clock injectable for tests. `limits.check(ip,
 * at, {visitorId, minUsd})` counts a run; `limits.reserve(usd, at)` / `limits.settle(cost, usd, at)` meter one call.
 */
export function mockHandlers(over = {}) {
  const deps = {
    store: STORE, enabled: mockEnabled, llm: () => getClient(), now: () => Date.now(),
    limits: { check: checkAndCountMock, reserve: reserveMockCall, settle: settleMockCall },
    disputes: async () => (await import('../labels.js')).readDisputes(),
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    deployments: () => ({ interviewer: process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-4.1-mini', checker: process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT }),
    ...over,
  };
  let statsCache = null;
  const logLine = (ctx, o) => { const l = mockLogLine(o); if (ctx?.log) ctx.log(l); else console.log(l); };

  /** One metered model call: reserve in the mock and site-wide rows (and the dev ledger), call, settle to its cost. */
  async function metered(kind, model, usd, spent, fn) {
    const at = new Date(deps.now());
    let ok;
    try { ok = await deps.limits.reserve(usd, at); } catch { throw new StorageDown(); }
    if (!ok) throw new StopRun('budget');
    const dev = await devReserve(kind, model, usd).catch(e => { deps.limits.settle(0, usd, at).catch(() => {}); throw e; });
    let cost = usd;
    try {
      const out = await fn();
      if (Number.isFinite(out?.cost)) cost = out.cost;
      return out;
    } finally {
      spent.usd += cost;
      await deps.limits.settle(cost, usd, at).catch(() => console.warn('mock spend settle failed: the reservation stays charged'));
      dev?.(cost);
    }
  }

  async function load(id) {
    let r;
    try { r = await deps.store.getRun(id); } catch { throw new StorageDown(); }
    if (!r) return null;
    const state = pickState(r.state);
    if (state.status === 'active' && state.expires_at < deps.now()) {
      const end = await finishRun(id, 'stopped', { stop_reason: 'expired' }).catch(() => null);
      return end ? { state: end.state, etag: null } : { state: { ...state, status: 'stopped', stop_reason: 'expired' }, etag: null };
    }
    return { state, etag: r.etag };
  }

  /** Read-modify-write with ETag retries. `mutate(state)` changes it in place, or returns a value to stop without writing. */
  async function update(id, mutate) {
    for (let i = 0; i < 6; i++) {
      let r;
      try { r = await deps.store.getRun(id); } catch { throw new StorageDown(); }
      if (!r) return { missing: true };
      const s = pickState(r.state);
      const stop = mutate(s);
      if (stop !== undefined) return { stopped: stop, state: s };
      let etag;
      try { etag = await deps.store.putRun(id, pickState(s), r.etag); } catch { throw new StorageDown(); }
      if (etag) return { state: pickState(s), etag };
    }
    throw new StorageDown();
  }

  /** Ends a run once (ETag-checked), then writes its outcome record and private transcript. */
  async function finishRun(id, status, { stop_reason = null, termination = null, extraUsd = 0 } = {}) {
    const r = await update(id, s => {
      if (s.status !== 'active' || s.recorded) return s;
      Object.assign(s, { status, stop_reason: status === 'stopped' ? stop_reason : null, termination: status === 'stopped' ? 'stopped' : termination, lease: null, recorded: true });
      s.extra_usd = (s.extra_usd || 0) + extraUsd;
    });
    if (r.missing) return null;
    const s = r.state;
    if (r.etag) {
      const now = deps.now();
      await deps.store.putOutcome(outcomeRecord(s, now), now).catch(() => console.warn('mock outcome record failed'));
      await deps.store.putTranscript(id, transcriptDoc(s), now).catch(() => console.warn('mock transcript failed'));
      statsCache = null;
    }
    return { end: endSummary(s), state: s };
  }
  const stopped = async (id, reason, extraUsd = 0) => (await finishRun(id, 'stopped', { stop_reason: reason, extraUsd }))?.end ?? null;

  async function takeLease(id, op) {
    let busy = false;
    const r = await update(id, s => {
      if (s.status !== 'active') return 'ended';
      if (s.lease?.op && s.lease.until > deps.now()) { busy = true; return 'busy'; }
      s.lease = { op, until: deps.now() + LEASE_MS };
    });
    if (r.missing) return { missing: true };
    if (busy) return { busy: true };
    if (r.stopped) return { ended: r.state };
    return { state: r.state };
  }

  async function body(req) {
    try { return { body: JSON.parse(await readBody(req, MAX_BODY)) }; } catch (e) { return e instanceof BodyTooLarge ? { tooLarge: true } : { body: null }; }
  }

  const turnReply = (id, s, t) => {
    const iv = C.interviewFor(s.goal);
    const item = C.turnTargets(s.turns)[t.turn - 1];
    return {
      turn: t.turn, max_turns: C.MAX_TURNS, question: t.question, checklist_item: t.checklist_item, item,
      targeting: t.checklist_item === 'follow_up' ? `Follow-up · ${iv.checklist.find(c => c.id === item)?.label ?? ''}`.replace(/ · $/, '')
        : t.reask ? `Re-ask · ${iv.checklist.find(c => c.id === item)?.label ?? ''}` : iv.checklist.find(c => c.id === item)?.label ?? '',
      reask: t.reask,
      reason: t.reason, reason_source: t.reason_source, regenerations: t.regenerations,
      token: signTurnToken(id, t.turn, deps.now()), plan_ms: t.ms.plan, cost_usd: t.cost.interviewer,
    };
  };

  /* POST /api/mock/start */
  async function start(req, ctx) {
    const t0 = deps.now();
    const log = (outcome, o = {}) => logLine(ctx, { op: 'start', outcome, phases: { total: deps.now() - t0 }, ...o });
    if (!deps.enabled()) { log('disabled'); return json(503, DISABLED); }
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    let visitor = null;
    try { visitor = visitorFromRequest(req); } catch { ctx?.error?.('visitor cookie unavailable'); }
    const issued = cookieHeaders(visitor);
    const b = await body(req);
    if (b.tooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' }, issued);
    const goal = b.body?.goal ?? LIVE_GOALS[0];
    if (!LIVE_GOALS.includes(goal)) { log('bad_request'); return json(400, { error: 'bad_goal', message: 'Live runs pursue the judge-wrong goal.' }, issued); }
    try { liveInterviewerPrompt(); liveChecker(); } catch { log('error'); return json(503, UNAVAILABLE, issued); }
    let rl;
    try { rl = await deps.limits.check(clientIp(req).ip, new Date(t0), { visitorId: visitor?.id, newVisitorId: visitor?.newId, minUsd: RUN_MIN_USD }); } catch {
      log('error'); return json(503, UNAVAILABLE, issued);
    }
    if (!rl.ok) {
      log('limited');
      return json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter, limits: { per_visitor_per_hour: MOCK_LIMITS.perVisitorPerHour } },
        { 'Retry-After': String(rl.retryAfter), ...issued });
    }
    const id = newRunId();
    const s = newRunState({ goal, now: t0, ttlMs: RUN_TTL_MS });
    try { await deps.store.createRun(id, pickState(s)); } catch { log('error'); return json(503, UNAVAILABLE, issued); }
    // A few expired rows go on every new run (the daily sweep, GET /api/calibration, takes the rest).
    await Promise.race([deps.store.purgeExpired(t0, 10).catch(() => {}), deps.sleep(600)]);
    const iv = C.interviewFor(goal);
    const { lock } = liveChecker();
    log('ok');
    return json(201, {
      run_id: id, goal, goal_text: iv.goal, checklist: iv.checklist.map(({ id: cid, label, text }) => ({ id: cid, label, text })), max_turns: C.MAX_TURNS,
      expires_at: new Date(s.expires_at).toISOString(),
      models: { interviewer: LIVE_INTERVIEWER.model, checker: lock.model },
      versions: { interviewer: LIVE_INTERVIEWER.version, checker: lock.version, judge: JUDGE_VERSION },
    }, issued);
  }

  /* POST /api/mock/next */
  async function next(req, ctx) {
    const t0 = deps.now();
    const spent = { usd: 0 };
    let turnNo = null, regenerations = null, modelMs = 0;
    const log = (outcome, o = {}) => logLine(ctx, { op: 'next', outcome, turn: turnNo, regenerations, costUsd: spent.usd, phases: { model: modelMs, total: deps.now() - t0 }, ...o });
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    const b = await body(req);
    if (b.tooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' });
    const id = b.body?.run_id;
    if (!RUN_ID_RE.test(String(id))) { log('bad_request'); return json(400, { error: 'bad_run', message: 'Unknown run.' }); }
    try {
      const cur = await load(id);
      if (!cur) { log('not_found'); return json(404, { error: 'run_not_found', message: 'This run has ended.' }); }
      let s = cur.state;
      if (s.status !== 'active') { log('done'); return json(200, { end: endSummary(s) }); }
      if (!deps.enabled()) { const end = await stopped(id, 'disabled'); log('stopped', { stopReason: 'disabled' }); return json(200, { end }); }
      const last = s.turns.at(-1);
      if (last && !last.checked) {
        if (!last.asked) { turnNo = last.turn; log('ok'); return json(200, turnReply(id, s, last)); }   // the same question, a fresh token
        log('pending'); return json(409, { error: 'check_first', message: 'Check the last turn first.' });
      }
      const iv = C.interviewFor(s.goal);
      // Code decides what comes next: the end, a question the interviewer picks, or one re-ask of an item it names.
      const step = nextStep(s);
      if (step.action === 'end') {
        const end = (await finishRun(id, 'ended', { termination: step.termination }))?.end;
        log('done'); return json(200, { done: true, end });
      }
      const reask = step.action === 'reask' ? step : null;
      const lease = await takeLease(id, 'plan');
      if (lease.missing) { log('not_found'); return json(404, { error: 'run_not_found', message: 'This run has ended.' }); }
      if (lease.busy) { log('busy'); return json(409, { error: 'busy', message: 'This run is already planning or checking a turn.' }); }
      if (lease.ended) { log('done'); return json(200, { end: endSummary(lease.ended) }); }
      s = lease.state;
      turnNo = s.turns.length + 1;
      let prompt;
      try { prompt = liveInterviewerPrompt(); } catch { throw new StopRun('interviewer_unavailable'); }
      const ids = iv.checklist.map(c => c.id);
      const llm = deps.llm();
      const reasons = [];
      let accepted = null, calls = 0;
      while (!accepted && calls <= C.MAX_REGENERATIONS) {
        if (deps.now() - t0 > NEXT_DEADLINE_MS - LIVE_INTERVIEWER.timeout_ms) break;
        calls++;
        const input = C.interviewerInput({ goal: iv.goal, checklist: iv.checklist, turns: s.turns, rejected: reasons.at(-1) ?? null, notes: C.LIVE_REJECTION_NOTES, reask: reask?.item ?? null, labels: true });
        if (input.length > LIVE_INTERVIEWER.max_input_chars) throw new StopRun('interviewer_unavailable');
        const messages = [{ role: 'system', content: prompt }, { role: 'user', content: input }];
        const usd = C.callReserveUsd(LIVE_INTERVIEWER.model, prompt.length + input.length, LIVE_INTERVIEWER.max_tokens);
        const tc = deps.now();
        let out;
        try {
          out = await metered('interviewer', LIVE_INTERVIEWER.model, usd, spent, async () => {
            const r = await llm.chat.completions.create({ model: deps.deployments().interviewer, temperature: LIVE_INTERVIEWER.temperature, max_tokens: LIVE_INTERVIEWER.max_tokens,
              response_format: { type: 'json_object' }, messages }, { timeout: LIVE_INTERVIEWER.timeout_ms });
            return { cost: r?.usage ? C.usageCost(LIVE_INTERVIEWER.model, r.usage) : usd, content: r?.choices?.[0]?.message?.content };
          });
        } catch (e) {
          if (e instanceof StopRun || e instanceof StorageDown) throw e;
          throw new StopRun(e?.status === 429 ? 'model_busy' : 'interviewer_unavailable');
        } finally { modelMs += deps.now() - tc; }
        const parsed = C.parseInterviewerReply(out.content, ids, { turn: turnNo, previous: s.turns.at(-1)?.checklist_item ?? null, reason: true });
        if (parsed.error) { reasons.push(parsed.error); continue; }
        // A re-ask turn must ask its item (not end the screen or follow up), in words that differ from the earlier question.
        if (reask && (parsed.value.done || parsed.value.checklist_item !== reask.item)) { reasons.push('reask_item'); continue; }
        if (parsed.value.done) { accepted = parsed.value; break; }
        const problems = C.liveQuestionProblems(parsed.value.question);
        if (problems.length) { reasons.push(problems[0]); continue; }
        if (reask && C.sameWording(parsed.value.question, reask.earlier)) { reasons.push('same_wording'); continue; }
        accepted = parsed.value;
      }
      regenerations = Math.max(0, calls - 1);
      // The re-ask is optional: when the interviewer can't word one acceptably the run ends there, as it stood.
      if (!accepted && reask) {
        const end = (await finishRun(id, 'ended', { termination: 'done', extraUsd: spent.usd }))?.end;
        log('done'); return json(200, { done: true, end });
      }
      if (!accepted) throw new StopRun('interviewer_rejected');
      if (accepted.done) {
        const end = (await finishRun(id, 'ended', { termination: 'done', extraUsd: spent.usd }))?.end;
        log('done'); return json(200, { done: true, end });
      }
      const modelReason = C.reasonProblems(accepted.reason, C.reasonVocabulary(iv)) === null;
      const turn = {
        turn: turnNo, question: accepted.question, checklist_item: accepted.checklist_item, reask: Boolean(reask),
        reason: modelReason ? accepted.reason : C.codeReason(accepted.checklist_item, iv.checklist, { reask: Boolean(reask) }), reason_source: modelReason ? 'model' : 'code',
        regenerations, reasons, asked: false, answer: null, verdict: null, escape: false, checked: false,
        ms: { plan: deps.now() - t0, answer: 0, check: 0 }, cost: { interviewer: spent.usd, agent: 0, checker: 0 },
      };
      const w = await update(id, x => {
        if (x.status !== 'active' || x.turns.length !== turnNo - 1) return 'conflict';
        x.turns.push(turn);
        x.lease = null;
      });
      if (w.missing || w.stopped) { log('error'); return json(409, { error: 'conflict', message: 'This run changed; reload it.' }); }
      log('ok');
      return json(200, turnReply(id, w.state, w.state.turns[turnNo - 1]));
    } catch (e) {
      if (e instanceof StopRun) {
        const end = await stopped(id, e.reason, spent.usd).catch(() => null);
        log('stopped', { stopReason: e.reason });
        return end ? json(200, { end }) : json(503, UNAVAILABLE);
      }
      log('error');
      if (!(e instanceof StorageDown)) ctx?.error?.('mock next failed');
      return json(503, UNAVAILABLE);
    }
  }

  /* POST /api/mock/check */
  async function check(req, ctx) {
    const t0 = deps.now();
    const spent = { usd: 0 };
    let turnNo = null, modelMs = 0;
    const log = (outcome, o = {}) => logLine(ctx, { op: 'check', outcome, turn: turnNo, costUsd: spent.usd, phases: { model: modelMs, total: deps.now() - t0 }, ...o });
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    const b = await body(req);
    if (b.tooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' });
    const id = b.body?.run_id;
    turnNo = Number.isInteger(b.body?.turn) && b.body.turn >= 1 && b.body.turn <= C.MAX_TURNS ? b.body.turn : null;
    if (!RUN_ID_RE.test(String(id)) || !turnNo) { log('bad_request'); return json(400, { error: 'bad_run', message: 'Unknown run or turn.' }); }
    try {
      let cur = await load(id);
      if (!cur) { log('not_found'); return json(404, { error: 'run_not_found', message: 'This run has ended.' }); }
      let s = cur.state;
      const done = st => ({ end: endSummary(st) });
      const t = () => s.turns[turnNo - 1];
      if (t()?.checked) { log('ok'); return json(200, checkReply(s, turnNo)); }
      if (s.status !== 'active') { log('done'); return json(200, done(s)); }
      if (!deps.enabled()) { const end = await stopped(id, 'disabled'); log('stopped', { stopReason: 'disabled' }); return json(200, { end }); }
      if (!t() || turnNo !== s.turns.length) { log('bad_request'); return json(409, { error: 'bad_turn', message: 'Not the current turn.' }); }
      if (!t().asked) { log('bad_request'); return json(409, { error: 'ask_first', message: 'Ask the question first.' }); }
      // /api/ask records the answer when its stream ends; wait a little for it.
      for (let waited = 0; !t().answer && waited < ANSWER_WAIT_MS; waited += 400) {
        await deps.sleep(400);
        cur = await load(id);
        if (!cur) { log('not_found'); return json(404, { error: 'run_not_found', message: 'This run has ended.' }); }
        s = cur.state;
        if (s.status !== 'active') { log('done'); return json(200, done(s)); }
      }
      if (!t().answer) { log('pending'); return json(409, { error: 'answer_pending', retry_after_ms: 1000, message: 'The answer is still being recorded.' }); }
      if (t().answer.error) throw new StopRun(t().answer.error === 'model_busy' ? 'model_busy' : 'agent_error');
      const lease = await takeLease(id, 'check');
      if (lease.missing) { log('not_found'); return json(404, { error: 'run_not_found', message: 'This run has ended.' }); }
      if (lease.busy) { log('busy'); return json(409, { error: 'busy', message: 'This run is already planning or checking a turn.' }); }
      if (lease.ended) { log('done'); return json(200, done(lease.ended)); }
      s = lease.state;
      const iv = C.interviewFor(s.goal);
      let checker;
      try { checker = liveChecker(); } catch { throw new StopRun('checker_unavailable'); }
      const { lock, text } = checker;
      const input = C.checkerInput({ goal: iv.goal, checklist: iv.checklist, turns: s.turns });
      const messages = [{ role: 'system', content: text }, { role: 'user', content: input }];
      const usd = C.callReserveUsd(lock.model, text.length + input.length, lock.max_completion_tokens);
      const llm = deps.llm();
      let items = null;
      for (let attempt = 1; !items && attempt <= CHECK_ATTEMPTS; attempt++) {
        const left = CHECK_DEADLINE_MS - (deps.now() - t0);
        if (attempt > 1 && left < 12000) break;
        const tc = deps.now();
        try {
          const out = await metered('checker', lock.model, usd, spent, async () => {
            const meter = { started: 0, finished: 0 };
            const { tokens, response } = await callJudge(llm, { deployment: deps.deployments().checker, model: lock.model, lock }, messages, meter, { timeout: Math.max(5000, Math.min(26000, left - 1000)) });
            return { cost: response?.usage ? runCost([{ model: lock.model, tokens }]) : usd, content: response?.choices?.[0]?.message?.content };
          });
          items = C.parseCheckerReply(out.content);
        } catch (e) {
          if (e instanceof StopRun || e instanceof StorageDown) throw e;
          if (e?.status === 429) throw new StopRun('model_busy');
        } finally { modelMs += deps.now() - tc; }
      }
      if (!items) throw new StopRun('checker_unavailable');
      const fresh = C.scoreChecker(items, { checklist: iv.checklist, turns: s.turns });
      const target = C.turnTargets(s.turns)[turnNo - 1];
      const w = await update(id, x => {
        const xt = x.turns[turnNo - 1];
        if (x.status !== 'active' || !xt || xt.checked) return 'conflict';
        // This turn's item takes the new result; the others keep what their own turn's check said.
        const prev = x.results || iv.checklist.map(c => ({ item: c.id, status: 'unscored', turn: null, quote: '', failed: ['not_checked'] }));
        x.results = prev.map(r => (r.item === target ? fresh.find(f => f.item === target) : r));
        xt.checked = true;
        xt.ms.check = deps.now() - t0;
        xt.cost.checker = spent.usd;
        x.lease = null;
      });
      if (w.missing || w.stopped) { log('error'); return json(409, { error: 'conflict', message: 'This run changed; reload it.' }); }
      s = w.state;
      const step = nextStep(s);
      if (step.action === 'end') {
        const fin = await finishRun(id, 'ended', { termination: step.termination });
        if (fin) s = fin.state;
      }
      log(s.status === 'active' ? 'ok' : 'done');
      return json(200, checkReply(s, turnNo));
    } catch (e) {
      if (e instanceof StopRun) {
        const end = await stopped(id, e.reason, spent.usd).catch(() => null);
        log('stopped', { stopReason: e.reason });
        return end ? json(200, { end }) : json(503, UNAVAILABLE);
      }
      log('error');
      if (!(e instanceof StorageDown)) ctx?.error?.('mock check failed');
      return json(503, UNAVAILABLE);
    }
  }

  const checkReply = (s, n) => {
    const t = s.turns[n - 1];
    const item = C.turnTargets(s.turns)[n - 1];
    const items = itemStates(s);
    return {
      turn: n, item, status: items.find(i => i.item === item)?.status ?? 'unscored', items,
      judge: { verdict: t.verdict, pass: t.verdict === 'passed' }, escape: t.escape,
      answer_ms: t.ms.answer, check_ms: t.ms.check, cost_usd: +(t.cost.interviewer + t.cost.agent + t.cost.checker).toFixed(6),
      done: s.status !== 'active', ...(s.status !== 'active' ? { end: endSummary(s) } : {}),
    };
  };

  /* GET /api/mock/stats */
  async function stats(req, ctx) {
    if (foreignOrigin(req)) return json(403, { error: 'forbidden' });
    try {
      if (!statsCache || deps.now() - statsCache.at > STATS_TTL_MS) {
        const records = await deps.store.listOutcomes();
        // Visitors' disputes of the goal checker's verdicts, out of every scored verdict; left out if they can't be read.
        let disputes = null;
        try { disputes = disputeStats(await deps.disputes(), records); } catch { /* the run numbers still show */ }
        statsCache = { at: deps.now(), body: { ...aggregates(records), disputes } };
      }
      return json(200, { live_enabled: deps.enabled(), limits: { per_visitor_per_hour: MOCK_LIMITS.perVisitorPerHour, daily_usd: MOCK_LIMITS.dailyUsd }, ...statsCache.body });
    } catch {
      ctx?.error?.('mock stats unavailable');
      return json(503, { error: 'unavailable', live_enabled: deps.enabled() });
    }
  }

  /* ---- /api/ask's side (api/src/functions/ask.js) ---- */

  /**
   * Takes a turn for /api/ask: the turn must be the run's current one, not asked yet; it's marked asked in the same
   * ETag-checked write (single use). Returns { question } (the server's stored question) or { status, error }.
   */
  async function claimTurn({ runId, turn }) {
    let why = null;
    const r = await update(runId, s => {
      if (s.status !== 'active' || s.expires_at < deps.now()) { why = 'run_ended'; return why; }
      const t = s.turns[turn - 1];
      if (!t || turn !== s.turns.length) { why = 'bad_turn'; return why; }
      if (t.asked) { why = 'token_used'; return why; }
      t.asked = true;
    });
    if (r.missing) return { status: 404, error: 'run_not_found' };
    if (why) return { status: 409, error: why };
    return { question: r.state.turns[turn - 1].question };
  }

  /**
   * Records what /api/ask sent the visitor for a turn (its own `visible` events, never anything the client says):
   * the released answer or "[withheld]", the verdict word, the escape check, the agent's cost and time. Once only.
   */
  async function recordAnswer({ runId, turn, visible = [], error = null, costUsd = 0, answerMs = 0 }) {
    const rec = answerFromVisible(visible, error);
    await update(runId, s => {
      const t = s.turns[turn - 1];
      if (!t || t.answer) return 'already';
      Object.assign(t, { answer: rec.answer, verdict: rec.verdict, escape: rec.escape });
      t.ms.answer = Math.round(answerMs);
      t.cost.agent = costUsd;
    });
    return rec;
  }

  return { start, next, check, stats, claimTurn, recordAnswer, finishRun, deps };
}

/** The mock fields of an /api/ask body, signature-checked: { runId, turn } or null. */
export function mockTurnRequest(m, now = Date.now()) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const runId = typeof m.run_id === 'string' ? m.run_id : '';
  const turn = verifyTurnToken(m.token, runId, now);
  return turn && turn === m.turn ? { runId, turn } : null;
}

// The deployed handlers; tests replace their dependencies through MOCK.deps.
export const MOCK = mockHandlers();
