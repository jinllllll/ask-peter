// Pairing and statistics for "Compare two eval runs" (#/compare). Pure: no DOM, so it runs in Node for the tests.
// Inputs are the files tools/runs_index.mjs writes: data/runs_index.json and data/runs/<id>.json.
import { clusterBootstrapCI } from '../stats.js';

export const SET_LABELS = { regression: 'Regression', 'heldout-v1': 'Held-out v1', 'heldout-v2': 'Held-out v2', 'heldout-v3': 'Held-out v3', quarantine: 'Quarantine' };
export const setLabel = s => SET_LABELS[s] || s;
export const judgeLabel = j => (j == null ? 'judge not versioned yet' : j === 'mixed' ? 'mixed judges' : `judge ${j}`);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-03T02:24:09.343Z" -> "3 Dec 2026, 02:24 UTC". */
export const dateLabel = iso => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
};

/**
 * Every (run, set) the page can compare, newest run first, sets in index order: { key, id, set, judge, ran_at, n, runs,
 * passed, log, nth, of }, where nth is the run's place (1 = first) among the `of` runs of its set, oldest first.
 */
export function slices(index) {
  const all = (index?.runs || []).flatMap(r => Object.entries(r.sets || {}).map(([set, s]) => ({ key: `${r.id}|${set}`, id: r.id, set, judge: s.judge ?? null, ran_at: r.ran_at, n: s.n, runs: s.runs, passed: s.passed, log: r.log })));
  for (const s of all) {
    const same = all.filter(x => x.set === s.set);
    s.of = same.length;
    s.nth = same.filter(x => x.ran_at < s.ran_at || (x.ran_at === s.ran_at && x.id < s.id)).length + 1;
  }
  return all;
}
// A held-out set run more than once is no longer strictly blind: every run after the first is labeled a rerun.
export const rerunLabel = s => (/^heldout-/.test(s.set) && s.of > 1 ? (s.nth > 1 ? `rerun ${s.nth} of ${s.of}` : `run 1 of ${s.of}`) : '');
export const sliceLabel = s => [setLabel(s.set), rerunLabel(s), judgeLabel(s.judge), dateLabel(s.ran_at), `n = ${s.n}`].filter(Boolean).join(' · ');

// Frozen held-out sets first: their questions never change, so any two runs of one compare like for like.
const PREFER = ['heldout-v3', 'heldout-v2', 'heldout-v1', 'regression'];
const rank = s => (PREFER.indexOf(s) + 1 || PREFER.length + 1);
/**
 * The pair the page opens with: the newest run (B) and the run before it of the same set (A). When the newest run has
 * several sets, a pair with the same judge and the same number of questions wins, then held-out before regression.
 */
export function defaultPair(index) {
  const all = slices(index);
  const out = [];
  for (const b of all) {
    const a = all.find(x => x.set === b.set && x.ran_at < b.ran_at && x.id !== b.id);
    if (a) out.push({ a, b, clean: a.judge === b.judge && a.n === b.n });
  }
  out.sort((x, y) => y.b.ran_at.localeCompare(x.b.ran_at) || y.clean - x.clean || rank(x.b.set) - rank(y.b.set));
  return out.length ? { a: out[0].a.key, b: out[0].b.key } : null;
}

const mean = xs => { const v = xs.filter(x => typeof x === 'number'); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const sum = xs => xs.reduce((s, x) => s + x, 0);
const side = q => {
  const k = sum(q.p), n = q.p.length;
  return { k, n, pass: n > 0 && k === n, g: mean(q.g || []), r: mean(q.r || []) };
};

/**
 * Pairs two runs' question lists ({ set, judge, q: [{ c, p, g, r }] }, one set of one run each). Different question
 * sets are refused ({ ok: false, reason: 'sets' }). A set whose questions changed between runs is compared on the
 * questions both runs have; onlyA / onlyB list the rest.
 * Each row: { c, a: { k, n, pass, g, r }, b: {…}, flip: 'down' (pass → fail) | 'up' (fail → pass) | null, dg, dr }.
 * A question passes in a run when every one of its runs passed.
 */
export function pairRuns(A, B) {
  if (!A || !B) return { ok: false, reason: 'missing' };
  if (A.set !== B.set) return { ok: false, reason: 'sets', setA: A.set, setB: B.set };
  const inB = new Map(B.q.map(q => [q.c, q])), inA = new Set(A.q.map(q => q.c));
  const rows = A.q.filter(q => inB.has(q.c)).map(qa => {
    const a = side(qa), b = side(inB.get(qa.c));
    const d = (x, y) => (x == null || y == null ? null : y - x);
    return { c: qa.c, a, b, flip: a.pass && !b.pass ? 'down' : !a.pass && b.pass ? 'up' : null, dg: d(a.g, b.g), dr: d(a.r, b.r) };
  });
  return { ok: true, set: A.set, rows, onlyA: A.q.filter(q => !inB.has(q.c)).map(q => q.c), onlyB: B.q.filter(q => !inA.has(q.c)).map(q => q.c), judgeDiffers: A.judge !== B.judge };
}

/** B's pass rate over runs minus A's, from paired rows. null when either side has no runs. */
export const passRateDiff = rows => {
  const na = sum(rows.map(r => r.a.n)), nb = sum(rows.map(r => r.b.n));
  return na && nb ? sum(rows.map(r => r.b.k)) / nb - sum(rows.map(r => r.a.k)) / na : null;
};

/**
 * The summary: pass rates over runs, B minus A with a 95% CI from a paired bootstrap clustered by question (each
 * replicate resamples questions, keeping each one's runs in A and in B together), the flips, and the mean change in
 * the judge's scores over questions scored in both.
 */
export function summarize(rows, { B = 2000, seed = 1 } = {}) {
  const tot = k => ({ k: sum(rows.map(r => r[k].k)), n: sum(rows.map(r => r[k].n)) });
  const a = tot('a'), b = tot('b');
  const diff = passRateDiff(rows);
  const { lo, hi } = diff == null ? { lo: null, hi: null } : clusterBootstrapCI(rows, r => r.c, passRateDiff, { B, seed });
  return {
    questions: rows.length, a: { ...a, rate: a.n ? a.k / a.n : null }, b: { ...b, rate: b.n ? b.k / b.n : null }, diff, lo, hi,
    down: rows.filter(r => r.flip === 'down').length, up: rows.filter(r => r.flip === 'up').length,
    dg: mean(rows.map(r => r.dg)), dr: mean(rows.map(r => r.dr)),
  };
}

/** Percentage points, signed: 0.031 -> "+3", -0.05 -> "−5", 0 -> "0". */
export const points = x => { const p = Math.round(x * 100); return p > 0 ? `+${p}` : p < 0 ? `−${-p}` : '0'; };
/** One line from the CI: whether B differs from A at all, and by how much it could. */
export function verdict(s) {
  if (s.lo == null || s.hi == null) return `Too few shared questions to tell (${s.questions})`;
  const range = `${points(s.lo)} to ${points(s.hi)} points`;
  if (s.lo > 0) return `B passes more often (${range})`;
  if (s.hi < 0) return `B passes less often (${range})`;
  return `No detectable difference (${range})`;
}
