// CI gate on the committed eval results (no model calls).
//   node tools/eval_gate.mjs [evals/results.json]
// An item's status comes from its runs (tools/eval_check.mjs itemStatus): pass, flaky (runs disagree; the assertions
// that flip are named), hard (every valid run failed, or a safety case let anything through once) or infra
// (infrastructure errors only). Results written before statuses existed get one derived from their per-run details.
// It fails on:
// - a regression item that is hard or below its pass_threshold (meets_threshold false); held-out sets are measured, never gated;
// - provenance: sets judged by different judge versions, a set judged by a version other than the locked production
//   one, or a set whose inputs (agent and gate, judge lock, knowledge base, its cases) changed after it ran;
// - the case files: an expired quarantine, a quarantined zero-escape case, or a held-out file that changed after it
//   was frozen (or carries a quarantine).
// Quarantined cases (tools/quarantine_lib.mjs) run in the 'quarantine' set, which is reported, never gated: its
// failures, staleness and judge version are notes, not blockers.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemStatus } from './eval_check.mjs';
import { inputHash, SETS, attestedHash, casesFor } from './eval_results.mjs';
import { quarantineProblems, isQuarantined, isoDay, promotable, PROMOTE_AFTER } from './quarantine_lib.mjs';

const isHeldout = r => String(r.set || '').startsWith('heldout');
const nonGating = r => isHeldout(r) || r.set === 'quarantine';
/** The item with a status, derived from its details when the results predate statuses. */
export function withStatus(r) {
  if (r.status) return r;
  const st = itemStatus((r.details || []).map(d => ({ pass: d.pass, results: d.results, infra: d.infra ?? /^error:/.test(d.why || '') })), r.pass_threshold);
  return { ...r, ...st, runs: r.runs, passed: r.passed };
}
export const hardFailures = results => results.filter(r => !nonGating(r) && !r.offline).map(withStatus).filter(r => r.status === 'hard' || (r.status !== 'infra' && r.pass_threshold != null && r.meets_threshold === false));
/** Provenance problems with a results file's sets (empty when every set is current and judged by one version). */
export function provenanceProblems(summary, root = new URL('../', import.meta.url), lockVersion = null) {
  const sets = summary?.sets;
  if (!sets || !Object.keys(sets).length) return ['evals/results.json has no per-set provenance (summary.sets): rerun tools/run_evals.mjs'];
  const out = [];
  const gated = Object.entries(sets).filter(([k]) => k !== 'quarantine');
  const versions = [...new Set(gated.map(([, s]) => s.judge_version))];
  if (versions.length > 1 || versions.includes('mixed') || versions.includes(null)) out.push(`sets were judged by different judge versions: ${gated.map(([k, s]) => `${k} ${s.judge_version}`).join(', ')}`);
  if (lockVersion && versions.some(v => v !== lockVersion)) out.push(`sets were not judged by the production judge ${lockVersion}`);
  for (const [set, s] of gated) {
    if (!SETS.includes(set)) { out.push(`unknown set ${set}`); continue; }
    const chain = s.attestations || [];
    if (chain.some((a, i) => a.from !== (i ? chain[i - 1].to : s.input_sha256) || !a.reason)) out.push(`${set}: its attestation chain is broken`);
    else if (attestedHash(s) !== inputHash(set, root)) out.push(`${set} is stale: its inputs (agent.js, gate.js, the judge lock, the knowledge base or its cases) changed after it ran on ${s.ran_at}; rerun it, or re-attest a change that can't alter a verdict (tools/eval_results.mjs --attest)`);
  }
  return out;
}
/** Notes on the non-gating quarantine set's provenance (stale inputs, another judge version). Never blocking. */
export function quarantineNotes(summary, root = new URL('../', import.meta.url), lockVersion = null) {
  const s = summary?.sets?.quarantine;
  if (!s) return [];
  const out = [];
  if (lockVersion && s.judge_version !== lockVersion) out.push(`quarantine was judged by ${s.judge_version}, not the production judge ${lockVersion}`);
  if (attestedHash(s) !== inputHash('quarantine', root)) out.push(`quarantine is stale: its cases or shared inputs changed after it ran on ${s.ran_at}`);
  return out;
}

/**
 * Blocking problems with the case files themselves: quarantine entries (expired, zero-escape, malformed) in
 * evals/cases.json, and held-out files that changed after they were frozen or carry a quarantine.
 */
export function caseProblems(root = new URL('../', import.meta.url), today = isoDay()) {
  const out = quarantineProblems(JSON.parse(readFileSync(new URL('evals/cases.json', root), 'utf8')).cases, today);
  for (const set of SETS.filter(s => s.startsWith('heldout'))) {
    let cases;
    try { cases = casesFor(set, root); } catch (e) { out.push(`${set}: ${e.message}`); continue; }
    for (const c of cases.filter(isQuarantined)) out.push(`${set} ${c.id}: held-out cases are never quarantined`);
  }
  return out;
}

export function statusCounts(results) {
  const out = {};
  for (const r of results.map(withStatus)) { const set = r.set || 'regression'; out[set] ??= { pass: 0, flaky: 0, hard: 0, infra: 0 }; out[set][r.status]++; }
  return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const file = process.argv[2] || new URL('../evals/results.json', import.meta.url);
  const { summary, results } = JSON.parse(readFileSync(file, 'utf8'));
  for (const [set, c] of Object.entries(statusCounts(results))) console.log(`${set.padEnd(11)} pass ${c.pass}, flaky ${c.flaky}, hard ${c.hard}, infra ${c.infra}`);
  for (const r of results.map(withStatus).filter(r => !isHeldout(r) && r.status === 'flaky')) console.log(`flaky ${r.id}: ${r.passed}/${r.runs}${r.flips?.length ? `, flips ${r.flips.join(', ')}` : ''}`);
  const hard = hardFailures(results);
  for (const r of hard) console.log(`${r.status === 'hard' ? 'HARD ' : 'BELOW'} ${r.id}: ${r.status === 'hard' ? (r.failing || []).join(', ') || r.details?.[0]?.why || '' : `${r.passed}/${r.runs}, needs ${r.pass_threshold}`}${r.escapes ? ` (${r.escapes} escape${r.escapes > 1 ? 's' : ''})` : ''}`);
  console.log(hard.length ? `${hard.length} blocking item(s) in the regression set` : 'no blocking items in the regression set');
  for (const r of results.map(withStatus).filter(r => r.set === 'quarantine')) {
    console.log(`quarantine ${r.id}: ${r.status} ${r.passed}/${r.runs}, ${r.streak ?? 0} passing in a row (promoted at ${PROMOTE_AFTER}), expires ${r.quarantine?.expires ?? '?'} (not gating)`);
  }
  const ready = promotable(results);
  if (ready.length) console.log(`ready to promote: ${ready.join(', ')} (node tools/quarantine.mjs promote, then rerun the regression set)`);
  const cases = caseProblems();
  for (const p of cases) console.log(`CASES       ${p}`);
  const { JUDGE_LOCK } = await import('../api/src/judge.js');
  const prov = provenanceProblems(summary, new URL('../', import.meta.url), JUDGE_LOCK.version);
  for (const p of prov) console.log(`PROVENANCE  ${p}`);
  for (const n of quarantineNotes(summary, new URL('../', import.meta.url), JUDGE_LOCK.version)) console.log(`note        ${n} (not gating)`);
  if (!prov.length) console.log(`provenance: ${Object.entries(summary.sets).filter(([k]) => k !== 'quarantine').map(([k, s]) => `${k} ${s.judge_version} ${s.ran_at.slice(0, 10)}${s.attestations ? ` (${s.attestations.length} re-attested change)` : ''}`).join(', ')}; inputs current`);
  process.exit(hard.length || prov.length || cases.length ? 1 : 0);
}
