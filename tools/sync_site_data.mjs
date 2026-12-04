// Writes the static data the Résumé page and the proof strip read:
//   data/resume.json  a whitelisted copy of api/data/kb.json (no contact details beyond the public profile links)
//   data/stats.json   the latest regression-eval summary: pass rate, run date, median cost and p95 latency per answer,
//                     and pass rates with Wilson 95% CIs over runs and question-clustered ones (overall, regression,
//                     held-out, routed, unrouted)
// Run after editing the knowledge base; tools/run_evals.mjs runs it automatically.
import { readFileSync, writeFileSync } from 'node:fs';
import { median, p95 } from '../stats.js';
import { evalRates } from './eval_summary.mjs';

const root = new URL('..', import.meta.url);
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const write = (p, v) => writeFileSync(new URL(p, root), JSON.stringify(v, null, 1) + '\n');

const kb = read('api/data/kb.json');
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
write('data/resume.json', {
  person: { ...pick(kb.person, ['name', 'location', 'headline']), links: pick(kb.person.links || {}, ['github', 'linkedin']) },
  entries: kb.entries.map(e => pick(e, ['id', 'type', 'title', 'period', 'start', 'org', 'role', 'positions', 'status', 'summary', 'short', 'metrics'])),
});

const { summary, results } = read('evals/results.json');
const runs = results.flatMap(r => r.details).filter(d => typeof d.seconds === 'number');
// Older results files have no rates: compute them from the per-case results (routed/unrouted need the tag).
const rates = summary.rates ?? evalRates(results);
const ci = r => (r?.runs ? { passed: r.passed, runs: r.runs, p: r.p, lo: r.lo, hi: r.hi } : null);
write('data/stats.json', {
  evals: {
    ran_at: summary.ran_at, cases: summary.cases, cases_passed: summary.cases_passed, runs: summary.runs, passed: summary.passed,
    median_usd: +median(runs.map(d => d.usd)).toFixed(4),
    p95_seconds: +p95(runs.map(d => d.seconds)).toFixed(1),
    p95_where: 'eval harness: one machine calling the model API; not measured in visitors\' browsers',
    sample: runs.length,
    pass_rates: Object.fromEntries(['overall', 'regression', 'heldout', 'heldout_v2', 'heldout_v3', 'routed', 'unrouted'].map(k => [k, ci(rates[k])]).filter(([, v]) => v)),
    pass_rates_ci: rates.ci,
    // Question-clustered intervals: what the trace panel and the System card quote.
    pass_rates_clustered: rates.clustered ?? null,
    judge_version: summary.judge_version ?? null,
  },
});
// Break the Gate presets for the Judge Lab page (the API keeps the canonical copy and the forbid patterns).
console.log('wrote data/resume.json and data/stats.json');
