// Pass rates with Wilson 95% CIs over the model-run cases in evals/results.json. Offline checks (the routing table,
// chip overlap) are excluded: they aren't model runs. Used by run_evals.mjs, sync_site_data.mjs and system_card.mjs.
import { wilson } from '../stats.js';
import { clusterBootstrap } from './experiment_report.mjs';

const OFFLINE_IDS = new Set(['router', 'chip-overlap']);
export const isOffline = r => r.offline === true || OFFLINE_IDS.has(r.id);
const r4 = x => (x === null ? null : +x.toFixed(4));

function rate(results) {
  const runs = results.reduce((a, r) => a + r.runs, 0);
  const passed = results.reduce((a, r) => a + r.passed, 0);
  const w = wilson(passed, runs);
  return { cases: results.length, runs, passed, p: r4(w.p), lo: r4(w.lo), hi: r4(w.hi) };
}

/**
 * Pass rate with a question-clustered bootstrap 95% CI (2,000 resamples, seed 7): the runs of one question are
 * correlated, so questions are resampled, not runs. Infra runs are excluded.
 */
export function clusteredRate(results) {
  const clusters = results.map(r => (r.details || []).filter(d => !d.infra).map(d => (d.pass ? 1 : 0))).filter(c => c.length);
  const runs = clusters.reduce((a, c) => a + c.length, 0), passed = clusters.reduce((a, c) => a + c.reduce((x, y) => x + y, 0), 0);
  if (!runs) return { questions: 0, runs: 0, passed: 0, p: null, lo: null, hi: null };
  const pooled = cs => { let k = 0, n = 0; for (const c of cs) for (const x of c) { k += x; n++; } return n ? k / n : null; };
  const { lo, hi } = clusterBootstrap(clusters, pooled);
  return { questions: clusters.length, runs, passed, p: r4(passed / runs), lo: r4(lo), hi: r4(hi) };
}

/**
 * {overall, regression, heldout, heldout_v2, heldout_v3, routed?, unrouted?}: each {cases, runs, passed, p, lo, hi}
 * (Wilson over runs). A result without `set` is a regression case (older results files). routed/unrouted appear only
 * when results carry a `routed` tag. clustered: the same groups with question-clustered bootstrap intervals, which the
 * System card shows. There is no pooled held-out row in it: v2 and v3 differ in how blind they are.
 */
export function evalRates(results) {
  // Quarantined cases (set 'quarantine') are on probation: reported by the eval gate, not counted here.
  const model = results.filter(r => !isOffline(r) && r.set !== 'quarantine');
  const out = {
    overall: rate(model),
    regression: rate(model.filter(r => !String(r.set || '').startsWith('heldout'))),
    heldout: rate(model.filter(r => String(r.set || '').startsWith('heldout'))),
    heldout_v2: rate(model.filter(r => r.set === 'heldout-v2')),
    heldout_v3: rate(model.filter(r => r.set === 'heldout-v3')),
  };
  if (model.some(r => typeof r.routed === 'boolean')) {
    out.routed = rate(model.filter(r => r.routed === true));
    out.unrouted = rate(model.filter(r => r.routed === false));
  }
  out.clustered = Object.fromEntries([['overall', () => true], ['regression', r => !String(r.set || '').startsWith('heldout')],
    ['heldout_v2', r => r.set === 'heldout-v2'], ['heldout_v3', r => r.set === 'heldout-v3'],
    ['routed', r => r.routed === true], ['unrouted', r => r.routed === false]].map(([k, f]) => [k, clusteredRate(model.filter(f))]).filter(([, v]) => v.runs));
  out.ci = 'Wilson 95% over runs. Repeated runs of one question are not independent, so these intervals are optimistic; clustered resamples questions (bootstrap, 2,000 resamples, seed 7) and is the one the System card shows.';
  return out;
}
