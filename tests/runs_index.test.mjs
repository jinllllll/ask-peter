import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { buildRunsIndex, compactRun, runIdOf } from '../tools/runs_index.mjs';

// ---------- the index builder ----------

const SECRET = ['ANSWER-TEXT-xyz', 'CLAIM-QUOTE-xyz', 'RATIONALE-xyz', 'QUESTION-xyz', 'deadbeefcafe0123456789', 'WHY-xyz', 'SUMMARY-xyz'];
const logRow = (c, run, pass, g, r, extra = {}) => ({
  case: c, set: 'heldout-v3', run, judge_version: 'v5', pass, why: 'WHY-xyz', question: 'QUESTION-xyz', input_sha256: 'deadbeefcafe0123456789',
  results: [{ assert: 'released', pass, detail: 'WHY-xyz' }],
  events: [
    { type: 'meta', model: 'gpt-4.1-mini', judge_model: 'gpt-5-mini', judge_version: 'v5' },
    { type: 'plan', summary: 'SUMMARY-xyz' },
    { type: 'answer', text: 'ANSWER-TEXT-xyz', citations: ['profile'] },
    { type: 'judge', claims: [{ quote: 'CLAIM-QUOTE-xyz', sha256: 'deadbeefcafe0123456789' }], grounding: [{ quote: 'CLAIM-QUOTE-xyz' }],
      scores: [{ metric: 'groundedness', score: g, rationale: 'RATIONALE-xyz' }, { metric: 'relevance', score: r, rationale: 'RATIONALE-xyz' }, { metric: 'citations', score: 1 }] },
  ],
  ...extra,
});
const FILE = '2026-12-03T02-24-09-343Z-heldout-v3.jsonl';
const ROWS = [logRow('h3-b', 2, false, 0.5, 1), logRow('h3-b', 1, true, 1, 0.9), logRow('h3-a', 1, true, 1, 1),
  { case: 'h3-a', set: 'heldout-v3', run: 2, infra: true, pass: false, why: 'WHY-xyz' },
  { ...logRow('reg-1', 1, true, 0.9, 0.8), set: 'regression', judge_version: undefined, events: [{ type: 'meta', model: 'gpt-4.1-mini' }, { type: 'answer', text: 'ANSWER-TEXT-xyz' }] }];

test('runs index: keeps only outcomes and judge scores, never text, quotes, rationales or hashes', () => {
  const { index, runs } = buildRunsIndex([{ file: FILE, rows: ROWS }]);
  const blob = JSON.stringify({ index, runs });
  for (const s of SECRET) assert.ok(!blob.includes(s), `leaked ${s}`);
  const run = runs['2026-12-03T02-24-09-343Z'];
  assert.deepEqual(Object.keys(run), ['id', 'ran_at', 'sets']);
  assert.deepEqual(Object.keys(run.sets), ['regression', 'heldout-v3']);
  assert.deepEqual(run.sets['heldout-v3'], { judge: 'v5', q: [{ c: 'h3-a', p: [1], g: [1], r: [1] }, { c: 'h3-b', p: [1, 0], g: [1, 0.5], r: [0.9, 1] }] });
  // A run the judge never scored keeps its outcome with null scores; a log from before judge versions has judge null.
  assert.deepEqual(run.sets.regression, { judge: null, q: [{ c: 'reg-1', p: [1], g: [null], r: [null] }] });
  assert.deepEqual(index.runs[0].sets['heldout-v3'], { judge: 'v5', n: 2, runs: 3, passed: 2, infra: 1 });
  assert.equal(index.runs[0].log, `evals/runs/${FILE}`);
  assert.equal(index.runs[0].ran_at, '2026-12-03T02:24:09.343Z');
});

test('runs index: newest first, one id per log, and a non-log name is refused', () => {
  const older = '2026-12-01T22-03-54-293Z-heldout-v3.jsonl';
  const { index } = buildRunsIndex([{ file: older, rows: ROWS }, { file: FILE, rows: ROWS }]);
  assert.deepEqual(index.runs.map(r => r.id), ['2026-12-03T02-24-09-343Z', '2026-12-01T22-03-54-293Z']);
  assert.throws(() => buildRunsIndex([{ file: FILE, rows: ROWS }, { file: FILE.replace('-heldout-v3', ''), rows: ROWS }]), /share the id/);
  assert.throws(() => compactRun('notes.jsonl', ROWS), /not a run log/);
  assert.equal(runIdOf('evals/runs/2026-12-02T16-09-31-383Z-regression.jsonl'), '2026-12-02T16-09-31-383Z');
});

test('runs index: the committed public files hold only the allowed fields', () => {
  const RUN_KEYS = ['id', 'ran_at', 'sets'], Q_KEYS = ['c', 'p', 'g', 'r'];
  const dir = new URL('../data/runs/', import.meta.url);
  const files = readdirSync(dir);
  assert.ok(files.length >= 2);
  for (const f of files) {
    const run = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    assert.deepEqual(Object.keys(run), RUN_KEYS, f);
    for (const s of Object.values(run.sets)) {
      assert.deepEqual(Object.keys(s), ['judge', 'q'], f);
      for (const q of s.q) {
        assert.deepEqual(Object.keys(q), Q_KEYS, f);
        assert.match(q.c, /^[a-z0-9-]+$/, f);
        assert.ok([q.p, q.g, q.r].every(a => Array.isArray(a) && a.length === q.p.length && a.every(x => x === null || typeof x === 'number')), `${f} ${q.c}`);
      }
    }
  }
  const index = JSON.parse(readFileSync(new URL('../data/runs_index.json', import.meta.url), 'utf8'));
  for (const r of index.runs) {
    assert.deepEqual(Object.keys(r), ['id', 'ran_at', 'log', 'model', 'judge_model', 'sets']);
    for (const s of Object.values(r.sets)) assert.deepEqual(Object.keys(s), ['judge', 'n', 'runs', 'passed', 'infra']);
  }
});
