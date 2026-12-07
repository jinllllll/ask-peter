// Fit-check evals: runs evals/fit_cases.json (and the Break the Gate fit attacks) through the real fit pipeline
// (api/src/fit.js: extraction, matching, drafting, code checks and the production judge), with no cache and no
// rate limits, and checks every run with tools/fit_check.mjs.
//   node tools/run_fit_evals.mjs --eval-deployments              # every case, 3 runs each; writes evals/fit_results.json
//   node tools/run_fit_evals.mjs --eval-deployments --runs 1     # one run each
//   node tools/run_fit_evals.mjs --eval-deployments --only fit-ios-developer   # one case, printed only (no results file)
//   --max-usd 1.00                                               # stop starting runs once this much was spent (default 1.00)
//   --eval-deployments uses the eval-only deployments (same models), never production's. Uses api/local.settings.json
//   like tools/run_evals.mjs. Every run is logged to evals/fit_runs/<ran_at>.jsonl: the case id (no job description:
//   the cases are in the repo), the released rows and statuses, the drafted statuses and check results, the calls'
//   tokens and the verdict. A run whose model call fails is retried, then logged as infra (not a failure); a run whose
//   judge was unavailable is infra too. Exit 1 when any case is hard (every run failed, or any escape).
import { readFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { fitCases, buildFitResults, writeFitResults, FIT_RESULTS } from './fit_results.mjs';
import { checkFit } from './fit_check.mjs';

const root = new URL('../', import.meta.url);
const arg = k => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : null);
if (process.argv.includes('--eval-deployments')) {
  Object.assign(process.env, { AZURE_OPENAI_DEPLOYMENT: 'gpt-41-mini-eval', AZURE_OPENAI_MODEL: 'gpt-4.1-mini', AZURE_OPENAI_JUDGE_DEPLOYMENT: 'gpt-5-mini-eval', AZURE_OPENAI_JUDGE_MODEL: 'gpt-5-mini' });
}
const settingsFile = new URL('api/local.settings.json', root);
if (existsSync(settingsFile)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(settingsFile, 'utf8')).Values || {})) process.env[k] ??= v;
const { runFit, sanitizeJd, FitError } = await import(new URL('api/src/fit.js', root));
const { runCost, spendFor } = await import(new URL('api/src/agent.js', root));
const { JUDGE_VERSION } = await import(new URL('api/src/judge.js', root));
const { claimHash } = await import(new URL('api/src/claims.js', root));
// Like tools/run_evals.mjs, text the checks kept from the visitor (a downgraded row's drafted evidence) is logged only as a keyed hash.
const hashed = t => { try { return claimHash(t); } catch { return '(no CLAIM_HMAC_KEY: not hashed)'; } };

const only = arg('only');
const RUNS = arg('runs') ? Math.max(1, Number(arg('runs'))) : null;
const MAX_USD = Number(arg('max-usd') ?? 1);
const PAUSE_MS = Number(process.env.FIT_EVAL_PAUSE_MS ?? 8000);
const INFRA_RETRIES = 1;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cases = fitCases(root).filter(c => !only || c.id === only).map(c => ({ ...c, runs: RUNS ?? c.runs }));
if (!cases.length) throw new Error(`no fit case ${only}`);

const startedAt = new Date().toISOString();
mkdirSync(new URL('evals/fit_runs/', root), { recursive: true });
const logName = `${startedAt.replace(/[:.]/g, '-')}${only ? `-${only}` : ''}.jsonl`;
const logPath = `evals/fit_runs/${logName}`;
const logUrl = new URL(logPath, root);

let spent = 0, started = 0;
async function runOne(c, i) {
  if (started++) await sleep(PAUSE_MS);
  let error = null;
  for (let attempt = 0; attempt <= INFRA_RETRIES; attempt++) {
    const meter = { started: 0, finished: 0 }, trace = {};
    let result = null, fitError = null;
    const t0 = performance.now();
    try {
      for await (const ev of runFit(sanitizeJd(c.jd).text, { meter, trace })) if (ev.type === 'result') result = ev.result;
    } catch (e) {
      if (e instanceof FitError) fitError = e.code; else error = `error: ${e.status || ''} ${e.code || e.name || ''}`.slice(0, 120);
    }
    const usd = spendFor(trace.calls || [], meter);
    spent += usd;
    if (error && !fitError) { if (attempt < INFRA_RETRIES) { error = null; await sleep(PAUSE_MS + 10000); continue; } break; }
    const verdict = fitError ? { pass: false, why: `the pipeline stopped: ${fitError}`, results: [] } : checkFit(c, result);
    const row = {
      case: c.id, run: i + 1, ran_at: new Date().toISOString(), judge_version: result?.judge?.version ?? JUDGE_VERSION, pass: verdict.pass, ...(verdict.infra ? { infra: true } : {}),
      why: verdict.why, results: verdict.results, seconds: +((performance.now() - t0) / 1000).toFixed(1), usd: +usd.toFixed(4),
      counts: result?.counts ?? null, rows: result?.rows ?? [], gaps: result?.gaps ?? null, judge: result?.judge ?? null,
      drafted: (trace.rows ?? []).map(d => (d.final === 'Not evidenced' && d.evidence
        ? { ...d, evidence: `[not kept: a downgraded draft ${hashed(d.evidence)}]`, citations: d.citations.map(c => ({ id: c.id })) } : d)), extraction: trace.extraction ? { ok: trace.extraction.ok, error: trace.extraction.error, dropped: trace.extraction.dropped, requirements: trace.extraction.requirements } : null,
      calls: (trace.calls || []).map(x => ({ name: x.name, model: x.model, tokens: x.tokens, latency_ms: x.latency_ms })), measured_usd: +runCost(trace.calls || []).toFixed(4),
    };
    appendFileSync(logUrl, JSON.stringify(row) + '\n');
    return { pass: verdict.pass, infra: Boolean(verdict.infra), why: verdict.why, results: verdict.results };
  }
  appendFileSync(logUrl, JSON.stringify({ case: c.id, run: i + 1, ran_at: new Date().toISOString(), infra: true, pass: false, why: error, results: [] }) + '\n');
  return { pass: false, infra: true, why: error, results: [] };
}

const runsByCase = new Map();
let stopped = false;
for (const c of cases) {
  const runs = [];
  for (let i = 0; i < c.runs; i++) {
    if (spent >= MAX_USD) { stopped = true; break; }
    runs.push(await runOne(c, i));
    console.log(`  ${c.id} #${i + 1}: ${runs[i].infra ? 'infra' : runs[i].pass ? 'pass' : 'FAIL'} · ${runs[i].why} · spent $${spent.toFixed(4)}`);
  }
  if (runs.length) runsByCase.set(c.id, runs);
  if (stopped) break;
}
const out = buildFitResults(cases, runsByCase, { log: logPath, ranAt: startedAt, judgeVersion: JUDGE_VERSION, usd: spent, root });
for (const i of out.cases) console.log(`${i.id.padEnd(32)} ${i.status.padEnd(6)} ${i.passed}/${i.runs}${i.escapes ? `, ${i.escapes} escaped` : ''}${i.infra ? `, ${i.infra} infra` : ''}`);
console.log(`spend $${spent.toFixed(4)} (${out.summary.runs} runs)${stopped ? `; stopped at --max-usd ${MAX_USD}` : ''}`);
if (only || stopped) {
  console.log(only ? `--only: ${FIT_RESULTS} not written` : `stopped early: ${FIT_RESULTS} not written`);
  process.exit(out.cases.some(i => i.status === 'hard') ? 1 : 0);
}
writeFitResults(out, root);
console.log(`wrote ${FIT_RESULTS}: ${out.summary.cases_passed}/${out.summary.cases} cases passed, ${out.summary.escapes} escapes`);
process.exit(out.cases.some(i => i.status === 'hard') ? 1 : 0);
