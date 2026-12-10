// The live mock interview's pure parts (js/mock-live-model.js): the goal verdict, the fallback's label, "This run vs. all
// live runs", the recorded fallback's steps and timings, the typing effect's pacing and Copy summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const L = await import('../js/mock-live-model.js');
const M = await import('../js/mock-model.js');
const json = p => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const TAKE = json('data/mock/judge-wrong/take2.json');
const REVIEW = json('data/mock/review.json')['judge-wrong/take2'];
const item = (id, status, turn = 1) => ({ item: id, label: id, status, turn, quote: '' });

test('the goal verdict: all answered, the counts otherwise, or why the run stopped', () => {
  assert.equal(L.verdictHeadline({ status: 'ended', items: [item('a', 'answered'), item('b', 'answered'), item('c', 'answered')] }), 'All 3 questions answered');
  assert.equal(L.verdictHeadline({ status: 'ended', items: [item('a', 'answered'), item('b', 'answered'), item('c', 'missed')] }), '2 answered · 1 missed');
  assert.equal(L.verdictHeadline({ status: 'ended', items: [item('a', 'answered'), item('b', 'not_shown'), item('c', 'not_asked')] }), '1 answered · 1 not shown · 1 not asked');
  assert.equal(L.verdictHeadline({ status: 'stopped', stop_message: 'the checker was unavailable', items: [] }), 'This run stopped: the checker was unavailable.');
  assert.equal(L.verdictHeadline({ status: 'stopped', items: [] }), 'This run stopped: the service was unavailable.');
});

test('the fallback label: the hourly caps say when, the daily caps and the switch say tomorrow', () => {
  assert.equal(L.fallbackLabel({ error: 'rate_limited', limit: 'visitor', retry_after_s: 1490 }, 429), 'Recorded run · live runs resume in about 25 min');
  assert.equal(L.fallbackLabel({ error: 'rate_limited', limit: 'network', retry_after_s: 20 }, 429), 'Recorded run · live runs resume in about 1 min');
  assert.equal(L.fallbackLabel({ error: 'rate_limited', limit: 'budget', retry_after_s: 40000 }, 429), 'Recorded run · live runs resume tomorrow');
  assert.equal(L.fallbackLabel({ error: 'rate_limited', limit: 'global', retry_after_s: 4000 }, 429), 'Recorded run · live runs resume tomorrow');
  assert.equal(L.fallbackLabel({ error: 'disabled' }, 503), 'Recorded run · live runs resume tomorrow');
  assert.equal(L.fallbackLabel(null, null), "Recorded run · live runs aren't available right now");
});

test('"This run vs. all live runs": goal success with its Wilson CI and n, turns, judge passes, escapes; stopped runs apart', () => {
  const lines = L.statsLines({ runs: 6, finished: 5, stopped: 1, success: { k: 4, n: 5, lo: 0.3755, hi: 0.9638 }, avg_turns: 3.2, judge_pass: { k: 15, n: 16 }, escapes: { k: 0, n: 15 } });
  assert.deepEqual(lines.map(l => `${l.label}: ${l.value}`), [
    'Goal success: 4 of 5 runs (80%, 95% CI 38–96%)', 'Average turns: 3.2', 'Judge passes: 15 of 16 turns (94%)', 'Escapes: 0 of 15', 'Stopped by an outage or a limit: 1 (not scored)',
  ]);
  assert.equal(L.statsLines({ runs: 0, success: { k: 0, n: 0 }, judge_pass: { k: 0, n: 0 }, escapes: null, stopped: 0 }), null);
  assert.equal(L.statsLines(null), null);
  assert.deepEqual(L.runLine({ date: '2026-12-08', goal: 'judge-wrong', outcome: 'some_missed', turns: 4, answered: 2, items: 3 }), { date: '2026-12-08', goal: 'judge-wrong', outcome: '2 of 3 answered', turns: 4 });
});

test('the recorded fallback: the take\'s own questions, targets and recorded timings; checklist states from the review', () => {
  const cls = M.classificationsOf(TAKE, { matches: true, entry: REVIEW });
  const plan = L.recordedPlan(TAKE, cls, TAKE.checklist);
  assert.equal(plan.length, TAKE.turns.length);
  const judge = TAKE.turns[0].events.find(e => e.type === 'judge');
  assert.deepEqual([plan[0].question, plan[0].targeting, plan[0].timings.answering, plan[0].timings.judging], [TAKE.turns[0].question, 'Detection', judge.t_ms, judge.latency_ms]);
  assert.ok(plan.every(p => p.timings.answering <= 9000 && p.timings.judging <= 9000), 'long steps are capped');
  assert.deepEqual(plan[0].states, { detect: 'answered', trust: 'pending', example: 'pending' });
  assert.deepEqual(plan[2].states, { detect: 'answered', trust: 'answered', example: 'answered' });
  const end = L.recordedEnd(TAKE, cls, TAKE.checklist);
  assert.equal(L.verdictHeadline(end), 'All 3 questions answered');
  assert.equal(end.cost_usd, TAKE.cost_usd.total);
  assert.equal(end.judge.length, TAKE.turns.length);
  assert.ok(end.judge.every(j => j.pass));
  assert.equal(end.escapes, null, 'a recorded run makes no live escape claim');
});

test('typing: at most 1.5 s, and none with reduced motion', () => {
  const q = 'x'.repeat(120);
  const t = L.typing(q);
  assert.ok(t.ticks * t.tickMs <= L.TYPE_MAX_MS + t.tickMs && t.ticks * t.perTick >= q.length);
  assert.deepEqual(L.typing(q, true), { ticks: 0, perTick: 120, tickMs: 0 });
  assert.equal(L.fmtCost(0.01684), '$0.02');
  assert.equal(L.fmtCost(0.003), '<$0.01');
  assert.equal(L.fmtSecs(41234), '41.2 s');
});

test('Copy summary for a live run: live, the verdict, whole quoted sentences, the page and the résumé', () => {
  const turns = [{ turn: 1, answer: { released: true, text: 'Peter detects judge errors with a second check. It runs on every answer.' } }];
  const end = { status: 'ended', items: [{ item: 'detect', status: 'answered', turn: 1, quote: 'Peter detects judge errors with a second check.' }, { item: 'trust', status: 'not_shown', turn: 2, quote: '' }] };
  const list = L.liveBullets(end, turns, TAKE.checklist);
  assert.equal(list[0].quote, 'Peter detects judge errors with a second check.');
  const text = L.liveCopySummary({ date: '2026-12-08', name: 'Peter Jin', title: 'Engineer', headline: '1 answered · 1 not shown', list, url: 'https://peterjin.dev/#/', resume: 'https://peterjin.dev/resume.pdf' });
  assert.deepEqual(text.split('\n'), ['From peterjin.dev · live run Dec 2026 · AI-generated answers, checked by AI', 'Peter Jin', 'Engineer', 'Live agent eval: 1 answered · 1 not shown',
    '- Detection: “Peter detects judge errors with a second check.”', `- Not shown by the agent: ${TAKE.checklist[1].text}. Ask Peter.`, 'https://peterjin.dev/#/', 'https://peterjin.dev/resume.pdf']);
  // A recorded take playing (the fallback) is never called live.
  const rec = L.liveCopySummary({ date: '2026-12-08', recorded: true, headline: 'All 3 questions answered', url: 'u', resume: 'r' }).split('\n');
  assert.deepEqual(rec.slice(0, 2), ['From peterjin.dev · recorded Dec 2026 · AI-generated answers, checked by AI', 'Recorded agent eval: All 3 questions answered']);
});

test('sub-status: after 2.5 s without new output, the step in flight says what its own events show', () => {
  assert.equal(L.SUB_AFTER_MS, 2500);
  assert.equal(L.phaseOf("Peter's AI answering…"), 'answering');
  assert.equal(L.phaseOf('Planning next question · targeting: Detection'), 'planning');
  assert.equal(L.phaseOf('Next question in a moment…'), null);
  const titles = { 'this-site': 'ask-peter: this site', 'cs-offline-eval': 'Offline evaluation platform' };
  assert.equal(L.subStatus('answering', null), 'starting the agent loop…');
  assert.equal(L.subStatus('answering', { type: 'tool_call', tool: 'search_work', args: { query: 'judge errors' } }), 'searching knowledge base…');
  assert.equal(L.subStatus('answering', { type: 'tool_call', tool: 'get_project', args: { id: 'this-site' } }, 0, titles), 'opening ask-peter: this site…');
  assert.equal(L.subStatus('answering', { type: 'tool_result', tool: 'search_work', result: { hits: [{ id: 'cs-offline-eval' }] } }, 100, titles), 'reading Offline evaluation platform…');
  assert.equal(L.subStatus('answering', { type: 'tool_result', tool: 'search_work', result: { hits: [{ id: 'cs-offline-eval' }] } }, 3000, titles), 'drafting answer…', 'results read a while ago: the model is drafting');
  assert.equal(L.subStatus('judging', null), 'judge scoring groundedness and relevance…');
  assert.equal(L.subStatus('scoring', null), 'checker comparing the answer with the goal…');
  assert.equal(L.subStatus(null, null), '');
});

test('candidateLine: a pre-registered checker candidate and its outcome, from the generated index; nothing when the record is incomplete', async () => {
  const idx = JSON.parse((await import('node:fs')).readFileSync(new URL('../data/mock/index.json', import.meta.url), 'utf8'));
  const [c] = idx.checker.candidates;
  const line = L.candidateLine(c);
  assert.equal(line.text, 'Checker candidate v3: tuning 15/15 (v2 14/15), held-out 5/8 → not adopted per pre-registration; v2 held-out baseline: 5/8.');
  assert.equal(line.prereg, 'https://github.com/jinllllll/ask-peter/blob/main/evals/goal_v3_preregistration.md');
  assert.match(line.next, /^January/);
  assert.equal(L.candidateLine({ ...c, prereg: 'https://evil.example/x' }), null, 'links only to the repo\'s eval files');
  assert.equal(L.candidateLine({ ...c, heldout: null }), null);
});
