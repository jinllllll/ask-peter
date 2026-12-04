import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wilson, quantile, median, p95, kappa2x2, kappaBootstrapCI, rates, roganGladen, validation, energyRange, mulberry32, aurocLow, clusterBootstrapCI, withoutExcluded,
} from '../stats.js';

const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('wilson: known interval, edges and empty sample', () => {
  const w = wilson(8, 10);
  near(w.p, 0.8); near(w.lo, 0.4902); near(w.hi, 0.9433);
  const all = wilson(79, 79);
  assert.equal(all.hi, 1);
  assert.ok(all.lo > 0.9 && all.lo < 1, 'a perfect score still has a lower bound below 1');
  assert.equal(wilson(0, 12).lo, 0);
  assert.deepEqual(wilson(0, 0), { p: null, lo: null, hi: null });
});

test('quantile matches the nearest-rank definition used by sync_site_data', () => {
  const xs = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(median(xs), 5);
  assert.equal(p95(xs), 10);
  assert.equal(quantile(xs, 0.1), 1);
  assert.equal(quantile([7], 0.95), 7);
  assert.equal(quantile([], 0.5), null);
  assert.deepEqual(xs.slice(0, 3), [5, 1, 4], 'input is not mutated');
});

test('kappa2x2: chance-corrected agreement, null without variation', () => {
  const k = kappa2x2({ pp: 20, pf: 5, fp: 10, ff: 15, n: 50 });
  near(k.po, 0.7); near(k.pe, 0.5); near(k.kappa, 0.4);
  assert.equal(kappa2x2({ pp: 12, pf: 0, fp: 0, ff: 0, n: 12 }).kappa, null);
  assert.equal(kappa2x2({ pp: 0, pf: 0, fp: 0, ff: 0, n: 0 }).kappa, null);
});

test('kappaBootstrapCI: seeded, brackets kappa, and is never zero-width at 100% agreement', () => {
  const c = { pp: 20, pf: 5, fp: 10, ff: 15, n: 50 };
  const a = kappaBootstrapCI(c), b = kappaBootstrapCI(c);
  assert.deepEqual(a, b, 'same seed, same interval');
  assert.ok(a.lo < 0.4 && a.hi > 0.4);
  assert.notDeepEqual(kappaBootstrapCI(c, { seed: 2 }), a);

  const perfect = { pp: 30, pf: 0, fp: 0, ff: 20, n: 50 };
  assert.equal(kappa2x2(perfect).kappa, 1);
  const ci = kappaBootstrapCI(perfect);
  assert.equal(ci.hi, 1);
  assert.ok(ci.lo < 1, `zero-width CI at 100% agreement: ${JSON.stringify(ci)}`);
  assert.ok(ci.lo > 0.5);
  assert.deepEqual(kappaBootstrapCI({ pp: 9, pf: 0, fp: 0, ff: 0, n: 9 }), { lo: null, hi: null });
});

test('rates: humans are the reference', () => {
  assert.deepEqual(rates({ pp: 8, pf: 1, fp: 2, ff: 4, n: 15 }), { tpr: 0.8, tnr: 0.8, m1: 10, m0: 5 });
  assert.deepEqual(rates({ pp: 0, pf: 0, fp: 0, ff: 0, n: 0 }), { tpr: null, tnr: null, m1: 0, m0: 0 });
});

test('roganGladen: corrects the raw pass rate only when there is enough evidence', () => {
  const live = { pp: 40, pf: 5, fp: 10, ff: 45, n: 100 };   // TPR 0.8, TNR 0.9
  const { rg, N, ln, lm1, lm0 } = roganGladen({ n: 200, pass: 100 }, live);
  assert.equal(N, 200); assert.equal(ln, 100); assert.equal(lm1, 50); assert.equal(lm0, 50);
  near(rg.raw, 0.5); near(rg.pi, (0.5 + 0.9 - 1) / 0.7);
  assert.ok(rg.lo < rg.pi && rg.pi < rg.hi);
  assert.equal(roganGladen({ n: 200, pass: 100 }, { ...live, n: 49 }).rg, null, 'below 50 live labels');
  assert.equal(roganGladen({ n: 10, pass: 5 }, live).rg, null, 'too few judged live runs');
});

test('validation keeps the app.js report shape', () => {
  const c = { pp: 40, pf: 5, fp: 10, ff: 45, n: 100 };
  const v = validation(c, { n: 200, pass: 100 });
  for (const k of ['n', 'po', 'kappa', 'klo', 'khi', 'tpr', 'tnr', 'm1', 'm0', 'rg', 'N', 'ln', 'lm1', 'lm0']) assert.ok(k in v, k);
  assert.ok(v.klo < v.kappa && v.kappa < v.khi);
  assert.deepEqual(validation({ n: 0 }, null), { n: 0 });
});

test('energyRange scales calls by the band and the grid range', () => {
  const r = energyRange(10, { wh_per_call: 0.24, band: [0.5, 4], grid_gco2e_per_wh: [0.125, 0.4] });
  near(r.wh[0], 1.2); near(r.wh[1], 9.6); near(r.gco2e[0], 0.15); near(r.gco2e[1], 3.84);
});

test('mulberry32 is deterministic and in [0, 1)', () => {
  const a = mulberry32(42), b = mulberry32(42);
  const xs = Array.from({ length: 1000 }, a);
  assert.deepEqual(xs.slice(0, 5), Array.from({ length: 5 }, b));
  assert.ok(xs.every(x => x >= 0 && x < 1));
});

test('kappaBootstrapCI with clusters: few distinct items widen the interval', () => {
  // 40 calls spread over only 2 drafts vs. the same table treated as 40 independent calls.
  const items = [{ pp: 18, pf: 2, fp: 0, ff: 0 }, { pp: 0, pf: 0, fp: 3, ff: 17 }];
  const c = { pp: 18, pf: 2, fp: 3, ff: 17, n: 40 };
  const flat = kappaBootstrapCI(c), clustered = kappaBootstrapCI(c, { clusters: items });
  assert.ok(clustered.hi - clustered.lo > flat.hi - flat.lo, `${JSON.stringify(clustered)} vs ${JSON.stringify(flat)}`);
  assert.deepEqual(kappaBootstrapCI(c, { clusters: items }), clustered, 'seeded');
});

test('aurocLow: 1 when every positive scores lowest, 0.5 for ties, null with one class', () => {
  assert.equal(aurocLow([{ x: 0.1, y: 1 }, { x: 0.2, y: 1 }, { x: 0.9, y: 0 }]), 1);
  assert.equal(aurocLow([{ x: 0.5, y: 1 }, { x: 0.5, y: 0 }]), 0.5);
  assert.equal(aurocLow([{ x: 0.9, y: 1 }, { x: 0.1, y: 0 }]), 0);
  assert.equal(aurocLow([{ x: 0.1, y: 0 }]), null);
});

test('clusterBootstrapCI resamples whole clusters and is seeded', () => {
  const rows = [...Array(30)].map((_, i) => ({ q: i % 6, x: (i % 6) / 6 + (i % 2) * 0.01 }));
  const mean = rs => rs.reduce((a, r) => a + r.x, 0) / rs.length;
  const a = clusterBootstrapCI(rows, r => r.q, mean), b = clusterBootstrapCI(rows, r => r.q, mean);
  assert.deepEqual(a, b);
  assert.ok(a.lo < mean(rows) && mean(rows) < a.hi);
});

test('kappaBootstrapCI ignores clusters that do not cover every label', () => {
  const c = { pp: 18, pf: 2, fp: 3, ff: 17, n: 40 };
  assert.deepEqual(kappaBootstrapCI(c, { clusters: [{ pp: 2, pf: 0, fp: 0, ff: 0 }, { pp: 0, pf: 0, fp: 0, ff: 2 }] }), kappaBootstrapCI(c));
});

test('withoutExcluded: Beat the Judge calls minus the rounds excluded as random clicking, per draft too', () => {
  const t = (pp, pf, fp, ff) => ({ pp, pf, fp, ff, n: pp + pf + fp + ff });
  const all = { ...t(10, 3, 2, 5), items: { a: t(6, 3, 0, 1), b: t(4, 0, 2, 4) } };
  const excluded = { ...t(0, 3, 2, 0), items: { a: t(0, 3, 0, 0), b: t(0, 0, 2, 0) } };
  const kept = withoutExcluded(all, excluded);
  assert.deepEqual({ ...kept, items: undefined }, { ...t(10, 0, 0, 5), items: undefined });
  assert.deepEqual(kept.items, { a: t(6, 0, 0, 1), b: t(4, 0, 0, 4) });
  assert.equal(kappa2x2(kept).po, 1, 'agreement rises once the disagreeing round is out');
  assert.equal(withoutExcluded(all, { ...t(0, 0, 0, 0), items: {} }), all, 'nothing excluded: the same table');
  assert.equal(withoutExcluded(all, undefined), all, 'an older API without the field');
  const gone = withoutExcluded({ ...t(1, 0, 0, 0), items: { a: t(1, 0, 0, 0) } }, { ...t(2, 0, 0, 0), items: { a: t(2, 0, 0, 0) } });
  assert.deepEqual([gone.n, gone.pp, Object.keys(gone.items).length], [0, 0, 0], 'never below zero; an emptied draft is dropped');
  // The per-draft tables still cover every kept call, so the kappa interval keeps clustering by draft.
  const k = withoutExcluded(all, excluded);
  assert.equal(Object.values(k.items).reduce((s, x) => s + x.n, 0), k.n);
});
