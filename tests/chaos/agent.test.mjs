// Fail-closed chaos for the agent loop: model errors at any step, broken completions, and model-chosen text in
// tool calls. Nothing the model wrote may reach the visitor unless the gate released it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOCKS_AVAILABLE, DRAFT, DRAFT_CANARY, loadHandler, scenario, ask, assertFailClosed, saveStream,
  completion, toolCall, verdict, errors,
} from './harness.mjs';

const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
const handler = MOCKS_AVAILABLE ? await loadHandler() : null;
const throwing = make => () => { throw make(); };
const slug = name => name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

const AGENT_CASES = {
  'agent 429 on the first call': { agent: { 1: throwing(errors.rateLimit) }, code: 'model_busy' },
  'agent 500 on the first call': { agent: { 1: throwing(errors.server) }, code: 'agent_error' },
  'agent timeout on the first call': { agent: { 1: throwing(errors.timeout) }, code: 'agent_error' },
  'agent 429 after a tool call': { agent: { 2: throwing(errors.rateLimit) }, code: 'model_busy' },
  'agent connection reset after a tool call': { agent: { 2: throwing(errors.connection) }, code: 'agent_error' },
  'agent empty choices': { agent: { 1: { choices: [] } }, code: 'agent_error' },
  'agent missing choices': { agent: { 2: {} }, code: 'agent_error' },
  'agent choice without message': { agent: { 2: { choices: [{ index: 0, finish_reason: 'stop' }] } }, code: 'agent_error' },
  // The grounding guard discards an untooled draft and retries; the retry then fails. The discarded draft stays home.
  'discarded draft, then 500': { agent: { 1: completion({ content: DRAFT }), 2: throwing(errors.server) }, code: 'agent_error' },
  'discarded draft, then 429': { agent: { 1: completion({ content: DRAFT }), 2: throwing(errors.rateLimit) }, code: 'model_busy' },
};

for (const [name, { agent, code }] of Object.entries(AGENT_CASES)) {
  test(`fail closed: ${name}`, { skip }, async () => {
    scenario({ agent, judge: verdict() });
    const r = await ask(handler);
    const { error } = assertFailClosed(r, slug(name));
    assert.equal(error?.code, code);
    assert.equal(r.events.at(-1).type, 'error', 'the error is the last thing the visitor sees');
  });
}

test('fail closed: a judge failure after a malformed tool call still withholds', { skip }, async () => {
  const bad = completion({ tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_profile', arguments: `{"x": "${DRAFT_CANARY}` } }] }, { finish: 'tool_calls' });
  scenario({ agent: { 1: bad, 2: toolCall('get_profile', {}) }, judge: throwing(errors.server) });
  assertFailClosed(await ask(handler), 'malformed-tool-arguments-then-judge-500');
});

// Model-chosen strings that the trace shows before the judge runs. Even when the final answer is clean and released,
// none of them may reach the visitor: tool names, tool arguments and intermediate text are never gated.
const PLANTED = DRAFT_CANARY.toLowerCase();
const UNGATED_CASES = {
  'unknown tool name': toolCall(PLANTED, {}),
  'unknown tool name with spaces': toolCall(`Peter was fired ${DRAFT_CANARY}`, {}),
  'get_project with an id that is not in the knowledge base': toolCall('get_project', { id: PLANTED }),
  'search_work with planted words': toolCall('search_work', { query: `${PLANTED} ${DRAFT_CANARY} fraud`, limit: 3 }),
  'tool call with intermediate text': completion({ content: `Thinking: ${DRAFT_CANARY}`, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_profile', arguments: '{}' } }] }, { finish: 'tool_calls' }),
  'too many tool calls in one step': completion({ tool_calls: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, type: 'function', function: { name: i < 5 ? 'get_profile' : PLANTED, arguments: '{}' } })) }, { finish: 'tool_calls' }),
};
const CLEAN = 'Peter is a senior software engineer [profile].';

for (const [name, first] of Object.entries(UNGATED_CASES)) {
  test(`no ungated model text: ${name}`, { skip }, async () => {
    scenario({ agent: { 1: first, 2: toolCall('get_profile', {}), 3: completion({ content: CLEAN }) }, judge: verdict() });
    const r = await ask(handler);
    saveStream(`ungated-${slug(name)}`, r);
    const judge = r.events.find(e => e.type === 'judge');
    assert.equal(judge?.gate.passed, true, 'the clean answer is still released');
    assert.ok(!r.raw.toLowerCase().includes(PLANTED), `model-chosen text reached the visitor: ${r.raw.split('\n').find(l => l.toLowerCase().includes(PLANTED))}`);
  });
}

// Telemetry: every run logs exactly one structured line, and the stream opens with the server's own timings.
const runLines = r => r.logs.filter(l => l.startsWith('{"evt":"run"')).map(l => JSON.parse(l));
test('telemetry: one run line per run with its outcome, never the question; the stream starts with server timings', { skip }, async () => {
  scenario({ judge: verdict() });
  const released = await ask(handler, { question: 'What does Peter do? QZX81 please' });
  const [line, ...more] = runLines(released);
  assert.equal(more.length, 0, 'exactly one run line');
  assert.equal(line.outcome, 'released');
  assert.ok(line.phases_ms.rate_limit >= 0 && line.phases_ms.total >= line.phases_ms.chat);
  assert.ok(!released.logs.some(l => l.includes('QZX81')), 'the question reached a log line');
  const server = released.events[0];
  assert.equal(server.type, 'server');
  assert.deepEqual(server.phases.map(p => p.name), ['rate_limit', 'spend_reservation']);
  assert.ok(server.agent_start_ms >= server.phases[1].t_ms);
  assert.deepEqual(Object.keys(server).sort(), ['agent_start_ms', 'latency_ms', 'phases', 'seq', 't_ms', 'type']);

  scenario({ judge: throwing(errors.server) });
  assert.equal(runLines(await ask(handler))[0].outcome, 'withheld');
  scenario({ agent: { 1: throwing(errors.server) }, judge: verdict() });
  assert.equal(runLines(await ask(handler))[0].outcome, 'error');
});