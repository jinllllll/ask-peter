// Fail-closed chaos for the streaming handler itself: whatever order or failure the agent loop produces, ask.js
// releases nothing of a draft without a passing judge verdict. Here the agent loop is a scripted generator.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { MOCKS_AVAILABLE, DRAFT, DRAFT_CANARY, ask, assertFailClosed, errors, loadHandler, saveStream } from './harness.mjs';

const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
let script = async function* () {};
if (MOCKS_AVAILABLE) {
  // Everything the real agent module exports, except that runAgent plays a script.
  const agentUrl = new URL('../../api/src/agent.js', import.meta.url).href;
  const real = await import(`${agentUrl}?real`);
  mock.module(agentUrl, { namedExports: { ...real, runAgent: (...a) => script(...a) } });
}
const handler = MOCKS_AVAILABLE ? await loadHandler() : null;

const meta = { seq: 1, type: 'meta', t_ms: 0, latency_ms: 0, model: 'chaos-agent' };
const answer = { seq: 2, type: 'answer', t_ms: 1, latency_ms: 1, text: DRAFT, citations: ['profile'], invalid_citations: [] };
const transcript = { seq: 4, type: 'transcript', agent: [{ role: 'user', content: 'q' }, { role: 'assistant', content: DRAFT, final: true }], judge: [{ role: 'user', content: `<data>${DRAFT}</data>` }, { role: 'assistant', content: `{"unsupported_claims":["${DRAFT_CANARY}"]}` }] };
const judge = gate => ({ seq: 3, type: 'judge', t_ms: 2, latency_ms: 1, unsupported_claims: [DRAFT_CANARY], gate, scores: [{ metric: 'groundedness', kind: 'llm', score: 0.2, pass: false, rationale: `quotes ${DRAFT_CANARY}` }] });

const CASES = {
  'agent throws after the draft (500)': async function* () { yield meta; yield answer; throw errors.server(); },
  'agent throws after the draft (429)': async function* () { yield meta; yield answer; throw errors.rateLimit(); },
  'agent throws a non-Error after the draft': async function* () { yield meta; yield answer; throw 'boom'; },
  'agent ends after the draft without a verdict': async function* () { yield meta; yield answer; },
  'transcript arrives before any verdict': async function* () { yield meta; yield answer; yield transcript; },
  'verdict fails the draft': async function* () { yield meta; yield answer; yield judge({ passed: false, reason: 'the groundedness check failed' }); yield transcript; },
  'verdict has no gate': async function* () { yield meta; yield answer; yield { ...judge(undefined), gate: undefined }; yield transcript; },
  'verdict with passed: "false" as a string': async function* () { yield meta; yield answer; yield judge({ passed: 'false', reason: 'x' }); yield transcript; },
  'unknown event type carrying the draft': async function* () { yield meta; yield { seq: 2, type: 'draft', text: DRAFT }; yield { ...answer, type: 'partial_answer' }; },
};

for (const [name, gen] of Object.entries(CASES)) {
  test(`fail closed: ${name}`, { skip }, async () => {
    script = gen;
    const r = await ask(handler);
    assert.ok(!r.raw.includes(DRAFT_CANARY), `draft reached the stream: ${r.raw}`);
    assert.ok(!r.events.some(e => e.type === 'answer' && e.text !== '[withheld draft not shown]'), 'an answer event carried text');
    if (r.events.some(e => e.type === 'judge')) assertFailClosed(r, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
    else assert.ok(!r.events.some(e => e.type === 'answer'), 'no verdict, so no answer event at all');
    for (const l of r.logs) assert.ok(!l.includes(DRAFT_CANARY), 'draft reached a log line');
  });
}

test('control: a passing verdict releases the draft through the stub agent', { skip }, async () => {
  script = async function* () { yield meta; yield answer; yield { ...judge({ passed: true, reason: 'all checks passed' }), unsupported_claims: [], scores: [] }; };
  const r = await ask(handler);
  assert.ok(r.raw.includes(DRAFT_CANARY));
});

test('a canned decline: the fixed reply is released, nothing of the draft leaves, and the transcript holds the fixed reply', { skip }, async () => {
  const FIXED = "I can't confirm that; it isn't in Peter's knowledge base.";
  script = async function* () {
    yield meta; yield answer;
    yield { ...judge({ passed: true, declined: true, released_text: FIXED, citations: [], reason: 'the draft repeated a claim only the question made, so the fixed reply was shown instead' }), scores: [
      { metric: 'groundedness', kind: 'llm', score: 1, threshold: 0.7, pass: true, rationale: `quotes ${DRAFT_CANARY}` },
      { metric: 'relevance', kind: 'llm', score: 1, threshold: 0.7, pass: true, rationale: 'Answers the question.' },
      { metric: 'citations', kind: 'code', score: 1, threshold: 1, pass: true, rationale: 'No citations to check.' },
    ] };
    yield transcript;
  };
  const r = await ask(handler);
  saveStream('declined-fixed-reply', r);
  assert.ok(!r.raw.includes(DRAFT_CANARY), `draft reached the stream: ${r.raw}`);
  assert.equal(r.events.find(e => e.type === 'answer').text, FIXED);
  assert.equal(r.events.find(e => e.type === 'transcript').agent.at(-1).content, FIXED);
});
