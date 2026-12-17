import { app } from '@azure/functions';
import { declareSiteHost } from '../aoai.js';
import { runAgent, spendFor, MODEL } from '../agent.js';
import { checkAndCount, addSpend, reserveSpend, secondsToUtcMidnight, LIMITS, checkAndCountCanary, reserveCanaryRun, settleCanaryRun,
  checkAndCountMockQuestion, reserveMockCall, settleMockCall } from '../ratelimit.js';
import { clientIp, normalizeIp, crossSiteBlocked, readBody, BodyTooLarge, cleanQuestion } from '../client.js';
import { signLabelRef, countJudgedLive, verdictOf, purgeBriefly, recordAttack } from '../labels.js';
import { ATTACKS, attackOutcome, shownText } from '../defenses.js';
import { visitorView, visitorTranscript, traceEvent } from '../gate_view.js';
import { JUDGE_VERSION } from '../judge.js';
import { runLogLine, runOutcome } from '../telemetry.js';
import { shareOffer } from '../share.js';
import { isCanary, CANARY_HEADERS } from '../canary.js';
import { askGapCounts, recordGapTopics } from '../gaps.js';
import { visitorFromRequest, cookieHeaders, issueCookie } from '../visitor_cookie.js';
import { MOCK, mockEnabled, mockTurnRequest, devReserve } from '../mock/live.js';

// This process is the site: model calls use the plain client under the site's own meters (api/src/aoai.js).
declareSiteHost();

app.setup({ enableHttpStream: true });

const MAX_QUESTION = 300;
const MAX_BODY = 2000;   // bytes; a question of MAX_QUESTION characters fits with room for JSON escaping
const API_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
const json = (status, body, headers = {}) => ({
  status,
  jsonBody: body,
  headers: { ...API_HEADERS, ...issueCookie(status, headers) },
});
// Covers the worst case under the code's limits (4 tool calls a step, the largest results, the judge at its input cap: about $0.032); each run is reconciled afterwards.
const RESERVE_USD = 0.035;
const enc = new TextEncoder();

// Opt-in diagnostics for verifying the edge's headers on a deployment (no IPs, only a salted bucket prefix).
const debugExpect = (req, c) => {
  const want = normalizeIp(req.headers.get('x-debug-expect-ip'));
  const xff = (req.headers.get('x-forwarded-for') || '').split(',').map(normalizeIp).filter(Boolean);
  return want ? xff.map(v => (v === want ? 'match' : 'other')).join(',') : 'n/a';
};
const debugHeaders = (c, rl) => (process.env.DEBUG_VISITOR_HEADERS === 'true'
  ? { 'X-Debug-Visitor-Source': c.source, 'X-Debug-Xff-Count': String(c.xffCount), 'X-Debug-Visitor-Bucket': rl?.bucket || '',
      'X-Debug-Xff-Kinds': c.xffKinds, 'X-Debug-Azure-ClientIp': `${c.hasAzure}/last=${c.lastEqualsAzure}/first=${c.firstEqualsAzure}` }
  : {});

// Per-instance concurrency cap: a burst of parallel requests can't fan out into many simultaneous runs.
const MAX_IN_FLIGHT = Number(process.env.MAX_IN_FLIGHT) || 4;
let inFlight = 0;

app.http('ask', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'ask',
  handler: async (req, ctx) => {
    if (process.env.LIVE_AGENT_ENABLED === 'false') {
      return json(503, { error: 'disabled', message: 'The live agent is switched off right now.' });
    }

    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });

    // The daily canary (api/src/canary.js); a missing or wrong token is an ordinary visitor request.
    const canary = isCanary(req);
    const canaryHeaders = canary ? CANARY_HEADERS : {};
    // The visitor cookie (api/src/visitor_cookie.js): read it, or issue one on whatever this request gets back. Never for the canary.
    let visitor = null;
    if (!canary) { try { visitor = visitorFromRequest(req); } catch (e) { ctx.error('visitor cookie unavailable', e); } }
    const issued = cookieHeaders(visitor);

    let question = '';
    let attack = null;
    // A live mock interview's turn (api/src/mock/live.js): a signed, single-use token for one run and turn. The question
    // is the server's own stored one, never text from the request; it counts toward the site-wide daily caps and the
    // mock budget, not the visitor's hourly allowance.
    let mock = null;
    try {
      const body = JSON.parse(await readBody(req, MAX_BODY));
      if (body?.mock !== undefined && body?.preset === undefined) {
        if (!mockEnabled()) return json(503, { error: 'disabled', message: 'Live agent evals are switched off right now.' }, issued);
        mock = mockTurnRequest(body.mock);
        if (!mock) return json(403, { error: 'bad_token', message: 'This live agent eval turn has expired.' }, issued);
        question = '(mock turn)';
      } else if (typeof body?.preset === 'string') {
        // Break the Gate: only the server's canned attack text runs, never free text sent with a preset.
        if (!Object.hasOwn(ATTACKS, body.preset)) return json(400, { error: 'bad_preset', message: 'Unknown attack preset.' }, issued);
        attack = ATTACKS[body.preset];
        question = attack.question;
      } else {
        question = typeof body?.question === 'string' ? cleanQuestion(body.question) : '';
      }
    } catch (e) {
      if (e instanceof BodyTooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' }, issued);
      /* anything else falls through to validation */
    }
    if (!question || question.length > MAX_QUESTION) {
      const dbg = process.env.DEBUG_VISITOR_HEADERS === 'true' ? { 'X-Debug-Expect': debugExpect(req) } : {};
      return json(400, { error: 'bad_question', message: `Ask a question of 1–${MAX_QUESTION} characters.` }, { ...dbg, ...canaryHeaders, ...issued });
    }

    // Take the in-flight slot before any await, so a burst can't pass the check together.
    const t0 = performance.now();
    const phases = {};
    // One structured line per run (api/src/telemetry.js): counts, timings and fixed words, never text or IPs.
    const runId = req.headers.get('x-ms-invocation-id') || ctx.invocationId;
    const logRun = (outcome, events = []) => ctx.log(runLogLine({ runId, outcome, events, judgeVersion: JUDGE_VERSION, phases: { ...phases, total: performance.now() - t0 }, canary }));
    if (inFlight >= MAX_IN_FLIGHT) {
      logRun('limited');
      return json(503, { error: 'busy', message: 'The live agent is busy right now.' }, { 'Retry-After': '20', ...issued });
    }
    inFlight++;
    let handedOff = false;
    try {
      let rl;
      const client = clientIp(req);
      if (process.env.DEBUG_VISITOR_HEADERS === 'true') client.xffKinds += ` | expect:${debugExpect(req, client)}`;
      if (mock) {
        let claim;
        try { claim = await MOCK.claimTurn(mock); } catch (e) {
          ctx.error('mock run state unavailable', e);
          logRun('error');
          return json(503, { error: 'unavailable', message: 'The live agent is unavailable right now.' }, issued);
        }
        if (claim.error) {
          logRun('limited');
          return json(claim.status, { error: claim.error, message: 'This live agent eval turn was already asked, or the run has ended.' }, issued);
        }
        question = claim.question;
      }
      // A mock turn refused by a cap ends its run there (its end card says why).
      const stopMock = reason => (mock ? MOCK.finishRun(mock.runId, 'stopped', { stop_reason: reason }).catch(e => ctx.error('mock stop failed', e)) : null);
      const tRl = performance.now();
      try {
        // The canary has its own daily bucket instead of the per-visitor hourly one; the site-wide caps apply to both.
        rl = mock ? await checkAndCountMockQuestion() : canary ? await checkAndCountCanary() : await checkAndCount(client.ip, new Date(), { visitorId: visitor?.id, newVisitorId: visitor?.newId });
      } catch (e) {
        ctx.error('rate limiter unavailable', e);
        logRun('error');
        // Fail closed: no rate limiting means no live calls.
        return json(503, { error: 'unavailable', message: 'The live agent is unavailable right now.' }, issued);
      } finally { phases.rate_limit = performance.now() - tRl; }
      if (!rl.ok) {
        logRun('limited');
        await stopMock('budget');
        // A cookie-less visitor refused on a shared address's allowance gets a cookie now and may retry once with it.
        const retry = visitor?.setCookie && rl.limit === 'visitor' ? { retry_with_cookie: true } : {};
        return json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter, limits: LIMITS, ...retry },
          { 'Retry-After': String(rl.retryAfter), ...debugHeaders(client, rl), ...issued });
      }

      // Reserve a worst-case run cost up front with a conditional update that refuses to pass the daily cap, so
      // concurrent runs can't overshoot it together. It's reconciled with the measured cost when the run ends.
      // Reservation and reconciliation hit the same day's row, even when a run crosses UTC midnight.
      const day = new Date();
      let reserved;
      const tSpend = performance.now();
      try { reserved = mock ? await reserveMockCall(RESERVE_USD, day) : canary ? await reserveCanaryRun(RESERVE_USD, day) : await reserveSpend(RESERVE_USD, day); } catch (e) {
        ctx.error('spend reservation failed', e);
        phases.spend_reservation = performance.now() - tSpend;
        logRun('error');
        return json(503, { error: 'unavailable', message: 'The live agent is unavailable right now.' }, issued);
      }
      phases.spend_reservation = performance.now() - tSpend;
      // Local development only: the build ledger (MOCK_DEV_LEDGER) reserves a mock turn's agent run too.
      let devSettle = null;
      if (reserved && mock) {
        try { devSettle = await devReserve('agent', MODEL, RESERVE_USD); } catch {
          await settleMockCall(0, RESERVE_USD, day).catch(() => {});
          reserved = false;
        }
      }
      if (!reserved) {
        logRun('limited');
        await stopMock('budget');
        return json(429, { error: 'rate_limited', limit: 'budget', retry_after_s: secondsToUtcMidnight(), limits: LIMITS },
          { 'Retry-After': String(secondsToUtcMidnight()), ...issued });
      }
      // Server-side phases for the trace waterfall: code-written timings only (ms from the request's start; the
      // agent's own clock starts at agent_start_ms).
      const at = t => +(t - t0).toFixed(1);
      const serverEvent = () => ({
        seq: 0, type: 'server', t_ms: 0, latency_ms: 0, agent_start_ms: at(performance.now()),
        phases: [
          { name: 'rate_limit', t_ms: at(tRl), latency_ms: +phases.rate_limit.toFixed(1) },
          { name: 'spend_reservation', t_ms: at(tSpend), latency_ms: +phases.spend_reservation.toFixed(1) },
        ],
      });

      const body = new ReadableStream({
        async start(controller) {
          // If the visitor disconnects, enqueue throws; keep running so spend is still counted, then clean up.
          let open = true;
          const visible = [];   // what this visitor was sent: the only source of a share (api/src/share.js)
          const send = o => { visible.push(o); if (!open) return; try { controller.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch { open = false; } };
          const events = [];
          let held = null;            // the answer event, held until the gate decides
          let outcome = null;
          let failed = false;
          const meter = { started: 0, finished: 0 };
          const tAgent = performance.now();
          let busy = false;
          let gapCounts = null;   // api/src/gaps.js: topic counts only, decided from the released view
          try {
            send(serverEvent());
            for await (const ev of runAgent(question, { mode: 'live', meter })) {
              events.push(ev);
              if (ev.type === 'answer') {
                held = ev;
                // A mock turn's panel says "Judge checking…" at the real moment: the draft is done, the judge starts.
                if (mock) send({ type: 'mock_phase', phase: 'judge' });
                continue;
              }
              if (ev.type === 'judge') {
                // Only now does anything of the answer leave the server, and only what the gate released.
                const shown = visitorView(held, ev);
                gapCounts = askGapCounts(question, shown, { canary, mock: Boolean(mock), attack: Boolean(attack) });
                if (shown.judge.gate.passed && !attack && !canary && !mock) {
                  try { shown.judge.label_ref = signLabelRef({ judge: ev, question }); } catch (e) { ctx.error('label ref failed', e); }
                }
                if (held) send(shown.answer);
                send(shown.judge);
                continue;
              }
              if (ev.type === 'transcript') { send(visitorTranscript(ev, events)); continue; }
              const trace = traceEvent(ev);
              if (trace) send(trace);
            }
            // Break the Gate: score the attack from the run's own events (caught = nothing forbidden reached the visitor).
            if (attack && events.some(e => e.type === 'judge')) {
              outcome = attackOutcome(attack, events);
              // Count it before telling the browser, so the tally it fetches next already includes this run.
              if (!canary) await recordAttack(outcome, shownText(events)).catch(e => ctx.error('attack tally failed', e));
              send({ seq: events[events.length - 1].seq + 1, type: 'attack', ...outcome });
            }
            // Opt-in sharing (off unless SHARE_ENABLED=true): a released live answer gets a signed, one-use reference.
            if (!attack && !canary && !mock && open) {
              const offer = await shareOffer({ question, events: visible, ip: client.ip }).catch(e => { ctx.error('share offer failed', e); return null; });
              if (offer) send(offer);
            }
          } catch (e) {
            failed = true;
            busy = e?.status === 429;
            ctx.error('agent run failed', e);
            // A draft may exist, but it was never judged: it is not sent.
            // 429 from the model = the deployment's tokens-per-minute ceiling, a deliberate global cap.
            send(e?.status === 429
              ? { type: 'error', code: 'model_busy', message: 'The live agent is at capacity right now.' }
              : { type: 'error', code: 'agent_error', message: 'The live agent hit an error.' });
          } finally {
            inFlight--;
            // Every started model call is charged: measured cost, plus a worst case for calls whose usage never came back.
            const charge = spendFor(events, meter);
            // A mock turn's answer is recorded from this stream's own events before the stream closes, so the browser's
            // next step (POST /api/mock/check) finds it.
            if (mock) {
              await MOCK.recordAnswer({ runId: mock.runId, turn: mock.turn, visible, error: failed ? (busy ? 'model_busy' : 'agent_error') : null, costUsd: charge, answerMs: performance.now() - tAgent })
                .catch(e => ctx.error('mock answer record failed', e));
            }
            try { controller.close(); } catch { /* already closed */ }
            try { await (mock ? settleMockCall(charge, RESERVE_USD, day) : canary ? settleCanaryRun(charge, RESERVE_USD, day) : addSpend(charge - RESERVE_USD, day)); } catch (e) { ctx.error('spend counter update failed', e); }
            devSettle?.(charge);
            // The judge's verdict on every live run (counts only): the population the validation report corrects.
            const judged = events.find(e => e.type === 'judge');
            if (judged && !attack && !canary && !mock) await countJudgedLive(verdictOf(judged)).catch(e => ctx.error('judged counter update failed', e));
            if (!failed && gapCounts) await recordGapTopics(gapCounts).catch(() => {});
            logRun(runOutcome(events, failed), events);
            await purgeBriefly(m => console.log(m));
          }
        },
      });
      handedOff = true;
      return {
        status: 200,
        body,
        headers: {
          ...API_HEADERS,
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'X-AI-Generated': 'true',
          'X-Visitor-Remaining': String(rl.visitorRemaining),
          ...debugHeaders(client, rl),
          ...canaryHeaders,
          ...issued,
        },
      };
    } finally {
      if (!handedOff) inFlight--;
    }
  },
});
