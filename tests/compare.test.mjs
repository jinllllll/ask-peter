import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slices, defaultPair, pairRuns, summarize, verdict, points, passRateDiff, sliceLabel } from '../js/ab.js';
import { clusterBootstrapCI } from '../stats.js';

// ---------- pairing ----------

const Q = (c, p, g = p.map(() => 1), r = p.map(() => 1)) => ({ c, p, g, r });
const run = (set, judge, q) => ({ set, judge, q });

test('pairRuns: refuses different question sets', () => {
  const p = pairRuns(run('regression', 'v5', [Q('a', [1])]), run('heldout-v3', 'v5', [Q('a', [1])]));
  assert.deepEqual(p, { ok: false, reason: 'sets', setA: 'regression', setB: 'heldout-v3' });
});

test('pairRuns: compares only the questions both runs have, with flips both ways and score deltas', () => {
  const A = run('regression', 'v4', [Q('kept', [1, 1, 1], [1, 1, 0.7], [1, 1, 1]), Q('fixed', [1, 0, 1]), Q('dropped', [1])]);
  const B = run('regression', 'v5', [Q('kept', [1, 0, 1], [0.5, 0.5, 0.5], [null, null, null]), Q('fixed', [1, 1, 1]), Q('added', [0])]);
  const p = pairRuns(A, B);
  assert.equal(p.ok, true);
  assert.deepEqual(p.onlyA, ['dropped']);
  assert.deepEqual(p.onlyB, ['added']);
  assert.equal(p.judgeDiffers, true);
  const [kept, fixed] = p.rows;
  assert.equal(kept.flip, 'down');
  assert.equal(fixed.flip, 'up');
  assert.deepEqual([kept.a.k, kept.a.n, kept.b.k, kept.b.n], [3, 3, 2, 3]);
  assert.ok(Math.abs(kept.dg - (0.5 - 0.9)) < 1e-9);
  assert.equal(kept.dr, null, 'no relevance score in B: no delta');
  assert.equal(fixed.dg, 0);
});

test('defaultPair: the newest run and the one before it, preferring a like-for-like held-out set', () => {
  const idx = { runs: [
    { id: 'r3', ran_at: '2026-12-03T00:00:00.000Z', sets: { regression: { judge: 'v5', n: 47 }, 'heldout-v2': { judge: 'v5', n: 42 }, 'heldout-v3': { judge: 'v5', n: 43 } } },
    { id: 'r2', ran_at: '2026-12-02T00:00:00.000Z', sets: { regression: { judge: 'v5', n: 45 }, 'heldout-v2': { judge: 'v5', n: 42 }, 'heldout-v3': { judge: 'v5', n: 43 } } },
    { id: 'r1', ran_at: '2026-12-01T00:00:00.000Z', sets: { 'heldout-v3': { judge: 'v4', n: 43 } } },
  ] };
  assert.deepEqual(defaultPair(idx), { a: 'r2|heldout-v3', b: 'r3|heldout-v3' });
  // Only a regression run after the last held-out one: the latest two regression runs.
  const reg = { runs: [{ id: 'r4', ran_at: '2026-12-04T00:00:00.000Z', sets: { regression: { judge: 'v5', n: 48 } } }, ...idx.runs] };
  assert.deepEqual(defaultPair(reg), { a: 'r3|regression', b: 'r4|regression' });
  assert.equal(defaultPair({ runs: [idx.runs[2]] }), null);
  assert.equal(slices(idx).length, 7);
  assert.equal(sliceLabel(slices(idx)[2]), 'Held-out v3 · rerun 3 of 3 · judge v5 · 3 Dec 2026, 00:00 UTC · n = 43');
  assert.equal(sliceLabel(slices(idx).find(s => s.key === 'r1|heldout-v3')), 'Held-out v3 · run 1 of 3 · judge v4 · 1 Dec 2026, 00:00 UTC · n = 43');
  assert.equal(sliceLabel(slices(idx).find(s => s.key === 'r2|heldout-v2')), 'Held-out v2 · run 1 of 2 · judge v5 · 2 Dec 2026, 00:00 UTC · n = 42');
  assert.equal(sliceLabel(slices(idx)[0]), 'Regression · judge v5 · 3 Dec 2026, 00:00 UTC · n = 47', 'the regression set is meant to be rerun: no label');
  assert.equal(sliceLabel(slices({ runs: [idx.runs[2]] })[0]), 'Held-out v3 · judge v4 · 1 Dec 2026, 00:00 UTC · n = 43', 'a held-out set run once is not a rerun');
  assert.match(sliceLabel({ ...slices(idx)[0], judge: null }), /judge not versioned yet/);
});

// ---------- the paired, question-clustered bootstrap ----------

const pairOf = (a, b) => pairRuns(run('heldout-v3', 'v5', a), run('heldout-v3', 'v5', b)).rows;

test('summarize: a toy pair with a known difference and interval', () => {
  // 20 questions, 2 runs each: B fixes 6 questions A failed every time.
  const A = Array.from({ length: 20 }, (_, i) => Q(`q${i}`, i < 6 ? [0, 0] : [1, 1]));
  const B = Array.from({ length: 20 }, (_, i) => Q(`q${i}`, [1, 1]));
  const s = summarize(pairOf(A, B));
  assert.deepEqual([s.a.k, s.a.n, s.b.k, s.b.n, s.questions, s.up, s.down], [28, 40, 40, 40, 20, 6, 0]);
  assert.ok(Math.abs(s.diff - 0.3) < 1e-9);
  // Each replicate's difference is (fixed questions drawn) / 20, so the interval is on that grid; drawing none of the
  // 6 is rare enough (0.7^20) that it stays above 0.
  assert.ok(s.lo > 0 && s.lo <= 0.3 && s.hi >= 0.3 && s.hi < 0.6, `${s.lo}..${s.hi}`);
  assert.ok([s.lo, s.hi].every(x => Math.abs(x * 20 - Math.round(x * 20)) < 1e-9));
  assert.equal(verdict(s), `B passes more often (${points(s.lo)} to ${points(s.hi)} points)`);
  assert.deepEqual(summarize(pairOf(A, B)), s, 'seeded: the same interval every time');
});

test('summarize: pairing cancels shared failures; clustering widens the interval for correlated runs', () => {
  // Identical outcomes in A and B: every resample differs by exactly 0, however noisy the questions are.
  const same = Array.from({ length: 12 }, (_, i) => Q(`q${i}`, i % 3 ? [1, 1, 1, 1] : [0, 0, 1, 0]));
  const s0 = summarize(pairOf(same, same));
  assert.deepEqual([s0.diff, s0.lo, s0.hi], [0, 0, 0]);
  assert.equal(verdict(s0), 'No detectable difference (0 to 0 points)');
  // B fails 2 of 20 questions on all 5 runs: runs of one question move together, so resampling questions gives a
  // wider interval than treating the 100 runs as independent.
  const A = Array.from({ length: 20 }, (_, i) => Q(`q${i}`, [1, 1, 1, 1, 1]));
  const B = Array.from({ length: 20 }, (_, i) => Q(`q${i}`, i < 2 ? [0, 0, 0, 0, 0] : [1, 1, 1, 1, 1]));
  const rows = pairOf(A, B);
  const s = summarize(rows);
  const perRun = rows.flatMap(r => r.b.n ? Array.from({ length: r.b.n }, (_, j) => ({ c: `${r.c}#${j}`, a: { k: 1, n: 1 }, b: { k: j < r.b.k ? 1 : 0, n: 1 } })) : []);
  const naive = clusterBootstrapCI(perRun, r => r.c, passRateDiff, { B: 2000, seed: 1 });
  assert.ok(Math.abs(s.diff + 0.1) < 1e-9);
  assert.ok(s.hi - s.lo > naive.hi - naive.lo, `clustered ${s.lo}..${s.hi} vs per-run ${naive.lo}..${naive.hi}`);
  assert.equal(s.down, 2);
});

test('verdict: worse, no difference, and too few questions', () => {
  assert.equal(verdict({ lo: -0.09, hi: -0.021, questions: 40 }), 'B passes less often (−9 to −2 points)');
  assert.equal(verdict({ lo: -0.031, hi: 0.049, questions: 40 }), 'No detectable difference (−3 to +5 points)');
  assert.equal(verdict({ lo: null, hi: null, questions: 1 }), 'Too few shared questions to tell (1)');
  assert.equal(summarize(pairOf([Q('only', [1])], [Q('only', [0])])).lo, null, 'one question: no interval');
});
