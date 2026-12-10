// Runs the mock-interview checker (api/judge/goal-v1.md, locked in api/judge/goal.lock.json) on the hand-built
// transcripts in evals/mock_checker_cases.json and reports, case by case, the status each checklist item ended with
// after the checker and its code checks (tools/mock_lib.mjs) against the status written before any run. No
// reliability statistic is computed.
//   node tools/run_mock_checker.mjs --eval-deployments                 # the 12 tuning cases
//   node tools/run_mock_checker.mjs --eval-deployments --only <id>     # one tuning case
//   node tools/run_mock_checker.mjs --eval-deployments --heldout --final   # the 8 held-out cases, once, at the end
//   node tools/run_mock_checker.mjs --eval-deployments --split heldout2 --final   # the second held-out set (written 2026-12-09, for January)
//   ... --lock <candidate lock> --out <file>    # a pre-registered candidate prompt, its results kept apart from the current one's
//   ... --label "<purpose>"                     # recorded with the split's results (e.g. an informational baseline)
// The held-out cases are frozen by hash (evals/mock_checker_heldout.sha256) and refused without --final. Every call
// is reserved in the build ledger (data/mock/spend.json, the $2 ceiling) before it's made and settled after; these
// are test calls on the eval-only deployments, not site traffic, so they don't touch the site's daily counters.
// Results: evals/mock_checker_results.json (one section per split, replaced by its latest run).
import './mock_env.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runChecker, checkerPrompt, buildLedger, readJson, writeJson, objectHash } from './mock_lib.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const CASES = 'evals/mock_checker_cases.json';
export const HELDOUT_HASH = 'evals/mock_checker_heldout.sha256';
export const RESULTS = 'evals/mock_checker_results.json';

/** The cases of one split, each with its interview's goal and checklist and its turns numbered. */
export function loadCases(root, split) {
  const doc = JSON.parse(readFileSync(join(root, CASES), 'utf8'));
  return doc.cases.filter(c => c.split === split).map(c => ({
    ...c, goal: doc.interviews[c.interview].goal, checklist: doc.interviews[c.interview].checklist,
    turns: c.turns.map((t, i) => ({ turn: i + 1, question: t.question, checklist_item: t.checklist_item,
      answer: { text: t.answer.text, released: t.answer.released === true, withheld: t.answer.withheld === true, declined: t.answer.declined === true, truncated: t.answer.truncated === true } })),
  }));
}
/** The held-out cases' hash: their content and the interviews they use. */
export function heldoutHash(root, split = 'heldout') {
  const doc = JSON.parse(readFileSync(join(root, CASES), 'utf8'));
  return objectHash({ interviews: doc.interviews, cases: doc.cases.filter(c => c.split === split) });
}
/** A held-out split's hash file: evals/mock_checker_heldout.sha256, evals/mock_checker_heldout2.sha256, … */
export const heldoutHashFile = split => (split === 'heldout' ? HELDOUT_HASH : `evals/mock_checker_${split}.sha256`);

/** One case's report: per item the expected and final status, what the checker said and which code checks failed. */
export function caseReport(c, checked) {
  const items = c.checklist.map(({ id }) => {
    const r = checked.results.find(x => x.item === id);
    return { item: id, expected: c.expected[id], got: r.status, match: r.status === c.expected[id], checker_status: r.checker_status, turn: r.turn, quote: r.quote, failed: r.failed };
  });
  return { id: c.id, split: c.split, covers: c.covers, pass: items.every(i => i.match), checker_ok: checked.ok, attempts: checked.attempts, error: checked.error, items };
}

// Test calls aren't site traffic: no daily counters, only the build ledger.
const noSiteAccounting = { reserve: async () => ({ at: new Date() }), settle: async () => {} };

async function main(argv) {
  const has = k => argv.includes(`--${k}`);
  const val = k => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
  const split = val('split') ?? (has('heldout') ? 'heldout' : 'tuning');
  if (!/^(?:tuning|heldout\d*)$/.test(split)) { console.log(`unknown split ${split}`); return 1; }
  if (split.startsWith('heldout')) {
    if (!has('final')) { console.log('the held-out cases run once, at the end: add --final when the owner says so'); return 2; }
    const hashFile = heldoutHashFile(split);
    const want = existsSync(join(ROOT, hashFile)) ? readFileSync(join(ROOT, hashFile), 'utf8').trim() : null;
    if (heldoutHash(ROOT, split) !== want) { console.log(`the held-out cases don't match ${hashFile}: they changed after they were frozen`); return 1; }
  }
  const { getClient, JUDGE_MODEL } = await import(pathToFileURL(join(ROOT, 'api', 'src', 'agent.js')).href);
  const lockPath = val('lock') ?? undefined;
  const { lock } = checkerPrompt(ROOT, lockPath);
  if (JUDGE_MODEL !== lock.model) { console.log(`the checker needs ${lock.model} (the judge deployment is ${JUDGE_MODEL})`); return 1; }
  const only = val('only');
  const cases = loadCases(ROOT, split).filter(c => !only || c.id === only);
  if (!cases.length) { console.log(`no ${split} case ${only ?? ''}`); return 1; }
  const maxUsd = Number(val('max-usd') ?? 0.1);
  const ledger = buildLedger(join(ROOT, 'data', 'mock', 'spend.json'), { tool: 'run_mock_checker' });
  const startTotal = ledger.total();
  const llm = getClient();
  const ranAt = new Date().toISOString();
  const reports = [];
  for (const c of cases) {
    if (ledger.total() - startTotal >= maxUsd) { console.log(`stopping: $${maxUsd} spent this run (--max-usd)`); break; }
    const spent = [];
    const checked = await runChecker({ llm, deployment: process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT, root: ROOT, goal: c.goal, checklist: c.checklist, turns: c.turns,
      ctx: { ledger, acct: noSiteAccounting, spent }, ref: c.id, lockPath });
    const r = { ...caseReport(c, checked), usd: +spent.reduce((a, s) => a + s.usd, 0).toFixed(6) };
    reports.push(r);
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${c.id}  ${r.items.map(i => `${i.item}:${i.got}${i.match ? '' : `(want ${i.expected}; checker ${i.checker_status}${i.failed.length ? `; ${i.failed.join(',')}` : ''})`}`).join('  ')}  $${r.usd}`);
  }
  const usd = +(ledger.total() - startTotal).toFixed(6);
  if (!only) {
    const file = join(ROOT, val('out') ?? RESULTS);
    const doc = readJson(file, { _help: 'Mock-interview checker test results (tools/run_mock_checker.mjs), case by case: per checklist item the status written before any run, the status after the checker and its code checks, what the checker said and which code checks failed. No reliability statistic.' });
    doc[split] = { checker_version: lock.version, prompt_sha256: lock.sha256, model: lock.model, ...(val('label') ? { purpose: val('label') } : {}), ran_at: ranAt, cases: reports.length, usd, results: reports };
    writeJson(file, doc);
    console.log(`wrote ${val('out') ?? RESULTS} (${split})`);
  }
  console.log(`${reports.filter(r => r.pass).length}/${reports.length} cases matched; $${usd} this run; build ledger total $${ledger.total()}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`${e.name}: ${e.message}`); process.exitCode = 1; });
}
