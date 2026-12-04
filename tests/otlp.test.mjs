import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const { toOtlpJson, traceIdOf } = await import('../js/otlp.js');
const { buildSpans } = await import('../js/spans.js');

const fixture = JSON.parse(readFileSync(new URL('fixtures/otlp_run.json', import.meta.url), 'utf8'));
const GOLDEN = new URL('fixtures/otlp_golden.json', import.meta.url);
const GOLDEN_LIVE = new URL('fixtures/otlp_golden_live.json', import.meta.url);

// Attribute keys the export may use: GenAI semantic conventions plus askpeter.*; nothing that carries content.
const ALLOWED = new Set([
  'gen_ai.operation.name', 'gen_ai.provider.name', 'gen_ai.agent.name', 'gen_ai.conversation.id', 'gen_ai.request.model',
  'gen_ai.response.model', 'gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens', 'gen_ai.response.finish_reasons',
  'gen_ai.tool.name', 'gen_ai.tool.call.id', 'gen_ai.tool.type', 'gen_ai.evaluation.name', 'gen_ai.evaluation.score.value',
  'gen_ai.evaluation.score.label', 'askpeter.gate.passed', 'askpeter.gate.reason', 'askpeter.gate.removed_count',
  'askpeter.judge.version', 'askpeter.cost_usd', 'askpeter.router.route',
]);
const allSpans = doc => doc.resourceSpans.flatMap(r => r.scopeSpans.flatMap(s => s.spans));

test('OTLP golden: one recorded run exports exactly as committed', () => {
  const doc = toOtlpJson(fixture.events, { runId: fixture.id });
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(GOLDEN, JSON.stringify(doc, null, 1) + '\n');
  assert.ok(existsSync(GOLDEN), 'tests/fixtures/otlp_golden.json is missing');
  assert.deepEqual(doc, JSON.parse(readFileSync(GOLDEN, 'utf8')), 'run UPDATE_GOLDEN=1 node --test tests/otlp.test.mjs after an intended change');
});

test('OTLP: valid shape, deterministic ids, only service.name on the resource, and no content', () => {
  const doc = toOtlpJson(fixture.events, { runId: fixture.id });
  assert.deepEqual(doc.resourceSpans[0].resource.attributes, [{ key: 'service.name', value: { stringValue: 'ask-peter' } }]);
  const spans = allSpans(doc);
  const ids = new Set(spans.map(s => s.spanId));
  assert.equal(ids.size, spans.length, 'span ids are unique');
  for (const s of spans) {
    assert.equal(s.traceId, traceIdOf(fixture.id));
    assert.match(s.traceId, /^[0-9a-f]{32}$/);
    assert.match(s.spanId, /^[0-9a-f]{16}$/);
    if (s.parentSpanId) assert.ok(ids.has(s.parentSpanId), `${s.name}: parent exists`);
    assert.ok(BigInt(s.endTimeUnixNano) >= BigInt(s.startTimeUnixNano), `${s.name}: ends after it starts`);
    for (const a of [...s.attributes, ...(s.events || []).flatMap(e => e.attributes)]) assert.ok(ALLOWED.has(a.key), `unexpected attribute ${a.key}`);
  }
  assert.equal(spans.filter(s => !s.parentSpanId).length, 1, 'one root');
  const ops = spans.map(s => s.attributes.find(a => a.key === 'gen_ai.operation.name')?.value.stringValue).filter(Boolean);
  assert.deepEqual([...new Set(ops)].sort(), ['chat', 'execute_tool', 'invoke_agent']);
  const answer = spans.find(s => s.attributes.some(a => a.key === 'gen_ai.response.finish_reasons'));
  assert.deepEqual(answer.events.map(e => e.name), ['gen_ai.evaluation.result', 'gen_ai.evaluation.result', 'gen_ai.evaluation.result']);
  const text = JSON.stringify(doc);
  const answerText = fixture.events.find(e => e.type === 'answer').text;
  const result = fixture.events.find(e => e.type === 'tool_result').result;
  for (const needle of [answerText.slice(0, 40), fixture.question, JSON.stringify(result).slice(2, 40), 'rationale', 'released_text', '"content"', 'explanation']) {
    assert.ok(!text.includes(needle), `export carries content: ${needle}`);
  }
  assert.deepEqual(toOtlpJson(fixture.events, { runId: fixture.id }), doc, 'deterministic');
  assert.notEqual(traceIdOf('a'), traceIdOf('b'));
});

// A live run as the visitor's stream carries it: server timings first, a judge with phases, a withheld gate. Its gate
// phase has the name runs recorded before the rename carry (citation_check); spans.js reads it as the gate span.
const live = [
  { seq: 0, type: 'server', t_ms: 0, latency_ms: 0, agent_start_ms: 40, phases: [{ name: 'rate_limit', t_ms: 2, latency_ms: 21 }, { name: 'spend_reservation', t_ms: 23, latency_ms: 15 }] },
  { seq: 1, type: 'meta', t_ms: 0, latency_ms: 0, mode: 'live', model: 'gpt-4.1-mini', judge_model: 'gpt-5-mini', judge_version: 'v4', started_at: '2026-12-02T19:24:00.000Z', prices: { 'gpt-4.1-mini': { in: 0.4, out: 1.6 }, 'gpt-5-mini': { in: 0.25, out: 2 } } },
  { seq: 2, type: 'plan', t_ms: 1, latency_ms: 900, step: 1, model: 'gpt-4.1-mini', tokens: { in: 1200, out: 30 }, summary: 'Read the profile.' },
  { seq: 3, type: 'tool_call', t_ms: 901, latency_ms: 0, step: 1, call_id: 'call_9', tool: 'get_profile', args: {} },
  { seq: 4, type: 'tool_result', t_ms: 901, latency_ms: 2, step: 1, call_id: 'call_9', tool: 'get_profile', ok: false, result: { error: 'tool failed' }, bytes: 20 },
  { seq: 5, type: 'answer', t_ms: 903, latency_ms: 1500, step: 2, model: 'gpt-4.1-mini', tokens: { in: 1500, out: 80 }, text: '[withheld draft not shown]', withheld: true, finish_reason: 'stop', citations: [] },
  { seq: 6, type: 'judge', t_ms: 2404, latency_ms: 3000, model: 'gpt-5-mini', judge_version: 'v4', tokens: { in: 2000, out: 300 },
    gate: { passed: false, reason: 'the groundedness check failed', removed_count: 2 }, scores: [{ metric: 'groundedness', kind: 'llm', score: 0.4, pass: false, rationale: 'Not shown: it quotes text the gate kept from you.' }],
    phases: [{ name: 'chat', t_ms: 2404, latency_ms: 3000 }, { name: 'claim_check', t_ms: 5404, latency_ms: 1.2 }, { name: 'alignment', t_ms: 5405.2, latency_ms: 0.8 }, { name: 'citation_check', t_ms: 5406, latency_ms: 0.5 }] },
];

test('spans: server phases before the agent, judge children, the critical path and its caption', () => {
  const m = buildSpans(live);
  assert.deepEqual(m.spans.map(s => `${'-'.repeat(s.depth)}${s.label}`), [
    'invoke_agent · ask-peter', '-rate limit', '-spend reservation', '-plan · step 1', '-get_profile', '-answer · step 2', '-judge',
    '--judge model · gpt-5-mini', '--claim check', '--alignment', '--code checks + gate',
  ]);
  assert.equal(m.spans.find(s => s.label === '-rate limit'.slice(1)).start, 2, 'server phases stay on the request clock');
  assert.equal(m.spans.find(s => s.label === 'plan · step 1').start, 41, 'agent events shift by agent_start_ms');
  assert.ok(m.spans.every(s => s.critical), 'a sequential run is all critical path');
  assert.equal(Math.round(m.total), 5447);
  assert.equal(m.caption.text, 'judge = 55% of 5.4 s');
  assert.equal(m.spans.find(s => s.kind === 'tool').tone, 'blue');
  assert.equal(m.spans.find(s => s.label === 'answer · step 2').tone, 'purple');
  assert.equal(m.spans.find(s => s.key === 'judge').tone, 'orange');
});

test('OTLP golden: a live run with judge phases exports exactly as committed; the gate span is named for what it times', () => {
  const doc = toOtlpJson(live, { runId: 'live_abc' });
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(GOLDEN_LIVE, JSON.stringify(doc, null, 1) + '\n');
  assert.deepEqual(doc, JSON.parse(readFileSync(GOLDEN_LIVE, 'utf8')), 'run UPDATE_GOLDEN=1 node --test tests/otlp.test.mjs after an intended change');
  const renamed = live.map(e => (e.type === 'judge' ? { ...e, phases: e.phases.map(p => (p.name === 'citation_check' ? { ...p, name: 'gate' } : p)) } : e));
  assert.deepEqual(toOtlpJson(renamed, { runId: 'live_abc' }), doc, 'a recorded citation_check phase and a gate phase are the same span');
  const gate = allSpans(doc).find(s => s.name === 'gate');
  assert.deepEqual(gate.attributes.map(a => a.key), ['askpeter.gate.passed', 'askpeter.gate.reason', 'askpeter.gate.removed_count']);
  assert.ok(!allSpans(doc).some(s => s.name === 'citation_check'));
});

test('OTLP from a live run: gate attributes, server spans, a failed tool as an error status', () => {
  const doc = toOtlpJson(live, { runId: 'live_abc' });
  const spans = allSpans(doc);
  const attr = (s, k) => s.attributes.find(a => a.key === k)?.value;
  const root = spans.find(s => !s.parentSpanId);
  assert.deepEqual(attr(root, 'askpeter.gate.passed'), { boolValue: false });
  assert.deepEqual(attr(root, 'askpeter.gate.removed_count'), { intValue: '2' });
  assert.deepEqual(attr(root, 'askpeter.judge.version'), { stringValue: 'v4' });
  assert.deepEqual(attr(root, 'gen_ai.conversation.id'), { stringValue: 'live_abc' });
  assert.ok(attr(root, 'askpeter.cost_usd').doubleValue > 0);
  assert.equal(root.startTimeUnixNano, String((Date.parse('2026-12-02T19:24:00.000Z') - 40) * 1e6), 'the request started agent_start_ms before the agent clock');
  assert.deepEqual(spans.find(s => s.name === 'execute_tool get_profile').status, { code: 2, message: 'the tool returned an error' });
  assert.ok(spans.some(s => s.name === 'rate_limit') && spans.some(s => s.name === 'spend_reservation'));
  const judgeChat = spans.find(s => s.name === 'chat gpt-5-mini');
  assert.deepEqual(attr(judgeChat, 'gen_ai.usage.output_tokens'), { intValue: '300' });
  assert.ok(!JSON.stringify(doc).includes('withheld draft') && !JSON.stringify(doc).includes('Not shown'), 'no text from the stream');
});
