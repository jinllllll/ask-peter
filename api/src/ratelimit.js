import { TableClient, odata } from '@azure/data-tables';
import { createHash } from 'node:crypto';
import { credential } from './credential.js';
import { CANARY_RUNS_PER_DAY } from './limits.js';

export const LIMITS = {
  perVisitorPerHour: Number(process.env.RATE_VISITOR_PER_HOUR) || 5,
  // Backstop for one IP address however many visitor cookies it shows (api/src/visitor_cookie.js).
  ipPerHour: Number(process.env.RATE_IP_PER_HOUR) || 20,
  globalPerDay: Number(process.env.RATE_GLOBAL_PER_DAY) || 150,
  // Hard spend bound: live questions stop once today's measured model cost reaches this (USD).
  dailyUsd: Number(process.env.RATE_DAILY_USD_CAP) || 0.9,
  // Beat the Judge calls: cheap writes, but still bounded per visitor and per day.
  labelsPerVisitorPerHour: Number(process.env.LABEL_VISITOR_PER_HOUR) || 20,
  labelsPerDay: Number(process.env.LABEL_GLOBAL_PER_DAY) || 400,
  // Recorded runs can be labeled by anyone, so they get a tighter global cap than live runs (which cost a question each).
  recordedLabelsPerDay: Number(process.env.LABEL_RECORDED_PER_DAY) || 100,
  // "Email Peter" and private feedback messages.
  contactPerVisitorPerDay: Number(process.env.CONTACT_VISITOR_PER_DAY) || 3,
  contactPerDay: Number(process.env.CONTACT_GLOBAL_PER_DAY) || 30,
  // Likely spam has its own small pool, so it can't use up the cap for real messages; AI summaries have a daily count
  // past which messages still go out, without a summary.
  contactSuspectPerDay: Number(process.env.CONTACT_SUSPECT_PER_DAY) || 10,
  contactAiPerDay: Number(process.env.CONTACT_AI_PER_DAY) || 40,
  // Shared run links (api/src/share.js): new links per visitor and site-wide per day, and lookups per visitor per hour.
  sharesPerVisitorPerDay: Number(process.env.SHARE_VISITOR_PER_DAY) || 5,
  sharesPerDay: Number(process.env.SHARE_GLOBAL_PER_DAY) || 100,
  shareReadsPerVisitorPerHour: Number(process.env.SHARE_READS_PER_VISITOR_PER_HOUR) || 60,
  // "Use my question as a test" (api/src/quarantine.js): questions kept for review, per visitor and site-wide per day.
  quarantinePerVisitorPerDay: Number(process.env.QUARANTINE_VISITOR_PER_DAY) || 3,
  quarantinePerDay: Number(process.env.QUARANTINE_GLOBAL_PER_DAY) || 20,
  // 👍/👎 on released answers (Ask and live-eval turns) and "Disagree?" on goal-checker verdicts (api/src/feedback.js):
  // writes with no text, capped per IP address an hour (however many visitor cookies it shows) and site-wide a day.
  ratingsPerIpPerHour: Number(process.env.FEEDBACK_IP_PER_HOUR) || 30,
  disputesPerIpPerHour: Number(process.env.DISPUTE_IP_PER_HOUR) || 10,
  ratingsPerDay: Number(process.env.FEEDBACK_GLOBAL_PER_DAY) || 1000,
  disputesPerDay: Number(process.env.DISPUTE_GLOBAL_PER_DAY) || 200,
};
// The daily canary (api/src/canary.js). Kept out of LIMITS, which rate-limited visitors are sent.
export const CANARY_LIMITS = {
  // A fixed bucket: the canary's questions a day, never a setting.
  perDay: CANARY_RUNS_PER_DAY,
  // The canary's own spend budget, a slice of the daily cap above (which still applies to every canary run).
  dailyUsd: Number(process.env.CANARY_DAILY_USD_CAP) || 0.05,
};
/**
 * The monthly hard stop: SPEND_HARD_STOP=on (set by .github/workflows/spend-guard.yml once the month's billed cost
 * reaches MONTHLY_HARD_CAP_USD, and only ever cleared by hand) refuses every spend reservation and every live check, so
 * visitors get the same recorded fallbacks as when the daily cap is reached. Read on each call, never cached.
 */
export const hardStopped = () => /^(on|true|1)$/i.test(String(process.env.SPEND_HARD_STOP || '').trim());
/**
 * Eval, build and dev tools (anything that calls a model outside the Functions host; api/src/aoai.js) share one monthly
 * spend row, dev-<yyyymm>/spend, capped by DEV_MONTHLY_USD_CAP ($20 by default). A value that isn't a number of 0 or
 * more refuses every reservation rather than falling back to the default.
 */
export const DEV_DEFAULT_MONTHLY_USD = 20;
export function devMonthlyCapUsd() {
  const v = process.env.DEV_MONTHLY_USD_CAP;
  if (v == null || String(v).trim() === '') return DEV_DEFAULT_MONTHLY_USD;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error('DEV_MONTHLY_USD_CAP must be a number of 0 or more');
  return n;
}
export const monthKey = (at = new Date()) => at.toISOString().slice(0, 7).replace('-', '');
export const dayKey = (at = new Date()) => at.toISOString().slice(0, 10).replace(/-/g, '');
export const secondsToUtcMidnight = (at = new Date()) => Math.ceil((Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1) - at.getTime()) / 1000);
const TABLE = process.env.RATE_TABLE || 'ratelimits';

// A public default salt would make the daily IP hashes reversible, so production must set one.
export function salt() {
  if (process.env.RATE_SALT) return process.env.RATE_SALT;
  if (process.env.AZURE_FUNCTIONS_ENVIRONMENT === 'Development') return 'local-dev-only';
  throw new Error('RATE_SALT is not set');
}

let table;
/** A client for any table in the rate-limit storage account (same connection string or keyless URL). */
export function tableClient(name) {
  if (process.env.RATE_STORAGE_CONNECTION_STRING) return TableClient.fromConnectionString(process.env.RATE_STORAGE_CONNECTION_STRING, name);
  if (process.env.RATE_STORAGE_TABLE_URL) return new TableClient(process.env.RATE_STORAGE_TABLE_URL, name, credential());
  throw new Error('rate-limit storage is not configured');
}
function getTable() {
  return (table ??= tableClient(TABLE));
}

/**
 * Health probe: one point read of a row that never exists, with a timeout. True when Table Storage answers
 * (a 404 is an answer); false on any error, missing configuration or timeout. Never throws.
 */
export async function tableReachable(timeoutMs = 2000) {
  let timer;
  try {
    const t = getTable();
    const read = t.getEntity('health', 'probe', { abortSignal: AbortSignal.timeout(timeoutMs) }).then(() => true, e => e?.statusCode === 404);
    const late = new Promise(r => { timer = setTimeout(() => r(false), timeoutMs + 100); });
    return await Promise.race([read, late]);
  } catch { return false; } finally { clearTimeout(timer); }
}

// IPv6 visitors are keyed on their /64: one subscriber usually holds a whole /64, so per-address keys are free to rotate.
export function visitorKey(ip) {
  const s = String(ip);
  if (!s.includes(':') || s.includes('.')) return s;
  const [head, tail = ''] = s.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = s.includes('::') && tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** Salted, daily-rotating visitor pseudonym. The raw IP never leaves this function. */
export const visitorHash = (ip, day) => createHash('sha256').update(`${salt()}|${day}|${visitorKey(ip)}`).digest('hex').slice(0, 32);

// Atomically increments a counter with ETag concurrency; never increments past max + 1.
async function bump(pk, rk, max, t = getTable()) {
  for (let i = 0; i < 6; i++) {
    let ent = null;
    try { ent = await t.getEntity(pk, rk); } catch (e) { if (e.statusCode !== 404) throw e; }
    if (!ent) {
      try { await t.createEntity({ partitionKey: pk, rowKey: rk, count: 1 }); return 1; } catch (e) { if (e.statusCode === 409) continue; throw e; }
    }
    if (ent.count > max) return ent.count;
    try {
      await t.updateEntity({ partitionKey: pk, rowKey: rk, count: ent.count + 1 }, 'Merge', { etag: ent.etag });
      return ent.count + 1;
    } catch (e) { if (e.statusCode === 412) continue; throw e; }
  }
  throw new Error('rate-limit counter contention');
}

/** Salted pseudonym of a visitor cookie's random id (api/src/visitor_cookie.js); the id itself is never stored. */
export const cookieHash = id => createHash('sha256').update(`${salt()}|cookie|${id}`).digest('hex').slice(0, 32);
const toHourEnd = at => 3600 - (at.getUTCMinutes() * 60 + at.getUTCSeconds());

/*
 * Per-visitor keying. With a valid visitor cookie the hourly allowance belongs to the cookie (row ck-<cookieHash>),
 * so people sharing one address (an office behind NAT) each get their own; without one it belongs to the IP (row
 * <visitorHash>), as before. Every request also counts against its IP's backstop (row ip-<visitorHash>), so minting
 * cookies can't multiply one address's allowance past it. The visitor's own bucket is counted first, so a refused
 * visitor never uses up the shared backstop.
 */
async function countVisitor(partition, ip, day, visitorId, perVisitor, perIp, at, t, newVisitorId = null) {
  const ipHash = visitorHash(ip, day);
  const visitor = visitorId ? `ck-${cookieHash(visitorId)}` : ipHash;
  const bucket = visitor.slice(0, 8);
  const network = { ok: false, limit: 'network', retryAfter: toHourEnd(at), bucket };
  // A full backstop refuses before the visitor's own bucket is touched; the bump below still holds it under races.
  if (await readCount(t, partition, `ip-${ipHash}`) >= perIp) return network;
  const v = await bump(partition, visitor, perVisitor, t);
  if (v > perVisitor) return { ok: false, limit: 'visitor', retryAfter: toHourEnd(at), bucket };
  // A cookie-less request that is being issued a cookie: count it in that cookie's bucket too, so the visitor's next
  // request (now carrying the cookie) doesn't start a fresh allowance on top of the IP-keyed one.
  if (!visitorId && newVisitorId) await bump(partition, `ck-${cookieHash(newVisitorId)}`, perVisitor, t);
  const n = await bump(partition, `ip-${ipHash}`, perIp, t);
  if (n > perIp) return network;
  return { ok: true, visitorRemaining: Math.max(0, Math.min(perVisitor - v, perIp - n)), bucket };
}

/**
 * Counts one live question for this visitor and globally. `visitorId` is a verified visitor cookie's id, or absent.
 * Visitors are salted hashes (of the IP, daily-rotating, or of the cookie id); raw IPs and ids are never stored.
 */
export async function checkAndCount(ip, at = new Date(), { visitorId = null, newVisitorId = null, table: t = getTable() } = {}) {
  const day = dayKey(at);
  const hour = day + at.toISOString().slice(11, 13);

  // Spend first: a visitor shouldn't burn their hourly allowance when the day's budget is gone.
  if (hardStopped()) return { ok: false, limit: 'budget', retryAfter: secondsToUtcMidnight(at) };
  if (await readMicro(t, `g-${day}`, 'spend') >= Math.round(LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter: secondsToUtcMidnight(at) };

  const v = await countVisitor(`v-${hour}`, ip, day, visitorId, LIMITS.perVisitorPerHour, LIMITS.ipPerHour, at, t, newVisitorId);
  if (!v.ok) return v;
  const g = await bump(`g-${day}`, 'all', LIMITS.globalPerDay, t);
  if (g > LIMITS.globalPerDay) return { ok: false, limit: 'global', retryAfter: secondsToUtcMidnight(at) };
  return v;
}

/**
 * Reserves `usd` of today's budget with an ETag-conditional update; returns false (reserving nothing) when the
 * reservation would push today's spend past the daily cap, so concurrent requests can't overshoot it together.
 */
export async function reserveSpend(usd, at = new Date(), { table: t = getTable() } = {}) {
  return reserveRow(t, `g-${dayKey(at)}`, 'spend', usd, LIMITS.dailyUsd);
}

/** Reserves `usd` on this month's dev spend row; false, reserving nothing, when it would pass the dev monthly cap. */
export async function reserveDevCall(usd, at = new Date(), { table: t = getTable() } = {}) {
  return reserveRow(t, `dev-${monthKey(at)}`, 'spend', usd, devMonthlyCapUsd());
}
/** Settles a call reserved with reserveDevCall(usd) at `at` (same month's row) to its measured cost. */
export async function settleDevCall(cost, usd, at = new Date(), { table: t = getTable() } = {}) {
  await adjustRow(t, `dev-${monthKey(at)}`, 'spend', cost - usd);
}
/** This month's dev spend and cap (USD). */
export async function devSpend(at = new Date(), { table: t = getTable() } = {}) {
  return { usd: (await readMicro(t, `dev-${monthKey(at)}`, 'spend')) / 1e6, capUsd: devMonthlyCapUsd(), month: monthKey(at) };
}

/** Adjusts today's spend counter (micro-USD, ETag-safe). Positive reserves/charges, negative releases; never below 0. */
export async function addSpend(usd, at = new Date(), { table: t = getTable() } = {}) {
  return adjustRow(t, `g-${dayKey(at)}`, 'spend', usd);
}

// A spend row (micro-USD): reserve refuses past capUsd, adjust adds or releases (never below 0). Both ETag-safe.
async function reserveRow(t, pk, rk, usd, capUsd) {
  if (hardStopped()) return false;   // the monthly hard stop refuses every reservation, site and dev alike
  const micro = Math.round(usd * 1e6);
  const capMicro = Math.round(capUsd * 1e6);
  for (let i = 0; i < 8; i++) {
    let ent = null;
    try { ent = await t.getEntity(pk, rk); } catch (e) { if (e.statusCode !== 404) throw e; }
    const cur = ent?.microusd || 0;
    if (cur + micro > capMicro) return false;
    try {
      if (!ent) await t.createEntity({ partitionKey: pk, rowKey: rk, microusd: micro });
      else await t.updateEntity({ partitionKey: pk, rowKey: rk, microusd: cur + micro }, 'Merge', { etag: ent.etag });
      return true;
    } catch (e) { if (e.statusCode === 409 || e.statusCode === 412) continue; throw e; }
  }
  throw new Error('spend counter contention');
}
async function adjustRow(t, pk, rk, usd) {
  const micro = Math.round(usd * 1e6);
  if (!micro) return;
  for (let i = 0; i < 6; i++) {
    let ent = null;
    try { ent = await t.getEntity(pk, rk); } catch (e) { if (e.statusCode !== 404) throw e; }
    try {
      if (!ent) await t.createEntity({ partitionKey: pk, rowKey: rk, microusd: Math.max(0, micro) });
      else await t.updateEntity({ partitionKey: pk, rowKey: rk, microusd: Math.max(0, ent.microusd + micro) }, 'Merge', { etag: ent.etag });
      return;
    } catch (e) { if (e.statusCode === 409 || e.statusCode === 412) continue; throw e; }
  }
  throw new Error('spend counter contention');
}
async function readMicro(t, pk, rk) {
  try { return (await t.getEntity(pk, rk)).microusd || 0; } catch (e) { if (e.statusCode !== 404) throw e; return 0; }
}
async function readCount(t, pk, rk) {
  try { return (await t.getEntity(pk, rk)).count || 0; } catch (e) { if (e.statusCode !== 404) throw e; return 0; }
}

/*
 * The daily canary (api/src/canary.js) gets its own bucket instead of the per-visitor hourly one: CANARY_LIMITS.perDay
 * runs a UTC day, counted in g-<day>/canary and not keyed on an IP (GitHub's runners share addresses with other
 * users). Every canary run still takes a slot of the site-wide daily count and stops at the daily spend cap.
 * Spend: each run reserves its share of the canary budget (CANARY_LIMITS.dailyUsd / perDay) in g-<day>/canary-spend,
 * and the usual worst case in the site-wide row, and settles both to the measured cost afterwards.
 */
export const canaryShareUsd = () => CANARY_LIMITS.dailyUsd / CANARY_LIMITS.perDay;

/** Counts one canary run: the day's spend caps first, then the canary's own bucket, then the site-wide daily count. */
export async function checkAndCountCanary(at = new Date(), { table: t = getTable() } = {}) {
  const day = dayKey(at);
  const retryAfter = secondsToUtcMidnight(at);
  if (hardStopped()) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'spend') >= Math.round(LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'canary-spend') >= Math.round(CANARY_LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  const k = await bump(`g-${day}`, 'canary', CANARY_LIMITS.perDay, t);
  if (k > CANARY_LIMITS.perDay) return { ok: false, limit: 'canary', retryAfter };
  const g = await bump(`g-${day}`, 'all', LIMITS.globalPerDay, t);
  if (g > LIMITS.globalPerDay) return { ok: false, limit: 'global', retryAfter };
  return { ok: true, visitorRemaining: CANARY_LIMITS.perDay - k, bucket: 'canary' };
}

/**
 * Reserves a canary run: its share of the canary budget, then `usd` (the usual worst case) of the site-wide budget.
 * False, holding nothing, when either would pass its cap.
 */
export async function reserveCanaryRun(usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  const share = canaryShareUsd();
  if (!(await reserveRow(t, pk, 'canary-spend', share, CANARY_LIMITS.dailyUsd))) return false;
  let ok = false;
  try { ok = await reserveRow(t, pk, 'spend', usd, LIMITS.dailyUsd); } finally {
    if (!ok) await adjustRow(t, pk, 'canary-spend', -share).catch(() => {});
  }
  return ok;
}

/** Settles a canary run reserved with reserveCanaryRun(usd): both rows end up holding its measured cost. */
export async function settleCanaryRun(cost, usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  await adjustRow(t, pk, 'spend', cost - usd);
  await adjustRow(t, pk, 'canary-spend', cost - canaryShareUsd());
}

/*
 * The fit check (api/src/fit.js, POST /api/fit) has its own slice of the daily spend cap, in g-<day>/fit-spend, and its
 * own per-visitor bucket (f-<hour>, keyed like the live questions': visitor cookie or IP, plus an IP backstop), so it can never use up the live questions'
 * allowance. Every fit run is also counted in the site-wide spend row, like the canary's. A cached fit result costs
 * nothing and isn't counted here at all.
 */
export const FIT_LIMITS = {
  perVisitorPerHour: Number(process.env.FIT_VISITOR_PER_HOUR) || 1,
  ipPerHour: Number(process.env.FIT_IP_PER_HOUR) || 4,
  dailyUsd: Number(process.env.FIT_DAILY_USD_CAP) || 0.15,
  // A repeated job description is answered from the cache at no model cost; this cheap per-IP cap keeps it from being a
  // free way to hammer the endpoint.
  cacheHitsPerIpPerHour: Number(process.env.FIT_CACHE_HITS_PER_IP_PER_HOUR) || 30,
};

/** Counts one fit check for this visitor (per UTC hour, keyed like checkAndCount), after checking both spend caps. */
export async function checkAndCountFit(ip, at = new Date(), { visitorId = null, newVisitorId = null, table: t = getTable() } = {}) {
  const day = dayKey(at);
  const hour = day + at.toISOString().slice(11, 13);
  const retryAfter = secondsToUtcMidnight(at);
  if (hardStopped()) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'spend') >= Math.round(LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'fit-spend') >= Math.round(FIT_LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  const v = await countVisitor(`f-${hour}`, ip, day, visitorId, FIT_LIMITS.perVisitorPerHour, FIT_LIMITS.ipPerHour, at, t, newVisitorId);
  return v.ok ? { ok: true, visitorRemaining: v.visitorRemaining } : { ok: false, limit: v.limit, retryAfter: v.retryAfter };
}

/** Counts one cached fit answer for this IP address (per UTC hour, under the daily IP hash): no spend, no visitor slot. */
export async function checkAndCountFitCacheHit(ip, at = new Date(), { table: t = getTable() } = {}) {
  const day = dayKey(at);
  const n = await bump(`fc-${day}${at.toISOString().slice(11, 13)}`, `ip-${visitorHash(ip, day)}`, FIT_LIMITS.cacheHitsPerIpPerHour, t);
  return n > FIT_LIMITS.cacheHitsPerIpPerHour ? { ok: false, limit: 'network', retryAfter: toHourEnd(at) } : { ok: true };
}

/** Reserves `usd` of the fit budget and of the site-wide budget; false, holding nothing, when either would pass its cap. */
export async function reserveFitRun(usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  if (!(await reserveRow(t, pk, 'fit-spend', usd, FIT_LIMITS.dailyUsd))) return false;
  let ok = false;
  try { ok = await reserveRow(t, pk, 'spend', usd, LIMITS.dailyUsd); } finally {
    if (!ok) await adjustRow(t, pk, 'fit-spend', -usd).catch(() => {});
  }
  return ok;
}

/** Settles a fit run reserved with reserveFitRun(usd): both rows end up holding its measured cost. */
export async function settleFitRun(cost, usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  await adjustRow(t, pk, 'spend', cost - usd);
  await adjustRow(t, pk, 'fit-spend', cost - usd);
}

/*
 * The mock-interview recorder (tools/record_mock.mjs, offline, never a site endpoint) has its own slice of the daily
 * spend cap, g-<day>/recorder-spend, at most $0.50 a UTC day whatever RECORDER_DAILY_USD_CAP says, and every one of its
 * model calls (interviewer, agent run, checker, retries) also reserves and settles in the site-wide spend row like a
 * fit run. Each question it puts to the agent takes a slot of the site-wide daily question count (g-<day>/all) and is
 * counted in g-<day>/recorder.
 */
export const RECORDER_LIMITS = {
  dailyUsd: Math.min(Number(process.env.RECORDER_DAILY_USD_CAP) || 0.5, 0.5),
};

/** Today's counters the recorder needs before it starts a take. Throws when Table Storage is unreachable. */
export async function recorderHeadroom(at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  const [spend, recorder, questions] = await Promise.all([readMicro(t, pk, 'spend'), readMicro(t, pk, 'recorder-spend'), readCount(t, pk, 'all')]);
  return {
    spendUsd: spend / 1e6, recorderUsd: recorder / 1e6, questions,
    spendLeftUsd: Math.max(0, LIMITS.dailyUsd - spend / 1e6), recorderLeftUsd: Math.max(0, RECORDER_LIMITS.dailyUsd - recorder / 1e6),
    questionsLeft: Math.max(0, LIMITS.globalPerDay - questions),
  };
}

/** Counts one recorder question to the agent: both spend caps first, then the site-wide daily question count. */
export async function checkAndCountRecorder(at = new Date(), { table: t = getTable() } = {}) {
  const day = dayKey(at);
  const retryAfter = secondsToUtcMidnight(at);
  if (hardStopped()) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'spend') >= Math.round(LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'recorder-spend') >= Math.round(RECORDER_LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  const g = await bump(`g-${day}`, 'all', LIMITS.globalPerDay, t);
  if (g > LIMITS.globalPerDay) return { ok: false, limit: 'global', retryAfter };
  await bump(`g-${day}`, 'recorder', Number.MAX_SAFE_INTEGER, t);
  return { ok: true };
}

/** Reserves `usd` of the recorder budget and of the site-wide budget; false, holding nothing, when either would pass its cap. */
export async function reserveRecorderCall(usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  if (!(await reserveRow(t, pk, 'recorder-spend', usd, RECORDER_LIMITS.dailyUsd))) return false;
  let ok = false;
  try { ok = await reserveRow(t, pk, 'spend', usd, LIMITS.dailyUsd); } finally {
    if (!ok) await adjustRow(t, pk, 'recorder-spend', -usd).catch(() => {});
  }
  return ok;
}

/** Settles a call reserved with reserveRecorderCall(usd) on the same day `at`: both rows end up holding its cost. */
export async function settleRecorderCall(cost, usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  await adjustRow(t, pk, 'spend', cost - usd);
  await adjustRow(t, pk, 'recorder-spend', cost - usd);
}

/*
 * The live mock interview (api/src/mock/live.js, POST /api/mock/*) has its own slice of the daily spend cap,
 * g-<day>/mock-spend ($0.25 a day by default), and its own per-visitor bucket: one live run per visitor per UTC hour
 * (partition m-<hour>, keyed like the live questions': the visitor cookie or the daily IP hash) with 3 runs per IP
 * address an hour as a backstop. Every model call of a run (interviewer, the agent's answer, the checker) reserves in
 * both the mock row and the site-wide spend row and settles both to its measured cost, like a fit run; each question
 * the interviewer puts to the agent takes a slot of the site-wide daily question count (g-<day>/all) and is counted in
 * g-<day>/mock. It never touches the visitor's own hourly allowance for typed questions.
 */
export const MOCK_LIMITS = {
  perVisitorPerHour: Number(process.env.MOCK_VISITOR_PER_HOUR) || 1,
  ipPerHour: Number(process.env.MOCK_IP_PER_HOUR) || 3,
  dailyUsd: Number(process.env.MOCK_DAILY_USD_CAP) || 0.25,
};

/**
 * Counts one live mock run for this visitor (per UTC hour, keyed like checkAndCount) after checking that both spend
 * rows have at least `minUsd` left (a run's typical cost with room to spare), so a run doesn't start only to stop.
 */
export async function checkAndCountMock(ip, at = new Date(), { visitorId = null, newVisitorId = null, minUsd = 0, table: t = getTable() } = {}) {
  const day = dayKey(at);
  const hour = day + at.toISOString().slice(11, 13);
  const retryAfter = secondsToUtcMidnight(at);
  if (hardStopped()) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'spend') + Math.round(minUsd * 1e6) > Math.round(LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'mock-spend') + Math.round(minUsd * 1e6) > Math.round(MOCK_LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  if (await readCount(t, `g-${day}`, 'all') >= LIMITS.globalPerDay) return { ok: false, limit: 'global', retryAfter };
  const v = await countVisitor(`m-${hour}`, ip, day, visitorId, MOCK_LIMITS.perVisitorPerHour, MOCK_LIMITS.ipPerHour, at, t, newVisitorId);
  return v.ok ? { ok: true } : { ok: false, limit: v.limit, retryAfter: v.retryAfter };
}

/** Counts one mock question to the agent: both spend caps first, then the site-wide daily question count. */
export async function checkAndCountMockQuestion(at = new Date(), { table: t = getTable() } = {}) {
  const day = dayKey(at);
  const retryAfter = secondsToUtcMidnight(at);
  if (hardStopped()) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'spend') >= Math.round(LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  if (await readMicro(t, `g-${day}`, 'mock-spend') >= Math.round(MOCK_LIMITS.dailyUsd * 1e6)) return { ok: false, limit: 'budget', retryAfter };
  const g = await bump(`g-${day}`, 'all', LIMITS.globalPerDay, t);
  if (g > LIMITS.globalPerDay) return { ok: false, limit: 'global', retryAfter };
  await bump(`g-${day}`, 'mock', Number.MAX_SAFE_INTEGER, t);
  return { ok: true, visitorRemaining: 0 };
}

/** Reserves `usd` of the mock budget and of the site-wide budget; false, holding nothing, when either would pass its cap. */
export async function reserveMockCall(usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  if (!(await reserveRow(t, pk, 'mock-spend', usd, MOCK_LIMITS.dailyUsd))) return false;
  let ok = false;
  try { ok = await reserveRow(t, pk, 'spend', usd, LIMITS.dailyUsd); } finally {
    if (!ok) await adjustRow(t, pk, 'mock-spend', -usd).catch(() => {});
  }
  return ok;
}

/** Settles a call reserved with reserveMockCall(usd) on the same day `at`: both rows end up holding its cost. */
export async function settleMockCall(cost, usd, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `g-${dayKey(at)}`;
  await adjustRow(t, pk, 'spend', cost - usd);
  await adjustRow(t, pk, 'mock-spend', cost - usd);
}

/** Counts one judge label for this visitor (per hour) and globally (per day; recorded runs have their own cap). */
export async function countLabel(visitor, mode, at = new Date()) {
  const day = dayKey(at);
  const hour = day + at.toISOString().slice(11, 13);
  const v = await bump(`l-${hour}`, visitor, LIMITS.labelsPerVisitorPerHour);
  if (v > LIMITS.labelsPerVisitorPerHour) return { ok: false, limit: 'visitor', retryAfter: 3600 - (at.getUTCMinutes() * 60 + at.getUTCSeconds()) };
  const g = await bump(`g-${day}`, 'labels', LIMITS.labelsPerDay);
  if (g > LIMITS.labelsPerDay) return { ok: false, limit: 'global', retryAfter: secondsToUtcMidnight(at) };
  if (mode === 'btj') {   // anyone can label the curated items, so they get a tighter global cap
    const r = await bump(`g-${day}`, 'labels-recorded', LIMITS.recordedLabelsPerDay);
    if (r > LIMITS.recordedLabelsPerDay) return { ok: false, limit: 'global', retryAfter: secondsToUtcMidnight(at) };
  }
  return { ok: true };
}

/** Counts one contact-form message for this visitor (per UTC day). Site-wide caps are per pool (countContactPool). */
export async function countContact(ip, at = new Date()) {
  const day = dayKey(at);
  const v = await bump(`c-${day}`, visitorHash(ip, day), LIMITS.contactPerVisitorPerDay);
  if (v > LIMITS.contactPerVisitorPerDay) return { ok: false, limit: 'visitor', retryAfter: secondsToUtcMidnight(at) };
  return { ok: true };
}

/** Counts one use of a site-wide daily contact pool ('contact', 'contact-suspect', 'contact-ai'); false once it's full. */
/** Marks a contact-form token as used; false if it already was. Rows live in n-<issue day> and are purged with the counters. */
export async function claimFormToken(id, at) {
  try { await getTable().createEntity({ partitionKey: `n-${dayKey(at)}`, rowKey: id, used: true }); return true; } catch (e) {
    if (e.statusCode === 409) return false;
    throw e;
  }
}
/** Gives a claimed token back when nothing was sent, so the visitor can retry with the same form. */
export async function releaseFormToken(id, at) {
  await getTable().deleteEntity(`n-${dayKey(at)}`, id).catch(e => { if (e.statusCode !== 404) throw e; });
}

export async function countContactPool(pool, max, at = new Date()) {
  return (await bump(`g-${dayKey(at)}`, pool, max)) <= max;
}

/** Counts one new share link for this visitor (per UTC day) and site-wide (per day). */
export async function countShare(visitor, at = new Date()) {
  const day = dayKey(at);
  const v = await bump(`s-${day}`, visitor, LIMITS.sharesPerVisitorPerDay);
  if (v > LIMITS.sharesPerVisitorPerDay) return { ok: false, limit: 'visitor', retryAfter: secondsToUtcMidnight(at) };
  const g = await bump(`g-${day}`, 'shares', LIMITS.sharesPerDay);
  if (g > LIMITS.sharesPerDay) return { ok: false, limit: 'global', retryAfter: secondsToUtcMidnight(at) };
  return { ok: true };
}

/** Counts one share-link lookup or delete for this visitor (per hour). */
export async function countShareRead(visitor, at = new Date()) {
  const hour = dayKey(at) + at.toISOString().slice(11, 13);
  const v = await bump(`r-${hour}`, visitor, LIMITS.shareReadsPerVisitorPerHour);
  if (v > LIMITS.shareReadsPerVisitorPerHour) return { ok: false, limit: 'visitor', retryAfter: 3600 - (at.getUTCMinutes() * 60 + at.getUTCSeconds()) };
  return { ok: true };
}

/** Counts one question kept as a test for this visitor (per UTC day) and site-wide (per day). */
export async function countQuarantine(visitor, at = new Date()) {
  const day = dayKey(at);
  const v = await bump(`q-${day}`, visitor, LIMITS.quarantinePerVisitorPerDay);
  if (v > LIMITS.quarantinePerVisitorPerDay) return { ok: false, limit: 'visitor', retryAfter: secondsToUtcMidnight(at) };
  const g = await bump(`g-${day}`, 'quarantine', LIMITS.quarantinePerDay);
  if (g > LIMITS.quarantinePerDay) return { ok: false, limit: 'global', retryAfter: secondsToUtcMidnight(at) };
  return { ok: true };
}

/**
 * Counts one rating ('rating') or dispute ('dispute') for this IP address (per UTC hour, under the daily IP hash; rows
 * fb-<hour> and fd-<hour>) and site-wide (per day).
 */
export async function countFeedback(ip, kind, at = new Date(), { table: t = getTable() } = {}) {
  const day = dayKey(at);
  const dispute = kind === 'dispute';
  const perIp = dispute ? LIMITS.disputesPerIpPerHour : LIMITS.ratingsPerIpPerHour;
  const n = await bump(`${dispute ? 'fd-' : 'fb-'}${day}${at.toISOString().slice(11, 13)}`, `ip-${visitorHash(ip, day)}`, perIp, t);
  if (n > perIp) return { ok: false, limit: 'network', retryAfter: toHourEnd(at) };
  const perDay = dispute ? LIMITS.disputesPerDay : LIMITS.ratingsPerDay;
  const g = await bump(`g-${day}`, dispute ? 'disputes' : 'ratings', perDay, t);
  if (g > perDay) return { ok: false, limit: 'global', retryAfter: secondsToUtcMidnight(at) };
  return { ok: true };
}

/** Deletes per-visitor counter rows (partitions v-<hour>, l-<hour>, c-<day>, s-<day>, r-<hour>, q-<day>, f-<hour>, fc-<hour>, m-<hour>, fb-<hour>, fd-<hour>, and n-<day> used form tokens) from before cutoffDay. Global g-<day> rows hold no visitor data and stay. */
/**
 * Gap topics (api/src/gaps.js): adds 1 to each row key in today's gt-<yyyymmdd> partition. Bounded: at most 60 keys a
 * check, and a row stops counting at 100,000 a day.
 */
export async function countGapTopics(keys, at = new Date(), { table: t = getTable() } = {}) {
  const pk = `gt-${dayKey(at)}`;
  for (const rk of [...new Set(keys)].slice(0, 60)) await bump(pk, rk, 100000, t);
}
/** Deletes gap-topic rows for days before `cutoffDay` (yyyymmdd); bounded like purgeCounters. */
export async function purgeGapTopics(cutoffDay, max = 500, { table: t = getTable() } = {}) {
  let deleted = 0;
  const old = t.listEntities({ queryOptions: { filter: odata`PartitionKey ge ${'gt-'} and PartitionKey lt ${'gt-' + cutoffDay}`, select: ['PartitionKey', 'RowKey'] } });
  for await (const e of old) {
    await t.deleteEntity(e.partitionKey, e.rowKey).catch(err => { if (err.statusCode !== 404) throw err; });
    if (++deleted >= max) return { deleted, done: false };
  }
  return { deleted, done: true };
}
/** Gap-topic rows for the last `days` days, newest first: [{ day, rows: { key: count } }] (read-only). */
export async function readGapTopics(days, at = new Date(), { table: t = getTable() } = {}) {
  const from = dayKey(new Date(at.getTime() - (days - 1) * 86400 * 1000));
  const byDay = new Map();
  const list = t.listEntities({ queryOptions: { filter: odata`PartitionKey ge ${'gt-' + from} and PartitionKey le ${'gt-' + dayKey(at)}`, select: ['PartitionKey', 'RowKey', 'count'] } });
  for await (const e of list) {
    const day = e.partitionKey.slice(3);
    if (!byDay.has(day)) byDay.set(day, {});
    byDay.get(day)[e.rowKey] = e.count;
  }
  return [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, rows]) => ({ day, rows }));
}

export async function purgeCounters(cutoffDay, max = 500) {
  const t = getTable();
  let deleted = 0;
  for (const prefix of ['v-', 'l-', 'c-', 'n-', 's-', 'r-', 'q-', 'f-', 'fc-', 'm-', 'fb-', 'fd-']) {
    const old = t.listEntities({ queryOptions: { filter: odata`PartitionKey ge ${prefix} and PartitionKey lt ${prefix + cutoffDay}`, select: ['PartitionKey', 'RowKey'] } });
    for await (const e of old) {
      await t.deleteEntity(e.partitionKey, e.rowKey).catch(err => { if (err.statusCode !== 404) throw err; });
      if (++deleted >= max) return { deleted, done: false };
    }
  }
  return { deleted, done: true };
}
