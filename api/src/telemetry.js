// One structured log line per /api/ask run (and per /api/fit check, fitLogLine), for dashboards and alerts. It is built from an allowlist of numbers
// and fixed words only: never the question, the answer, judge notes, IPs or visitor hashes.
import { runCost } from './agent.js';

export const OUTCOMES = ['released', 'withheld', 'declined', 'error', 'limited'];
const ID = /^[A-Za-z0-9-]{1,64}$/;
const VERSION = /^[A-Za-z0-9._-]{1,32}$/;
const ms = x => (Number.isFinite(x) && x >= 0 ? Math.round(x) : null);
const sum = (evs, f) => evs.reduce((a, e) => a + (Number(f(e)) || 0), 0);
const isCall = e => (e.type === 'plan' || e.type === 'answer') && e.tokens;

/** How a run ended, from its events: released | withheld | declined | error. */
export function runOutcome(events, failed = false) {
  const judge = events.find(e => e?.type === 'judge');
  if (failed || !judge) return 'error';
  if (judge.gate?.passed !== true) return 'withheld';
  const answer = events.find(e => e?.type === 'answer');
  return judge.gate.declined || answer?.ai_generated === false ? 'declined' : 'released';
}

/**
 * The run's log line (a JSON string, stable shape). `phases` holds server-side timings in ms (rate_limit,
 * spend_reservation, total); model and tool time come from the run's own events. Daily canary runs
 * (api/src/canary.js) add "canary": true, so dashboards can leave them out.
 */
export function runLogLine({ runId, outcome, events = [], phases = {}, judgeVersion = null, canary = false }) {
  const evs = events.filter(e => e && typeof e === 'object');
  const judge = evs.find(e => e.type === 'judge');
  const tok = evs.filter(e => e.tokens);
  const jv = String(judge?.judge_version ?? judgeVersion);
  const line = {
    evt: 'run',
    v: 1,
    run_id: ID.test(String(runId)) ? String(runId) : null,
    outcome: OUTCOMES.includes(outcome) ? outcome : 'error',
    judge_version: VERSION.test(jv) ? jv : null,
    phases_ms: {
      rate_limit: ms(phases.rate_limit),
      spend_reservation: ms(phases.spend_reservation),
      tools: ms(sum(evs.filter(e => e.type === 'tool_result'), e => e.latency_ms)),
      chat: ms(sum(evs.filter(isCall), e => e.latency_ms)),
      judge: judge ? ms(judge.latency_ms) : null,
      total: ms(phases.total),
    },
    model_calls: evs.filter(isCall).length + (judge?.tokens ? 1 : 0) + evs.filter(e => e.type === 'shadow_judge' && e.tokens).length,
    tokens: { in: sum(tok, e => e.tokens.in), out: sum(tok, e => e.tokens.out) },
    cost_usd: +runCost(evs).toFixed(6),
    ...(canary === true ? { canary: true } : {}),
  };
  return JSON.stringify(line);
}

const RUN_REF = /^[A-Za-z0-9_-]{1,64}$/;

export const FIT_OUTCOMES = ['released', 'judge_failed', 'not_a_jd', 'blocked', 'error', 'limited', 'disabled'];
const count = x => (Number.isInteger(x) && x >= 0 ? x : 0);
/**
 * One log line per fit check (POST /api/fit, api/src/fit.js), from the same kind of allowlist: the outcome, the rows
 * per status, whether the result came from the cache, the cost and the timings. Never the job description, the
 * requirements, the evidence, IPs or visitor hashes. `calls` are the run's model calls ({ model, tokens, latency_ms }).
 */
export function fitLogLine({ runId, outcome, result = null, calls = [], phases = {}, cached = false, judgeVersion = null, steps = {} }) {
  const c = result?.counts || {};
  const jv = String(result?.judge?.version ?? judgeVersion);
  const cs = (Array.isArray(calls) ? calls : []).filter(x => x && typeof x === 'object' && x.tokens);
  const callMs = name => ms(sum(cs.filter(x => x.name === name), x => x.latency_ms));
  return JSON.stringify({
    evt: 'fit',
    v: 1,
    run_id: ID.test(String(runId)) ? String(runId) : null,
    outcome: FIT_OUTCOMES.includes(outcome) ? outcome : 'error',
    cached: cached === true,
    judge_version: VERSION.test(jv) ? jv : null,
    rows: { evidenced: count(c.evidenced), partly: count(c.partly), not_evidenced: count(c.not_evidenced), downgraded: count(c.downgraded) },
    phases_ms: {
      rate_limit: ms(phases.rate_limit), spend_reservation: ms(phases.spend_reservation),
      extract: callMs('extract'), match: ms(steps.match), draft: callMs('draft'), judge: cs.some(x => x.name === 'judge') ? callMs('judge') : null,
      total: ms(phases.total),
    },
    model_calls: cs.length,
    tokens: { in: sum(cs, x => x.tokens.in), out: sum(cs, x => x.tokens.out) },
    cost_usd: +runCost(cs).toFixed(6),
  });
}
/**
 * The log line for one click on "Talk to Peter about this" (POST /api/contact/click): the run it was under and the
 * knowledge-base entry whose topic it prefilled, each kept only if well-formed (`isTopic` checks the entry id), else
 * null. Nothing else: no IP, headers or text.
 */
export function contactLinkLine(body, isTopic = () => false) {
  const b = body && typeof body === 'object' ? body : {};
  return JSON.stringify({
    evt: 'contact_link',
    v: 1,
    source: 'followup',
    run_id: typeof b.run === 'string' && RUN_REF.test(b.run) ? b.run : null,
    topic: typeof b.topic === 'string' && isTopic(b.topic) ? b.topic : null,
  });
}

export const MOCK_OPS = ['start', 'next', 'check', 'ask'];
export const MOCK_OUTCOMES = ['ok', 'done', 'stopped', 'limited', 'disabled', 'pending', 'busy', 'not_found', 'bad_request', 'error'];
/**
 * One log line per live mock interview request (api/src/mock/live.js, and /api/ask's mock turns): the step, how it
 * ended, the turn number, regenerations, the step's model cost and timings, and the stop reason (a fixed word). Never
 * the run id, questions, answers, reasons, IPs or visitor hashes.
 */
export function mockLogLine({ op, outcome, turn = null, regenerations = null, costUsd = 0, phases = {}, stopReason = null }) {
  return JSON.stringify({
    evt: 'mock',
    v: 1,
    op: MOCK_OPS.includes(op) ? op : null,
    outcome: MOCK_OUTCOMES.includes(outcome) ? outcome : 'error',
    turn: Number.isInteger(turn) && turn >= 1 && turn <= 9 ? turn : null,
    regenerations: Number.isInteger(regenerations) && regenerations >= 0 && regenerations <= 9 ? regenerations : null,
    phases_ms: { model: ms(phases.model), total: ms(phases.total) },
    cost_usd: Number.isFinite(costUsd) && costUsd >= 0 ? +costUsd.toFixed(6) : 0,
    stop_reason: typeof stopReason === 'string' && /^[a-z_]{1,32}$/.test(stopReason) ? stopReason : null,
  });
}
