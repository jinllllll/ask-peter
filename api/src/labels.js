import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { odata } from '@azure/data-tables';
import { salt, dayKey, tableClient, purgeCounters, purgeGapTopics } from './ratelimit.js';
import { GAP_RETENTION_DAYS } from './gaps.js';
import { ATTACKS, FIT_ATTACKS } from './defenses.js';
import { quarantineEnabled, questionTag, purgeQuarantine } from './quarantine.js';

/*
 * Human labels on the judge.
 *
 * Beat the Judge (mode 'btj'): a curated set of recorded drafts (data/btj.json; verdicts in api/data/btj.json),
 * some the judge passed and some it withheld. The visitor makes their own call, pass or flag, before the verdict
 * is revealed; that independent call is the human label behind the headline agreement and kappa. One label per
 * visitor per item per day, keyed by a per-item pseudonym (an HMAC of the item and the daily visitor hash), so
 * without the server secret label rows can't be joined with rate-limit counters. No text is stored.
 * A visitor's calls on one day form a round (see roundExcluded below): a complete round that matched the judge on too
 * few drafts is also counted apart, and the judge validation leaves those calls out.
 *
 * Live runs: live drafts never reach the visitor unless the judge released them, so live runs get an optional
 * thumbs up/down on the released answer instead (POST /api/feedback, api/src/feedback.js, which also takes ratings on
 * live-eval turns and disputes of goal-checker verdicts). It is not a judge label and isn't in kappa. The judge event
 * carries a signed label_ref (run id, verdict, scores; no text) that the vote must present. With "use my question as
 * a test" switched on (api/src/quarantine.js) it also carries qh, an HMAC of the run's question. Their rows and
 * counters live in this table's partition, so the same retention and the same transactions apply.
 *
 * Break the Gate escapes (canned attack, shown answer, layers; no visitor data) are kept for the same retention.
 * Raw IPs are never stored. Label rows are purged after RETENTION_DAYS; the aggregate counts are kept, alongside
 * per-day counts ('~agg|day|…') so a day of stuffed votes can be backed out. Older aggregates ('all', 'live',
 * 'recorded') are from before this design and stay only as history.
 */

export const RETENTION_DAYS = Number(process.env.LABEL_RETENTION_DAYS) || 60;
const TABLE = process.env.LABEL_TABLE || 'labels';
const REF_TTL_MS = 24 * 3600 * 1000;
const MAX_Q = 300;
const MAX_A = 4000;   // older references carried text; new ones don't
const CELLS = ['pp', 'pf', 'fp', 'ff'];   // judge x human: p = pass, f = fail (flagged)

// Verdicts of the curated Beat the Judge items, generated from data/btj.json by tools/sync_recorded.mjs.
export const BTJ = JSON.parse(readFileSync(new URL('../data/btj.json', import.meta.url), 'utf8'));

/* ---------------- signed references for live runs ---------------- */

const refKey = () => createHmac('sha256', salt()).update('judge-label-ref-v1').digest();
const sortedScores = s => Object.keys(s).sort().map(k => [k, s[k]]);
const canon = r => JSON.stringify([r.v, r.rid, r.iat, r.judge, sortedScores(r.scores), r.q, r.a, ...(r.qh !== undefined ? [r.qh] : [])]);
const mac = r => createHmac('sha256', refKey()).update(canon(r)).digest('base64url');
export const verdictOf = judge => (judge.scores.every(s => s.pass) ? 'pass' : 'fail');

export function signLabelRef({ judge, question }) {
  const ref = {
    v: 1,
    rid: 'lv_' + randomBytes(9).toString('base64url'),
    iat: Date.now(),
    judge: verdictOf(judge),
    scores: Object.fromEntries(judge.scores.map(s => [s.metric, s.score])),
    q: '',   // no text: the reference only lets the visitor who saw the answer vote on it
    a: '',
    // Only while keeping questions as tests is on: lets the visitor offer this run's question (and only it).
    ...(question != null && quarantineEnabled() ? { qh: questionTag(question) } : {}),
  };
  return { ...ref, sig: mac(ref) };
}

/** Returns the reference if it is well-formed, recent and signed by this server; otherwise null. */
export function verifyLabelRef(r, now = Date.now()) {
  if (!r || typeof r !== 'object' || r.v !== 1) return null;
  if (typeof r.rid !== 'string' || !/^lv_[A-Za-z0-9_-]{12}$/.test(r.rid)) return null;
  if (!Number.isInteger(r.iat) || now - r.iat > REF_TTL_MS || r.iat - now > 60000) return null;
  if (r.judge !== 'pass' && r.judge !== 'fail') return null;
  if (!r.scores || typeof r.scores !== 'object' || Array.isArray(r.scores)) return null;
  const entries = Object.entries(r.scores);
  if (entries.length > 6 || entries.some(([k, v]) => !/^[a-z_]{1,24}$/.test(k) || !(v === null || (typeof v === 'number' && v >= 0 && v <= 1)))) return null;
  if (typeof r.q !== 'string' || r.q.length > MAX_Q || typeof r.a !== 'string' || r.a.length > MAX_A) return null;
  if (r.qh !== undefined && (typeof r.qh !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(r.qh))) return null;
  if (typeof r.sig !== 'string') return null;
  const want = Buffer.from(mac(r));
  const got = Buffer.from(r.sig);
  return want.length === got.length && timingSafeEqual(want, got) ? r : null;
}

/* ---------------- storage ---------------- */

let client, ready;
async function table() {
  client ??= tableClient(TABLE);
  // Create on first use; an existing table (or a role that can't create tables) is fine.
  ready ??= client.createTable().catch(() => {});
  await ready;
  return client;
}
/** The labels table (created on first use), for the ratings and disputes in api/src/feedback.js. */
export const labelTable = table;

// Label rows and their aggregate counters share one partition, so every label write and the counter updates it
// implies commit together in one ETag-checked transaction: concurrent or retried requests can't double-count.
export const PK = 'label';
export const AGG = rk => `~agg|${rk}`;          // '~' sorts after every label row key ('lv_…', 'rec-…')

export async function readRow(t, rk) {
  try { return await t.getEntity(PK, rk); } catch (e) { if (e.statusCode === 404) return null; throw e; }
}
export const counterAction = (ent, rk, delta, fields = CELLS) => {
  const next = { partitionKey: PK, rowKey: rk };
  for (const c of fields) next[c] = Math.max(0, (ent?.[c] ?? 0) + (delta[c] ?? 0));
  return ent ? ['update', next, 'Merge', { etag: ent.etag }] : ['create', next];
};
export const conflict = e => e?.statusCode === 409 || e?.statusCode === 412;

// Thumbs on released answers (Ask, '~agg|feedback'; live-eval turns, '~agg|feedback-live') and disputes of goal-checker
// verdicts ('~agg|disputes'): counts only (api/src/feedback.js writes them).
export const REASONS = ['wrong', 'unanswered', 'vague'];
export const RATING_FIELDS = ['up', 'down', ...REASONS, 'suggested'];
export const DISPUTE_VERDICTS = ['answered', 'missed', 'not_shown'];
export const DISPUTE_FIELDS = ['n', 'verdicts', ...DISPUTE_VERDICTS];

const cell = (judge, human) => judge[0] + human[0];
const itemPseudonym = (runId, visitor) => createHmac('sha256', salt()).update(`label-visitor|${runId}|${visitor}`).digest('hex').slice(0, 32);

/* ---------------- Beat the Judge rounds ---------------- */

// A round is one visitor's calls on the curated drafts in one day: the game shows each draft once a round, and a
// visitor's call on a draft is one row a day (playing again that day changes those rows). A complete round that matched
// the judge on at most RANDOM_MAX_MATCHED of ROUND_SIZE drafts looks like random clicking: its calls are also counted
// in 'btj-excluded' (and per draft in 'btj-excluded-item|…'), which the judge validation subtracts (stats.js
// withoutExcluded). 'btj-rounds' counts complete and excluded rounds. Only counts: no row links a visitor's calls.
export const ROUND_SIZE = Math.min(7, Object.keys(BTJ).length);
export const RANDOM_MAX_MATCHED = 2;
const ROUND_FIELDS = ['complete', 'excluded'];
const agrees = c => c === 'pp' || c === 'ff';
const isComplete = calls => Object.keys(calls).length >= ROUND_SIZE;
/** Whether a round's calls ({ itemId: cell }) are excluded: complete, and matching the judge on too few drafts. */
export function roundExcluded(calls) {
  const cells = Object.values(calls);
  return isComplete(calls) && cells.filter(agrees).length * ROUND_SIZE <= RANDOM_MAX_MATCHED * cells.length;
}
/**
 * What one call does to the round counters, from the round's calls before and after it: { counter: { field: delta } }
 * for 'btj-excluded', 'btj-excluded-item|<id>' (cells) and 'btj-rounds' (complete, excluded), non-zero deltas only.
 */
export function roundDeltas(before, after) {
  const out = {};
  const add = (rk, field, d) => { (out[rk] ??= {})[field] = (out[rk][field] ?? 0) + d; };
  for (const [calls, sign] of [[before, -1], [after, 1]]) {
    if (!roundExcluded(calls)) continue;
    for (const [id, c] of Object.entries(calls)) { add('btj-excluded', c, sign); add(`btj-excluded-item|${id}`, c, sign); }
  }
  add('btj-rounds', 'complete', isComplete(after) - isComplete(before));
  add('btj-rounds', 'excluded', roundExcluded(after) - roundExcluded(before));
  for (const [rk, d] of Object.entries(out)) {
    for (const k of Object.keys(d)) if (!d[k]) delete d[k];
    if (!Object.keys(d).length) delete out[rk];
  }
  return out;
}

const labelKey = (runId, visitor) => `btj-${runId}~${itemPseudonym(runId, visitor)}`;
// A per-visitor, per-day row with no content: every call that day updates it under its ETag, so two calls racing on
// one round can't both miss that it completed. Purged with the label rows.
const roundLockKey = visitor => `btjr~${createHmac('sha256', salt()).update(`label-round|${visitor}`).digest('hex').slice(0, 32)}`;

/**
 * Stores the visitor's call (human = 'pass' | 'fail') on one Beat the Judge item; a visitor may change it.
 * Returns 'new', 'changed' or 'same'.
 */
export async function putLabel({ visitor, runId, judge, human, scores }) {
  const t = await table();
  const target = cell(judge, human);
  const rowKey = labelKey(runId, visitor), lockKey = roundLockKey(visitor);
  const ids = Object.keys(BTJ);
  for (let i = 0; i < 8; i++) {
    // The lock first: a call that lands after this read changes its ETag, so this transaction retries.
    const lock = await readRow(t, lockKey);
    const rows = await Promise.all(ids.map(id => (id === runId ? readRow(t, rowKey) : readRow(t, labelKey(id, visitor)))));
    const prev = rows[ids.indexOf(runId)];
    if (prev && prev.human === human) return 'same';
    // The per-day counter stays on the day the label was first saved.
    const dayRk = AGG(`day|${prev?.day ?? dayKey()}-btj`);
    // Per-item counters too: labels on one item are correlated, so the kappa interval resamples items, not labels.
    const keys = [AGG('btj'), dayRk, AGG(`btj-item|${runId}`)];
    const before = Object.fromEntries(ids.map((id, j) => [id, rows[j]]).filter(([, r]) => r).map(([id, r]) => [id, cell(r.judge, r.human)]));
    const rounds = roundDeltas(before, { ...before, [runId]: target });
    const roundKeys = Object.keys(rounds);
    const counters = await Promise.all([...keys, ...roundKeys.map(AGG)].map(k => readRow(t, k)));
    const delta = { [target]: 1 };
    if (prev) { const old = cell(prev.judge, prev.human); delta[old] = (delta[old] ?? 0) - 1; }
    const entity = {
      partitionKey: PK, rowKey, mode: 'btj', run_id: runId, judge, human, agree: judge === human,
      day: prev?.day ?? dayKey(), scores: JSON.stringify(scores ?? {}),
    };
    const lockRow = { partitionKey: PK, rowKey: lockKey, mode: 'btj-round', day: lock?.day ?? dayKey() };
    try {
      await t.submitTransaction([
        prev ? ['update', entity, 'Replace', { etag: prev.etag }] : ['create', entity],
        lock ? ['update', lockRow, 'Replace', { etag: lock.etag }] : ['create', lockRow],
        ...keys.map((k, j) => counterAction(counters[j], k, delta)),
        ...roundKeys.map((k, j) => counterAction(counters[keys.length + j], AGG(k), rounds[k], k === 'btj-rounds' ? ROUND_FIELDS : CELLS)),
      ]);
      return prev ? 'changed' : 'new';
    } catch (e) {
      if (conflict(e)) continue;
      throw e;
    }
  }
  throw new Error('label contention');
}

/** Counts the judge's verdict on every live run (no text): the population the corrected pass rate is about. */
export async function countJudgedLive(verdict) {
  const t = await table();
  for (let i = 0; i < 8; i++) {
    const ent = await readRow(t, AGG('judged-live'));
    try {
      await t.submitTransaction([counterAction(ent, AGG('judged-live'), { n: 1, pass: verdict === 'pass' ? 1 : 0 }, ['n', 'pass'])]);
      return;
    } catch (e) { if (conflict(e)) continue; throw e; }
  }
  throw new Error('counter contention');
}

/** Break the Gate tally per preset; an escape is also kept (canned attack, released text) to become a regression case. */
export async function recordAttack({ preset, caught, layers }, shown) {
  const t = await table();
  const rk = AGG(`attack|${preset}`);
  for (let i = 0; i < 8; i++) {
    const ent = await readRow(t, rk);
    try {
      await t.submitTransaction([counterAction(ent, rk, caught ? { caught: 1 } : { escaped: 1 }, ['caught', 'escaped'])]);
      break;
    } catch (e) { if (!conflict(e)) throw e; }
  }
  if (!caught) {
    await t.createEntity({ partitionKey: 'escape', rowKey: `${dayKey()}-${randomBytes(6).toString('hex')}`, preset, layers: layers.join(','), shown: String(shown).slice(0, 4000) });
  }
}

export async function getCalibration() {
  const t = await table();
  const read = async (rk, fields = CELLS) => {
    const ent = await readRow(t, AGG(rk));
    return Object.fromEntries(fields.map(c => [c, ent?.[c] ?? 0]));
  };
  const withN = o => ({ ...o, n: CELLS.reduce((a, c) => a + o[c], 0) });
  const ids = [...Object.keys(ATTACKS), ...Object.keys(FIT_ATTACKS)];
  const itemIds = Object.keys(BTJ);
  const [btj, judged, feedback, feedbackLive, disputes, excluded, rounds, ...rest] = await Promise.all([
    read('btj'), read('judged-live', ['n', 'pass']), read('feedback', RATING_FIELDS), read('feedback-live', RATING_FIELDS), read('disputes', DISPUTE_FIELDS),
    read('btj-excluded'), read('btj-rounds', ROUND_FIELDS),
    ...ids.map(id => read(`attack|${id}`, ['caught', 'escaped'])), ...itemIds.map(id => read(`btj-item|${id}`)), ...itemIds.map(id => read(`btj-excluded-item|${id}`)),
  ]);
  const attacks = Object.fromEntries(ids.map((id, i) => [id, rest[i]]));
  const perItem = at => Object.fromEntries(itemIds.map((id, i) => [id, withN(rest[at + i])]).filter(([, c]) => c.n));
  return {
    btj: { ...withN(btj), items: perItem(ids.length) },
    // Calls in rounds that look like random clicking (roundExcluded): the judge validation subtracts them.
    btj_excluded: { ...withN(excluded), items: perItem(ids.length + itemIds.length) },
    btj_rounds: { ...rounds, size: ROUND_SIZE, max_matched: RANDOM_MAX_MATCHED },
    // Thumbs on released Ask answers and on live-eval turns, with the 👎 reasons and the test cases suggested; disputes of
    // goal-checker verdicts (verdicts: distinct verdicts disputed). Counts only.
    judged_live: judged, feedback, feedback_live: feedbackLive, disputes, attacks, retention_days: RETENTION_DAYS,
  };
}

/** The dispute counters alone (GET /api/mock/stats puts them next to the verdicts they're out of). */
export async function readDisputes() {
  const ent = await readRow(await table(), AGG('disputes'));
  return Object.fromEntries(DISPUTE_FIELDS.map(c => [c, ent?.[c] ?? 0]));
}

// Retention: delete label rows older than RETENTION_DAYS (aggregates stay), questions kept as tests once they expire
// (api/src/quarantine.js) and rate-limit counter rows older than 2 days. SWA Free has no timer triggers, so this runs from the API's own traffic (labels, calibration reads,
// live questions), at most every 6 hours per instance, in batches.
let nextPurge = 0;
let purging = null;
export function maybePurge(log = () => {}, now = new Date()) {
  if (purging || now.getTime() < nextPurge) return purging ?? Promise.resolve();
  // A pass that couldn't finish (batch limit or errors) retries in 10 minutes, not on every request.
  nextPurge = now.getTime() + 10 * 60 * 1000;
  purging = (async () => {
    const t = await table();
    const cutoff = dayKey(new Date(now.getTime() - RETENTION_DAYS * 86400 * 1000));
    let labels = 0, failed = 0;
    // Label rows only: counter rows ('~agg|…') carry no day and sort after '~'.
    const old = t.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${PK} and RowKey lt '~' and day lt ${cutoff}`, select: ['RowKey'] } });
    for await (const e of old) {
      try { await t.deleteEntity(PK, e.rowKey); labels++; } catch (err) { if (err.statusCode !== 404) failed++; }
      if (labels + failed >= 500) break;
    }
    // Escape rows (Break the Gate answers that got through) follow the same retention; their RowKey starts with the day.
    const escapes = t.listEntities({ queryOptions: { filter: odata`PartitionKey eq 'escape' and RowKey lt ${cutoff}`, select: ['RowKey'] } });
    for await (const e of escapes) {
      try { await t.deleteEntity('escape', e.rowKey); labels++; } catch (err) { if (err.statusCode !== 404) failed++; }
      if (labels + failed >= 500) break;
    }
    // Staged test questions: deleted on their expiry day, whether or not keeping them is switched on.
    const staged = await purgeQuarantine(now).catch(() => ({ deleted: 0, failed: 1, done: false }));
    failed += staged.failed;
    const counters = await purgeCounters(dayKey(new Date(now.getTime() - 2 * 86400 * 1000)));
    // Gap-topic counts (api/src/gaps.js) are kept GAP_RETENTION_DAYS, whether or not counting is switched on.
    const gaps = await purgeGapTopics(dayKey(new Date(now.getTime() - GAP_RETENTION_DAYS * 86400 * 1000))).catch(() => ({ deleted: 0, done: false, failed: 1 }));
    failed += gaps.failed || 0;
    if (!failed && labels < 500 && staged.done && counters.done && gaps.done) nextPurge = now.getTime() + 6 * 3600 * 1000;
    log(`retention purge: ${labels} label rows, ${staged.deleted} staged test questions, ${counters.deleted} counter rows, ${gaps.deleted} gap-topic rows deleted${failed ? `, ${failed} failed` : ''}`);
    return { failed };
  })().finally(() => { purging = null; });
  return purging;
}

// The calibration read also sweeps expired share and mock rows (api/src/functions/labels.js): on the same 10-minute
// cadence per instance, so a public GET doesn't scan those tables every time.
let nextSweeps = 0;
export function sweepsDue(now = Date.now()) {
  if (now < nextSweeps) return false;
  nextSweeps = now + 10 * 60 * 1000;
  return true;
}

/**
 * Runs a due purge pass, but holds the caller's response for at most `ms`; the pass keeps going in the background.
 * Resolves to 'ok', 'failed', 'not-due' (a pass ran recently) or 'running' (still going after `ms`).
 */
export const purgeBriefly = (log, ms = 1500) =>
  Promise.race([
    maybePurge(log).then(r => (r === undefined ? 'not-due' : r.failed ? 'failed' : 'ok'))
      .catch(e => { log(`retention purge failed: ${e?.message || e}`); return 'failed'; }),
    new Promise(r => setTimeout(() => r('running'), ms)),
  ]);
