// Shared statistics for the site, the API tools and the tests. Pure ES module, no imports: it runs in Node and
// in the browser. 2x2 tables are judge first, human second (p = pass, f = flag): {pp, pf, fp, ff, n}.

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Seeded PRNG (mulberry32): returns a function giving uniform floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wilson score interval for k successes in n trials. */
export function wilson(k, n, z = 1.96) {
  if (!n) return { p: null, lo: null, hi: null };
  const p = k / n, z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: clamp(center - half, 0, 1), hi: clamp(center + half, 0, 1) };
}

/** Nearest-rank quantile: the smallest value with at least p of the sample at or below it. */
export function quantile(xs, p) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  return s[clamp(Math.ceil(p * s.length) - 1, 0, s.length - 1)];
}
export const median = xs => quantile(xs, 0.5);
export const p95 = xs => quantile(xs, 0.95);

/** Cohen's kappa on a 2x2 table. kappa is null when chance agreement is 1 (no variation to correct for). */
export function kappa2x2(c) {
  const n = c.n ?? c.pp + c.pf + c.fp + c.ff;
  if (!n) return { n: 0, po: null, pe: null, kappa: null };
  const po = (c.pp + c.ff) / n;
  const jp = (c.pp + c.pf) / n, hp = (c.pp + c.fp) / n;
  const pe = jp * hp + (1 - jp) * (1 - hp);
  return { n, po, pe, kappa: pe >= 1 ? null : (po - pe) / (1 - pe) };
}

/**
 * Percentile bootstrap CI for kappa, seeded. Each replicate is a multinomial resample of the table in which every
 * cell gets `smooth` pseudo-counts, so a table with perfect agreement still yields a non-zero-width interval (an
 * empty off-diagonal in the sample doesn't mean the judge never disagrees).
 * With `clusters` (one 2x2 table per item, e.g. per Beat the Judge draft), each replicate first resamples the items
 * with replacement and then the calls within them: calls on the same draft are correlated, so the interval has to
 * reflect how few distinct drafts there are, not just how many calls.
 */
export function kappaBootstrapCI(c, { B = 2000, seed = 1, smooth = 0.5, z = 1.96, clusters = null } = {}) {
  const { n, kappa } = kappa2x2(c);
  if (!n || kappa === null) return { lo: null, hi: null };
  const sizeOf = t => t.n ?? t.pp + t.pf + t.fp + t.ff;
  // Per-item counts started later than the totals: cluster only when they account for every label.
  const covered = clusters && clusters.reduce((a, t) => a + sizeOf(t), 0) === n;
  const items = covered ? clusters.filter(t => sizeOf(t) > 0) : [];
  const rand = mulberry32(seed);
  const cumOf = cells => {
    const total = cells.reduce((a, x) => a + x, 0) + 4 * smooth;
    const cum = [];
    cells.reduce((a, x, i) => (cum[i] = a + (x + smooth) / total), 0);
    cum[3] = 1;
    return cum;
  };
  const fixed = cumOf([c.pp, c.pf, c.fp, c.ff]);
  const ks = [];
  for (let b = 0; b < B; b++) {
    let cum = fixed, m = n;
    if (items.length >= 2) {
      const sum = [0, 0, 0, 0];
      for (let i = 0; i < items.length; i++) {
        const it = items[Math.floor(rand() * items.length)];
        sum[0] += it.pp; sum[1] += it.pf; sum[2] += it.fp; sum[3] += it.ff;
      }
      m = sum[0] + sum[1] + sum[2] + sum[3];
      cum = cumOf(sum);
    }
    const t = [0, 0, 0, 0];
    for (let i = 0; i < m; i++) {
      const u = rand();
      t[u < cum[0] ? 0 : u < cum[1] ? 1 : u < cum[2] ? 2 : 3]++;
    }
    const k = kappa2x2({ pp: t[0], pf: t[1], fp: t[2], ff: t[3], n: m }).kappa;
    if (k !== null) ks.push(k);
  }
  if (!ks.length) return { lo: null, hi: null };
  const tail = (1 - erf(z / Math.SQRT2)) / 2;   // z = 1.96 -> 0.025 in each tail
  return { lo: clamp(quantile(ks, tail), -1, 1), hi: clamp(quantile(ks, 1 - tail), -1, 1) };
}

// Abramowitz-Stegun 7.1.26, accurate to ~1e-7: enough to turn z into a tail probability.
function erf(x) {
  const s = Math.sign(x), a = Math.abs(x), t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/** TPR/TNR with humans as the reference: TPR = judge passes what humans pass, TNR = judge flags what humans flag. */
export function rates(c) {
  const m1 = c.pp + c.fp, m0 = c.pf + c.ff;   // human pass / human flag counts
  return { tpr: m1 ? c.pp / m1 : null, tnr: m0 ? c.ff / m0 : null, m1, m0 };
}

const CELLS = ['pp', 'pf', 'fp', 'ff'];
const minus = (a = {}, x = {}) => {
  const t = Object.fromEntries(CELLS.map(k => [k, Math.max(0, (a[k] ?? 0) - (x[k] ?? 0))]));
  return { ...t, n: CELLS.reduce((s, k) => s + t[k], 0) };
};
/**
 * Beat the Judge calls without the excluded ones (rounds that matched the judge on too few drafts, counted apart by
 * api/src/labels.js): the 2x2 table minus the excluded table, and each draft's table (items) minus its excluded calls.
 * No cell goes below zero; a draft left with no calls is dropped.
 */
export function withoutExcluded(all, excluded) {
  if (!excluded?.n) return all;
  const items = Object.fromEntries(Object.entries(all.items || {}).map(([id, t]) => [id, minus(t, excluded.items?.[id])]).filter(([, t]) => t.n));
  return { ...minus(all, excluded), items };
}

/**
 * Rogan-Gladen: corrects the judge's raw pass rate over all judged live runs ({n, pass}) for its TPR/TNR on
 * live-run labels, with a delta-method CI over the three estimated rates (Lee et al. 2025, arXiv:2511.21140).
 * `rg` is null until there are enough labels of each kind and the judge beats chance (TPR + TNR - 1 >= 0.2).
 */
export function roganGladen(judged, live, { minTrust = 50, z = 1.96 } = {}) {
  const N = judged?.n || 0;
  const { tpr: ltpr, tnr: ltnr, m1: lm1, m0: lm0 } = rates(live);
  let rg = null;
  const ready = live.n >= minTrust && lm1 >= 10 && lm0 >= 10 && N >= 20 && ltpr + ltnr - 1 >= 0.2;
  if (ready) {
    const p = judged.pass / N, D = ltpr + ltnr - 1;
    const pi = clamp((p + ltnr - 1) / D, 0, 1);
    const v = (p * (1 - p) / N + (1 - pi) ** 2 * ltnr * (1 - ltnr) / lm0 + pi ** 2 * ltpr * (1 - ltpr) / lm1) / D ** 2;
    rg = { raw: p, pi, lo: clamp(pi - z * Math.sqrt(v), 0, 1), hi: clamp(pi + z * Math.sqrt(v), 0, 1), N };
  }
  return { rg, N, ln: live.n, lm1, lm0 };
}

/**
 * The judge validation report's numbers, same shape as app.js's validation(): agreement, kappa with a seeded
 * bootstrap CI (klo, khi), TPR/TNR on all labels, and the Rogan-Gladen corrected pass rate from live labels.
 */
export function validation(c, judged, live = c, opts = {}) {
  const n = c.n;
  if (!n) return { n };
  const { po, kappa } = kappa2x2(c);
  const { lo: klo, hi: khi } = kappaBootstrapCI(c, opts);
  const { tpr, tnr, m1, m0 } = rates(c);
  return { n, po, kappa, klo, khi, tpr, tnr, m1, m0, ...roganGladen(judged, live, opts) };
}

/**
 * AUROC for "a lower score predicts a positive": the probability that a random positive scores below a random
 * negative (ties count half). null without both classes.
 */
export function aurocLow(rows) {
  const pos = rows.filter(r => r.y).map(r => r.x), neg = rows.filter(r => !r.y).map(r => r.x);
  if (!pos.length || !neg.length) return null;
  let s = 0;
  for (const p of pos) for (const n of neg) s += p < n ? 1 : p === n ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

/**
 * Percentile bootstrap CI for any statistic of rows grouped into clusters (e.g. repeated runs of one question):
 * each replicate resamples whole clusters with replacement. Seeded. Replicates where the statistic is null are skipped.
 */
export function clusterBootstrapCI(rows, clusterOf, stat, { B = 2000, seed = 1 } = {}) {
  const groups = [...rows.reduce((m, r) => m.set(clusterOf(r), [...(m.get(clusterOf(r)) || []), r]), new Map()).values()];
  if (groups.length < 2) return { lo: null, hi: null };
  const rand = mulberry32(seed);
  const vals = [];
  for (let b = 0; b < B; b++) {
    const sample = [];
    for (let i = 0; i < groups.length; i++) sample.push(...groups[Math.floor(rand() * groups.length)]);
    const v = stat(sample);
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  return vals.length ? { lo: quantile(vals, 0.025), hi: quantile(vals, 0.975) } : { lo: null, hi: null };
}

/** Modeled energy and emissions for `calls` model calls (data/energy_model.json): {wh: [lo, hi], gco2e: [lo, hi]}. */
export function energyRange(calls, model) {
  const [bLo, bHi] = model.band;
  const [gLo, gHi] = model.grid_gco2e_per_wh;
  const wh = [calls * model.wh_per_call * bLo, calls * model.wh_per_call * bHi];
  return { wh, gco2e: [wh[0] * gLo, wh[1] * gHi] };
}
