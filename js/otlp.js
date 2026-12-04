// "Download OTLP": a run's trace as OpenTelemetry OTLP/JSON (resourceSpans → scopeSpans → spans), built in the
// browser only from the events the gate let the visitor see. Attributes follow the OpenTelemetry GenAI semantic
// conventions; no message content is included, and the only resource attribute is service.name.
// Pure: no DOM, so tests/otlp.test.mjs can hold it to a golden file.
import { buildSpans } from './spans.js';

export const SERVICE = 'ask-peter';
const PROVIDER = 'azure.ai.openai';
const SPAN_KIND = { internal: 1, client: 3 };
const STATUS_ERROR = 2;

// Deterministic ids: FNV-1a 64 over the run id (and the span's key), as hex.
const enc = new TextEncoder();
function fnv64(s) {
  let h = 0xcbf29ce484222325n;
  for (const b of enc.encode(s)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return (h || 1n).toString(16).padStart(16, '0');
}
export const traceIdOf = runId => fnv64(`trace|${runId}`) + fnv64(`trace2|${runId}`);
export const spanIdOf = (runId, key) => fnv64(`span|${runId}|${key}`);

const val = v => (typeof v === 'boolean' ? { boolValue: v }
  : typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v })
    : Array.isArray(v) ? { arrayValue: { values: v.map(val) } }
      : { stringValue: String(v) });
const attrs = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([key, v]) => ({ key, value: val(v) }));

// Same formula as the trace's cost column and the server's spend cap (api/src/agent.js runCost).
function costOf(ev, prices) {
  const p = ev?.tokens && prices?.[ev.model];
  if (!p) return null;
  const cached = Math.min(ev.tokens.cached || 0, ev.tokens.in || 0);
  return ((ev.tokens.in - cached) * p.in + cached * (p.cached ?? p.in) + ev.tokens.out * p.out) / 1e6;
}
const round6 = x => +x.toFixed(6);

/**
 * OTLP/JSON traces for one run. `events` is the visitor-side event list (meta, server?, plan, tool_call,
 * tool_result, answer, judge, transcript?); `runId` seeds the trace and span ids and is gen_ai.conversation.id.
 */
export function toOtlpJson(events, { runId = 'run' } = {}) {
  const evs = (events || []).filter(e => e && typeof e === 'object');
  const meta = evs.find(e => e.type === 'meta') || {};
  const judge = evs.find(e => e.type === 'judge');
  const prices = meta.prices || {};
  const m = buildSpans(evs);
  // Wall clock: meta.started_at is the agent's clock zero; span times are on the request clock (shifted by m.shift).
  const base = Number.isFinite(Date.parse(meta.started_at)) ? Date.parse(meta.started_at) : 0;
  const ns = t => (BigInt(Math.round((base + t - m.shift) * 1000)) * 1000n).toString();
  const traceId = traceIdOf(runId);
  const gate = judge?.gate;
  const removed = gate ? (gate.removed_count ?? gate.removed?.length ?? 0) : undefined;
  const judgeVersion = judge?.judge_version ?? meta.judge_version;
  const gateAttrs = gate ? { 'askpeter.gate.passed': gate.passed === true, 'askpeter.gate.reason': gate.reason, 'askpeter.gate.removed_count': removed } : {};
  const common = { 'gen_ai.conversation.id': runId };
  const totalCost = evs.reduce((a, e) => a + (costOf(e, prices) ?? 0), 0);
  const priced = evs.some(e => costOf(e, prices) !== null);
  const usage = list => ({ 'gen_ai.usage.input_tokens': list.reduce((a, e) => a + (e.tokens?.in || 0), 0), 'gen_ai.usage.output_tokens': list.reduce((a, e) => a + (e.tokens?.out || 0), 0) });
  const finalChat = m.spans.find(s => s.final);

  const spans = m.spans.map(s => {
    const ev = s.ev || {};
    let a = {}, kind = SPAN_KIND.internal, status, events;
    if (s.kind === 'agent') {
      a = { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.provider.name': PROVIDER, 'gen_ai.agent.name': SERVICE, ...common,
        'gen_ai.request.model': meta.model, ...usage(evs.filter(e => e.tokens)), ...gateAttrs, 'askpeter.judge.version': judgeVersion,
        'askpeter.cost_usd': priced ? round6(totalCost) : undefined };
    } else if (s.kind === 'tool') {
      a = { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': ev.tool, 'gen_ai.tool.call.id': ev.call_id, 'gen_ai.tool.type': 'function', ...common };
      if (ev.ok === false) status = { code: STATUS_ERROR, message: 'the tool returned an error' };
    } else if (s.op === 'chat') {
      kind = SPAN_KIND.client;
      const isJudge = s.kind === 'judge';
      const src = isJudge ? judge : ev;
      const finish = isJudge ? null : ev.type === 'answer' ? ev.finish_reason : 'tool_calls';
      const c = costOf(src, prices);
      a = { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': PROVIDER, 'gen_ai.request.model': src?.model, 'gen_ai.response.model': src?.model, ...common,
        ...(src?.tokens ? { 'gen_ai.usage.input_tokens': src.tokens.in ?? 0, 'gen_ai.usage.output_tokens': src.tokens.out ?? 0 } : {}),
        'gen_ai.response.finish_reasons': finish ? [finish] : undefined, 'askpeter.cost_usd': c === null ? undefined : round6(c),
        ...(isJudge ? { 'askpeter.judge.version': judgeVersion } : {}) };
    } else if (s.kind === 'judge') {
      a = { ...gateAttrs, 'askpeter.judge.version': judgeVersion };
    } else if (s.phase === 'gate') {
      a = gateAttrs;   // the span that times the gate carries its decision
    } else if (s.kind === 'router') {
      a = { 'askpeter.router.route': ev.routed };
    }
    // Evaluation results go on the operation they evaluate: the final answer's chat span (explanations omitted).
    if (judge && s === (finalChat || m.root)) {
      const t = ns(m.spans.find(x => x.key === 'judge')?.end ?? s.end);
      events = (judge.scores || []).map(sc => ({ timeUnixNano: t, name: 'gen_ai.evaluation.result', attributes: attrs({
        'gen_ai.evaluation.name': sc.metric, 'gen_ai.evaluation.score.value': typeof sc.score === 'number' ? sc.score : undefined, 'gen_ai.evaluation.score.label': sc.pass ? 'pass' : 'fail',
      }) }));
    }
    return {
      traceId, spanId: spanIdOf(runId, s.key), ...(s.parent ? { parentSpanId: spanIdOf(runId, s.parent.key) } : {}),
      name: s.name, kind, startTimeUnixNano: ns(s.start), endTimeUnixNano: ns(s.end),
      attributes: attrs(a), ...(events?.length ? { events } : {}), ...(status ? { status } : {}),
    };
  });
  return { resourceSpans: [{ resource: { attributes: attrs({ 'service.name': SERVICE }) }, scopeSpans: [{ scope: { name: 'ask-peter.trace', version: '1' }, spans }] }] };
}
