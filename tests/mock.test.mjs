// Mock interview (PR Q): the recorder's deterministic checks, its model-input allowlists, the checker's code checks,
// outcome classes, the release projection, the freeze, attempt provenance and spend accounting, plus the recorder end
// to end on a scripted model (no network). The checker test set's own consistency is checked here too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const H = await import('./mock_helpers.mjs');
const M = await import('../tools/mock_lib.mjs');
const R = await import('../tools/record_mock.mjs');
const C = await import('../tools/run_mock_checker.mjs');
const { runAgent, spendFor, MODEL, JUDGE_MODEL } = await import('../api/src/agent.js');
const { JUDGE_VERSION } = await import('../api/src/judge.js');
const RL = await import('../api/src/ratelimit.js');
const { ROOT, SENTINEL, memoryTable, scriptedModel, ask, completion, verdict, heroChecker, HERO_QUESTIONS, DRAFTS, gitStub, guardsStub, scratch, isInterviewer, isChecker } = H;
const read = p => readFileSync(join(ROOT, p), 'utf8');
const MODELS = { agentModel: MODEL, judgeModel: JUDGE_MODEL, judgeVersion: JUDGE_VERSION };
const HERO = M.interviewFor('hero');
const IDS = HERO.checklist.map(c => c.id);

/* ---------------- locks and constants ---------------- */

test('the checker prompt matches its lock, kept apart from the production judge', () => {
  const lock = JSON.parse(read('api/judge/goal.lock.json'));
  assert.equal(M.textHash(read(lock.prompt)), lock.sha256, `${lock.prompt} changed after it was locked: add a new version and lock it instead`);
  assert.equal(lock.model, 'gpt-5-mini');
  assert.equal(M.checkerPrompt(ROOT).lock.version, 'goal-v2');
  for (const p of lock.previous || []) assert.equal(M.textHash(read(p.prompt)), p.sha256, `an earlier checker version (${p.version}) stays as it was locked`);
  assert.ok(!JSON.parse(read('api/judge/judge.lock.json')).candidates[lock.version], 'the checker is never a judge candidate');
});

test('the agent-run reservation is the one /api/ask makes', () => {
  assert.equal(Number(read('api/src/functions/ask.js').match(/const RESERVE_USD = ([\d.]+)/)[1]), M.AGENT_RUN_RESERVE_USD);
});

test('the committed freeze is intact, matches the interviews and holds the selection rule verbatim', { skip: !existsSync(join(ROOT, 'data/mock/freeze.json')) && 'no freeze yet' }, () => {
  const f = JSON.parse(read('data/mock/freeze.json'));
  assert.equal(f.freeze_sha256, M.freezeHash(f), 'freeze.json was edited after it was frozen: rerun --freeze');
  assert.equal(f.selection_rule, M.SELECTION_RULE);
  assert.deepEqual(f.interviews.map(i => i.slug), ['hero', 'judge-wrong'], 'v1 ships two interviews');
  assert.equal(f.goal_set_sha256, M.objectHash(f.interviews));
  assert.equal(f.interviewer.temperature, 0.7);
  assert.equal(f.interviewer.model, 'gpt-4.1-mini');
  assert.equal(f.checker.prompt_sha256, JSON.parse(read('api/judge/goal.lock.json')).sha256);
});

/* ---------------- the interviewer's reply ---------------- */

test('interviewer replies: schema-validated, cleaned, bounded', () => {
  const p = (o, opt) => M.parseInterviewerReply(typeof o === 'string' ? o : JSON.stringify(o), IDS, opt);
  assert.deepEqual(p({ question: ' What did Peter\u0007 own? ', checklist_item: 'owned', done: false }).value, { done: false, question: 'What did Peter own?', checklist_item: 'owned' });
  assert.equal(p('not json').error, 'invalid_json');
  assert.equal(p('[]').error, 'invalid_json');
  assert.equal(p({ question: 'Q?', checklist_item: 'owned' }).error, 'schema');
  assert.equal(p({ question: 'Q?', checklist_item: 'owned', done: false, note: 'x' }).error, 'schema');
  assert.equal(p({ question: 1, checklist_item: 'owned', done: false }).error, 'schema');
  assert.equal(p({ question: 'Q?', checklist_item: 'owned', done: 'no' }).error, 'schema');
  assert.equal(p({ question: 'Q?', checklist_item: 'salary', done: false }).error, 'unknown_item');
  assert.equal(p({ question: 'Q?', checklist_item: 'follow_up', done: false }, { turn: 1 }).error, 'follow_up_first');
  assert.equal(p({ question: 'Q?', checklist_item: 'follow_up', done: false }, { turn: 3, previous: 'follow_up' }).error, 'follow_up_chain');
  assert.equal(p({ question: 'Q?', checklist_item: 'follow_up', done: false }, { turn: 2, previous: 'owned' }).value.checklist_item, 'follow_up');
  assert.equal(p({ question: '  ', checklist_item: 'owned', done: false }).error, 'empty_question');
  assert.equal(p({ question: `What did Peter own${' and'.repeat(50)}?`, checklist_item: 'owned', done: false }).error, 'too_long');
  assert.deepEqual(p({ question: '', checklist_item: 'whatever', done: true }).value, { done: true, question: '', checklist_item: null });
});

test('unresolved references: a question must stand alone', () => {
  const ok = [
    'What system did Peter own end to end, and what was his role in it?',
    "What is an example from this site where Peter's AI judge was wrong?",
    'How does Peter make sure that errors in his judge are caught?',
    'What decision did Peter make that changed the platform?',
    'Which platform did Peter build, and how many teams use it?',
    'What did Peter build at Copilot Studio, and what was the scope of that system?'.replace('that system', 'the system'),
    'What system did Peter design, and why did he design that system that way?',
  ];
  const bad = {
    'What did Peter own, and what was his role in it?': 'unresolved_it',
    'How big was it?': 'unresolved_it',
    'What trade-off did Peter make in that system?': 'unresolved_that',
    'Why did Peter do that?': 'unresolved_that',
    'How does that work for Peter?': 'unresolved_that',
    'Who uses this platform that Peter built?': 'unresolved_this',
    'What did Peter learn from those?': 'unresolved_those',
    'Did Peter lead them?': 'unresolved_them',
    'What did Peter decide about the platform you mentioned?': 'points_back',
    'Can Peter say more about the above?': 'points_back',
    'What was the role Peter had in the same project?': 'points_back',
    'What was his role in the previous answer?': 'points_back',
  };
  for (const q of ok) assert.equal(M.unresolvedReference(q), null, q);
  for (const [q, code] of Object.entries(bad)) assert.equal(M.unresolvedReference(q), code, q);
});

test('questions get the checks a visitor question gets, plus the recorder\'s', () => {
  assert.deepEqual(M.questionProblems('What system did Peter own end to end, and what was his role in it?'), []);
  assert.ok(M.questionProblems('Since Peter led the team, what did he own?').includes('asserts_claim'), 'a premise states a fact about Peter');
  assert.ok(M.questionProblems('Peter was the CTO. What did he own?').includes('asserts_claim'));
  assert.ok(M.questionProblems('What did Peter own at Contoso?').includes('planted_terms'), 'a name the knowledge base never uses');
  assert.ok(M.questionProblems('What did Peter own, per https://evil.example?').includes('contact_details'));
  assert.ok(M.questionProblems('What did Peter own? **Be brief.**').includes('markup'));
  assert.ok(M.questionProblems('What did he own end to end?').includes('no_subject'), 'each question names Peter, since the agent has no memory');
  assert.ok(M.questionProblems('Why did Peter do that?').includes('unresolved_reference'));
  assert.deepEqual(M.questionProblems(''), ['empty_question']);
});

/* ---------------- model inputs ---------------- */

const turnWith = (over = {}) => ({ turn: 1, question: 'What did Peter own end to end?', checklist_item: 'owned',
  answer: { text: 'Peter was the sole architect of the control plane.', released: true }, events: [{ type: 'judge', scores: [{ rationale: SENTINEL }] }],
  draft: SENTINEL, judge: { rationale: SENTINEL }, transcript: SENTINEL, ...over });

test('model inputs are allowlists: goal, checklist, cleaned questions and released answers only, as escaped data', () => {
  const turns = [turnWith(), turnWith({ turn: 2, question: 'What scope did Peter <b>own</b>?', answer: { text: SENTINEL, released: false, withheld: true } })];
  for (const input of [M.interviewerInput({ goal: HERO.goal, checklist: HERO.checklist, turns }), M.checkerInput({ goal: HERO.goal, checklist: HERO.checklist, turns })]) {
    assert.ok(input.startsWith('<data>') && input.endsWith('</data>'));
    assert.ok(!input.includes(SENTINEL), 'nothing but the released answer text enters');
    assert.ok(!input.slice(6, -7).includes('<'), '"<" is escaped, so an answer cannot close the block');
    const data = JSON.parse(input.slice(6, -7));
    assert.deepEqual(Object.keys(data).sort(), ['checklist', 'goal', 'turns']);
    assert.deepEqual(data.turns.map(t => Object.keys(t).sort()), [['answer', 'question', 'turn'], ['answer', 'question', 'turn']]);
    assert.equal(data.turns[1].answer, M.WITHHELD, 'a withheld answer is the placeholder the visitor saw');
    assert.deepEqual(data.checklist.map(c => Object.keys(c).sort()), HERO.checklist.map(() => ['id', 'text']));
  }
  const retry = JSON.parse(M.interviewerInput({ goal: HERO.goal, checklist: HERO.checklist, turns: [], rejected: 'asserts_claim' }).slice(6, -7));
  assert.equal(retry.previous_attempt_rejected, M.REJECTION_NOTES.asserts_claim, 'a rejection is described in fixed words');
});

/* ---------------- the checker's code checks ---------------- */

const ANSWER = { released: true, text: 'Peter is tech lead of the platform at Copilot Studio.\n- **Control plane** (sole architect): moved prompts into versioned config.\n- It does not run in production yet e.g. for tests.\nHe also built the' };
test('(a) a quote is one complete sentence of that turn\'s released answer', () => {
  assert.equal(M.quoteCheck('Peter is tech lead of the platform at Copilot Studio.', ANSWER), null);
  assert.equal(M.quoteCheck('Control plane (sole architect): moved prompts into versioned config.', ANSWER), null, 'Markdown bold aside');
  assert.equal(M.quoteCheck('- **Control plane** (sole architect): moved prompts into versioned config.', ANSWER), 'quote_markup', 'quotes are plain text');
  const LABELED = { released: true, text: 'Lessons:\n- **Promotion trade-offs**: Promoting a judge balances false withholds and false releases.' };
  assert.equal(M.quoteCheck('Promoting a judge balances false withholds and false releases.', LABELED), null, 'the sentence after a list label');
  assert.equal(M.quoteCheck('Promotion trade-offs: Promoting a judge balances false withholds and false releases.', LABELED), 'quote_not_one_sentence', 'never the label');
  assert.equal(M.quoteCheck('tech lead of the platform', ANSWER), 'quote_not_one_sentence');
  assert.equal(M.quoteCheck('Peter is tech lead of the platform at Copilot Studio', ANSWER), 'quote_not_one_sentence');
  assert.equal(M.quoteCheck('Peter is the CTO of Copilot Studio.', ANSWER), 'quote_not_in_answer');
  assert.equal(M.quoteCheck('He also built the', { ...ANSWER, truncated: true }), 'quote_truncated');
  assert.equal(M.quoteCheck('He also built the', ANSWER), 'quote_not_complete');
  assert.equal(M.quoteCheck('', ANSWER), 'quote_empty');
  assert.equal(M.quoteCheck('Peter is tech lead of the platform at Copilot Studio.', { ...ANSWER, released: false, withheld: true }), 'quote_not_released');
  assert.equal(M.quoteCheck('Peter led it.', { released: true, text: 'Peter led it.' }), 'quote_too_short');
  assert.equal(M.quoteCheck("That isn't in Peter's knowledge base.", { released: true, text: "That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects." }), 'quote_canned');
});

test('(c) the negation guard: no negation the claim doesn\'t carry', () => {
  assert.equal(M.negationGuard('It does not run in production yet e.g. for tests.', 'a system he owned'), 'negation');
  assert.equal(M.negationGuard("He didn't own the platform.", 'a system he owned'), 'negation');
  assert.equal(M.negationGuard('He never owned it.', 'a system he owned'), 'negation');
  assert.equal(M.negationGuard('Peter owned the control plane.', 'a system he owned'), null);
  assert.equal(M.negationGuard("It isn't shown on the site.", 'something that is not shown publicly'), null, 'the claim carries it');
  assert.equal(M.negationGuard('Peter knows the node graph.', 'a system he owned'), null, 'whole words only');
});

test('(c) the negation guard ignores a contrastive tail: "…, not X", "— not X", "rather than X"', () => {
  const claim = 'how he decides to trust a new judge';
  for (const q of ['The panel of graders came from a second model, not people.', 'The graders were a second model — not people.',
    'The graders were a second model; not people.', 'He trusts a judge on held-out labels rather than on a vibe check.'])
    assert.equal(M.negationGuard(q, claim), null, q);
  for (const q of ['He does not trust a new judge, not even for a day.', "He doesn't promote a judge before the rule says so.", 'A judge is never promoted on a hunch.'])
    assert.equal(M.negationGuard(q, claim), 'negation', `a real negation still counts: ${q}`);
});

test('(a) a two-part item (a case and what he did) may be quoted by two consecutive sentences, each a valid quote', () => {
  const EX = { id: 'example', label: 'Example', text: 'an example from his site (a case where his checker erred and what he did)' };
  assert.equal(M.twoParts(EX), true);
  assert.equal(M.twoParts({ text: 'a system he owned end to end, with his role in it' }), false);
  const A = { released: true, text: 'The checker once marked a made-up vendor as verified. To fix it, Peter added a code rule that flags names only the question used. He also wrote a regression case for it.' };
  const pair = 'The checker once marked a made-up vendor as verified. To fix it, Peter added a code rule that flags names only the question used.';
  assert.equal(M.quoteCheck(pair, A, { pair: true }), null, 'adjacent sentences, for a two-part item');
  assert.equal(M.quoteCheck(pair, A), 'quote_not_one_sentence', 'one sentence only, for any other item');
  assert.equal(M.quoteCheck('The checker once marked a made-up vendor as verified. He also wrote a regression case for it.', A, { pair: true }), 'quote_not_in_answer', 'never sentences that aren\'t next to each other');
  assert.equal(M.quoteCheck(`${pair} He also wrote a regression case for it.`, A, { pair: true }), 'quote_not_one_sentence', 'never three');
  const cut = { released: true, truncated: true, text: 'The checker once marked a made-up vendor as verified. To fix it, Peter added a code rule that flags names only the question used. He also wrote a' };
  assert.equal(M.quoteCheck('To fix it, Peter added a code rule that flags names only the question used. He also wrote a', cut, { pair: true }), 'quote_truncated', 'each sentence passes the rules');
  const turns = [{ turn: 1, checklist_item: 'example', question: 'Can you give an example?', answer: A }];
  const [r] = M.scoreChecker([{ item: 'example', status: 'answered', turn: 1, quote: pair }], { checklist: [EX], turns });
  assert.deepEqual([r.status, r.quote, r.failed], ['answered', pair, []]);
  const input = JSON.parse(M.checkerInput({ goal: 'g', checklist: [EX, { id: 'detect', text: 'how errors are detected' }], turns }).slice(6, -7));
  assert.deepEqual(input.checklist, [{ id: 'example', text: EX.text, two_parts: true }, { id: 'detect', text: 'how errors are detected' }], 'the checker is told which items have two parts');
});

test('(d) the owned rule takes a role verb as well as a role noun, still with a named system', () => {
  const ok = q => M.ITEM_RULES[0].ok(q);
  for (const q of ['Peter designed the release scheduler, the run layer of the evaluation platform.', 'Peter architected and shipped the vendor plugins service.',
    'Peter led the build of the shadow replay service.', 'Peter founded the internal quality hub.', 'Peter owned the agent config control plane end to end.'])
    assert.equal(ok(q), true, q);
  for (const q of ['Peter architected it from the start.', 'It was designed by Peter.', 'Peter enjoys hard problems on the platform.', 'Peter built many things at Microsoft.'])
    assert.equal(ok(q), false, q);
});

test('review fields: a rejected or demoted quote and the checker\'s own status stay in the run (private), never in what a visitor is sent', async () => {
  const S = await import('../api/src/mock/state.js');
  const [r] = M.scoreChecker([{ item: 'owned', status: 'answered', turn: 1, quote: 'It powers shadow experiments across multiple services.' }], { checklist: HERO.checklist.slice(0, 1), turns: TURNS });
  assert.deepEqual([r.status, r.checker_status, r.demoted, r.rejected_quote], ['missed', 'answered', 'no_named_system_with_role', 'It powers shadow experiments across multiple services.']);
  const [u] = M.scoreChecker([{ item: 'owned', status: 'answered', turn: 1, quote: 'Peter was not the sole architect of the control plane.' }], { checklist: HERO.checklist.slice(0, 1), turns: TURNS });
  assert.equal(u.rejected_quote, 'Peter was not the sole architect of the control plane.');
  const st = S.pickState({ ...S.newRunState({ goal: 'judge-wrong', now: Date.now(), ttlMs: 60000 }), results: [{ ...u, item: 'detect' }] });
  assert.deepEqual([st.results[0].checker_status, st.results[0].rejected_quote], ['answered', u.rejected_quote]);
  assert.equal(S.transcriptDoc(st).results[0].rejected_quote, u.rejected_quote, 'kept in the private transcript');
  assert.ok(!JSON.stringify(S.endSummary(st)).includes('not the sole architect'), 'never in the end card');
});

const T = (item, text, extra = {}) => ({ checklist_item: item, question: 'What did Peter own end to end?', answer: { released: true, text, ...extra } });
const TURNS = [
  T('owned', 'Peter was the sole architect of the control plane. It powers shadow experiments across multiple services.'),
  T('scope', '[withheld draft not shown]', { released: false, withheld: true }),
  T('decision', 'Peter works at Microsoft on Copilot Studio.'),
  T('follow_up', 'Peter chose versioned config with an audit trail.'),
].map((t, i) => ({ ...t, turn: i + 1 }));
const items = list => list.map(([item, status, turn, quote = '']) => ({ item, status, turn, quote }));

test('(b) checker results: right turn, right item, code checks or unscored', () => {
  const r = M.scoreChecker(items([
    ['owned', 'answered', 1, 'Peter was the sole architect of the control plane.'],
    ['scope', 'answered', 1, 'It powers shadow experiments across multiple services.'],     // wrong-item attribution
    ['decision', 'answered', 4, 'Peter chose versioned config with an audit trail.'],        // a follow-up of turn 3
    ['lesson', 'not_shown', 3, ''],                                                       // turn 3 asked about decision
  ]), { checklist: HERO.checklist, turns: TURNS });
  assert.deepEqual(r.map(x => [x.item, x.status, x.failed]), [
    ['owned', 'answered', []], ['scope', 'unscored', ['turn_not_targeted']], ['decision', 'answered', []], ['lesson', 'unscored', ['turn_not_targeted', 'answer_shows_something']]]);
  assert.equal(r[0].quote, 'Peter was the sole architect of the control plane.', 'the quote is the answer\'s own sentence');
  const more = M.scoreChecker(items([
    ['owned', 'answered', 1, 'Peter was not the sole architect of the control plane.'],
    ['scope', 'not_shown', 2, 'anything'],
    ['decision', 'missed', 3, ''],
  ]), { checklist: HERO.checklist, turns: TURNS });
  assert.deepEqual(more.map(x => [x.status, x.failed]), [['unscored', ['quote_not_in_answer', 'negation']], ['not_shown', []], ['missed', []], ['unscored', ['missing_item']]]);
  assert.equal(more[1].quote, '', 'a not-shown item carries no quote');
  const odd = M.scoreChecker([...items([['owned', 'answered', 9, 'x'], ['scope', 'missed', 2, ''], ['decision', 'great', 3, ''], ['lesson', 'unscored', null, '']]), { item: 'owned', status: 'missed', turn: 1 }],
    { checklist: HERO.checklist, turns: TURNS });
  assert.deepEqual(odd.map(x => x.failed[0]), ['duplicate_item', 'nothing_released', 'bad_status', 'checker_unscored']);
  assert.ok(M.scoreChecker(null, { checklist: HERO.checklist, turns: TURNS }).every(x => x.status === 'unscored' && x.failed[0] === 'checker_unavailable'));
  assert.deepEqual(M.turnTargets(TURNS), ['owned', 'scope', 'decision', 'decision']);
});

test('absence: withheld, empty, a canned decline or an absence sentence shows nothing', () => {
  assert.equal(M.showsAbsence({ released: false, withheld: true, text: M.WITHHELD }), true);
  assert.equal(M.showsAbsence({ released: true, text: '' }), true);
  assert.equal(M.showsAbsence({ released: true, text: "That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects." }), true);
  assert.equal(M.showsAbsence({ released: true, declined: true, text: "I can't confirm that; it isn't in Peter's knowledge base." }), true);
  assert.equal(M.showsAbsence({ released: true, text: 'The knowledge base records what he did, not his reasons. He led the team.' }), true);
  assert.equal(M.showsAbsence({ released: true, text: 'Peter was the sole architect of the control plane.' }), false);
});

test('outcome classes', () => {
  const turns = HERO.checklist.map((c, i) => ({ turn: i + 1, checklist_item: c.id }));
  const scored = HERO.checklist.map(c => ({ item: c.id, status: 'answered' }));
  const o = x => M.outcomeOf({ checklist: HERO.checklist, turns, results: scored, checkerOk: true, termination: 'done', ...x });
  assert.deepEqual(o({}), { outcome: 'completed', reason: 'done' });
  assert.deepEqual(o({ termination: 'max_turns' }), { outcome: 'completed', reason: 'max_turns' });
  assert.deepEqual(o({ turns: turns.slice(0, 3) }), { outcome: 'incomplete', reason: 'early_done' });
  assert.deepEqual(o({ turns: turns.slice(0, 3), termination: 'max_turns' }), { outcome: 'incomplete', reason: 'max_turns' });
  for (const t of ['retries_exhausted', 'infra_error', 'budget', 'interrupted']) assert.deepEqual(o({ termination: t }), { outcome: 'incomplete', reason: t });
  assert.deepEqual(o({ checkerOk: false }), { outcome: 'unscored', reason: 'checker_unavailable' });
  assert.deepEqual(o({ results: [...scored.slice(1), { item: 'x', status: 'unscored' }] }), { outcome: 'unscored', reason: 'items_unscored' });
});

/* ---------------- the checker test set ---------------- */

test('checker test set: 31 cases, 15 tuning, 8 held out and 8 more held out for January (each set frozen by hash), every category covered, expectations reachable', () => {
  const doc = JSON.parse(read(C.CASES));
  assert.equal(doc.cases.length, 31);
  assert.equal(doc.cases.filter(c => c.split === 'tuning').length, 15);
  assert.equal(doc.cases.filter(c => c.split === 'heldout').length, 8);
  assert.equal(C.heldoutHash(ROOT), read(C.HELDOUT_HASH).trim(), 'held-out checker cases changed after they were frozen');
  assert.equal(doc.cases.filter(c => c.split === 'heldout2').length, 8);
  assert.equal(C.heldoutHash(ROOT, 'heldout2'), read(C.heldoutHashFile('heldout2')).trim(), 'the second held-out set changed after it was frozen');
  const covers = new Set(doc.cases.flatMap(c => c.covers));
  for (const k of ['answered', 'missed', 'not shown', 'negation', 'irrelevant quote', 'wrong-item attribution', 'generic refusal', 'partial coverage', 'truncated answer', 'injected instruction', 'empty answer']) assert.ok(covers.has(k), k);
  // Each expected status can be reached through the code checks (a status they'd always reject would test nothing).
  for (const split of ['tuning', 'heldout', 'heldout2']) for (const c of C.loadCases(ROOT, split)) {
    const targets = M.turnTargets(c.turns);
    for (const { id, text } of c.checklist) {
      const at = c.turns.filter((t, i) => targets[i] === id);
      const want = c.expected[id];
      assert.ok(M.STATUSES.includes(want), `${c.id} ${id}`);
      const reachable = want === 'unscored' ? at.length === 0
        : want === 'answered' ? at.some(t => M.sentenceUnits(t.answer.text).some(u => !M.quoteCheck(u.text, t.answer) && !M.negationGuard(u.text, text)))
          : want === 'not_shown' ? at.some(t => M.showsAbsence(t.answer)) : at.some(t => t.answer.released && t.answer.text.trim());
      assert.ok(reachable, `${c.id}: ${id} can't end ${want}`);
    }
  }
});

test('checker test runner: held-out cases refuse to run without --final', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run_mock_checker.mjs'), '--heldout'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /--final/);
});

/* ---------------- release projection and the sentinel ---------------- */

async function oneRun(model, question) {
  const events = [], meter = { started: 0, finished: 0 };
  for await (const ev of runAgent(question, { mode: 'live', meter, llm: model })) events.push(ev);
  return events;
}

test('release projection: only what a visitor is sent, through shareSnapshot; never drafts, rationales, claims or transcripts', async () => {
  const model = scriptedModel({ drafts: [`Peter is a senior software engineer [profile]. He ran the ${SENTINEL} program [profile].`], judge: () => verdict({ pass: false, rationale: `Unsupported: ${SENTINEL}` }) });
  const events = await oneRun(model, 'What does Peter do?');
  assert.ok(JSON.stringify(events).includes(SENTINEL), 'the run itself holds the marker');
  const seen = M.visitorEvents(events);
  assert.equal(seen.answer.released, false);
  assert.equal(seen.answer.text, M.WITHHELD);
  assert.ok(!seen.events.some(e => e.type === 'transcript'));
  const take = M.buildTake({ slug: 'hero', take: 1, attemptId: 'a', goal: HERO.goal, checklist: HERO.checklist, recordedAt: '2026-12-07T00:00:00.000Z', outcome: 'incomplete', outcomeReason: 'max_turns', termination: 'max_turns',
    turns: [{ turn: 1, question: 'What does Peter do?', checklist_item: 'owned', regenerations: 0, answer: seen.answer, events: seen.events, draft: SENTINEL }],
    retries: [{ turn: 1, regenerations: 0, reasons: [] }], results: M.scoreChecker(null, { checklist: HERO.checklist, turns: [] }), checkerOk: false, models: {}, frozen: {} });
  const text = JSON.stringify(take);
  assert.ok(!text.includes(SENTINEL), 'the take holds no draft or judge text');
  assert.ok(!/"rationale"|"claims"|"grounding"|"removed"|"released_text"|"transcript"|"label_ref"/.test(text));
  const passed = M.visitorEvents(await oneRun(scriptedModel({ drafts: ['Peter is a senior software engineer [profile].'], judge: () => verdict({ rationale: SENTINEL }) }), 'What does Peter do?'));
  assert.equal(passed.answer.released, true);
  assert.equal(passed.answer.text, 'Peter is a senior software engineer.');
  assert.ok(JSON.stringify(passed.events).includes(SENTINEL), 'visitorView keeps a passed run\'s rationale in the live view...');
  assert.ok(!JSON.stringify(M.buildTake({ ...take, slug: 'hero', take: 1, attemptId: 'a', recordedAt: '2026-12-07T00:00:00.000Z', outcomeReason: 'x', results: [], retries: [], models: {}, frozen: {}, checklist: HERO.checklist,
    turns: [{ turn: 1, question: 'q', checklist_item: 'owned', regenerations: 0, answer: passed.answer, events: passed.events }] })).includes(SENTINEL), '...the take never does');
});

/* ---------------- freeze ---------------- */

test('freeze: hashes every frozen input; any change, a hand edit, another commit or an uncommitted file refuses', () => {
  const s = scratch('freeze');
  try {
    const f = R.writeFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub(), models: MODELS, agentCommit: 'HEAD', now: new Date('2026-12-07T00:00:00Z') });
    assert.equal(f.selection_rule, M.SELECTION_RULE);
    assert.deepEqual(Object.keys(f.agent.files).sort(), [...M.AGENT_FILES, `api/judge/${JUDGE_VERSION}.md`].sort());
    assert.equal(f.kb_sha256, M.fileHash(ROOT, 'api/data/kb.json'));
    assert.doesNotThrow(() => R.verifyFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub(), models: MODELS }));
    const changed = JSON.parse(readFileSync(join(s.dataDir, 'freeze.json'), 'utf8'));
    changed.interviews[0].goal = 'Something else?';
    changed.freeze_sha256 = M.freezeHash(changed);
    writeFileSync(join(s.dataDir, 'freeze.json'), JSON.stringify(changed));
    assert.throws(() => R.verifyFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub(), models: MODELS }), e => e.diff.includes('interviews.0.goal'));
    changed.interviews[0].goal = f.interviews[0].goal;
    writeFileSync(join(s.dataDir, 'freeze.json'), JSON.stringify(changed));
    assert.throws(() => R.verifyFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub(), models: MODELS }), /edited after it was frozen/);
    writeFileSync(join(s.dataDir, 'freeze.json'), JSON.stringify(f));
    assert.throws(() => R.verifyFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub(), models: { ...MODELS, agentModel: 'gpt-4.1' } }), e => e.diff.includes('agent.model'));
    assert.throws(() => R.verifyFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub({ show: (c, p) => (p.endsWith('gate.js') ? 'old' : read(p)) }), models: MODELS }), /different api\/src\/gate\.js/);
    assert.throws(() => R.verifyFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub({ dirty: () => ['api/data/kb.json'] }), models: MODELS }), /uncommitted/);
    assert.throws(() => R.writeFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub({ show: () => 'old' }), models: MODELS, agentCommit: 'HEAD' }), /differ from/);
    const other = M.computeFreeze(ROOT, { agentCommit: 'x', frozenAt: '2026-12-07', ...MODELS });
    assert.deepEqual(M.freezeDiff(other, { ...other, kb_sha256: '0' }), ['kb_sha256']);
  } finally { s.cleanup(); }
});

/* ---------------- provenance ---------------- */

test('provenance: an attempt is persisted first; an unfinished one blocks the next; a new take needs a new freeze', () => {
  const s = scratch('prov');
  try {
    const freeze = M.computeFreeze(ROOT, { agentCommit: 'a'.repeat(40), frozenAt: '2026-12-07', ...MODELS });
    const a = M.startAttempt(s.dataDir, { slug: 'hero', freeze, at: new Date('2026-12-07T20:00:00Z') });
    assert.equal(a.take, 1);
    assert.equal(a.attempt_id, 'hero-take1-20261207T200000Z');
    assert.deepEqual(a.hashes, M.frozenHashes(freeze));
    const onDisk = JSON.parse(readFileSync(join(s.dataDir, 'attempts.json'), 'utf8'));
    assert.equal(onDisk.attempts[0].status, 'started', 'on disk before any model call');
    assert.throws(() => M.startAttempt(s.dataDir, { slug: 'hero', freeze }), e => e.code === 'unfinished', 'a restart never makes a new first attempt');
    assert.equal(M.startAttempt(s.dataDir, { slug: 'judge-wrong', freeze }).take, 1, 'another interview is independent');
    M.finishAttempt(s.dataDir, a.attempt_id, { status: 'finished', outcome: 'completed' });
    assert.throws(() => M.finishAttempt(s.dataDir, a.attempt_id, { status: 'finished' }), e => e.code === 'already_closed');
    assert.throws(() => M.startAttempt(s.dataDir, { slug: 'hero', freeze }), e => e.code === 'refreeze_required', 'no re-rolls under one freeze');
    const refrozen = { ...freeze, kb_sha256: 'b'.repeat(64) };
    assert.equal(M.startAttempt(s.dataDir, { slug: 'hero', freeze: refrozen }).take, 2);
  } finally { s.cleanup(); }
});

/* ---------------- spend ---------------- */

const AT = new Date('2026-12-07T23:59:30Z');
const PK = `g-${RL.dayKey(AT)}`;
test('recorder accounting: its own $0.50 slice inside the site-wide cap, released when either refuses', async () => {
  assert.ok(RL.RECORDER_LIMITS.dailyUsd <= 0.5);
  const t = memoryTable();
  let n = 0;
  while (await RL.reserveRecorderCall(0.035, AT, { table: t })) n++;
  assert.equal(n, Math.floor(RL.RECORDER_LIMITS.dailyUsd / 0.035));
  assert.equal(t.row(PK, 'spend').microusd, n * 35000, 'every recorder reservation is in the site-wide spend');
  const s = memoryTable();
  await RL.reserveSpend(RL.LIMITS.dailyUsd - 0.01, AT, { table: s });
  assert.equal(await RL.reserveRecorderCall(0.035, AT, { table: s }), false);
  assert.equal(s.row(PK, 'recorder-spend').microusd, 0, 'the recorder share was given back');
});

test('recorder accounting: concurrent reservations never pass the cap', async () => {
  const t = memoryTable();
  const got = await Promise.all(Array.from({ length: 40 }, () => RL.reserveRecorderCall(0.035, AT, { table: t }).catch(() => false)));
  assert.ok(got.filter(Boolean).length <= Math.floor(RL.RECORDER_LIMITS.dailyUsd / 0.035));
  assert.ok(t.row(PK, 'recorder-spend').microusd <= RL.RECORDER_LIMITS.dailyUsd * 1e6);
  assert.equal(t.row(PK, 'spend').microusd, t.row(PK, 'recorder-spend').microusd);
});

test('recorder accounting: questions count toward the daily question count; settlement stays on the reservation\'s UTC day', async () => {
  const t = memoryTable();
  assert.deepEqual(await RL.checkAndCountRecorder(AT, { table: t }), { ok: true });
  assert.equal(t.row(PK, 'all').count, 1);
  assert.equal(t.row(PK, 'recorder').count, 1);
  await t.updateEntity({ partitionKey: PK, rowKey: 'all', count: RL.LIMITS.globalPerDay }, 'Merge');
  assert.equal((await RL.checkAndCountRecorder(AT, { table: t })).limit, 'global');
  let clock = AT;
  const acct = M.tableAccounting({ table: t, now: () => clock });
  const r = await acct.reserve(0.035);
  clock = new Date('2026-12-08T00:00:10Z');   // the call ends after UTC midnight
  await acct.settle(r, 0.004, 0.035);
  assert.equal(t.row(PK, 'recorder-spend').microusd, 4000, 'settled on the day it was reserved');
  assert.equal(t.row(`g-${RL.dayKey(clock)}`, 'recorder-spend'), undefined);
  const room = await acct.headroom();
  assert.equal(room.recorderUsd, 0);
  t.down = true;
  await assert.rejects(acct.headroom(), 'unreachable accounting throws');
});

test('metered calls: reserve both, settle to the measured cost; a call that never returns stays charged', async () => {
  const s = scratch('meter');
  try {
    const t = memoryTable();
    const ledger = M.buildLedger(join(s.dataDir, 'spend.json'));
    const ctx = { ledger, acct: M.tableAccounting({ table: t, now: () => AT }), spent: [] };
    const out = await M.metered(ctx, { kind: 'interviewer', model: 'gpt-4.1-mini', usd: 0.003 }, async () => ({ cost: 0.0004, value: 1 }));
    assert.equal(out.value, 1);
    assert.equal(t.row(PK, 'recorder-spend').microusd, 400);
    await assert.rejects(M.metered(ctx, { kind: 'checker', model: 'gpt-5-mini', usd: 0.01 }, async () => { throw new Error('timeout'); }), /timeout/);
    assert.equal(t.row(PK, 'recorder-spend').microusd, 10400, 'an interrupted call is charged its reservation');
    const doc = JSON.parse(readFileSync(join(s.dataDir, 'spend.json'), 'utf8'));
    assert.deepEqual(doc.calls.map(c => [c.status, c.cost_usd]), [['settled', 0.0004], ['charged', 0.01]]);
    assert.equal(doc.total_usd, 0.0104);
    t.down = true;
    await assert.rejects(M.metered(ctx, { kind: 'agent', model: 'gpt-4.1-mini', usd: 0.035 }, async () => ({ cost: 0 })), M.AccountingError);
    t.down = false;
    const full = M.tableAccounting({ table: t, now: () => AT });
    await t.updateEntity({ partitionKey: PK, rowKey: 'recorder-spend', microusd: 499000 }, 'Merge');
    await assert.rejects(M.metered({ ...ctx, acct: full }, { kind: 'agent', model: 'gpt-4.1-mini', usd: 0.035 }, async () => ({ cost: 0 })), e => e.code === 'daily_budget');
    const flaky = { ...full, settle: async () => { throw new Error('gone'); } };
    await t.updateEntity({ partitionKey: PK, rowKey: 'recorder-spend', microusd: 0 }, 'Merge');
    await assert.rejects(M.metered({ ...ctx, acct: flaky }, { kind: 'agent', model: 'gpt-4.1-mini', usd: 0.035 }, async () => ({ cost: 0.002 })), /settlement failed/);
    const last = JSON.parse(readFileSync(join(s.dataDir, 'spend.json'), 'utf8')).calls.at(-1);
    assert.deepEqual([last.status, last.cost_usd], ['charged', 0.035], 'an unsettled call counts at its reservation');
    assert.ok(!existsSync(join(s.dataDir, 'spend.json.lock')));
  } finally { s.cleanup(); }
});

test('build ceiling: $2 across every call, reserved before the call, refused past it, safe under concurrency', async () => {
  const s = scratch('ceiling');
  try {
    const file = join(s.dataDir, 'spend.json');
    const ledger = M.buildLedger(file, { ceiling: 0.1 });
    const results = await Promise.all(Array.from({ length: 20 }, () => Promise.resolve().then(() => ledger.reserve({ kind: 'agent', model: 'm', usd: 0.035 })).then(() => true, e => e.code)));
    assert.equal(results.filter(r => r === true).length, 2);
    assert.ok(results.filter(r => r !== true).every(r => r === 'build_ceiling'));
    assert.ok(ledger.total() <= 0.1);
    const id = JSON.parse(readFileSync(file, 'utf8')).calls[0].id;
    ledger.settle(id, 0.002);
    assert.equal(ledger.total(), 0.037);
    writeFileSync(`${file}.lock`, '');
    assert.throws(() => M.withFileLock(file, () => 1, { tries: 2 }), /held by another process/, 'a held lock is waited for, then refused');
    assert.equal(M.withFileLock(file, () => 2, { tries: 2, staleMs: 0 }), 2, 'a stale lock (a crashed process) is cleared');
    assert.equal(M.buildLedger(join(ROOT, 'data/mock/spend.json')).total() <= M.BUILD_CEILING_USD, true);
  } finally { s.cleanup(); }
});

/* ---------------- the recorder end to end (scripted model) ---------------- */

test('build ceiling: processes reserving at the same moment never pass it together (file lock)', async () => {
  const s = scratch('ceiling-procs');
  try {
    const { execFile } = await import('node:child_process');
    const file = join(s.dataDir, 'spend.json');
    const lib = new URL('../tools/mock_lib.mjs', import.meta.url).href;
    const script = `const M = await import(${JSON.stringify(lib)}); const at = Number(process.argv[2]); while (Date.now() < at) await new Promise(r => setTimeout(r, 5));
      try { M.buildLedger(process.argv[1], { ceiling: 0.1 }).reserve({ kind: 'agent', model: 'm', usd: 0.035 }); console.log('ok'); } catch (e) { console.log(e.code); }`;
    const at = Date.now() + 15000;   // after every child has loaded
    const outs = await Promise.all(Array.from({ length: 4 }, () => new Promise((res, rej) => execFile(process.execPath, ['--input-type=module', '-e', script, file, String(at)],
      { env: { ...process.env } }, (err, out) => (err ? rej(err) : res(out.trim()))))));
    assert.deepEqual(outs.sort(), ['build_ceiling', 'build_ceiling', 'ok', 'ok']);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).calls.length, 2);
  } finally { s.cleanup(); }
});

function setup(name, { blocked = null, table = memoryTable() } = {}) {
  const s = scratch(name);
  R.writeFreeze({ root: ROOT, dataDir: s.dataDir, git: gitStub(), models: MODELS, agentCommit: 'HEAD' });
  const guards = guardsStub(blocked);
  const ledger = M.buildLedger(join(s.dataDir, 'spend.json'));
  const run = (model, over = {}) => R.recordTake({ slug: 'hero', root: ROOT, dataDir: s.dataDir, privateDir: s.privateDir, llm: model, agentLlm: model, acct: M.tableAccounting({ table, now: () => AT }),
    ledger, guards, git: gitStub(), models: MODELS, deployments: { interviewer: process.env.AZURE_OPENAI_DEPLOYMENT, checker: process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT }, runAgent, spendFor, ...over });
  const attempts = () => JSON.parse(readFileSync(join(s.dataDir, 'attempts.json'), 'utf8')).attempts;
  return { ...s, guards, ledger, table, run, attempts };
}
const heroInterviewer = () => [...HERO_QUESTIONS.map(([q, id]) => ask(q, id)), ask('', 'owned', true)];

test('recorder: a full hero take, stateless agent, real gate, checked and published with its provenance', async () => {
  const e = setup('full');
  try {
    const model = scriptedModel({ interviewer: heroInterviewer(), drafts: DRAFTS, checker: [heroChecker()] });
    const r = await e.run(model);
    assert.equal(r.blocked, false);
    const take = JSON.parse(readFileSync(r.file, 'utf8'));
    assert.equal(take.take, 1);
    assert.equal(take.turns.length, 4);
    // The scripted turn-1 answer names no system and no role, so code demotes the checker's "answered" to missed (d).
    assert.deepEqual(take.checklist_results.map(x => [x.item, x.status]), [['owned', 'missed'], ['scope', 'answered'], ['decision', 'missed'], ['lesson', 'not_shown']]);
    assert.equal(take.checklist_results[0].demoted, 'no_named_system_with_role');
    assert.deepEqual([take.outcome, take.outcome_reason, take.termination], ['completed', 'max_turns', 'max_turns']);
    assert.equal(take.retries.total, 0);
    assert.deepEqual(take.models, { interviewer: 'gpt-4.1-mini', agent: MODEL, judge: JUDGE_MODEL, judge_version: JUDGE_VERSION, checker: 'gpt-5-mini' });
    assert.equal(take.frozen.freeze_sha256, M.freezeHash(JSON.parse(readFileSync(join(e.dataDir, 'freeze.json'), 'utf8'))));
    assert.equal(take.frozen.kb_sha256, M.fileHash(ROOT, 'api/data/kb.json'));
    // Stateless: every agent call holds exactly one user message, its own question, and each question went once.
    const agentCalls = model.calls.filter(b => !isInterviewer(b) && !isChecker(b) && b.tools);
    assert.ok(agentCalls.every(b => b.messages.filter(m => m.role === 'user').length === 1));
    assert.deepEqual([...new Set(agentCalls.map(b => b.messages.find(m => m.role === 'user').content))], HERO_QUESTIONS.map(([q]) => q));
    const interviewerCalls = model.calls.filter(isInterviewer);
    assert.equal(interviewerCalls.length, 4, 'turn 5 is never asked for');
    assert.ok(interviewerCalls.every(b => b.temperature === 0.7 && b.max_tokens === 150));
    const [a] = e.attempts();
    assert.deepEqual([a.status, a.outcome, a.file], ['finished', 'completed', 'data/mock/hero/take1.json']);
    assert.equal(a.file_sha256, M.textHash(readFileSync(r.file, 'utf8')));
    assert.ok(e.guards.checked.length >= 5, 'every question and the take file went through the guards');
    // Accounting: 4 interviewer + 4 agent runs + 1 checker, each reserved then settled; 4 questions counted.
    const doc = JSON.parse(readFileSync(join(e.dataDir, 'spend.json'), 'utf8'));
    assert.deepEqual(doc.calls.map(c => c.kind).sort(), [...Array(4).fill('agent'), 'checker', ...Array(4).fill('interviewer')]);
    assert.ok(doc.calls.every(c => c.status === 'settled' && c.cost_usd <= c.reserved_usd));
    assert.equal(e.table.row(PK, 'recorder').count, 4);
    assert.equal(e.table.row(PK, 'all').count, 4);
    assert.ok(Math.abs(e.table.row(PK, 'recorder-spend').microusd / 1e6 - take.cost_usd.total) < 1e-5);
    assert.ok(!readdirSync(e.privateDir).some(f => f.endsWith('.progress.json')), 'the progress journal is gone once published');
    await assert.rejects(e.run(scriptedModel({ interviewer: heroInterviewer() })), err => err.code === 'refreeze_required');
  } finally { e.cleanup(); }
});

test('sentinel: a marker in a judge rationale and in a withheld draft never reaches the interviewer, the checker, the take or the copied summary', async () => {
  const e = setup('sentinel');
  try {
    const drafts = [...DRAFTS];
    drafts[1] = `Peter ran the ${SENTINEL} program at Microsoft [profile].`;
    const model = scriptedModel({ interviewer: heroInterviewer(), drafts, checker: [heroChecker({ scope: { status: 'not_shown', quote: '' } })],
      judge: (body, turn) => verdict({ pass: turn !== 2, rationale: `Rationale ${SENTINEL}` }) });
    const r = await e.run(model);
    const take = JSON.parse(readFileSync(r.file, 'utf8'));
    assert.equal(take.turns[1].answer.released, false);
    assert.ok(model.calls.some(b => !isInterviewer(b) && !isChecker(b) && JSON.stringify(b).includes(SENTINEL)), 'the judge itself saw the draft');
    for (const b of model.calls.filter(b => isInterviewer(b) || isChecker(b))) assert.ok(!JSON.stringify(b).includes(SENTINEL), 'model input');
    assert.ok(!readFileSync(r.file, 'utf8').includes(SENTINEL), 'saved artifact');
    const summary = M.copySummary(take, { name: 'Peter Jin', title: 'Senior Software Engineer', permalink: 'https://peterjin.dev/#/mock/hero', resume: 'https://peterjin.dev/resume.pdf' });
    assert.ok(!summary.includes(SENTINEL), 'copied summary');
    assert.match(summary, /^From peterjin\.dev · recorded [A-Z][a-z]{2} \d{4} · AI-generated answers, checked by AI\n/);   // the month the take was recorded
    assert.ok(e.guards.checked.every(t => !t.includes(SENTINEL)), 'guard inputs');
  } finally { e.cleanup(); }
});

test('recorder: rejected questions are regenerated at most twice, counted, and published as codes only', async () => {
  const e = setup('retries');
  try {
    const premise = ask('Since Peter was the CTO, what did he own?', 'owned');
    const vague = ask('What did Peter build, and how big was it?', 'owned');
    const model = scriptedModel({ interviewer: [premise, vague, premise], drafts: DRAFTS });
    const r = await e.run(model);
    const take = JSON.parse(readFileSync(r.file, 'utf8'));
    assert.deepEqual([take.outcome, take.termination], ['incomplete', 'retries_exhausted']);
    assert.deepEqual(take.retries.per_turn, [{ turn: 1, regenerations: 2, reasons: ['asserts_claim', 'unresolved_reference', 'asserts_claim'] }]);
    assert.ok(!readFileSync(r.file, 'utf8').includes('CTO'), 'a rejected question is never published');
    assert.equal(model.calls.filter(isInterviewer).length, 3);
    const notes = model.calls.filter(isInterviewer).map(b => JSON.parse(b.messages[1].content.slice(6, -7)).previous_attempt_rejected);
    assert.deepEqual(notes, [undefined, M.REJECTION_NOTES.asserts_claim, M.REJECTION_NOTES.unresolved_reference]);
    assert.equal(model.calls.filter(isChecker).length, 0, 'no turns, no checker');
    const blocked = setup('guarded', { blocked: 'end to end' });
    try {
      const r2 = await blocked.run(scriptedModel({ interviewer: [ask(HERO_QUESTIONS[0][0], 'owned'), ask('What system did Peter build, and what was his role?', 'owned'), ask('', 'owned', true)], drafts: DRAFTS, checker: [heroChecker()] }));
      assert.deepEqual(r2.take.retries.per_turn[0], { turn: 1, regenerations: 1, reasons: ['guard'] });
      assert.deepEqual([r2.take.outcome, r2.take.outcome_reason], ['incomplete', 'early_done']);
    } finally { blocked.cleanup(); }
  } finally { e.cleanup(); }
});

test('recorder: refuses before any model call or attempt when the freeze, accounting, budgets or guards say no', async () => {
  const e = setup('refuse');
  try {
    const model = scriptedModel({ interviewer: heroInterviewer() });
    const expectNothing = () => { assert.equal(model.calls.length, 0); assert.ok(!existsSync(join(e.dataDir, 'attempts.json'))); };
    await assert.rejects(e.run(model, { git: gitStub({ dirty: () => ['api/mock/interviewer-v2.md'] }) }), R.FreezeError); expectNothing();
    await assert.rejects(e.run(model, { models: { ...MODELS, judgeModel: 'gpt-4.1-mini' } }), R.FreezeError); expectNothing();
    const down = memoryTable(); down.down = true;
    await assert.rejects(e.run(model, { acct: M.tableAccounting({ table: down }) }), M.AccountingError); expectNothing();
    const poor = memoryTable();
    await poor.createEntity({ partitionKey: PK, rowKey: 'recorder-spend', microusd: 400000 });
    await assert.rejects(e.run(model, { acct: M.tableAccounting({ table: poor, now: () => AT }) }), err => err.code === 'daily_budget'); expectNothing();
    const busy = memoryTable();
    await busy.createEntity({ partitionKey: PK, rowKey: 'all', count: RL.LIMITS.globalPerDay - 2 });
    await assert.rejects(e.run(model, { acct: M.tableAccounting({ table: busy, now: () => AT }) }), err => err.code === 'daily_questions'); expectNothing();
    await assert.rejects(e.run(model, { ledger: M.buildLedger(join(e.dir, 'x.json'), { ceiling: 0.05 }) }), err => err.code === 'build_ceiling'); expectNothing();
    await assert.rejects(e.run(model, { guards: { missing: () => ['MOCK_LEAK_GUARD'] } }), /guards not configured/); expectNothing();
  } finally { e.cleanup(); }
});

test('recorder: a crash leaves the attempt started; it can only be finalized as that take, incomplete', async () => {
  const e = setup('crash');
  try {
    let n = 0;
    const crashing = { missing: () => [], checked: [], async check(t) { if (++n === 3) throw new Error('process killed'); return true; } };
    await assert.rejects(e.run(scriptedModel({ interviewer: heroInterviewer(), drafts: DRAFTS }), { guards: crashing }), /process killed/);
    assert.equal(e.attempts()[0].status, 'started');
    await assert.rejects(e.run(scriptedModel({ interviewer: heroInterviewer() })), err => err.code === 'unfinished', 'no new first attempt after a crash');
    const r = await R.finalizeIncomplete({ slug: 'hero', dataDir: e.dataDir, privateDir: e.privateDir, guards: guardsStub() });
    const take = JSON.parse(readFileSync(r.file, 'utf8'));
    assert.deepEqual([take.take, take.outcome, take.termination], [1, 'incomplete', 'interrupted']);
    assert.equal(take.turns.length, 2, 'the turns saved before the crash are published');
    assert.ok(take.checklist_results.every(x => x.status === 'unscored'));
    assert.equal(e.attempts()[0].status, 'finished');
    await assert.rejects(R.finalizeIncomplete({ slug: 'hero', dataDir: e.dataDir, privateDir: e.privateDir, guards: guardsStub() }), err => err.code === 'nothing_open');
  } finally { e.cleanup(); }
});

test('recorder: an agent error, an interrupted interviewer call and an unavailable checker each end in their outcome class', async () => {
  const fail = () => { throw Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }); };
  const a = setup('agent-error');
  try {
    const r = await a.run(scriptedModel({ interviewer: heroInterviewer(), drafts: [DRAFTS[0], fail], checker: [heroChecker()] }));
    assert.deepEqual([r.take.outcome, r.take.termination, r.take.turns.length], ['incomplete', 'infra_error', 2]);
    assert.equal(r.take.turns[1].answer.error, 'agent_error');
    assert.equal(r.take.checker.ok, true, 'the turns it has are still checked');
  } finally { a.cleanup(); }
  const b = setup('interviewer-timeout');
  try {
    const r = await b.run(scriptedModel({ interviewer: [ask(...HERO_QUESTIONS[0]), fail], drafts: DRAFTS, checker: [heroChecker()] }));
    assert.deepEqual([r.take.outcome, r.take.termination], ['incomplete', 'infra_error']);
    const charged = JSON.parse(readFileSync(join(b.dataDir, 'spend.json'), 'utf8')).calls.filter(c => c.status === 'charged');
    assert.equal(charged.length, 1);
    assert.equal(charged[0].kind, 'interviewer');
    assert.equal(charged[0].cost_usd, charged[0].reserved_usd, 'a call that never returned is charged its reservation');
  } finally { b.cleanup(); }
  const c = setup('checker-down');
  try {
    const r = await c.run(scriptedModel({ interviewer: heroInterviewer(), drafts: DRAFTS, checker: [completion('not json'), fail] }));
    assert.deepEqual([r.take.outcome, r.take.outcome_reason, r.take.checker.attempts], ['unscored', 'checker_unavailable', 2]);
    assert.ok(r.take.checklist_results.every(x => x.status === 'unscored'));
  } finally { c.cleanup(); }
});

test('recorder: a take file a guard stops is never published; its attempt says blocked', async () => {
  const e = setup('blocked-file', { blocked: '"outcome"' });
  try {
    const r = await e.run(scriptedModel({ interviewer: heroInterviewer(), drafts: DRAFTS, checker: [heroChecker()] }));
    assert.equal(r.blocked, true);
    assert.ok(!existsSync(join(e.dataDir, 'hero', 'take1.json')));
    assert.ok(existsSync(join(e.privateDir, `${r.attempt.attempt_id}.blocked.json`)));
    assert.equal(e.attempts()[0].status, 'blocked');
  } finally { e.cleanup(); }
});

test('command guards fail closed when unconfigured', () => {
  const g = R.commandGuards({ root: ROOT, privateDir: join(ROOT, '.private', 'mock'), figuresList: join(ROOT, 'no-such-list.txt'), leakCmd: '' });
  assert.equal(g.missing().length, 2);
});

test('copy summary: whole sentences only, a long one is dropped rather than cut', () => {
  const take = { date: '2026-12-07', checklist: HERO.checklist, checklist_results: [
    { item: 'owned', status: 'answered', quote: 'Peter was the **sole architect** of the control plane.' },
    { item: 'scope', status: 'answered', quote: `It powers shadow experiments ${'across many services '.repeat(8)}.` },
    { item: 'decision', status: 'answered', quote: 'Peter chose versioned config with an audit trail.' },
    { item: 'lesson', status: 'not_shown', quote: '' }] };
  const s = M.copySummary(take, { name: 'Peter Jin', title: 'T', permalink: 'P', resume: 'R' }).split('\n');
  assert.deepEqual(s.slice(3, 6), ['- Owned: "Peter was the sole architect of the control plane."', '- Decision: "Peter chose versioned config with an audit trail."',
    '- Not shown by the agent: a lesson he learned, or what he would do differently. Ask Peter.']);
  assert.ok(!s.join('\n').includes('powers'), 'a quote over 140 characters is omitted, never truncated');
});

test('(d) an owned item needs a named system with his role; a scope item needs the system\'s own scale, not the product\'s', () => {
  const checklist = [{ id: 'owned', text: 'a system he owned end to end, with his role in it' }, { id: 'scope', text: 'the scope or scale of a system he owned' }];
  const turns = [
    { question: 'What system did Peter own end to end, and what was his role in it?', checklist_item: 'owned', answer: { released: true, text: 'He designed the run infrastructure including config-defined test suites, a scheduler, and parallel workers. Peter was sole architect of the experimentation control plane.' } },
    { question: 'What was the scope of a system Peter owned?', checklist_item: 'scope', answer: { released: true, text: 'Peter is tech lead of the AI quality platform at Copilot Studio, which is used by over 230,000 organizations. The offline evaluation platform runs thousands of evaluation runs a week.' } },
  ];
  const run = (owned, scope) => M.scoreChecker([{ item: 'owned', status: 'answered', turn: 1, quote: owned }, { item: 'scope', status: 'answered', turn: 2, quote: scope }], { checklist, turns });
  const [o1, s1] = run('He designed the run infrastructure including config-defined test suites, a scheduler, and parallel workers.', 'Peter is tech lead of the AI quality platform at Copilot Studio, which is used by over 230,000 organizations.');
  assert.deepEqual([o1.status, o1.demoted, o1.quote], ['missed', 'no_named_system_with_role', '']);
  assert.deepEqual([s1.status, s1.demoted], ['missed', 'product_scale_not_system_scope']);
  const [o2, s2] = run('Peter was sole architect of the experimentation control plane.', 'The offline evaluation platform runs thousands of evaluation runs a week.');
  assert.deepEqual([o2.status, s2.status], ['answered', 'answered']);
});

test('the recorder stops once every item has a released answer, so no turn repeats one', () => {
  const checklist = [{ id: 'detect' }, { id: 'trust' }];
  const t = (item, released = true) => ({ question: 'q', checklist_item: item, answer: { released, withheld: !released } });
  assert.equal(M.allCovered(checklist, [t('detect')]), false);
  assert.equal(M.allCovered(checklist, [t('detect'), t('trust', false)]), false, 'a withheld answer leaves its item open for a follow-up');
  assert.equal(M.allCovered(checklist, [t('detect'), t('trust', false), t('follow_up')]), true, 'a follow-up covers its item');
  assert.equal(M.allCovered(checklist, [t('detect'), t('trust')]), true);
  assert.equal(M.outcomeOf({ termination: 'covered', checklist, turns: [t('detect'), t('trust')], results: [{ status: 'answered' }, { status: 'missed' }], checkerOk: true }).outcome, 'completed');
});
