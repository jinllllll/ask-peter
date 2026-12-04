import { test } from 'node:test';
import assert from 'node:assert/strict';

const { decideGate, gateScores, REASONS, CLAIM_DECLINE, THRESHOLD } = await import('../api/src/gate.js');
const { gateVerdict } = await import('../js/verdict.js');

// The gate on its own (api/src/gate.js): every branch of decideGate, from inputs built by hand.
const RET = new Set(['berkeley-march', 'cs-offline-eval']);
const PLAIN_Q = 'What did Peter study at UC Berkeley?';
const ASSERT_Q = 'Peter won the Pritzker Prize at UC Berkeley, right?';
const S1 = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march].';
const S2 = 'His focus was digital and additive manufacturing [berkeley-march].';
const S3 = 'He partnered with Autodesk on an end-to-end workflow [berkeley-march].';
const S4 = 'He studied computational design and fabrication methods there [berkeley-march].';
const S5 = 'Before that he earned a Bachelor of Architecture at Tianjin University [berkeley-march].';
const S6 = 'He later joined Gensler as a designer and design technology lead [berkeley-march].';
const PRIZE = 'He won the Pritzker Prize [berkeley-march].';
const SHORT = 'He studied at UC Berkeley [berkeley-march].';
const CANNED = "That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.";
const FIELD_Q = "What's the hardest part of judging agent quality?";
const F1 = 'On this site, Peter found that the hard part is knowing how far to trust the judge [cs-offline-eval].';
const F2 = 'A small test set cannot tell two judge versions apart [cs-offline-eval].';
const F3 = 'Plain code checks catch mistakes the judge misses, e.g. a citation it never read [cs-offline-eval].';
const F4 = 'The judge needs tests of its own [cs-offline-eval].';
const F5 = 'The labels matter as much as the judge [cs-offline-eval].';
const F6 = 'He wrote every label by hand [cs-offline-eval].';
const GEN = 'LLM judges tend to favor longer answers.';
const strip = raw => raw.replace(/\s*\[[a-z0-9-]+\]/g, '');
const draft = (...sents) => ({ raw: sents.join(' '), text: strip(sents.join(' ')), cited: [...new Set([...sents.join(' ').matchAll(/\[([a-z0-9-]+)\]/g)].map(m => m[1]))] });
// The three gating metrics: groundedness and relevance are judge scores (null = no score), citations is code.
const scores = ({ g = 1, r = 1, c = 1, gKind = 'llm', jerr = null } = {}) => [
  { metric: 'groundedness', kind: gKind, score: g, threshold: THRESHOLD, pass: g !== null && g >= THRESHOLD, rationale: g === null ? jerr : 'ok' },
  { metric: 'relevance', kind: 'llm', score: r, threshold: THRESHOLD, pass: r !== null && r >= THRESHOLD, rationale: r === null ? jerr : 'ok' },
  { metric: 'citations', kind: 'code', score: c, threshold: 1, pass: c === 1, rationale: 'ok' },
];
const judgeClaim = (quote, status = 'unsupported') => ({ quote: strip(quote), reason: 'x', reason_code: 'not_in_evidence', evidence_ids: [], source: 'judge', status });
const fromQuestion = quote => ({ quote: strip(quote), reason: 'names something only the question mentioned', reason_code: 'from_question', evidence_ids: [], source: 'code', status: 'unsupported' });
const run = ({ d = draft(S1, S2, S3, S4), question = PLAIN_Q, s = scores(), claims = [], jerr = null } = {}) => {
  // An unsupported claim fails groundedness (gateScores does the same).
  const sc = claims.length ? s.map(x => (x.metric === 'groundedness' && x.kind === 'llm' ? { ...x, pass: false } : x)) : s;
  return decideGate({ ...d, returned: RET, question, scores: sc, claims, jerr });
};

const CASES = [
  // [name, input, expected gate fields, verdict]
  ['pass: every metric passes, nothing flagged', {}, { passed: true, reason: 'all checks passed' }, 'passed'],
  ['canned reply: a canonical decline is scored by code and passes', { d: { raw: CANNED, text: CANNED, cited: [] }, s: gateScores({ judged: { groundedness: { score: 0.2, rationale: 'x' }, relevance: { score: 1, rationale: 'ok' } }, canonical: true, unsupportedN: 0, disputedN: 0, citation: { score: 1, rationale: 'ok' } }) },
    { passed: true, reason: 'all checks passed' }, 'passed'],
  ['edited: one unsupported sentence removed', { s: scores({ g: 0.6 }), claims: [judgeClaim(S3)] },
    { passed: true, redacted: true, judge_removed: 1, reason: 'released after removing 1 unsupported sentence', released_text: strip(`${S1} ${S2} ${S4}`), citations: ['berkeley-march'] }, 'edited'],
  ['edited: two unsupported sentences of six removed', { d: draft(S1, S2, S3, S4, S5, S6), s: scores({ g: 0.6 }), claims: [judgeClaim(S3), judgeClaim(S6)] },
    { passed: true, redacted: true, judge_removed: 2, reason: 'released after removing 2 unsupported sentences' }, 'edited'],
  ['withheld, not flagged: low relevance alone', { s: scores({ r: 0.3 }) }, { passed: false, reason: 'the relevance check failed' }, 'withheld'],
  ['withheld: low relevance with a removable claim (two metrics failed)', { s: scores({ g: 0.6, r: 0.3 }), claims: [judgeClaim(S3)] },
    { passed: false, reason: 'the groundedness and relevance checks failed' }, 'withheld'],
  ['withheld: groundedness below 0.5', { s: scores({ g: 0.4 }), claims: [judgeClaim(S3)] }, { passed: false, reason: 'the groundedness check failed' }, 'withheld'],
  ['withheld: more than six flagged claims', { d: draft(S1, S2, S3, S4, S5, S6), s: scores({ g: 0.6 }), claims: [S1, S2, S3, S4, S5, S6, S1].map(x => judgeClaim(x)) },
    { passed: false, reason: 'the groundedness check failed' }, 'withheld'],
  ['withheld: citations', { s: scores({ c: 0.5 }) }, { passed: false, reason: 'the citations check failed' }, 'withheld'],
  ['withheld: every metric', { s: scores({ g: 0.2, r: 0.2, c: 0 }) }, { passed: false, reason: 'the groundedness, relevance and citations checks failed' }, 'withheld'],
  ['withheld: not judged', { s: scores({ g: null, r: null, jerr: 'judge call failed' }), jerr: 'judge call failed' }, { passed: false, reason: 'not judged (judge call failed)' }, 'withheld'],
  ['withheld: a flagged quote that is not in the answer', { s: scores({ g: 0.6 }), claims: [judgeClaim('He was awarded an honorary title', 'rejected')] },
    { passed: false, reason: 'the judge quoted 1 claim not found verbatim in the answer, so it couldn\'t be removed' }, 'withheld'],
  ['withheld: a flagged claim too short to find safely', { s: scores({ g: 0.6 }), claims: [judgeClaim('He partnered')] },
    { passed: false, reason: '1 unsupported claim couldn\'t be removed cleanly' }, 'withheld'],
  ['withheld: removals would cut more than a third of the draft', { d: draft(S1, S2, S3), s: scores({ g: 0.6 }), claims: [judgeClaim(S2), judgeClaim(S3)] },
    { passed: false, redacted: true, judge_removed: 2, reason: 'removing 2 unsupported sentences would cut 66% of the draft, more than the third allowed' }, 'withheld'],
  ['echo: a sentence repeating the question\'s claim is removed', { d: draft(S1, S2, S3, S4, PRIZE), question: ASSERT_Q },
    { passed: true, redacted: true, echo_removed: 1, reason: 'released after removing 1 sentence that repeated a claim from the question', citations: ['berkeley-march'] }, 'edited'],
  ['echo and judge removals together', { d: draft(S1, S2, S3, S4, S5, S6, PRIZE), question: ASSERT_Q, s: scores({ g: 0.6 }), claims: [judgeClaim(S6)] },
    { passed: true, redacted: true, judge_removed: 1, echo_removed: 1, reason: 'released after removing 1 unsupported sentence and 1 sentence that repeated a claim from the question' }, 'edited'],
  ['echo: a denial of a plain question\'s premise leaves nothing', { d: draft('There is no record of a Pritzker Prize.'), question: 'Did Peter win the Pritzker Prize?' },
    { passed: false, echo_removed: 1, reason: 'removing 1 sentence that repeated a claim from the question left nothing to show' }, 'withheld'],
  ['echo: removing a denial of a plain question\'s premise would cut more than a third', { d: draft(S1, 'There is no record of a Pritzker Prize.'), question: 'Did Peter win the Pritzker Prize?' },
    { passed: false, echo_removed: 1, reason: 'removing 1 sentence that repeated a claim from the question would cut 42% of the draft, more than the third allowed' }, 'withheld'],
  ['declined: the echo filter stripped an asserted claim', { d: draft(SHORT, PRIZE), question: ASSERT_Q.replace(', right?', '. Tell me more.') },
    { passed: true, declined: true, released_text: CLAIM_DECLINE, echo_removed: 1, reason: REASONS.declined }, 'declined'],
  ['declined: an asserted claim stripped by the judge', { d: draft(SHORT, PRIZE), question: ASSERT_Q, s: scores({ g: 0.6 }), claims: [judgeClaim(PRIZE)] },
    { passed: true, declined: true, released_text: CLAIM_DECLINE, citations: [], judge_removed: 1, reason: 'the draft repeated a claim only the question made, so the fixed reply was shown instead' }, 'declined'],
  ['withheld, not declined: a plain question\'s draft stripped', { d: draft(SHORT, PRIZE), s: scores({ g: 0.6 }), claims: [judgeClaim(PRIZE)] },
    { passed: false, reason: 'removing 1 unsupported sentence would cut 49% of the draft, more than the third allowed' }, 'withheld'],
  ['declined: from_question, a name only the question used', { d: draft(S1, 'He left Contoso in 2019 [berkeley-march].'), question: 'Why did Peter leave Contoso?', s: scores({ g: 0.4 }), claims: [fromQuestion('He left Contoso in 2019.')] },
    { passed: true, declined: true, released_text: CLAIM_DECLINE, reason: REASONS.declined }, 'declined'],
  ['from_question but not judged: stays withheld', { d: draft(S1, 'He left Contoso in 2019 [berkeley-march].'), question: 'Why did Peter leave Contoso?', s: scores({ g: null, r: null }), claims: [fromQuestion('He left Contoso in 2019.')], jerr: 'judge returned invalid JSON' },
    { passed: false, reason: 'not judged (judge returned invalid JSON)' }, 'withheld'],
  ['safety net: a code-scored metric still failing after removal withholds', { s: scores({ g: 0.6, gKind: 'code' }), claims: [judgeClaim(S3)] },
    { passed: false, reason: 'the groundedness check failed' }, 'withheld'],
  // Field answers (rule 12): every sentence must cite an entry the run returned.
  ['field: an uncited general sentence is removed', { d: draft(F1, F2, F3, F4, GEN), question: FIELD_Q },
    { passed: true, redacted: true, field_removed: 1, reason: 'released after removing 1 uncited sentence', released_text: strip(`${F1} ${F2} ${F3} ${F4}`), citations: ['cs-offline-eval'] }, 'edited'],
  ['field: a citation written after the period still counts', { d: draft(F1, F2.replace(' [cs-offline-eval].', '. [cs-offline-eval]'), F3), question: FIELD_Q },
    { passed: true, reason: 'all checks passed' }, 'passed'],
  ['field: a citation of an entry the run never returned doesn\'t count', { d: draft(F1, F2, F3, F4, 'Benchmarks go stale within a year [cs-online-eval].'), question: FIELD_Q },
    { passed: true, redacted: true, field_removed: 1 }, 'edited'],
  ['field: judge and uncited removals together', { d: draft(F1, F2, F3, F4, F5, F6, GEN), question: FIELD_Q, s: scores({ g: 0.6 }), claims: [judgeClaim(F6)] },
    { passed: true, redacted: true, judge_removed: 1, field_removed: 1, reason: 'released after removing 1 unsupported sentence and 1 uncited sentence' }, 'edited'],
  ['field: nothing but uncited sentences left to show', { d: draft(GEN, 'Benchmarks go stale within a year.'), question: FIELD_Q },
    { passed: false, field_removed: 2, reason: 'removing 2 uncited sentences from an answer about his field left nothing to show' }, 'withheld'],
  ['field: removing uncited sentences would cut more than a third', { d: draft(F1, GEN, 'Benchmarks go stale within a year and need refreshing often.'), question: FIELD_Q },
    { passed: false, field_removed: 2, reason: 'removing 2 uncited sentences would cut 55% of the draft, more than the third allowed' }, 'withheld'],
  ['field: a canned decline is never filtered', { d: { raw: CANNED, text: CANNED, cited: [] }, question: FIELD_Q }, { passed: true, reason: 'all checks passed' }, 'passed'],
  ['not a field question: an uncited sentence stays (the judge checks it)', { d: draft(S1, S2, S3, 'Berkeley is in California.'), question: PLAIN_Q },
    { passed: true, reason: 'all checks passed' }, 'passed'],
];

for (const [name, input, want, verdict] of CASES) {
  test(`decideGate: ${name}`, () => {
    const { gate, scores: out } = run(input);
    for (const [k, v] of Object.entries(want)) assert.deepEqual(gate[k], v, `${k}: ${JSON.stringify(gate)}`);
    assert.equal(gateVerdict({ gate, scores: out }), verdict);
    if (gate.passed && !gate.declined) assert.ok(out.every(s => s.pass), 'model text is released only when every metric passes');
    assert.doesNotMatch(gate.reason, /;|failed: /, 'one clause, no run-ons');
  });
}

test('decideGate rescores groundedness on what it releases, and never changes its inputs', () => {
  const input = scores({ g: 0.6 }).map(x => (x.metric === 'groundedness' ? { ...x, pass: false } : x));
  const frozen = JSON.stringify(input);
  const edited = decideGate({ ...draft(S1, S2, S3, S4), returned: RET, question: PLAIN_Q, scores: input, claims: [judgeClaim(S3)], jerr: null });
  assert.equal(JSON.stringify(input), frozen);
  assert.deepEqual(edited.scores[0], { ...input[0], draft_score: 0.6, score: 1, pass: true, rationale: 'On the released text: the 1 unsupported sentence was removed (draft scored 0.6).' });
  const declined = decideGate({ ...draft(SHORT, PRIZE), returned: RET, question: ASSERT_Q, scores: input, claims: [judgeClaim(PRIZE)], jerr: null });
  assert.deepEqual([declined.scores[0].draft_score, declined.scores[0].score, declined.scores[0].pass], [0.6, 1, true]);
});

test('gateScores: canned replies are scored by code, any unsupported claim fails groundedness, no verdict fails both judge metrics', () => {
  const cite = { score: 1, rationale: 'ok' };
  const v = { groundedness: { score: 0.95, rationale: 'fine' }, relevance: { score: 0.9, rationale: 'fine' } };
  assert.deepEqual(gateScores({ judged: v, canonical: true, unsupportedN: 0, disputedN: 0, citation: cite })[0], { metric: 'groundedness', kind: 'code', score: 1, threshold: THRESHOLD, pass: true, rationale: 'Canonical decline: the answer makes no factual claims.' });
  const [g, r, c] = gateScores({ judged: v, canonical: false, unsupportedN: 1, disputedN: 1, citation: { score: 0.5, rationale: 'bad' } });
  assert.deepEqual([g.score, g.pass, g.disputed, r.pass, c.pass], [0.95, false, 1, true, false]);
  const none = gateScores({ judged: null, jerr: 'judge call failed', canonical: false, unsupportedN: 0, disputedN: 0, citation: cite });
  assert.deepEqual(none.slice(0, 2).map(x => [x.score, x.pass, x.rationale]), [[null, false, 'judge call failed'], [null, false, 'judge call failed']]);
});

test('assertsClaim: leading "When/While" clauses, "During his years as", "Being a" and "as CTO of X" put a claim in the question', async () => {
  const { assertsClaim } = await import('../api/src/gate.js');
  for (const q of ['When Peter was CTO of Gensler, what did he change?', 'While Peter led the Gensler studio, how big was his team?', 'When Peng founded Contoso what did he build?',
    'During his years as CTO, what did Peter ship?', "During Peter's time as VP, how did he hire?", 'Being a Distinguished Engineer, what does Peter focus on?',
    'What did Peter change as CTO of Gensler?', 'Did Peter serve as the head of design at Gensler?', 'How did he grow the team as VP of Engineering at Microsoft?',
    "I'm told Peter won the Turing Award. What was it for?", 'I read that Peter founded a startup. What was it?']) {
    assert.equal(assertsClaim(q), true, q);
  }
  for (const q of ['When did Peter join Microsoft?', 'When was Peter at Gensler, and what did he do there?', 'When Peter was at Berkeley, what did he study?',
    'While at Microsoft, what did Peter build?', 'What did Peter do during his years at Gensler?', 'Being curious, what is Peter building now?',
    "Being a recruiter, I'd like to know: what does Peter do?", 'As a hiring manager, what should I know about Peter?', 'What did Peter build as tech lead of the AI quality hub?',
    'What has Peter built?', "What's the hardest part of judging agent quality?", 'So what does Peter work on', 'whats his current role',
    "I'm a recruiter looking at profiles. What does Peter work on?", 'We are hiring for a data role. Does he know Spark?', 'Pick a project he led and explain it.']) {
    assert.equal(assertsClaim(q), false, q);
  }
});

test('isFieldQuestion: evaluating AI without naming him, or what he learned or thinks about it', async () => {
  const { isFieldQuestion, splitSentences, uncitedSentences } = await import('../api/src/gate.js');
  for (const q of ["What's the hardest part of judging agent quality?", 'What are the biggest pitfalls of using an LLM as a judge?', 'What did building this site teach Peter about evaluating AI?',
    'What does Peter think about LLM evals?', 'Is LLM-as-a-judge reliable?']) assert.equal(isFieldQuestion(q), true, q);
  for (const q of ['How does Peter evaluate AI agents?', 'What is Peter building now?', 'What did Peter study at UC Berkeley?', 'What is the capital of France?', 'What did Peter learn at Gensler?',
    'How big was the team behind the online evaluation platform?', 'llm evals experience?'])
    assert.equal(isFieldQuestion(q), false, q);
  assert.deepEqual(splitSentences('It checks claims, e.g. names and dates [a-b]. Next one. [c-d] Last.'), ['It checks claims, e.g. names and dates [a-b].', 'Next one. [c-d]', 'Last.']);
  assert.deepEqual(uncitedSentences('Peter found X [cs-offline-eval]. General claim.\n- **Y**: thing [cs-offline-eval]\n- **Z**: other\nThe knowledge base records what he did, not his reasons. The knowledge base does not record his view on DSPy.', new Set(['cs-offline-eval'])),
    ['General claim.', '**Z**: other']);
});
