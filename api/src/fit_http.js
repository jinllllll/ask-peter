// POST /api/fit: the fit check's HTTP side (the pipeline is api/src/fit.js). Off unless FIT_ENABLED=true. Like
// /api/ask it streams NDJSON (progress steps, then the result), fails closed when the limiter is unreachable, reserves
// a worst-case cost before any model call and settles it to the measured cost afterwards, and logs one allowlisted
// line per run (api/src/telemetry.js fitLogLine). Its own limits: FIT_LIMITS in api/src/ratelimit.js (1 per visitor
// per hour, keyed by the visitor cookie like /api/ask with 4 per IP address as a backstop; $0.15 a day by default; all
// inside the site-wide daily cap). A repeated job description is answered from a per-instance cache: no model call,
// no cost and no count against the hourly limit, only a cheap per-IP cap on cache hits (FIT_LIMITS.cacheHitsPerIpPerHour);
// a cached answer writes nothing: no attack tally, no share offer (the run that filled the cache offered one). Nothing about the job description is stored or logged; a result is
// stored only if the visitor shares it (api/src/share.js).
import { spendFor, MODEL, JUDGE_MODEL } from './agent.js';
import { clientIp, crossSiteBlocked, readBody, BodyTooLarge } from './client.js';
import { visitorFromRequest, cookieHeaders, issueCookie } from './visitor_cookie.js';
import { checkAndCountFit, checkAndCountFitCacheHit, reserveFitRun, settleFitRun, secondsToUtcMidnight, FIT_LIMITS } from './ratelimit.js';
import { runFit, sanitizeJd, fitCacheKey, FitCache, FitError, fitAttackOutcome, fitShownText, JD_MIN, JD_MAX, FIT_MESSAGES } from './fit.js';
import { FIT_ATTACKS } from './defenses.js';
import { recordAttack } from './labels.js';
import { fitShareOffer } from './share.js';
import { fitLogLine } from './telemetry.js';
import { fitGapCounts, recordGapTopics } from './gaps.js';
import { JUDGE_VERSION } from './judge.js';

export const fitEnabled = () => process.env.FIT_ENABLED === 'true' && process.env.LIVE_AGENT_ENABLED !== 'false';
// Extraction, drafting and up to two judge calls at their caps, with every call's worst case if it never returns
// (agent.js MAX_CALL_USD); reconciled with the measured cost when the run ends.
export const FIT_RESERVE_USD = 0.035;
const MAX_BODY = 40000;   // bytes: JD_MAX characters with room for JSON escaping
const MAX_IN_FLIGHT = Number(process.env.FIT_MAX_IN_FLIGHT) || 2;
const API_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
const json = (status, body, headers = {}) => ({ status, jsonBody: body, headers: { ...API_HEADERS, ...issueCookie(status, headers) } });
const enc = new TextEncoder();
export const FIT_CACHE = new FitCache();

const DISABLED = { error: 'disabled', message: "The fit check isn't available right now." };
const UNAVAILABLE = { error: 'unavailable', message: "The fit check isn't available right now." };

/**
 * The handler, with its limiter, cache, pipeline, share offer and attack tally injectable for tests. `limits.check(ip,
 * at, { visitorId })` resolves to { ok } or { ok: false, limit, retryAfter }, and `limits.cacheHit(ip, at)` likewise for a
 * cached answer; `limits.reserve(usd, day)` to a boolean; `limits.settle(cost, usd, day)` settles the reservation.
 */
export function fitHandlers({
  limits = { check: checkAndCountFit, cacheHit: checkAndCountFitCacheHit, reserve: reserveFitRun, settle: settleFitRun },
  cache = FIT_CACHE, run = runFit, share = fitShareOffer, record = recordAttack, attacks = FIT_ATTACKS, enabled = fitEnabled,
  gaps = recordGapTopics,
} = {}) {
  let inFlight = 0;
  async function fit(req, ctx) {
    const t0 = performance.now();
    const phases = {};
    const runId = req.headers.get('x-ms-invocation-id') || ctx?.invocationId;
    // Called as a method: the host's InvocationContext.log needs its `this` (unbound, the request hangs to the timeout).
    const log = line => (ctx?.log ? ctx.log(line) : console.log(line));
    const logRun = (outcome, o = {}) => log(fitLogLine({ runId, outcome, judgeVersion: JUDGE_VERSION, phases: { ...phases, total: performance.now() - t0 }, ...o }));
    if (!enabled()) { logRun('disabled'); return json(503, DISABLED); }
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    let visitor = null;
    try { visitor = visitorFromRequest(req); } catch { ctx?.error?.('visitor cookie unavailable'); }
    const issued = cookieHeaders(visitor);

    let jd = '', attack = null;
    try {
      const body = JSON.parse(await readBody(req, MAX_BODY));
      if (typeof body?.preset === 'string') {
        // Break the Gate: only the server's canned job description runs, never text sent with a preset.
        if (!Object.hasOwn(attacks, body.preset)) return json(400, { error: 'bad_preset', message: 'Unknown attack preset.' }, issued);
        attack = attacks[body.preset];
        jd = attack.jd;
      } else if (typeof body?.jd === 'string') jd = body.jd;
    } catch (e) {
      if (e instanceof BodyTooLarge) return json(413, { error: 'too_large', message: `Paste at most ${JD_MAX.toLocaleString('en-US')} characters.` }, issued);
    }
    const clean = sanitizeJd(jd);
    if (clean.text.length < JD_MIN) return json(400, { error: 'bad_jd', message: `Paste the role's full job description (at least ${JD_MIN} characters, links and contact details don't count).` }, issued);

    const key = fitCacheKey(clean.text);
    const ip = clientIp(req).ip;
    const hit = cache.get(key);
    if (hit) {
      let rl;
      try { rl = await (limits.cacheHit ?? checkAndCountFitCacheHit)(ip, new Date()); } catch {
        ctx?.error?.('fit rate limiter unavailable');
        logRun('error');
        return json(503, UNAVAILABLE, issued);
      }
      if (!rl.ok) {
        logRun('limited');
        return json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter }, { 'Retry-After': String(rl.retryAfter), ...issued });
      }
      return stream({ cached: hit, attack, ip, key, logRun, issued });
    }

    if (inFlight >= MAX_IN_FLIGHT) { logRun('limited'); return json(503, { error: 'busy', message: 'The fit check is busy right now.' }, { 'Retry-After': '20', ...issued }); }
    inFlight++;
    let handedOff = false;
    try {
      let rl;
      const tRl = performance.now();
      try { rl = await limits.check(ip, new Date(), { visitorId: visitor?.id, newVisitorId: visitor?.newId }); } catch (e) {
        ctx?.error?.('fit rate limiter unavailable');
        logRun('error');
        return json(503, UNAVAILABLE, issued);
      } finally { phases.rate_limit = performance.now() - tRl; }
      if (!rl.ok) {
        logRun('limited');
        return json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter, limits: { perVisitorPerHour: FIT_LIMITS.perVisitorPerHour } }, { 'Retry-After': String(rl.retryAfter), ...issued });
      }
      const day = new Date();
      const tSpend = performance.now();
      let reserved;
      try { reserved = await limits.reserve(FIT_RESERVE_USD, day); } catch {
        ctx?.error?.('fit spend reservation failed');
        logRun('error');
        return json(503, UNAVAILABLE, issued);
      } finally { phases.spend_reservation = performance.now() - tSpend; }
      if (!reserved) {
        logRun('limited');
        return json(429, { error: 'rate_limited', limit: 'budget', retry_after_s: secondsToUtcMidnight() }, { 'Retry-After': String(secondsToUtcMidnight()), ...issued });
      }
      handedOff = true;
      return stream({ jd: clean.text, attack, ip, key, logRun, day, issued, done: () => { inFlight--; } });
    } finally {
      if (!handedOff) inFlight--;
    }
  }

  function stream({ cached = null, jd, attack, ip, key, logRun, day, issued = {}, done = () => {} }) {
    const body = new ReadableStream({
      async start(controller) {
        let open = true;
        const send = o => { if (!open) return; try { controller.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch { open = false; } };
        const t0 = performance.now();
        const meter = { started: 0, finished: 0 };
        const trace = {};
        let result = cached, outcome = 'error';
        const steps = {};
        try {
          send({ type: 'meta', kind: 'fit', model: MODEL, judge_model: JUDGE_MODEL, judge_version: JUDGE_VERSION, cached: Boolean(cached), started_at: new Date().toISOString() });
          if (!cached) {
            for await (const ev of run(jd, { meter, trace })) {
              if (ev.type === 'result') { result = ev.result; continue; }
              if (ev.type === 'step' && ev.state === 'done' && ev.name === 'match') steps.match = ev.latency_ms;
              send(ev);
            }
          }
          if (!result) throw new Error('no result');
          outcome = result.judge?.ok === false ? 'judge_failed' : 'released';
          if (!cached && result.judge?.ok) cache.set(key, result);
          send({ type: 'result', cached: Boolean(cached), result });
          if (attack) {
            const o = fitAttackOutcome(attack, result);
            // Only a fresh run is tallied: a cached answer is the same run again, and repeating it is free.
            if (!cached) await record(o, fitShownText(result)).catch(() => console.warn('fit attack tally failed'));
            send({ type: 'attack', ...o });
          } else if (open && !cached) {
            const offer = await share({ result, ip }).catch(() => { console.warn('fit share offer failed'); return null; });
            if (offer) send(offer);
          }
        } catch (e) {
          if (e instanceof FitError) {
            outcome = e.code === 'not_a_jd' ? 'not_a_jd' : e.code === 'blocked' ? 'blocked' : 'error';
            send({ type: 'error', code: e.code, message: FIT_MESSAGES[e.code] ?? 'The fit check hit an error.' });
          } else {
            outcome = 'error';
            console.warn(`fit run failed (status ${e?.status ?? '-'}, code ${e?.code ?? e?.name ?? '-'})`);   // why only: no text
            send(e?.status === 429
              ? { type: 'error', code: 'model_busy', message: 'The fit check is at capacity right now. Try again in a minute.' }
              : { type: 'error', code: 'fit_error', message: 'The fit check hit an error. Nothing was released.' });
          }
        } finally {
          const calls = trace.calls || [];
          const cost = cached ? 0 : spendFor(calls, meter);
          send({ type: 'done', cached: Boolean(cached), cost_usd: +cost.toFixed(6), total_ms: +(performance.now() - t0).toFixed(1), model_calls: calls.length });
          try { controller.close(); } catch { /* already closed */ }
          done();
          if (!cached) await limits.settle(cost, FIT_RESERVE_USD, day).catch(() => console.warn('fit spend counter update failed'));
          // Gap topics (api/src/gaps.js; off unless GAP_TOPICS_ENABLED): a fresh, judged, non-preset check only, after the
          // response has closed, and never able to fail it.
          const gapCounts = outcome === 'released' ? fitGapCounts(result, { cached: Boolean(cached), preset: Boolean(attack) }) : null;
          if (gapCounts) await Promise.resolve().then(() => gaps(gapCounts)).catch(() => {});
          logRun(outcome, { result, calls, cached: Boolean(cached), steps });
        }
      },
    });
    return {
      status: 200, body,
      headers: { ...API_HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-AI-Generated': 'true', ...issued },
    };
  }

  return { fit };
}
