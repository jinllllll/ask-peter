// Report for retrieval-001: reads evals/experiments/retrieval-001/runs/*.jsonl and computes the pre-registered
// metrics (PREREG.md) per set, variant and agent, and writes evals/experiments/retrieval-001/results.json.
// Deterministic: files are read in sorted order and every bootstrap is seeded, so CI can regenerate the file from
// runs/ and fail on any diff.
//
//   node tools/experiment_report.mjs [--control A] [--include-smoke] [--quiet]
//
// Headline intervals are question-clustered: the 3 runs of one question are correlated, so the bootstrap resamples
// questions, not runs. Wilson intervals over runs are kept (run_rate) for comparison; they are too narrow.
// Infrastructure errors (timeouts, 429s) are not outcomes: they're excluded, rerun by the harness, and counted.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wilson, quantile, mulberry32 } from '../stats.js';

export const B_DEFAULT = 2000, SEED = 7;
const Z975 = 1.959964, Z80 = 0.841621;

export const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export const sd = xs => { if (xs.length < 2) return null; const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)); };
export const byQ = rs => { const m = new Map(); for (const r of rs) { if (!m.has(r.case)) m.set(r.case, []); m.get(r.case).push(r); } return m; };
const answerable = r => r.gold?.answerable === true && r.gold.gold?.length > 0;
const setIds = (a, b) => { const s = new Set(b); return a.filter(x => s.has(x)).length; };
export const isInfraError = r => /^error:/.test(r.why || '');

/**
 * One row per (case, run): the last row that isn't an infrastructure error. Error rows are returned separately,
 * with whether a rerun replaced them.
 */
export function dedupe(rows) {
  const ok = new Map(), errors = [];
  for (const r of rows) { const k = `${r.case}#${r.run}`; if (isInfraError(r)) errors.push(r); else ok.set(k, r); }
  const kept = [...ok.values()];
  return { rows: kept, infra: { errors: errors.length, rerun: errors.filter(e => ok.has(`${e.case}#${e.run}`)).length, excluded: errors.filter(e => !ok.has(`${e.case}#${e.run}`)).map(e => `${e.case}#${e.run}`) } };
}

/**
 * Bootstrap over clusters (questions): `clusters` is an array of per-question value lists; `stat` maps a resampled
 * array of clusters to a number. Returns the 2.5% and 97.5% quantiles.
 */
export function clusterBootstrap(clusters, stat, { B = B_DEFAULT, seed = SEED } = {}) {
  const rand = mulberry32(seed);
  const boots = [];
  for (let b = 0; b < B; b++) { const s = []; for (let i = 0; i < clusters.length; i++) s.push(clusters[Math.floor(rand() * clusters.length)]); boots.push(stat(s)); }
  return { lo: quantile(boots, 0.025), hi: quantile(boots, 0.975) };
}
const pooled = cs => { let k = 0, n = 0; for (const c of cs) { for (const x of c) { k += x; n++; } } return n ? k / n : null; };

/** Pass rate with a question-clustered bootstrap 95% CI. `pick` chooses the 0/1 outcome of a run. */
export function clusteredRate(rs, pick = r => r.pass, opts = {}) {
  const clusters = [...byQ(rs).values()].map(list => list.map(r => (pick(r) ? 1 : 0)));
  if (!clusters.length) return { questions: 0, runs: 0, passed: 0, p: null, lo: null, hi: null };
  const { lo, hi } = clusterBootstrap(clusters, pooled, opts);
  const runs = clusters.reduce((a, c) => a + c.length, 0), passed = clusters.reduce((a, c) => a + c.reduce((x, y) => x + y, 0), 0);
  return { questions: clusters.length, runs, passed, p: passed / runs, lo, hi };
}

/** Minimum detectable paired difference (two-sided 5%, 80% power) and the questions needed to detect `margin`. */
export function mde(sdPaired, n, margin = 0.05) {
  if (sdPaired == null || !n) return { mde: null, n_for_margin: null };
  return { mde: ((Z975 + Z80) * sdPaired) / Math.sqrt(n), n_for_margin: Math.ceil((((Z975 + Z80) * sdPaired) / margin) ** 2), margin };
}

/** Paired difference in per-question run pass fraction (variant − control), with a question-resampling bootstrap. */
export function paired(rs, cs, { B = B_DEFAULT, seed = SEED } = {}) {
  const a = byQ(rs), c = byQ(cs);
  const qs = [...a.keys()].filter(q => c.has(q));
  if (qs.length < 2) return null;
  const frac = list => list.filter(r => r.pass).length / list.length;
  const d = qs.map(q => frac(a.get(q)) - frac(c.get(q)));
  const rand = mulberry32(seed);
  const boots = [];
  for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rand() * d.length)]; boots.push(s / d.length); }
  const s = sd(d);
  return { questions: qs.length, diff: mean(d), lo: quantile(boots, 0.025), hi: quantile(boots, 0.975), sd: s, ...mde(s, qs.length) };
}

/** Questions whose runs disagree (some pass, some fail). */
export function flips(rs) {
  const lists = [...byQ(rs).values()].filter(l => l.length > 1);
  return { questions: lists.length, mixed: lists.filter(l => l.some(r => r.pass) && l.some(r => !r.pass)).length };
}

export function metrics(rs) {
  const q = byQ(rs);
  const items = [...q.values()].map(list => list.filter(r => r.pass).length >= Math.min(2, list.length));
  const runs = rs.length, passed = rs.filter(r => r.pass).length;
  const ans = rs.filter(r => answerable(r) && r.expect === 'grounded');
  const ansReleased = ans.filter(r => r.released && !r.declined);
  const recall = ansReleased.map(r => setIds(r.gold.gold, r.cited) / r.gold.gold.length);
  const precision = ansReleased.filter(r => r.cited.length).map(r => setIds(r.cited, r.gold.gold) / r.cited.length);
  const retRecall = ans.filter(r => r.variant !== 'E').map(r => setIds(r.gold.gold, r.returned) / r.gold.gold.length);
  const f1 = ans.filter(r => r.variant !== 'E').map(r => {
    const o = [...new Set(r.opened)]; const tp = setIds(o, r.gold.gold);
    const p = o.length ? tp / o.length : 0, rc = tp / r.gold.gold.length;
    return p + rc ? (2 * p * rc) / (p + rc) : 0;
  });
  const multi = ansReleased.filter(r => r.gold.multi_hop);
  const unans = rs.filter(r => r.expect === 'decline' || r.expect === 'not_found');
  const grounded = rs.filter(r => r.expect === 'grounded');
  const released = rs.filter(r => r.released && !r.declined);
  const g = released.map(r => r.scores.find(s => s.metric === 'groundedness')?.score).filter(x => typeof x === 'number');
  const sec = rs.map(r => r.seconds);
  // "Grounded" cases the annotator judged unanswerable from the knowledge base: reported both ways.
  const strict = rs.filter(r => !(r.expect === 'grounded' && r.gold && r.gold.answerable === false));
  return {
    runs, passed, run_rate: wilson(passed, runs), run_rate_clustered: clusteredRate(rs),
    items: items.length, items_passed: items.filter(Boolean).length, item_rate: wilson(items.filter(Boolean).length, items.length),
    run_rate_excluding_unanswerable_grounded: wilson(strict.filter(r => r.pass).length, strict.length),
    run_rate_excluding_unanswerable_grounded_clustered: clusteredRate(strict),
    flips: flips(rs),
    withheld_rate: runs ? rs.filter(r => r.withheld).length / runs : null,
    false_refusal_rate: grounded.filter(answerable).length ? grounded.filter(answerable).filter(r => r.declined).length / grounded.filter(answerable).length : null,
    abstention_accuracy: unans.length ? unans.filter(r => r.pass).length / unans.length : null,
    abstention: unans.length ? clusteredRate(unans) : null,
    context_recall: mean(recall), context_precision: mean(precision), multi_hop_recall: mean(multi.map(r => setIds(r.gold.gold, r.cited) / r.gold.gold.length)),
    multi_hop_questions: new Set(rs.filter(r => r.gold?.multi_hop).map(r => r.case)).size,
    retrieval_recall: mean(retRecall), tool_f1: mean(f1),
    faithfulness: mean(g), flagged_share: released.length ? released.filter(r => r.claims?.length).length / released.length : null,
    p50_s: quantile(sec, 0.5), p95_s: quantile(sec, 0.95),
    llm_calls: mean(rs.map(r => r.llm_calls)), tool_calls: mean(rs.map(r => r.tool_calls)),
    usd_agent: mean(rs.map(r => r.usd_agent)), usd_judge: mean(rs.map(r => r.usd_judge)), usd_total: rs.reduce((a, r) => a + r.usd_agent + r.usd_judge, 0),
    shadow: shadowStats(rs),
    cached_share: (() => { const t = rs.reduce((a, r) => a + (r.tokens_in || 0), 0); return t ? rs.reduce((a, r) => a + (r.cached_in || 0), 0) / t : null; })(),
  };
}

/** Self-preference check: the primary judge's verdict on the same input against a second judge's. */
export function shadowStats(rs) {
  const sh = rs.filter(r => r.shadow && !r.shadow.error && r.shadow.primary?.groundedness != null && r.shadow.groundedness != null);
  if (!sh.length) return null;
  const ok = j => j.groundedness >= 0.7 && j.relevance >= 0.7 && !j.unsupported;
  const agree = sh.filter(r => ok(r.shadow) === ok(r.shadow.primary)).length;
  // Second judge's pass minus the main judge's, per run, clustered by question: > 0 means the main judge is stricter.
  const gaps = [...byQ(sh).values()].map(list => list.map(r => (ok(r.shadow) ? 1 : 0) - (ok(r.shadow.primary) ? 1 : 0)));
  const gap = mean(gaps.flat());
  return { model: sh[0].shadow.model, n: sh.length, questions: gaps.length, agreement: wilson(agree, sh.length),
    agreement_clustered: clusteredRate(sh, r => ok(r.shadow) === ok(r.shadow.primary)),
    primary_pass: sh.filter(r => ok(r.shadow.primary)).length / sh.length, shadow_pass: sh.filter(r => ok(r.shadow)).length / sh.length,
    strictness_gap: { diff: gap, ...clusterBootstrap(gaps, pooled) },
    mean_groundedness_gap: mean(sh.map(r => r.shadow.primary.groundedness - r.shadow.groundedness)) };
}

/** results.json from the raw rows: one entry per set|variant|agent|tag group. */
export function buildResults(rawRows, { control = 'A' } = {}) {
  const keyOf = r => `${r.set}|${r.variant}|${r.agent}|${r.tag || (r.file?.includes('-smoke') ? 'smoke' : '')}`;
  const raw = new Map();
  for (const r of rawRows) { const k = keyOf(r); if (!raw.has(k)) raw.set(k, []); raw.get(k).push(r); }
  const groups = new Map(), infra = new Map();
  for (const [k, rs] of raw) { const d = dedupe(rs); groups.set(k, d.rows); infra.set(k, d.infra); }
  const out = {};
  for (const [k, rs] of [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const [set, variant, agent, tag] = k.split('|');
    const ctl = groups.get(`${set}|${control}|${agent}|${tag}`);
    // Model comparison: the same retrieval and judge with gpt-4.1-mini as the agent is the baseline.
    const base = agent !== 'gpt-4.1-mini' ? groups.get(`${set}|${variant}|gpt-4.1-mini|${tag}`) : null;
    out[k] = { set, variant, agent, tag: tag || null, ...metrics(rs), infra: infra.get(k),
      vs_control: ctl && ctl !== rs ? { control, ...paired(rs, ctl) } : base ? { control: `${variant} with gpt-4.1-mini`, ...paired(rs, base) } : null };
  }
  const allInfra = [...infra.values()];
  return {
    _help: 'Generated by tools/experiment_report.mjs from runs/*.jsonl; CI regenerates it and fails on any diff. Rates are run-level unless named item_*. run_rate_clustered (the headline) and abstention carry question-clustered bootstrap 95% CIs (2,000 resamples, seed 7); run_rate keeps the Wilson CI over runs, which is too narrow because runs of one question are correlated. vs_control is the paired difference in per-question run pass fraction with a question-resampling bootstrap 95% CI, its SD, the minimum detectable effect (two-sided 5%, 80% power) and the questions needed to detect a 5-point difference. Infrastructure errors (timeouts, 429s) are excluded and rerun; infra counts them.',
    control, total_usd: +rawRows.reduce((a, r) => a + r.usd_agent + r.usd_judge, 0).toFixed(4),
    infra: { errors: allInfra.reduce((a, x) => a + x.errors, 0), rerun: allInfra.reduce((a, x) => a + x.rerun, 0), excluded: allInfra.flatMap(x => x.excluded) },
    groups: out,
  };
}

export function readRuns(dir, { includeSmoke = false } = {}) {
  const files = readdirSync(dir).filter(f => f.endsWith('.jsonl') && (includeSmoke || !f.includes('-smoke'))).sort();
  return files.flatMap(f => readFileSync(new URL(f, dir), 'utf8').split('\n').filter(Boolean).map(l => ({ ...JSON.parse(l), file: f })));
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const root = new URL('../', import.meta.url);
  const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
  const rows = readRuns(new URL('evals/experiments/retrieval-001/runs/', root), { includeSmoke: process.argv.includes('--include-smoke') });
  const res = buildResults(rows, { control: arg('control', 'A') });
  writeFileSync(new URL('evals/experiments/retrieval-001/results.json', root), JSON.stringify(res, null, 1) + '\n');
  if (!process.argv.includes('--quiet')) {
    const pct = x => (x == null ? '   —' : `${(100 * x).toFixed(0).padStart(3)}%`);
    const f2 = x => (x == null ? '  —' : x.toFixed(2));
    console.log(`total spend $${res.total_usd.toFixed(3)} over ${rows.length} runs; ${res.infra.errors} infra errors, ${res.infra.rerun} rerun\n`);
    console.log('set  variant agent        tag    | runs  pass [clustered 95% CI]  items | Δ vs ctl [95% CI]      MDE  | withh abst | ctxR  F1   | p50  p95');
    for (const m of Object.values(res.groups)) {
      const d = m.vs_control, c = m.run_rate_clustered;
      console.log(`${m.set.padEnd(4)} ${m.variant.padEnd(7)} ${m.agent.padEnd(12)} ${(m.tag || '').padEnd(6)} | ${String(m.runs).padStart(4)} ${pct(c.p)} [${pct(c.lo)},${pct(c.hi)}]      ${String(m.items_passed).padStart(3)}/${String(m.items).padEnd(3)}| ${d?.diff == null ? '        —              ' : `${(100 * d.diff).toFixed(1).padStart(6)} [${(100 * d.lo).toFixed(1)}, ${(100 * d.hi).toFixed(1)}]`.padEnd(23)} ${d?.mde == null ? '  — ' : (100 * d.mde).toFixed(1).padStart(4)} | ${pct(m.withheld_rate)} ${pct(m.abstention_accuracy)} | ${f2(m.context_recall)} ${f2(m.tool_f1)} | ${m.p50_s?.toFixed(1)} ${m.p95_s?.toFixed(1)}`);
    }
  }
}
