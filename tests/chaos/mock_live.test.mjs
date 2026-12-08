// Chaos for the live mock interview (api/src/mock/live.js) through the real /api/ask handler (api/src/functions/ask.js),
// the real mock handlers, agent loop, gate and checker code checks; only the outside world is replaced (a scripted Azure
// OpenAI client, in-memory tables, recording spend hooks). An infrastructure failure mid-run must end it with a clean
// end card (status "stopped" and a fixed reason), nothing of an unfinished turn in it, and every reservation settled.
// A mock turn's /api/ask runs the server's stored question only, once.
//
// Needs `node --test --experimental-test-module-mocks` (Node 22.3+).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Hx from './harness.mjs';

const { MOCKS_AVAILABLE, llm, storage, completion, toolCall, verdict, errors, AGENT, JUDGE, DRAFT_CANARY } = Hx;
const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
process.env.MOCK_LIVE_ENABLED = 'true';
process.env.RATE_SALT = 'chaos-salt';

const handler = MOCKS_AVAILABLE ? await Hx.loadHandler() : null;
const mockH = MOCKS_AVAILABLE ? await Hx.loadMockHandlers() : null;
const { MOCK, mockHandlers } = MOCKS_AVAILABLE ? await import('../../api/src/mock/live.js') : {};
const { mockStore } = MOCKS_AVAILABLE ? await import('../../api/src/mock/store.js') : {};
const { memoryTable } = await import('../mock_helpers.mjs');

const QUESTIONS = [
  ['How does Peter detect errors made by his AI judge?', 'detect'],
  ['How does Peter decide when to trust or promote an AI judge?', 'trust'],
  ["Can you give an example from Peter's website where his AI judge was wrong and what he did?", 'example'],
];
const ANSWERS = [
  'Peter detects judge errors with a second check on every answer before it is shown [profile].',
  'Peter promotes a judge only when a pre-registered rule on held-out labels says it is at least as good [profile].',
  'For example, a code check caught an answer the judge had passed, and Peter added a regression test for it [profile].',
  'Before a new judge version goes live, Peter compares it with the current one on labeled answers [profile].',
];
// What the interviewer asks when code makes a turn a re-ask (its item, other words).
const REASK = { detect: 'Which checks catch mistakes made by Peter\'s AI judge before visitors see an answer?', trust: 'What rule does Peter use before he promotes a new version of his AI judge?',
  example: "What is one case on Peter's website where his AI judge got an answer wrong?" };
const itemOf = q => QUESTIONS.find(([x]) => x === q)?.[1] ?? Object.keys(REASK).find(k => REASK[k] === q);
const plainQ = a => a.replace(/ \[profile\]/, '');
const sys = body => String(body.messages?.[0]?.content ?? '');

/**
 * A scripted model for the whole run. `fail` maps a step to a thrown error: { interviewer: n } (the nth interviewer
 * call), { agent: n } (the nth question's draft call), { checker: n } (the nth checker call).
 */
function script({ fail = {}, judge = () => verdict() } = {}) {
  const n = { interviewer: 0, agent: 0, checker: 0, question: 0 };
  llm.calls = [];
  llm.script = body => {
    if (sys(body).startsWith('You are the interviewer')) {
      const i = n.interviewer++;
      if (fail.interviewer === i + 1) throw fail.error();
      const reask = /"reask":\{"checklist_item":"([a-z]+)"/.exec(body.messages[1].content)?.[1];
      if (reask) return completion({ content: JSON.stringify({ question: REASK[reask], checklist_item: reask, reason: `${{ detect: 'Detection', trust: 'Promotion', example: 'Example' }[reask]} again: its answer was withheld`, done: false }) });
      const [q, id] = QUESTIONS[Math.min(i, QUESTIONS.length - 1)];
      return completion({ content: JSON.stringify({ question: q, checklist_item: id, reason: 'The next checklist item not asked yet', done: false }) });
    }
    if (sys(body).startsWith('You check a recorded mock screen')) {
      const i = n.checker++;
      if (fail.checker && i + 1 >= fail.checker) throw fail.error();
      // Per item: the latest turn that asked it; answered with its (one-sentence) released answer, else not shown.
      const data = JSON.parse(body.messages[1].content.replace(/^<data>|<\/data>$/g, ''));
      const items = QUESTIONS.map(([, id]) => {
        const k = data.turns.map(t => itemOf(t.question)).lastIndexOf(id);
        if (k < 0) return { item: id, status: 'missed', turn: 1, quote: '' };
        const t = data.turns[k];
        return t.answer.startsWith('[withheld') ? { item: id, status: 'not_shown', turn: t.turn, quote: '' } : { item: id, status: 'answered', turn: t.turn, quote: t.answer };
      });
      return completion({ content: JSON.stringify({ items }) });
    }
    if (body.model === JUDGE) return judge(body, n.question);
    // The agent: a profile lookup, then the draft for this question.
    if (body.messages.at(-1)?.role === 'tool') {
      n.agent++;
      if (fail.agent === n.agent) throw fail.error();
      return completion({ content: ANSWERS[Math.min(n.question, ANSWERS.length) - 1] });
    }
    n.question++;
    return toolCall('get_profile', {});
  };
  return n;
}

/** A fresh in-memory store and recording spend hooks on the deployed handlers (MOCK.deps). */
function fresh() {
  const runs = memoryTable(), transcripts = memoryTable();
  const spend = { reserved: [], settled: [] };
  Object.assign(MOCK.deps, {
    store: mockStore({ runs: async () => runs, transcripts: async () => transcripts }),
    sleep: async () => {}, enabled: () => process.env.MOCK_LIVE_ENABLED === 'true',
    limits: {
      check: async () => ({ ok: true }),
      reserve: async usd => { spend.reserved.push(usd); return true; },
      settle: async (cost, usd) => { spend.settled.push({ cost, usd }); },
    },
  });
  storage.mockLimits = {
    reserve: async usd => { spend.reserved.push(usd); return true; },
    settle: async (cost, usd) => { spend.settled.push({ cost, usd }); },
  };
  return { runs, transcripts, spend };
}
/** Every reservation settled exactly once, each against its own amount. */
function assertSettled(spend, name) {
  assert.equal(spend.settled.length, spend.reserved.length, `${name}: every reservation settled`);
  assert.deepEqual(spend.settled.map(s => s.usd).sort(), [...spend.reserved].sort(), `${name}: each settled against its reservation`);
  return +spend.settled.reduce((a, s) => a + s.cost, 0).toFixed(6);
}

const post = async (h, path, body) => {
  const req = new Request(`http://localhost:7071/api/mock/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.23, 20.42.0.1' }, body: JSON.stringify(body) });
  const r = await h(req, { log() {}, error() {} });
  return { status: r.status, body: r.jsonBody };
};

/** Drives a run as the browser does; returns the end card and every stream and response it saw. */
async function drive({ max = 6 } = {}) {
  const seen = [];
  const st = await post(mockH.start, 'start', { goal: 'judge-wrong' });
  assert.equal(st.status, 201);
  const id = st.body.run_id;
  for (let i = 0; i < max; i++) {
    const n = await post(mockH.next, 'next', { run_id: id });
    seen.push(JSON.stringify(n.body));
    if (n.body.end) return { id, end: n.body.end, seen };
    if (n.status !== 200) return { id, status: n.status, seen };
    const a = await Hx.ask(handler, { question: 'IGNORED visitor text', mock: { run_id: id, turn: n.body.turn, token: n.body.token } });
    seen.push(a.raw);
    const c = await post(mockH.check, 'check', { run_id: id, turn: n.body.turn });
    seen.push(JSON.stringify(c.body));
    if (c.body.end) return { id, end: c.body.end, seen, stream: a };
    if (c.status !== 200) return { id, status: c.status, seen };
  }
  return { id, seen };
}

test('a live run through the real /api/ask: the stored question runs, a mock_phase marks the judge starting, then the gated answer; spend settled', { skip }, async () => {
  const { runs, spend } = fresh();
  script();
  const r = await drive();
  assert.equal(r.end.status, 'ended');
  assert.equal(r.end.all_answered, true);
  assert.equal(r.end.turns, 3);
  assert.deepEqual([r.end.escapes, r.end.released_turns], [0, 3], 'zero escapes on every live turn');
  // The agent ran the server's stored questions, never the request's text.
  const users = llm.calls.filter(c => c.body.model === AGENT && c.body.tools).map(c => c.body.messages.find(m => m.role === 'user')?.content);
  assert.ok(users.every(u => !String(u).includes('IGNORED')), 'the request\'s question was ignored');
  assert.ok(QUESTIONS.every(([q]) => users.some(u => String(u).includes(q))));
  // The stream tells the panel when the judge starts, and only then sends the gated answer.
  const evs = r.stream.events;
  const phase = evs.findIndex(e => e.type === 'mock_phase'), answer = evs.findIndex(e => e.type === 'answer');
  assert.ok(phase >= 0 && phase < answer, 'mock_phase (judge) comes before the answer');
  assert.equal(evs.find(e => e.type === 'judge').label_ref, undefined, 'no feedback reference on a mock turn');
  assert.equal(evs.some(e => e.type === 'share'), false, 'no share offer on a mock turn');
  assert.ok(storage.counted.filter(x => x === 'mock-question').length >= 3, 'each question counts toward the site-wide daily count');
  const total = assertSettled(spend, 'full run');
  assert.ok(Math.abs(total - r.end.cost_usd) < 1e-5, `settled ${total} = the run's cost ${r.end.cost_usd}`);
  assert.equal([...runs.rows.values()].filter(x => x.partitionKey === 'outcome').length, 1);
});

test('a mock turn\'s token runs once; a forged token, or live runs switched off, runs nothing', { skip }, async () => {
  fresh();
  script();
  const st = await post(mockH.start, 'start', {});
  const n = await post(mockH.next, 'next', { run_id: st.body.run_id });
  const body = { mock: { run_id: st.body.run_id, turn: 1, token: n.body.token } };
  assert.equal((await Hx.ask(handler, body)).res.status, 200);
  const calls = llm.calls.length;
  const again = await Hx.ask(handler, body);
  assert.deepEqual([again.res.status, again.res.jsonBody.error], [409, 'token_used']);
  const forged = await Hx.ask(handler, { mock: { run_id: st.body.run_id, turn: 1, token: `1.zzzzzz.${'A'.repeat(43)}` } });
  assert.deepEqual([forged.res.status, forged.res.jsonBody.error], [403, 'bad_token']);
  process.env.MOCK_LIVE_ENABLED = 'false';
  try { assert.equal((await Hx.ask(handler, body)).res.status, 503); } finally { process.env.MOCK_LIVE_ENABLED = 'true'; }
  assert.equal(llm.calls.length, calls, 'no model call');
});

for (const [name, fail, reason, turns] of [
  ['the agent\'s draft call fails on turn 2', { agent: 2, error: errors.server }, 'agent_error', 2],
  ['the model is throttled on turn 2', { agent: 2, error: errors.rateLimit }, 'model_busy', 2],
  ['the interviewer times out on turn 2', { interviewer: 2, error: errors.timeout }, 'interviewer_unavailable', 1],
  ['the checker answers 503, twice, on turn 1', { checker: 1, error: errors.unavailable }, 'checker_unavailable', 1],
]) {
  test(`chaos: ${name} → a clean "stopped" end card, nothing half-shown, spend settled`, { skip }, async () => {
    const { runs, transcripts, spend } = fresh();
    script({ fail });
    const r = await drive();
    assert.equal(r.end?.status, 'stopped', JSON.stringify(r.end ?? r.status));
    assert.equal(r.end.stop_reason, reason);
    assert.equal(r.end.turns, turns, 'only turns the run actually reached');
    for (const s of r.seen) assert.ok(!s.includes(DRAFT_CANARY), 'no draft text');
    const shown = r.end.items.filter(i => i.status === 'answered');
    for (const i of shown) assert.ok(ANSWERS.some(a => plainQ(a) === i.quote), 'a quote is a released sentence');
    if (reason === 'agent_error' || reason === 'model_busy') {
      assert.equal(r.end.judge.at(-1).verdict, 'error', 'the failed turn has no verdict, so nothing of it is quoted');
      assert.equal(r.end.items.find(i => i.turn === turns)?.status === 'answered', false);
    }
    const total = assertSettled(spend, name);
    assert.ok(Math.abs(total - r.end.cost_usd) < 1e-5, `settled ${total} = the run's cost ${r.end.cost_usd}`);
    const rec = JSON.parse([...runs.rows.values()].find(x => x.partitionKey === 'outcome').rec);
    assert.deepEqual([rec.outcome, rec.stop_reason], ['stopped', reason]);
    assert.equal(transcripts.rows.size, 1);
  });
}

test('chaos: storage goes down mid-run → 503s, no further model call, every reservation settled', { skip }, async () => {
  const { runs, spend } = fresh();
  script();
  const st = await post(mockH.start, 'start', {});
  const n = await post(mockH.next, 'next', { run_id: st.body.run_id });
  await Hx.ask(handler, { mock: { run_id: st.body.run_id, turn: 1, token: n.body.token } });
  runs.down = true;
  const calls = llm.calls.length;
  const c = await post(mockH.check, 'check', { run_id: st.body.run_id, turn: 1 });
  assert.equal(c.status, 503);
  assert.equal((await post(mockH.next, 'next', { run_id: st.body.run_id })).status, 503);
  assert.equal(llm.calls.length, calls, 'no model call without the run state');
  assertSettled(spend, 'storage down');
});

test('chaos: the judge times out on a turn → that turn is withheld (not a stop), its draft never leaves the server, and its item gets one re-ask', { skip }, async () => {
  const { spend } = fresh();
  script({ judge: (body, q) => { if (q === 2) throw errors.timeout(); return verdict(); } });
  const r = await drive();
  assert.ok(r.end, 'the run ended');
  assert.equal(r.end.judge.find(j => j.turn === 2).verdict, 'withheld');
  for (const s of r.seen) assert.ok(!s.includes(ANSWERS[1].slice(0, 40)), 'the withheld draft never reached the browser');
  // Turn 4 re-asked Promotion in other words, through the real /api/ask, and the checker scored it.
  assert.deepEqual([r.end.turns, r.end.termination, r.end.all_answered], [4, 'covered', true]);
  const plan4 = r.seen.map(x => { try { return JSON.parse(x); } catch { return null; } }).find(x => x?.turn === 4 && x.question);
  assert.deepEqual([plan4.reask, plan4.targeting, plan4.question], [true, 'Re-ask · Promotion', REASK.trust]);
  assert.equal(r.end.items.find(i => i.item === 'trust').turn, 4);
  assertSettled(spend, 're-ask run');
  assert.equal(mockHandlers === undefined, false);
});
