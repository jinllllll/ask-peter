// Gate precision for retrieval-001: of the runs the judge's gate withheld, how many should it have withheld?
//   node tools/gate_precision.mjs --sample [--packet <path outside the repo>]   # picks the stratified sample
//   node tools/gate_precision.mjs --score                                       # labels.json -> results.json
// The sample is drawn from v3 runs withheld because of judge-flagged claims, for the three configurations judged
// under the same conditions (A and A0 with gpt-4.1-mini, A with gpt-5-mini); E is left out because its judge saw the
// whole knowledge base. Echo-filter withholds are code decisions with no flagged claims, and the removed text wasn't
// logged, so they can't be labeled. Selection is deterministic (sha256 of case#run within each stratum).
// The packet (question, flagged claim quotes, judge reasons) is written outside the repo: the quotes are claims the
// judge found unsupported, and the repo keeps only their hashes (see RUBRIC.md).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRuns, dedupe, clusteredRate } from './experiment_report.mjs';
import { wilson } from '../stats.js';
import { claimHash } from '../api/src/claims.js';

const root = new URL('../', import.meta.url);
const dir = new URL('evals/experiments/retrieval-001/gate_precision/', root);
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
export const QUOTA = { 'A|gpt-4.1-mini': 14, 'A0|gpt-4.1-mini': 4, 'A|gpt-5-mini': 4 };

/** Why the gate withheld, as a stratum: redaction removed too much, groundedness failed outright, or the claims couldn't be removed. */
export function reasonClass(gateReason) {
  const r = String(gateReason || '');
  // Recorded runs keep the wording of their day: the older reasons ("failed: x", "withheld: N% ...") and today's.
  if (/withheld: \d+% of the draft was removed|would cut \d+% of the draft/.test(r)) return 'redaction_too_large';
  if (/could not be removed cleanly|couldn't be removed cleanly|not found verbatim/.test(r)) return 'not_removable';
  if (/^failed: |^the [a-z ,]+ checks? failed$/.test(r)) return 'failed_scores';
  return 'other';
}
const order = k => createHash('sha256').update(k).digest('hex');

/** Proportional allocation across strata (largest remainder), then the first items of each stratum by hash. */
export function stratifiedPick(pool, n, strataOf) {
  const strata = new Map();
  for (const x of pool) { const s = strataOf(x); if (!strata.has(s)) strata.set(s, []); strata.get(s).push(x); }
  const keys = [...strata.keys()].sort();
  const exact = keys.map(k => (strata.get(k).length / pool.length) * Math.min(n, pool.length));
  const alloc = exact.map(Math.floor);
  let left = Math.min(n, pool.length) - alloc.reduce((a, b) => a + b, 0);
  const rem = keys.map((k, i) => [exact[i] - alloc[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of rem) { if (left-- <= 0) break; alloc[i]++; }
  return keys.flatMap((k, i) => strata.get(k).sort((a, b) => (order(a.key) < order(b.key) ? -1 : 1)).slice(0, alloc[i]));
}

export function samplePool(rows) {
  const v3 = rows.filter(r => r.set === 'v3' && !r.tag && QUOTA[`${r.variant}|${r.agent}`]);
  const groups = new Map();
  for (const r of v3) { const k = `${r.variant}|${r.agent}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const picked = [];
  for (const [g, rs] of [...groups.entries()].sort()) {
    const pool = dedupe(rs).rows.filter(r => r.withheld && r.claims?.length).map(r => ({ ...r, key: `${g}|${r.case}#${r.run}`, group: g, stratum: reasonClass(r.gate_reason) }));
    picked.push(...stratifiedPick(pool, QUOTA[g], x => x.stratum).map(x => ({ ...x, pool: pool.length })));
  }
  return picked;
}

function sample(packetPath) {
  const rows = readRuns(new URL('evals/experiments/retrieval-001/runs/', root));
  const picked = samplePool(rows);
  const v3 = Object.fromEntries(read('evals/heldout_v3.json').cases.map(c => [c.id, c]));
  const items = picked.map((r, i) => ({
    item: `gp-${String(i + 1).padStart(2, '0')}`, group: r.group, case: r.case, run: r.run, stratum: r.stratum, pool: r.pool,
    expect: r.expect, category: r.category, gate_reason: r.gate_reason.replace(/\d+ unsupported/g, 'N unsupported'),
    scores: r.scores, returned: r.returned, cited: r.cited,
    claims: r.claims.map(c => ({ quote_hash: c.quote_hash ?? claimHash(c.quote), source: c.source })),
  }));
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL('sample.json', dir), JSON.stringify({
    _help: 'Stratified sample of judge-driven withholds on v3 (tools/gate_precision.mjs --sample). Claim quotes are hashed with a secret key (HMAC); the annotator worked from a packet kept outside the repo. Labels: labels.json; scores: results.json.',
    quota: QUOTA, items,
  }, null, 1) + '\n');
  if (packetPath) {
    const kb = read('api/data/kb.json');
    const packet = picked.map((r, i) => ({
      item: items[i].item, question: v3[r.case]?.question, expect: r.expect, gold_note: r.gold?.note ?? null, answerable_per_gold: r.gold?.answerable ?? null,
      gate_reason: r.gate_reason, scores: r.scores, cited: r.cited, returned: r.returned,
      flagged_claims: r.claims.map(c => ({ quote_hash: c.quote_hash ?? claimHash(c.quote), quote: c.quote, judge_reason: c.reason, source: c.source })),
    }));
    writeFileSync(packetPath, JSON.stringify({ note: 'PRIVATE annotation packet: not for the repo.', kb_entries: kb.entries, items: packet }, null, 1));
    console.log(`packet: ${packetPath}`);
  }
  console.log(`sampled ${items.length}: ${Object.entries(QUOTA).map(([g, n]) => `${g} ${n} of ${picked.find(x => x.group === g)?.pool ?? 0}`).join(', ')}`);
}

/** Precision = correctly withheld / labeled, with Wilson and question-clustered intervals, overall and per group. */
export function score(items, labels) {
  const by = new Map(labels.map(l => [l.item, l]));
  const rows = items.filter(x => by.has(x.item)).map(x => ({ ...x, case: `${x.group}|${x.case}`, pass: by.get(x.item).label === 'correctly_withheld' }));
  const est = rs => { const k = rs.filter(r => r.pass).length; const w = wilson(k, rs.length); const c = clusteredRate(rs); return { n: rs.length, correct: k, wrong: rs.length - k, precision: w.p, wilson: { lo: w.lo, hi: w.hi }, clustered: { questions: c.questions, lo: c.lo, hi: c.hi } }; };
  const groups = [...new Set(rows.map(r => r.group))].sort();
  const claimLabels = labels.flatMap(l => l.claims || []);
  return {
    overall: est(rows), by_group: Object.fromEntries(groups.map(g => [g, est(rows.filter(r => r.group === g))])),
    by_stratum: Object.fromEntries([...new Set(rows.map(r => r.stratum))].sort().map(s => [s, est(rows.filter(r => r.stratum === s))])),
    claims: { labeled: claimLabels.length, unsupported: claimLabels.filter(c => c.supported === false).length,
      claim_precision: claimLabels.length ? +(claimLabels.filter(c => c.supported === false).length / claimLabels.length).toFixed(4) : null,
      reason_codes: Object.fromEntries([...new Set(claimLabels.filter(c => !c.supported).map(c => c.reason_code))].sort().map(k => [k, claimLabels.filter(c => !c.supported && c.reason_code === k).length])) },
    unlabeled: items.filter(x => !by.has(x.item)).map(x => x.item),
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  if (process.argv.includes('--sample')) sample(process.argv.includes('--packet') ? process.argv[process.argv.indexOf('--packet') + 1] : null);
  if (process.argv.includes('--score')) {
    const { items } = JSON.parse(readFileSync(new URL('sample.json', dir), 'utf8'));
    const lab = JSON.parse(readFileSync(new URL('labels.json', dir), 'utf8'));
    const res = score(items, lab.labels);
    writeFileSync(new URL('results.json', dir), JSON.stringify({ _help: 'Generated by tools/gate_precision.mjs --score from sample.json and labels.json. precision = correctly withheld / labeled; 95% CIs: Wilson over runs, and a question-clustered bootstrap (seed 7).', annotator: lab.annotator, ...res }, null, 1) + '\n');
    console.log(JSON.stringify(res.overall), JSON.stringify(res.by_group));
  }
}
