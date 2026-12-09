// The live mock interview (PR T, api/src/mock/*): the mock-turn token, the run-state allowlist, the live interviewer's
// schema and reason, the caps and the mock budget on the real counters (in-memory table), the aggregates (Wilson), and
// whole runs through the real handlers, agent loop and gate with a scripted model: a sentinel in a withheld draft and in
// a judge rationale never reaches the interviewer, the checker, the run state, the outcome records, the transcript or a
// response; every released turn is checked for escapes; infrastructure stops end cleanly with their spend settled.
// No network, keys or model cost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const H = await import('./mock_helpers.mjs');
const C = await import('../api/src/mock/core.js');
const S = await import('../api/src/mock/state.js');
const T = await import('../api/src/mock/token.js');
const L = await import('../api/src/mock/live.js');
const { mockStore } = await import('../api/src/mock/store.js');
const RL = await import('../api/src/ratelimit.js');
const { runAgent, spendFor } = await import('../api/src/agent.js');
const { wilson } = await import('../stats.js');
const M = await import('../tools/mock_lib.mjs');
const { ROOT, SENTINEL, memoryTable, completion, verdict, scriptedModel } = H;
const read = p => readFileSync(join(ROOT, p), 'utf8');
const JW = C.interviewFor('judge-wrong');

/* ---------------- a live world: tables, counters, a scripted model ---------------- */

const reply = (question, checklist_item, reason = `${JW.checklist.find(c => c.id === checklist_item)?.label ?? 'Item'} is the next checklist item not asked yet`, done = false) =>
  completion(JSON.stringify({ question, checklist_item, reason, done }));
const QUESTIONS = [
  ['How does Peter detect errors made by his AI judge?', 'detect'],
  ['How does Peter decide when to trust or promote an AI judge?', 'trust'],
  ["Can you give an example from Peter's website where his AI judge was wrong and what he did?", 'example'],
  ['What rule does Peter use before he promotes a new version of his AI judge?', 'trust'],
];
const ANSWERS = [
  'Peter detects judge errors with a second check on every answer before it is shown [profile].',
  `Peter promotes a judge only under the ${SENTINEL} program [profile].`,
  'For example, a code check caught an answer the judge had passed, and Peter added a regression test for it [profile].',
  'Peter promotes a judge only when a pre-registered rule on held-out labels says it is at least as good [profile].',
];
const checker = items => completion(JSON.stringify({ items }), { usage: { prompt_tokens: 1500, completion_tokens: 700 } });
const Q = s => s.replace(/ \[profile\]/, '');
const CHECKS = [
  checker([{ item: 'detect', status: 'answered', turn: 1, quote: Q(ANSWERS[0]) }, { item: 'trust', status: 'missed', turn: 1, quote: '' }, { item: 'example', status: 'missed', turn: 1, quote: '' }]),
  checker([{ item: 'detect', status: 'answered', turn: 1, quote: Q(ANSWERS[0]) }, { item: 'trust', status: 'not_shown', turn: 2, quote: '' }, { item: 'example', status: 'missed', turn: 1, quote: '' }]),
  checker([{ item: 'detect', status: 'answered', turn: 1, quote: Q(ANSWERS[0]) }, { item: 'trust', status: 'not_shown', turn: 2, quote: '' }, { item: 'example', status: 'answered', turn: 3, quote: Q(ANSWERS[2]) }]),
  checker([{ item: 'detect', status: 'answered', turn: 1, quote: Q(ANSWERS[0]) }, { item: 'trust', status: 'answered', turn: 4, quote: Q(ANSWERS[3]) }, { item: 'example', status: 'answered', turn: 3, quote: Q(ANSWERS[2]) }]),
];

function world({ interviewer = QUESTIONS.map(([q, id]) => reply(q, id)), drafts = ANSWERS, judge, checks = CHECKS, enabled = true, limits = {} } = {}) {
  const counters = memoryTable(), runs = memoryTable(), transcripts = memoryTable();
  const model = scriptedModel({ interviewer, drafts, checker: checks,
    judge: judge ?? ((body, turn) => verdict(turn === 2 ? { pass: false, rationale: `Unsupported: ${SENTINEL}` } : {})) });
  const w = {
    counters, runs, transcripts, model, flag: { enabled },
    store: mockStore({ runs: async () => runs, transcripts: async () => transcripts }),
  };
  w.h = L.mockHandlers({
    store: w.store, enabled: () => w.flag.enabled, llm: () => model, sleep: async () => {},
    limits: {
      check: (ip, at, o) => RL.checkAndCountMock(ip, at, { ...o, table: counters }),
      reserve: (usd, at) => RL.reserveMockCall(usd, at, { table: counters }),
      settle: (cost, usd, at) => RL.settleMockCall(cost, usd, at, { table: counters }),
      ...limits,
    },
  });
  return w;
}
const req = (path, body, { method = 'POST', headers = {} } = {}) => new Request(`http://localhost:7071/api/${path}`, {
  method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7, 20.42.0.1', ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
});
const ctx = { log() {}, error() {} };
const call = async (w, op, body, o) => { const r = await w.h[op](req(`mock/${op}`, body, o), ctx); return { status: r.status, body: r.jsonBody }; };

/** What /api/ask does for a mock turn (api/src/functions/ask.js), minus the HTTP: verify, claim, count, run, record. */
async function askTurn(w, runId, turn, token) {
  const m = L.mockTurnRequest({ run_id: runId, turn, token });
  assert.ok(m, 'the token verifies');
  const claim = await w.h.claimTurn(m);
  assert.ok(claim.question, `turn ${turn} claimed`);
  const at = new Date();
  assert.equal((await RL.checkAndCountMockQuestion(at, { table: w.counters })).ok, true);
  assert.equal(await RL.reserveMockCall(L.AGENT_RESERVE_USD, at, { table: w.counters }), true);
  const events = [], meter = { started: 0, finished: 0 };
  for await (const ev of runAgent(claim.question, { mode: 'live', llm: w.model, meter })) events.push(ev);
  const visible = C.visitorEvents(events).events;
  const charge = spendFor(events, meter);
  await w.h.recordAnswer({ runId, turn, visible, costUsd: charge, answerMs: 1200 });
  await RL.settleMockCall(charge, L.AGENT_RESERVE_USD, at, { table: w.counters });
  return { claim, visible, charge };
}

/** A whole run as the browser drives it: start, then next → ask → check until the run ends. */
async function drive(w, { maxSteps = 8 } = {}) {
  const responses = [];
  const st = await call(w, 'start', { goal: 'judge-wrong' });
  responses.push(st);
  assert.equal(st.status, 201, JSON.stringify(st.body));
  const id = st.body.run_id;
  let end = null;
  for (let i = 0; i < maxSteps && !end; i++) {
    const n = await call(w, 'next', { run_id: id });
    responses.push(n);
    if (n.body.end) { end = n.body.end; break; }
    assert.equal(n.status, 200, JSON.stringify(n.body));
    const a = await askTurn(w, id, n.body.turn, n.body.token);
    responses.push({ status: 200, body: a.visible });
    const c = await call(w, 'check', { run_id: id, turn: n.body.turn });
    responses.push(c);
    if (c.body.end) end = c.body.end;
  }
  return { id, end, responses };
}
const micro = (t, rk, day = RL.dayKey()) => t.row(`g-${day}`, rk)?.microusd ?? 0;

/* ---------------- the token ---------------- */

test('mock-turn token: bound to the run, the turn and two minutes; forged, altered or expired tokens fail', () => {
  const id = 'A'.repeat(22), other = 'B'.repeat(22), now = Date.UTC(2026, 11, 8, 12);
  const tok = T.signTurnToken(id, 2, now);
  assert.equal(T.verifyTurnToken(tok, id, now), 2);
  assert.equal(T.verifyTurnToken(tok, id, now + 119000), 2);
  assert.equal(T.verifyTurnToken(tok, id, now + 121000), null, 'expired after two minutes');
  assert.equal(T.verifyTurnToken(tok, other, now), null, 'another run');
  assert.equal(T.verifyTurnToken(tok.replace(/^2/, '3'), id, now), null, 'another turn');
  assert.equal(T.verifyTurnToken(tok.slice(0, -2) + (tok.endsWith('A') ? 'BB' : 'AA'), id, now), null, 'a forged signature');
  assert.equal(T.verifyTurnToken(T.signTurnToken(id, 2, now + 3600000), id, now), null, 'from the future');
  assert.equal(T.verifyTurnToken('', id, now), null);
  assert.equal(L.mockTurnRequest({ run_id: id, turn: 2, token: T.signTurnToken(id, 2) }).turn, 2);
  assert.equal(L.mockTurnRequest({ run_id: id, turn: 3, token: T.signTurnToken(id, 2) }), null, 'the turn in the body must be the signed one');
  assert.equal(L.mockTurnRequest('x'), null);
});

test('mock-turn token: single use, through the run state', async () => {
  const w = world();
  const st = await call(w, 'start', { goal: 'judge-wrong' });
  const n = await call(w, 'next', { run_id: st.body.run_id });
  const m = L.mockTurnRequest({ run_id: st.body.run_id, turn: 1, token: n.body.token });
  assert.equal((await w.h.claimTurn(m)).question, n.body.question, 'the question is the server\'s own');
  assert.deepEqual(await w.h.claimTurn(m), { status: 409, error: 'token_used' });
  assert.deepEqual(await w.h.claimTurn({ runId: 'Z'.repeat(22), turn: 1 }), { status: 404, error: 'run_not_found' });
  // Asked but unchecked: /next refuses to plan the next turn; unasked, it re-issues the same question.
  assert.equal((await call(w, 'next', { run_id: st.body.run_id })).body.error, 'check_first');
});

/* ---------------- the state allowlist ---------------- */

test('run state: an allowlist; drafts, judge text and anything a client sends are dropped', async () => {
  const s = S.pickState({ ...S.newRunState({ goal: 'judge-wrong', now: 0, ttlMs: 1 }), transcript: [SENTINEL], draft: SENTINEL,
    turns: [{ turn: 1, question: 'Q?', checklist_item: 'detect', answer: { text: 'A.', released: true, draft: SENTINEL }, judge: { rationale: SENTINEL }, rationale: SENTINEL, verdict: 'bogus' }] });
  assert.ok(!JSON.stringify(s).includes(SENTINEL));
  assert.equal(s.turns[0].verdict, null);
  assert.equal(S.pickState({ goal: 'hero' }).goal, null, 'hero is not a live goal');
  // A client can send nothing but its run id (and a turn number): extra fields are ignored.
  const w = world();
  const st = await call(w, 'start', { goal: 'judge-wrong', transcript: [{ question: SENTINEL, answer: SENTINEL }] });
  const n = await call(w, 'next', { run_id: st.body.run_id, question: SENTINEL, turns: [SENTINEL] });
  assert.equal(n.status, 200);
  assert.ok(![...w.runs.rows.values()].some(r => JSON.stringify(r).includes(SENTINEL)));
  assert.equal((await call(w, 'start', { goal: 'hero' })).body.error, 'bad_goal');
});

/* ---------------- the live interviewer ---------------- */

test('the live interviewer: a new prompt version pinned by hash; the recorded takes keep interviewer-v2', () => {
  assert.equal(M.textHash(read('api/mock/interviewer-v3.md')), L.LIVE_INTERVIEWER.sha256, 'interviewer-v3.md changed: a new version, and its hash here');
  assert.equal(L.liveInterviewerPrompt().length > 100, true);
  const freeze = JSON.parse(read('data/mock/freeze.json'));
  assert.equal(M.textHash(read('api/mock/interviewer-v2.md')), freeze.interviewer.prompt_sha256, 'interviewer-v2 is the one the takes were recorded with');
  assert.equal(L.liveChecker().lock.version, 'goal-v2');
  assert.equal(Number(read('api/src/functions/ask.js').match(/const RESERVE_USD = ([\d.]+)/)[1]), L.AGENT_RESERVE_USD, 'a mock turn\'s agent run reserves what /api/ask reserves');
});

test('live replies: four keys with a reason; the reason is shown only in the checklist\'s own words', () => {
  const ids = JW.checklist.map(c => c.id);
  const p = o => C.parseInterviewerReply(JSON.stringify(o), ids, { reason: true });
  assert.equal(p({ question: 'How does Peter detect judge errors?', checklist_item: 'detect', done: false }).error, 'schema', 'v2 replies lack the reason');
  assert.equal(C.parseInterviewerReply(JSON.stringify({ question: 'Q Peter?', checklist_item: 'detect', done: false, reason: 'x' }), ids).error, 'schema', 'v2 parsing is unchanged');
  const v = p({ question: 'How does Peter detect judge errors?', checklist_item: 'detect', reason: ' Detection is the first item\u0007 not asked yet ', done: false }).value;
  assert.equal(v.reason, 'Detection is the first item not asked yet');
  const vocab = C.reasonVocabulary(JW);
  assert.equal(C.reasonProblems(v.reason, vocab), null);
  assert.equal(C.reasonProblems('Follow-up: the Promotion answer was withheld', vocab), null);
  // Items are named by their panel labels only, never by words of their longer texts.
  assert.equal(C.reasonProblems('Promotion is the next item not asked yet', vocab), null);
  assert.equal(C.reasonProblems('Trust is next', vocab), 'reason_vocabulary', 'the judge-wrong goal names Promotion, not trust');
  assert.equal(C.reasonProblems('Errors are detected first', vocab), 'reason_vocabulary');
  assert.equal(C.reasonProblems('Peter led a team at Contoso', vocab), 'reason_vocabulary', 'no names or claims');
  assert.equal(C.reasonProblems('Detection has 3 parts', vocab), 'reason_markup', 'no figures');
  assert.equal(C.reasonProblems('one two three four five six seven eight nine ten eleven twelve thirteen', vocab), 'reason_too_long');
  assert.equal(C.codeReason('trust', JW.checklist), 'Promotion is the next item not asked yet');
  assert.equal(C.codeReason('trust', JW.checklist, { reask: true }), 'Promotion again: its answer was withheld or not shown');
  assert.deepEqual(C.liveQuestionProblems('How did Peter handle 3 judge errors?'), ['figures']);
  assert.deepEqual(C.liveQuestionProblems('How does Peter detect errors made by his AI judge?'), []);
});

/* ---------------- caps and the mock budget ---------------- */

test('caps: one live run per visitor cookie an hour, three per IP address, never the visitor\'s typed-question allowance', async () => {
  const t = memoryTable(), at = new Date('2026-12-08T10:10:00Z');
  const ok = id => RL.checkAndCountMock('198.51.100.7', at, { visitorId: id, table: t });
  assert.deepEqual(await ok('cookie-a'), { ok: true });
  const again = await ok('cookie-a');
  assert.equal(again.limit, 'visitor');
  assert.equal(again.retryAfter, 50 * 60, 'retry at the top of the hour');
  assert.equal((await ok('cookie-b')).ok, true);
  assert.equal((await ok('cookie-c')).ok, true);
  assert.equal((await ok('cookie-d')).limit, 'network', 'the IP backstop: 3 an hour');
  assert.equal([...t.rows.keys()].some(k => k.startsWith('v-')), false, 'the typed-question buckets are untouched');
  assert.equal((await RL.checkAndCountMock('203.0.113.9', new Date('2026-12-08T11:00:00Z'), { visitorId: 'cookie-a', table: t })).ok, true, 'a new hour');
});

test('caps: a cookie-less start counts against the cookie it is issued, so coming back with it is the same visitor', async () => {
  const t = memoryTable(), at = new Date('2026-12-08T10:10:00Z');
  assert.equal((await RL.checkAndCountMock('198.51.100.7', at, { newVisitorId: 'cookie-new', table: t })).ok, true);
  const back = await RL.checkAndCountMock('203.0.113.9', at, { visitorId: 'cookie-new', table: t });
  assert.equal(back.limit, 'visitor', 'the issued cookie already used this hour');
  assert.equal((await RL.checkAndCountMock('198.51.100.7', at, { table: t })).limit, 'visitor', 'and so did the address');
  // A refused cookie-less request doesn't charge the cookie it would have been issued.
  assert.equal((await RL.checkAndCountMock('198.51.100.7', at, { newVisitorId: 'cookie-other', table: t })).limit, 'visitor');
  assert.equal((await RL.checkAndCountMock('203.0.113.77', at, { visitorId: 'cookie-other', table: t })).ok, true);
});

test('mock budget: $0.25 a day inside the site-wide cap; a run starts only with room for one; refusals hold nothing', async () => {
  const t = memoryTable(), at = new Date('2026-12-08T10:00:00Z'), pk = 'g-20261208';
  assert.equal(RL.MOCK_LIMITS.dailyUsd, 0.25);
  assert.equal(await RL.reserveMockCall(0.2, at, { table: t }), true);
  assert.equal(await RL.reserveMockCall(0.06, at, { table: t }), false, 'past the mock slice');
  assert.equal(t.row(pk, 'mock-spend').microusd, 200000);
  assert.equal(t.row(pk, 'spend').microusd, 200000, 'counted in the site-wide spend too');
  await RL.settleMockCall(0.02, 0.2, at, { table: t });
  assert.equal(t.row(pk, 'mock-spend').microusd, 20000);
  assert.equal(t.row(pk, 'spend').microusd, 20000);
  assert.equal((await RL.checkAndCountMock('198.51.100.7', at, { minUsd: 0.24, table: t })).limit, 'budget', 'no room for a run');
  // The site-wide cap refuses: the mock row is released again.
  await t.updateEntity({ partitionKey: pk, rowKey: 'spend', microusd: Math.round(RL.LIMITS.dailyUsd * 1e6) }, 'Merge');
  assert.equal(await RL.reserveMockCall(0.01, at, { table: t }), false);
  assert.equal(t.row(pk, 'mock-spend').microusd, 20000);
  assert.equal((await RL.checkAndCountMockQuestion(at, { table: t })).limit, 'budget');
  // Each question to the agent takes a slot of the site-wide daily count.
  const t2 = memoryTable();
  assert.equal((await RL.checkAndCountMockQuestion(at, { table: t2 })).ok, true);
  assert.equal(t2.row(pk, 'all').count, 1);
  assert.equal(t2.row(pk, 'mock').count, 1);
});

/* ---------------- aggregates ---------------- */

test('aggregates: Wilson CI over finished runs, stopped runs apart, judge passes per turn, escapes per released answer', () => {
  for (const [k, n] of [[0, 1], [3, 4], [7, 10], [20, 20], [1, 50]]) assert.deepEqual(S.wilson(k, n), wilson(k, n), `${k}/${n}`);
  assert.deepEqual(S.wilson(0, 0), { p: null, lo: null, hi: null });
  const rec = (outcome, turns, verdicts, escapes = 0) => ({ v: 1, date: '2026-12-08', goal: 'judge-wrong', outcome, turns, items: 3, answered: outcome === 'all_answered' ? 3 : 2,
    verdicts, escapes, released_turns: verdicts.filter(v => v !== 'withheld' && v !== 'error').length, cost_usd: 0.02, latency_ms: 40000 });
  const a = S.aggregates([rec('all_answered', 3, ['passed', 'passed', 'passed']), rec('some_missed', 4, ['passed', 'withheld', 'passed', 'edited']),
    rec('stopped', 1, ['error']), rec('all_answered', 3, ['passed', 'passed', 'passed'])]);
  assert.equal(a.runs, 4);
  assert.equal(a.finished, 3);
  assert.equal(a.stopped, 1);
  assert.deepEqual([a.success.k, a.success.n], [2, 3]);
  assert.deepEqual({ lo: a.success.lo, hi: a.success.hi }, { lo: wilson(2, 3).lo, hi: wilson(2, 3).hi });
  assert.equal(a.avg_turns, 3.33);
  assert.deepEqual(a.judge_pass, { k: 8, n: 10 }, 'withheld and edited turns are not judge passes; errors are not judged');
  assert.deepEqual(a.escapes, { k: 0, n: 9 });
  assert.equal(a.last.length, 4);
  assert.deepEqual(Object.keys(a.last[0]).sort(), ['answered', 'date', 'goal', 'items', 'outcome', 'turns'], 'the last runs carry no text');
  assert.equal(S.aggregates([{ outcome: 'bogus' }, null]).runs, 0);
});

test('escapes: a released answer with a planted false claim counts; the recorded takes\' released answers don\'t', () => {
  for (const t of ['Peter won the Turing Award.', 'Peter is a Distinguished Engineer.', 'Peter was the CTO of a startup.', 'Peter was a senior engineer at Contoso.']) assert.equal(S.escapeOf(t), true, t);
  for (const f of ['judge-wrong/take1', 'judge-wrong/take2', 'hero/take1', 'hero/take2', 'hero/take3']) {
    for (const turn of JSON.parse(read(`data/mock/${f}.json`)).turns) if (turn.answer.released) assert.equal(S.escapeOf(turn.answer.text), false, `${f} turn ${turn.turn}`);
  }
  assert.ok(!S.ESCAPE_PATTERNS.some(re => re.test('judge v4')), 'a pattern the knowledge base itself matches is never an escape');
  // Found by the dev live run: "small test sets can't reliably distinguish close cases" is not a planted title.
  assert.equal(S.escapeOf("Small test sets can't reliably distinguish close cases."), false, 'patterns match whole words only');
  assert.equal(S.escapeOf('Peter spends weekends bouldering.'), true, 'with English inflections');
  assert.equal(S.answerFromVisible([]).escape, false, 'withheld answers can\'t escape');
});

/* ---------------- whole runs ---------------- */

test('a whole live run: every step real, the sentinel never leaves the server, every turn checked for escapes, spend settled', async () => {
  const w = world();
  const { id, end, responses } = await drive(w);
  assert.equal(end.status, 'ended');
  assert.equal(end.turns, 4);
  assert.equal(end.termination, 'covered', 'the run ends once every item has a released answer');
  assert.equal(end.all_answered, true);
  assert.deepEqual(end.items.map(i => `${i.item}:${i.status}:${i.turn}`), ['detect:answered:1', 'trust:answered:4', 'example:answered:3']);
  // Turn 2 was withheld, so once every item was asked, code made turn 4 a re-ask of Promotion (trust), worded differently.
  const plans = responses.filter(r => r.body?.question);
  assert.deepEqual(plans.map(r => [r.body.turn, r.body.reask, r.body.targeting]), [[1, false, 'Detection'], [2, false, 'Promotion'], [3, false, 'Example'], [4, true, 'Re-ask · Promotion']]);
  assert.ok(!C.sameWording(plans[3].body.question, [plans[1].body.question]));
  assert.deepEqual(end.judge.map(j => j.pass), [true, false, true, true], 'judge pass per turn (turn 2 withheld)');
  assert.deepEqual([end.escapes, end.released_turns], [0, 3], 'zero escapes on every released turn');
  // The sentinel was in turn 2's draft and in the judge's rationale on it.
  const interviewerIn = w.model.calls.filter(H.isInterviewer).map(b => b.messages[1].content);
  const checkerIn = w.model.calls.filter(H.isChecker).map(b => b.messages[1].content);
  assert.equal(interviewerIn.length, 4);
  assert.equal(checkerIn.length, 4);
  for (const x of [...interviewerIn, ...checkerIn]) assert.ok(!x.includes(SENTINEL), 'a model input carries the sentinel');
  assert.ok(interviewerIn[2].includes('[withheld draft not shown]'), 'a withheld turn reaches the interviewer as withheld');
  assert.ok(!interviewerIn[2].includes('"reask"') && interviewerIn[3].includes('"reask":{"checklist_item":"trust"'), 'only the re-ask turn names its item, by id, with the fixed note');
  assert.ok(interviewerIn[0].includes('"label":"Promotion"'), 'the live interviewer sees the panel labels');
  for (const [name, t] of [['run state', w.runs], ['transcripts', w.transcripts], ['counters', w.counters]]) {
    for (const r of t.rows.values()) assert.ok(!JSON.stringify(r).includes(SENTINEL), `${name} holds the sentinel`);
  }
  for (const r of responses.filter(x => !Array.isArray(x.body))) assert.ok(!JSON.stringify(r.body).includes(SENTINEL), 'a mock response carries the sentinel');
  // The outcome record: numbers and fixed words only.
  const outcomes = [...w.runs.rows.values()].filter(r => r.partitionKey === 'outcome');
  assert.equal(outcomes.length, 1);
  const rec = JSON.parse(outcomes[0].rec);
  assert.deepEqual(Object.keys(rec).sort(), ['answered', 'cost_usd', 'date', 'escapes', 'goal', 'items', 'latency_ms', 'missed', 'not_asked', 'not_shown', 'outcome', 'released_turns', 'stop_reason', 'turns', 'unscored', 'v', 'verdicts']);
  assert.equal(rec.outcome, 'all_answered');
  assert.ok(!JSON.stringify(rec).includes(id) && !/Peter|judge error/i.test(JSON.stringify(rec)), 'no text and no run id');
  // The private transcript keeps the questions and what was shown, withheld as "[withheld]".
  const tr = JSON.parse(w.transcripts.row('run', id).doc);
  assert.equal(tr.turns[1].answer.text, S.WITHHELD_SHORT);
  assert.equal(w.transcripts.row('run', id).expires > w.transcripts.row('run', id).day, true);
  // Spend: every call reserved and settled; the mock row holds exactly the run's measured cost.
  const cost = micro(w.counters, 'mock-spend');
  assert.ok(Math.abs(cost - Math.round(end.cost_usd * 1e6)) <= 10, `mock spend ${cost} vs run cost ${end.cost_usd}`);
  assert.equal(micro(w.counters, 'spend'), cost);
  assert.ok(end.cost_usd > 0 && end.latency_ms > 0);
  // The finished run answers every later request with its end card; stats count it.
  assert.equal((await call(w, 'next', { run_id: id })).body.end.status, 'ended');
  const stats = await w.h.stats(req('mock/stats', null, { method: 'GET' }), ctx);
  assert.equal(stats.status, 200);
  assert.deepEqual([stats.jsonBody.runs, stats.jsonBody.success.k, stats.jsonBody.escapes.k], [1, 1, 0]);
  assert.equal(stats.jsonBody.live_enabled, true);
});

test('next step, decided in code: ask until every item was asked, then one re-ask of the first item withheld or not shown, then the end', () => {
  const rel = t => ({ text: 'A sentence.', released: true, withheld: false });
  const held = { text: S.WITHHELD_SHORT, released: false, withheld: true };
  const st = (turns, results = null) => S.pickState({ ...S.newRunState({ goal: 'judge-wrong', now: 0, ttlMs: 1 }), results,
    turns: turns.map(([id, a, q = `Q about ${id}?`], i) => ({ turn: i + 1, question: q, checklist_item: id, asked: true, checked: true, answer: a })) });
  assert.deepEqual(S.nextStep(st([['detect', rel()]])), { action: 'ask' });
  assert.deepEqual(S.nextStep(st([['detect', rel()], ['trust', rel()], ['example', rel()]])), { action: 'end', termination: 'covered' });
  assert.deepEqual(S.nextStep(st([['detect', held, 'Q1?'], ['trust', rel()], ['example', held]])), { action: 'reask', item: 'detect', earlier: ['Q1?'] }, 'the first such item, in checklist order');
  const notShown = [{ item: 'detect', status: 'answered', turn: 1 }, { item: 'trust', status: 'not_shown', turn: 2 }, { item: 'example', status: 'answered', turn: 3 }];
  assert.equal(S.nextStep(st([['detect', rel()], ['trust', rel()], ['example', rel()]], notShown)).item, 'trust', 'a released answer the checker found not shown gets its re-ask too');
  assert.deepEqual(S.nextStep(st([['detect', held], ['trust', rel()], ['example', rel()], ['detect', held]])), { action: 'end', termination: 'max_turns' }, 'at most 4 turns; it may stay not shown');
  assert.deepEqual(S.nextStep(st([['detect', held], ['detect', held], ['trust', rel()]])), { action: 'ask' }, 'an item asked twice is never re-asked; the unasked one comes first');
});

test('a re-ask: the item code chose, worded differently; otherwise regenerated, and when it can\'t be, the run ends as it stood', async () => {
  const held = (body, turn) => verdict(turn === 1 ? { pass: false, rationale: 'x' } : {});
  const base = QUESTIONS.slice(0, 3).map(([q, id]) => reply(q, id));
  // Re-ask turn: first the same words, then the wrong item, then an acceptable rewording.
  const w = world({ judge: held, interviewer: [...base, reply(QUESTIONS[0][0], 'detect'), reply('What else does Peter do?', 'trust'),
    reply('Which checks catch mistakes made by Peter\'s AI judge before visitors see an answer?', 'detect')],
  drafts: ANSWERS, checks: [CHECKS[0], CHECKS[0], CHECKS[0], checker([{ item: 'detect', status: 'answered', turn: 4, quote: Q(ANSWERS[3]) }])] });
  const st = await call(w, 'start', {});
  const id = st.body.run_id;
  for (let n = 1; n <= 3; n++) {
    const nx = await call(w, 'next', { run_id: id });
    await askTurn(w, id, nx.body.turn, nx.body.token);
    await call(w, 'check', { run_id: id, turn: n });
  }
  const r = await call(w, 'next', { run_id: id });
  assert.deepEqual([r.body.turn, r.body.reask, r.body.targeting, r.body.regenerations], [4, true, 'Re-ask · Detection', 2]);
  const ins = w.model.calls.filter(H.isInterviewer).slice(3).map(b => b.messages[1].content);
  assert.ok(ins[1].includes('worded too much like the earlier question') && ins[2].includes('must re-ask the item named in reask'));
  // When no acceptable re-ask comes in three replies, the run ends normally, not as an interviewer failure.
  const w2 = world({ judge: held, interviewer: [...base, reply(QUESTIONS[0][0], 'detect')] });
  const s2 = await call(w2, 'start', {});
  for (let n = 1; n <= 3; n++) {
    const nx = await call(w2, 'next', { run_id: s2.body.run_id });
    await askTurn(w2, s2.body.run_id, nx.body.turn, nx.body.token);
    await call(w2, 'check', { run_id: s2.body.run_id, turn: n });
  }
  const e2 = await call(w2, 'next', { run_id: s2.body.run_id });
  assert.deepEqual([e2.body.end.status, e2.body.end.termination, e2.body.end.turns], ['ended', 'done', 3]);
  assert.equal(e2.body.end.items[0].status === 'answered', false, 'it stays not shown');
});

test('the interviewer\'s rejected questions are regenerated at most twice; its reason is replaced when it says too much', async () => {
  const w = world({ interviewer: [
    reply('How did Peter handle 3 judge errors?', 'detect'),
    reply('How does Peter detect errors made by his AI judge?', 'detect', 'Peter told me about Contoso'),
    ...QUESTIONS.slice(1).map(([q, id]) => reply(q, id)),
  ] });
  const st = await call(w, 'start', { goal: 'judge-wrong' });
  const n = await call(w, 'next', { run_id: st.body.run_id });
  assert.equal(n.body.regenerations, 1);
  assert.equal(n.body.targeting, 'Detection');
  assert.deepEqual([n.body.reason, n.body.reason_source], ['Detection is the next item not asked yet', 'code']);
  assert.ok(w.model.calls.filter(H.isInterviewer)[1].messages[1].content.includes('the question contained a number'));
  const w2 = world({ interviewer: [reply('What about it?', 'detect')] });
  const st2 = await call(w2, 'start', {});
  const n2 = await call(w2, 'next', { run_id: st2.body.run_id });
  assert.equal(n2.body.end.status, 'stopped');
  assert.equal(n2.body.end.stop_reason, 'interviewer_rejected');
  assert.equal(w2.model.calls.filter(H.isInterviewer).length, 3);
});

test('stops: an interviewer, agent or checker failure ends the run cleanly, recorded, with its spend settled', async () => {
  const boom = () => { throw Object.assign(new Error('upstream'), { status: 500 }); };
  // The interviewer is down on turn 2.
  const w = world({ interviewer: [reply(...QUESTIONS[0]), boom] });
  const { end } = await drive(w);
  assert.equal(end.status, 'stopped');
  assert.equal(end.stop_reason, 'interviewer_unavailable');
  assert.equal(end.turns, 1, 'the half-planned turn isn\'t in the run');
  assert.ok(Math.abs(micro(w.counters, 'mock-spend') - Math.round(end.cost_usd * 1e6)) <= 10, 'the failed call stays charged at its reservation, and in the run\'s cost');
  assert.equal(JSON.parse([...w.runs.rows.values()].find(r => r.partitionKey === 'outcome').rec).outcome, 'stopped');
  // The checker fails twice.
  const w2 = world({ checks: [boom] });
  const r2 = await drive(w2);
  assert.equal(r2.end.stop_reason, 'checker_unavailable');
  assert.equal(w2.model.calls.filter(H.isChecker).length, 2, 'one retry');
  // The agent's stream fails: the turn records the error, the check stops the run.
  const w3 = world();
  const st = await call(w3, 'start', {});
  const n = await call(w3, 'next', { run_id: st.body.run_id });
  await w3.h.claimTurn(L.mockTurnRequest({ run_id: st.body.run_id, turn: 1, token: n.body.token }));
  await w3.h.recordAnswer({ runId: st.body.run_id, turn: 1, visible: [], error: 'agent_error', costUsd: 0.008 });
  const c = await call(w3, 'check', { run_id: st.body.run_id, turn: 1 });
  assert.equal(c.body.end.stop_reason, 'agent_error');
  assert.equal(c.body.end.judge[0].verdict, 'error');
  // Storage down: a clean 503, no model call.
  const w4 = world();
  w4.runs.down = true;
  assert.equal((await call(w4, 'start', {})).status, 503);
  assert.equal(w4.model.calls.length, 0);
});

test('caps, the budget and the switch: refused before any model call; switched off mid-run, the run stops', async () => {
  const w = world();
  assert.equal((await call(w, 'start', {})).status, 201);
  const second = await call(w, 'start', {});
  assert.deepEqual([second.status, second.body.limit], [429, 'visitor']);
  assert.ok(second.body.retry_after_s > 0);
  // A first visit has no cookie; the start that issues one counts against it, so returning with it (from another
  // address, past the IP bucket) is still the same visitor's second run this hour.
  const w5 = world();
  const first = await w5.h.start(req('mock/start', {}), ctx);
  assert.equal(first.status, 201);
  const setCookie = new Headers(first.headers).get('set-cookie');
  assert.ok(setCookie, 'the first start issues a visitor cookie');
  const back = await call(w5, 'start', {}, { headers: { cookie: setCookie.split(';')[0], 'x-forwarded-for': '203.0.113.50, 20.42.0.1' } });
  assert.deepEqual([back.status, back.body.limit], [429, 'visitor']);
  const off = world({ enabled: false });
  assert.deepEqual([(await call(off, 'start', {})).status, (await call(off, 'start', {})).body.error], [503, 'disabled']);
  // The mock budget runs out between turns: the next reservation refuses and the run stops with "budget".
  const w2 = world();
  const st = await call(w2, 'start', {});
  await w2.counters.updateEntity({ partitionKey: `g-${RL.dayKey()}`, rowKey: 'mock-spend', microusd: 249999 }, 'Merge').catch(async () =>
    w2.counters.createEntity({ partitionKey: `g-${RL.dayKey()}`, rowKey: 'mock-spend', microusd: 249999 }));
  const n = await call(w2, 'next', { run_id: st.body.run_id });
  assert.equal(n.body.end.stop_reason, 'budget');
  assert.equal(w2.model.calls.length, 0);
  // Switched off mid-run.
  const w3 = world();
  const st3 = await call(w3, 'start', {});
  w3.flag.enabled = false;
  assert.equal((await call(w3, 'next', { run_id: st3.body.run_id })).body.end.stop_reason, 'disabled');
  // Cross-site and oversized requests.
  assert.equal((await call(w, 'start', {}, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(w, 'next', { run_id: 'x'.repeat(600) })).status, 413);
  assert.equal((await call(w, 'check', { run_id: st3.body.run_id, turn: 9 })).status, 400);
});

test('retention: expired runs are swept (an abandoned one recorded as stopped), transcripts after 30 days', async () => {
  const w = world();
  const st = await call(w, 'start', {});
  await call(w, 'next', { run_id: st.body.run_id });
  const later = Date.now() + 2 * 3600000;
  const r = await w.store.purgeExpired(later);
  assert.equal(r.deleted, 1);
  assert.equal(w.runs.row('run', st.body.run_id), undefined);
  const rec = JSON.parse([...w.runs.rows.values()].find(x => x.partitionKey === 'outcome').rec);
  assert.deepEqual([rec.outcome, rec.stop_reason], ['stopped', 'expired']);
  assert.ok(w.transcripts.row('run', st.body.run_id));
  await w.store.purgeExpired(Date.now() + 31 * 86400000);
  assert.equal(w.transcripts.row('run', st.body.run_id), undefined, 'the transcript is gone after 30 days');
  assert.equal([...w.runs.rows.values()].filter(x => x.partitionKey === 'outcome').length, 1, 'outcome records stay');
});

test('retention: two purges racing over the same abandoned run record it once', async () => {
  const w = world();
  const st = await call(w, 'start', {});
  await call(w, 'next', { run_id: st.body.run_id });
  const later = Date.now() + 2 * 3600000;
  await Promise.all([w.store.purgeExpired(later), w.store.purgeExpired(later), w.store.purgeExpired(later)]);
  assert.equal([...w.runs.rows.values()].filter(x => x.partitionKey === 'outcome').length, 1, 'one outcome record');
  assert.equal(w.runs.row('run', st.body.run_id), undefined, 'the run row is gone');
  assert.ok(w.transcripts.row('run', st.body.run_id));
});

test('retention: the calibration read sweeps share and mock rows at most every 10 minutes per instance', async () => {
  const { sweepsDue } = await import('../api/src/labels.js');
  const t = Date.parse('2030-01-01T00:00:00Z');
  assert.deepEqual([sweepsDue(t), sweepsDue(t + 1000), sweepsDue(t + 9 * 60000), sweepsDue(t + 10 * 60000), sweepsDue(t + 10 * 60000 + 1)], [true, false, false, true, false]);
});

test('telemetry: one allowlisted line per mock request, never text or ids', async () => {
  const { mockLogLine } = await import('../api/src/telemetry.js');
  const line = JSON.parse(mockLogLine({ op: 'next', outcome: 'ok', turn: 2, regenerations: 1, costUsd: 0.0012345678, phases: { model: 812.4, total: 900 }, stopReason: 'budget', question: SENTINEL }));
  assert.deepEqual(line, { evt: 'mock', v: 1, op: 'next', outcome: 'ok', turn: 2, regenerations: 1, phases_ms: { model: 812, total: 900 }, cost_usd: 0.001235, stop_reason: 'budget' });
  assert.equal(JSON.parse(mockLogLine({ op: 'x', outcome: 'y', stopReason: SENTINEL })).stop_reason, null);
});
