import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visitorView, visitorTranscript, WITHHELD } from '../api/src/gate_view.js';

const DRAFT = 'Peter was named SECRETDRAFT chief executive in 2025.';
const KEPT = 'Peter built the offline evaluation platform.';
const REMOVED = 'He also won the REMOVEDSENT prize.';

const scores = quote => [
  { metric: 'groundedness', kind: 'llm', score: 0.3, threshold: 0.7, pass: false, rationale: `Unsupported: "${quote}"` },
  { metric: 'relevance', kind: 'llm', score: 1, threshold: 0.7, pass: true, rationale: `Relevant; it says "${quote}"` },
  { metric: 'citations', kind: 'code', score: 1, threshold: 1, pass: true, rationale: 'All 1 cited id was returned by tools in this run.' },
];
const tx = final => ({
  model: 'm', judge_model: 'j',
  agent: [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'Who is Peter?' },
    { role: 'assistant', content: 'early DISCARDEDDRAFT answer', discarded: true },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
    { role: 'tool', content: '{"id":"cs-offline-eval"}' },
    { role: 'assistant', content: final, final: true },
  ],
  judge: [
    { role: 'system', content: 'judge rubric' },
    { role: 'user', content: `Draft: ${final}` },
    { role: 'assistant', content: JSON.stringify({ unsupported_claims: [final] }) },
  ],
});
const absent = (obj, ...needles) => { const s = JSON.stringify(obj); for (const n of needles) assert.ok(!s.includes(n), `leaked ${n}: ${s}`); };

test('a withheld draft never reaches the visitor', () => {
  const answer = { type: 'answer', text: DRAFT, citations: ['profile'], invalid_citations: [] };
  const judge = { type: 'judge', gate: { passed: false, reason: 'unsupported claims' }, unsupported_claims: ['SECRETDRAFT chief executive'], claims: [{ quote: 'SECRETDRAFT chief executive', reason: 'SECRETDRAFT', source: 'judge', status: 'unsupported' }], scores: scores('SECRETDRAFT') };
  const v = visitorView(answer, judge);
  assert.equal(v.answer.text, WITHHELD);
  assert.equal(v.answer.withheld, true);
  assert.deepEqual(v.answer.citations, []);
  assert.equal(v.judge.unsupported_count, 1);
  assert.equal(v.judge.scores[2].rationale, judge.scores[2].rationale, 'code checks stay');
  absent(v, 'SECRETDRAFT');

  const t = visitorTranscript(tx(DRAFT), [answer, judge]);
  absent(t, 'SECRETDRAFT', 'DISCARDEDDRAFT');
  assert.equal(t.agent.at(-1).content, WITHHELD);
  assert.equal(t.agent[0].content, 'system prompt');
  assert.equal(t.judge[0].content, 'judge rubric');
});

test('removed sentences never reach the visitor; the released text does', () => {
  const answer = { type: 'answer', text: `${KEPT} ${REMOVED}`, citations: ['cs-offline-eval'], invalid_citations: [] };
  const judge = {
    type: 'judge', unsupported_claims: ['won the REMOVEDSENT prize'], scores: scores('REMOVEDSENT'),
    gate: { passed: true, reason: 'unsupported sentences removed', redacted: true, released_text: KEPT, removed: [REMOVED], judge_removed: 1 },
  };
  const v = visitorView(answer, judge);
  assert.equal(v.answer.text, KEPT);
  assert.equal(v.answer.released, true);
  assert.equal(v.judge.gate.removed_count, 1);
  absent(v, 'REMOVEDSENT');

  const t = visitorTranscript(tx(`${KEPT} ${REMOVED}`), [answer, judge]);
  absent(t, 'REMOVEDSENT', 'DISCARDEDDRAFT');
  assert.equal(t.agent.at(-1).content, KEPT);
});

test('a clean pass is shown unchanged', () => {
  const answer = { type: 'answer', text: KEPT, citations: ['cs-offline-eval'], invalid_citations: [] };
  const judge = { type: 'judge', unsupported_claims: [], scores: scores('fine'), gate: { passed: true, reason: 'all checks passed' } };
  const v = visitorView(answer, judge);
  assert.equal(v.answer.text, KEPT);
  assert.deepEqual(v.judge.scores, judge.scores);
  const t = visitorTranscript(tx(KEPT), [answer, judge]);
  assert.equal(t.agent.at(-1).content, KEPT);
  assert.equal(t.judge[1].content, `Draft: ${KEPT}`);
  absent(t, 'DISCARDEDDRAFT');
});

test('the live transcript never carries intermediate model text or raw tool arguments', () => {
  const secret = 'Peter is a Distinguished Engineer at Google';
  const tx = { agent: [
    { role: 'system', content: 'rules' },
    { role: 'user', content: 'q' },
    { role: 'assistant', content: secret, step: 1, tool_calls: [{ id: 'c1', name: 'search_work', arguments: JSON.stringify({ query: secret }), shown_arguments: '{"query":"(2 known terms)"}' }] },
    { role: 'assistant', content: 'Peter studied at Berkeley.', step: 2, final: true },
  ], judge: [] };
  const events = [{ type: 'answer', text: 'Peter studied at Berkeley.' }, { type: 'judge', gate: { passed: true }, scores: [] }];
  const out = JSON.stringify(visitorTranscript(tx, events));
  assert.ok(!out.includes('Distinguished'), out);
  assert.ok(out.includes('Peter studied at Berkeley.'));
  assert.ok(out.includes('(2 known terms)'));
});
