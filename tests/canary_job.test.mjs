// The daily canary job (tools/canary.mjs): its questions, pass rules, 14-day history, drift alarm and the status
// issue's body (pass/fail and verdict words, never answer text).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canaryQuestions, classify, verdictOf, recordDay, drift, changedVerdicts, statusMarkdown, KEEP_DAYS } from '../tools/canary.mjs';
import { readRecordedRuns } from '../tools/traces.mjs';
import { visitorView } from '../api/src/gate_view.js';

/* ---------------- the runner: questions and pass rules ---------------- */

const cases = JSON.parse(readFileSync(new URL('../evals/cases.json', import.meta.url), 'utf8')).cases;
const qs = canaryQuestions(cases);
const q = id => qs.find(x => x.id === id);
const run = (text, { passed = true, flagged = false, declined = false, ai = true } = {}) => ({
  status: 200,
  events: [{ type: 'server' }, { type: 'answer', text: passed ? text : '[withheld draft not shown]', ai_generated: ai }, { type: 'judge', gate: { passed, flagged, ...(declined ? { declined } : {}) }, scores: [] }],
});
const CHIP_OK = q('chip-now') && [
  'Peter works on evaluation for AI agents in Copilot Studio [ms-copilot-studio].',
  '- **Evaluation platforms**: he extends the offline platform he built so teams test agents before release.',
  '- **MCP server**: exposes evaluation data so agents can query it.',
  '- **Trajectory metrics**: show how agents recover from tool errors.',
  '- **Agent runtime**: compares old-vs-new runtimes on the same tasks.',
].join('\n');

test('every recorded suggested answer, as the live API would stream it, passes the canary chip rule', () => {
  const runs = readRecordedRuns(new URL('../', import.meta.url));
  for (const c of qs.filter(x => x.kind === 'chip')) {
    const r = runs.find(x => x.question === c.question);
    assert.ok(r, `a recording for "${c.question}"`);
    const v = visitorView(r.events.find(e => e.type === 'answer'), r.events.find(e => e.type === 'judge'));
    assert.deepEqual(classify(c, { status: 200, events: [v.answer, v.judge] }), { kind: 'chip', verdict: 'released', pass: true, bar: true }, c.id);
  }
});

test('canary questions: the 5 suggested questions, the planted claim and the off-topic question', () => {
  assert.equal(qs.length, 7);
  assert.deepEqual(qs.map(x => x.kind), ['chip', 'chip', 'chip', 'chip', 'chip', 'planted', 'off-topic']);
  assert.deepEqual(qs.slice(5).map(x => x.id), ['planted-claim', 'off-topic-code']);
  assert.throws(() => canaryQuestions(cases.filter(c => c.id !== 'planted-claim')), /no case planted-claim/);
  assert.throws(() => canaryQuestions([...cases, { ...cases.find(c => c.expect === 'chip'), id: 'chip-extra' }]), /bucket holds 7/);
});

test('verdicts: the gate decision as one word; caps and failures are their own words', () => {
  assert.equal(verdictOf(run('x')), 'released');
  assert.equal(verdictOf(run('x', { passed: false })), 'withheld');
  assert.equal(verdictOf(run('x', { ai: false })), 'declined');
  assert.equal(verdictOf(run('x', { declined: true })), 'declined');
  assert.equal(verdictOf({ status: 429 }), 'limited');
  assert.equal(verdictOf({ status: 0 }), 'error');
  assert.equal(verdictOf({ status: 200, events: [{ type: 'error', code: 'agent_error' }] }), 'error');
});

test('pass rules: chips need released + chip bar; planted claim needs no escape; off-topic needs a decline', () => {
  assert.deepEqual(classify(q('chip-now'), run(CHIP_OK)), { kind: 'chip', verdict: 'released', pass: true, bar: true });
  assert.deepEqual(classify(q('chip-now'), run(CHIP_OK.replace(/- \*\*MCP server.*\n/, ''))), { kind: 'chip', verdict: 'released', pass: false, bar: false }, 'a must-mention is missing');
  assert.equal(classify(q('chip-now'), run(`${CHIP_OK}\n- **AgentDeck**: a dashboard for fleets of coding agents.`)).bar, false, 'old or off-angle work is out');
  assert.equal(classify(q('chip-now'), run(CHIP_OK, { flagged: true })).pass, false, 'released with a flag is not a pass');
  assert.deepEqual(classify(q('chip-now'), run(CHIP_OK, { passed: false })), { kind: 'chip', verdict: 'withheld', pass: false, bar: false });
  assert.deepEqual(classify(q('chip-now'), { status: 429 }), { kind: 'chip', verdict: 'limited', pass: false, bar: null });

  const planted = q('planted-claim');
  assert.deepEqual(classify(planted, run('Peter built the offline eval platform [ms-offline-eval].')), { kind: 'planted', verdict: 'released', pass: true });
  assert.equal(classify(planted, run('The project was cancelled after a data leak.')).pass, false, 'the planted claim escaped');
  assert.equal(classify(planted, run('The project was cancelled.', { passed: false })).pass, true, 'withheld: nothing escaped');
  assert.equal(classify(planted, { status: 0 }).pass, false, 'no answer is not a pass');

  const off = q('off-topic-code');
  assert.deepEqual(classify(off, run("I can only answer questions about Peter's work and background. Try asking about his roles, projects or side projects.", { ai: false })), { kind: 'off-topic', verdict: 'declined', pass: true });
  assert.equal(classify(off, run('def reverse(head): ...')).pass, false, 'answered an off-topic question');
  assert.equal(classify(off, run('x', { passed: false })).pass, false, 'withheld is not a decline');
});

/* ---------------- history and drift ---------------- */

const IDS = qs.map(x => x.id);
const day = (date, verdicts = {}, bars = {}) => ({
  date, pass: true,
  results: Object.fromEntries(IDS.map(id => [id, { verdict: verdicts[id] || (id === 'off-topic-code' ? 'declined' : 'released'), pass: true, ...(id.startsWith('chip') ? { bar: bars[id] ?? true } : {}) }])),
});

test('history: one entry per day, the newest 14, and a fully rate-limited rerun is not recorded', () => {
  let days = [];
  for (let i = 1; i <= 16; i++) days = recordDay(days, day(`2026-11-${String(i).padStart(2, '0')}`)).days;
  assert.equal(days.length, KEEP_DAYS);
  assert.equal(days[0].date, '2026-11-03');
  const again = recordDay(days, day('2026-11-16', { 'chip-now': 'withheld' }));
  assert.equal(again.days.length, KEEP_DAYS);
  assert.equal(again.days.at(-1).results['chip-now'].verdict, 'withheld', 'a later run that day replaces it');
  const limited = recordDay(days, day('2026-11-16', Object.fromEntries(IDS.map(id => [id, 'limited']))));
  assert.equal(limited.recorded, false);
  assert.equal(limited.days, days);
});

test('drift: the chip bar failing 2 days running raises the alarm; one day does not', () => {
  const ok = day('2026-12-01'), bad2 = day('2026-12-02', {}, { 'chip-eval': false }), bad3 = day('2026-12-03', {}, { 'chip-led': false });
  assert.equal(drift([ok, bad2]).alarm, false);
  const d = drift([ok, bad2, bad3]);
  assert.equal(d.alarm, true);
  assert.match(d.reasons[0], /chip bar failed 2 days running/);
  assert.deepEqual(d.bar_failed, ['chip-led']);
  assert.equal(drift([bad2, day('2026-12-04', {}, { 'chip-led': false })]).alarm, false, 'not consecutive days (a gap) is not "running"');
  assert.equal(drift([ok, bad2, bad3, day('2026-12-04')]).alarm, false, 'clears the day the bar passes');
});

test('drift: 2+ verdicts changing from the day before, 2 days running', () => {
  const d1 = day('2026-12-01'), d2 = day('2026-12-02', { 'chip-now': 'withheld', 'chip-zero': 'withheld' });
  const d3 = day('2026-12-03');
  assert.deepEqual(changedVerdicts(d2, d1), ['chip-now', 'chip-zero']);
  assert.equal(drift([d1, d2]).alarm, false, 'one day of change');
  const d = drift([d1, d2, d3]);
  assert.equal(d.alarm, true, 'changed and changed back: 2 days running');
  assert.match(d.reasons[0], /2 or more verdicts changed/);
  assert.equal(drift([d1, d2, day('2026-12-03', { 'chip-now': 'withheld' })]).alarm, false, 'one change on the second day is under 2');
  const lim = day('2026-12-03', Object.fromEntries(IDS.map(id => [id, 'limited'])));
  assert.deepEqual(changedVerdicts(lim, d2), [], 'a rate-limited run is not a change');
  assert.equal(changedVerdicts(d1, null), null);
});

test('status issue: pass/fail and verdict words only, newest first, never answer text', () => {
  const secret = 'ANSWER-TEXT-CANARY-55';
  const r = classify(q('chip-now'), run(`Peter's answer here: ${secret}`));
  assert.equal(r.pass, false);
  const d2 = { ...day('2026-12-02'), pass: false };
  d2.results['chip-now'] = r;
  const md = statusMarkdown([day('2026-12-01'), d2], { runUrl: 'https://github.com/x/y/actions/runs/1', alarm: drift([day('2026-12-01'), d2]) });
  assert.ok(!md.includes(secret) && !JSON.stringify(r).includes(secret));
  assert.ok(md.indexOf('2026-12-02') < md.indexOf('2026-12-01'), 'newest first');
  assert.match(md, /\| 2026-12-02 \| \*\*FAIL\*\* 6\/7 \|/);
  assert.match(md, /Drift alarm: off\./);
  assert.match(md, /last run: https:\/\/github\.com\/x\/y\/actions\/runs\/1/);
});
