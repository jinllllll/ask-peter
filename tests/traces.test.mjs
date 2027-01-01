import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRecordedRuns, recordedRunFiles, shownAnswer } from '../tools/traces.mjs';
import { evalRates } from '../tools/eval_summary.mjs';
import { readFileSync } from 'node:fs';

const fixture = name => new URL(`./fixtures/${name}/`, import.meta.url);

test('readRecordedRuns reads the per-run layout in index order', () => {
  const runs = readRecordedRuns(fixture('v3'));
  assert.deepEqual(runs.map(r => r.id), ['run_b', 'run_a']);
  assert.ok(runs.every(r => Array.isArray(r.events)));
  assert.deepEqual(runs.map(shownAnswer), ['shown b', 'shown a']);
  assert.deepEqual(recordedRunFiles(fixture('v3')), ['data/traces/index.json', 'data/traces/run_b.json', 'data/traces/run_a.json']);
});

test('readRecordedRuns falls back to the single data/traces.json', () => {
  assert.deepEqual(readRecordedRuns(fixture('v2')).map(r => r.id), ['run_old']);
  assert.deepEqual(recordedRunFiles(fixture('v2')), ['data/traces.json']);
});

test('shownAnswer is null when the gate withheld the run', () => {
  assert.equal(shownAnswer({ events: [{ type: 'answer', text: 'draft' }, { type: 'judge', gate: { passed: false } }] }), null);
  assert.equal(shownAnswer({ events: [{ type: 'answer', text: 'draft' }, { type: 'judge', gate: { passed: true } }] }), 'draft');
});

test('evalRates splits regression, held-out, routed and unrouted and skips offline checks', () => {
  const r = evalRates([
    { id: 'a', set: 'regression', routed: true, passed: 3, runs: 3 },
    { id: 'b', set: 'heldout', routed: false, passed: 1, runs: 2 },
    { id: 'c', passed: 2, runs: 2 },                                   // older results: no set, no routed tag
    { id: 'router', passed: 0, runs: 1 },
    { id: 'chip-overlap', set: 'offline', offline: true, passed: 1, runs: 1 },
  ]);
  assert.deepEqual([r.overall.passed, r.overall.runs], [6, 7]);
  assert.deepEqual([r.regression.passed, r.regression.runs, r.regression.cases], [5, 5, 2]);
  assert.deepEqual([r.heldout.passed, r.heldout.runs], [1, 2]);
  assert.deepEqual([r.routed.runs, r.unrouted.runs], [3, 2]);
  assert.ok(r.heldout.lo < 0.5 && r.heldout.hi > 0.5);
  assert.equal(evalRates([{ id: 'c', passed: 1, runs: 1 }]).routed, undefined, 'no routed split without tags');
});

test('evalRates: question-clustered rates for every reported group, and no pooled held-out row', () => {
  const d = (...xs) => xs.map(pass => ({ pass }));
  const r = evalRates([
    { id: 'a', set: 'regression', routed: true, passed: 3, runs: 3, details: d(true, true, true) },
    { id: 'b', set: 'heldout-v2', routed: false, passed: 1, runs: 2, details: d(true, false) },
    { id: 'c', set: 'heldout-v3', routed: false, passed: 1, runs: 3, details: [...d(true, false, false), { pass: false, infra: true }] },
  ]);
  assert.deepEqual(Object.keys(r.clustered).sort(), ['heldout_v2', 'heldout_v3', 'overall', 'regression', 'routed', 'unrouted']);
  assert.deepEqual([r.clustered.overall.questions, r.clustered.overall.runs, r.clustered.overall.passed], [3, 8, 5], 'infra runs are left out');
  assert.deepEqual([r.clustered.unrouted.questions, r.clustered.unrouted.passed], [2, 2]);
  assert.equal(r.clustered.heldout_blind, undefined);
  assert.ok(r.clustered.overall.lo <= r.clustered.overall.p && r.clustered.overall.p <= r.clustered.overall.hi);
});

test("each Ask intro chip's topic cue is stated by its own recorded answer, and the questions are the recordings'", () => {
  const src = readFileSync(new URL('../js/ask.js', import.meta.url), 'utf8');
  const cues = Object.fromEntries([...src.match(/export const CHIP_CUE = \{([^}]*)\}/)[1].matchAll(/(\w+): '([^']+)'/g)].map(m => [m[1], m[2]]));
  const intro = JSON.parse(src.match(/const INTRO_CHIPS = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  assert.equal(intro.length, 3);
  // A cue is optional (new visitor-facing words need approval), but each one belongs to an intro chip.
  assert.ok(Object.keys(cues).every(id => intro.includes(id)), `cues only on intro chips: ${Object.keys(cues)}`);
  assert.ok(!intro.includes('run_impact') && src.includes("RETIRED_CHIPS = ['run_impact']"), '"biggest impact" is retired from the suggestions');
  const runs = new Map(readRecordedRuns(new URL('../', import.meta.url)).map(r => [r.id, r]));
  for (const [id, cue] of Object.entries(cues)) {
    const answer = shownAnswer(runs.get(id))?.toLowerCase();
    assert.ok(answer, `${id}: a released recorded answer`);
    for (const part of cue.toLowerCase().split(/,\s*/)) assert.ok(answer.includes(part), `${id}: "${part}" (from "${cue}") is in its recorded answer`);
  }
});
