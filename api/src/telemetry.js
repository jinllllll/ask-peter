// One structured log line per /api/ask run, for dashboards and alerts. It is built from an allowlist of numbers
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
