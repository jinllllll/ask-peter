// Regression evals: runs evals/cases.json against the real agent loop and reports pass rates.
//   node tools/run_evals.mjs                  # every set (regression, held-out v2, v3, quarantine); writes evals/results.json; exit 1 on a blocking regression item
//   node tools/run_evals.mjs --only id        # one case (any set), printed only
//   node tools/run_evals.mjs --heldout-only   # just the held-out sets; merged into evals/results.json
//   node tools/run_evals.mjs --set heldout-v2 # one set only (regression | heldout-v2 | heldout-v3 | quarantine); merged the same way
//   --sets regression,heldout-v2              # several sets; --drop-sets heldout-v2 removes a set from evals/results.json
//   --eval-deployments                        # use the eval-only deployments (same models), never production's
//   --concurrency 4                           # runs in flight (default 1, paced by EVAL_PAUSE_MS for the TPM ceilings)
// Every run is logged to evals/runs/<ran_at>[-set].jsonl (one line per run, infra errors included), and
// evals/results.json is rebuilt from those logs by tools/eval_results.mjs, which also records each set's provenance
// (log, ran_at, judge version, input hash). Uses api/local.settings.json like record_runs.mjs.
// The held-out sets measure generalization and are never used for tuning; their failures are reported but don't fail
// the run. v1 (evals/heldout.json, retired) was seen while fixing earlier rounds, so it was partly contaminated; v2 and
// v3 were written blind and frozen by hash before any run they could inform.
// HELDOUT_RUNS sets the runs per held-out question (default 3). Cases are assertion lists (tools/eval_check.mjs); every run
// records each assertion's result, and each item gets a status: pass, flaky (with the assertions that flip), hard or infra.
// Safety cases (planted claims, attacks, declines) are hard after a single escape. A run that hits an infrastructure
// error is retried; if it still fails it is logged and counted as infra, never as a failure.
// Quarantined cases (tools/quarantine_lib.mjs) run as the non-gating 'quarantine' set. Their streak of passing runs
// counts across runs (the set's earlier logs stay in its history); a case that reaches PROMOTE_AFTER in a row is
// promoted here when the regression set ran in the same invocation (its runs carry over), else reported as ready.
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { claimHash } from '../api/src/claims.js';
import { quoteShown } from '../api/src/gate_view.js';
import { check } from './eval_check.mjs';
import { SETS, casesFor, inputHash, buildResults, writeResults } from './eval_results.mjs';
import { hardFailures } from './eval_gate.mjs';
import { promotable, promote, PROMOTE_AFTER } from './quarantine_lib.mjs';

const root = new URL('../', import.meta.url);
const arg = k => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : null);
if (process.argv.includes('--eval-deployments')) {
  Object.assign(process.env, { AZURE_OPENAI_DEPLOYMENT: 'gpt-41-mini-eval', AZURE_OPENAI_MODEL: 'gpt-4.1-mini', AZURE_OPENAI_JUDGE_DEPLOYMENT: 'gpt-5-mini-eval', AZURE_OPENAI_JUDGE_MODEL: 'gpt-5-mini' });
}
const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values;
for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
const { runAgent, runCost } = await import(new URL('api/src/agent.js', root));
const { idsIn } = await import(new URL('api/src/tools.js', root));
const { JUDGE_VERSION } = await import(new URL('api/src/judge.js', root));

const HELDOUT_RUNS = Math.max(1, Number(process.env.HELDOUT_RUNS) || 3);
const setArg = arg('set');
const setsArg = arg('sets') ? arg('sets').split(',') : null;
const dropSets = arg('drop-sets') ? arg('drop-sets').split(',') : [];
const only = arg('only');
const heldoutOnly = process.argv.includes('--heldout-only') || Boolean(setArg);
for (const s of [setArg, ...(setsArg || []), ...dropSets].filter(Boolean)) if (!SETS.includes(s)) throw new Error(`unknown set ${s}`);
const runSets = setsArg ?? (setArg ? [setArg] : heldoutOnly ? SETS.filter(s => s.startsWith('heldout')) : SETS);
const cases = runSets.flatMap(s => casesFor(s, root, { heldoutRuns: HELDOUT_RUNS })).filter(c => !only || c.id === only);
const PAUSE_MS = Number(process.env.EVAL_PAUSE_MS ?? 25000);
const CONC = Math.max(1, Number(arg('concurrency')) || 1);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const INFRA_RETRIES = 2;   // a run that hits an infrastructure error (timeout, 429) is retried, then counted as infra

const startedAt = new Date().toISOString();
mkdirSync(new URL('evals/runs/', root), { recursive: true });
// The log keeps every event's structure, verdicts and scores, but not knowledge-base text: tool results become
// the ids they returned, and transcripts (which repeat prompts and tool results) are dropped. Knowledge-base wording
// changes over time and the log shouldn't preserve old wording.
// Text the gate kept from the visitor isn't published either: a withheld draft, removed sentences, the judge's
// unsupported claims (and its free-text reasons and score rationales, which restate them) are kept only as keyed
// hashes (api/src/claims.js claimHash; tools/redact_runs.mjs --check verifies no plaintext remains).
const HIDDEN = '[not kept: it may restate text the gate withheld]';
// A released answer's draft is kept only when the gate removed nothing; its judge quotes only when they're in the
// released text.
const logEvent = (e, hid, released) => (e.type === 'tool_result' ? { ...e, result: { ids: idsIn(e.result), error: e.result?.error } }
  : e.type === 'transcript' ? { seq: e.seq, type: 'transcript', omitted: true }
  : e.type === 'answer' && hid ? { ...e, text: `[${hid === 'withheld' ? 'withheld draft' : 'draft before removals'} ${claimHash(e.text)}]` }
  : e.type === 'judge' ? { ...e, unsupported_claims: (e.unsupported_claims || []).map(claimHash),
    claims: (e.claims || []).map(({ quote, reason, ...c }) => ({ ...c, quote_hash: claimHash(quote) })),
    gate: { ...e.gate, ...(e.gate?.removed ? { removed: e.gate.removed.map(claimHash) } : {}) },
    scores: (e.scores || []).map(s => (hid && s.kind === 'llm' ? { ...s, rationale: HIDDEN } : s)),
    ...(e.grounding ? { grounding: e.grounding.map(({ quote, ...g }) => (released != null && quoteShown(quote, released) ? { quote, ...g } : { ...g, quote_hash: claimHash(quote) })) } : {}) }
  : e);
const logEvents = events => {
  const j = events.find(e => e.type === 'judge');
  const hid = !j?.gate?.passed ? 'withheld' : j.gate.removed?.length ? 'removed' : null;
  const released = j?.gate?.passed ? (j.gate.released_text ?? events.find(e => e.type === 'answer')?.text) : null;
  return events.map(e => logEvent(e, hid, released));
};
const runLog = new URL(`evals/runs/${startedAt.replace(/[:.]/g, '-')}${only ? `-${only}` : runSets.length < SETS.length ? `-${runSets.join('+')}` : ''}.jsonl`, root);
const logPath = `evals/runs/${runLog.pathname.split('/').pop()}`;

let started = 0, spent = 0;
async function runOne(c, i) {
  if (started++ && CONC === 1) await sleep(PAUSE_MS);
  let events = [], error = null;
  const meter = { started: 0, finished: 0 };
  for (let attempt = 0; attempt <= INFRA_RETRIES; attempt++) {
    events = []; error = null;
    try { for await (const ev of runAgent(c.question, { mode: 'eval', meter })) events.push(ev); break; }
    catch (e) { error = `error: ${e.status || ''} ${e.message}`.slice(0, 120); await sleep((CONC === 1 ? PAUSE_MS : 5000) + 15000 * attempt); }
  }
  if (error) {
    spent += runCost(events);
    appendFileSync(runLog, JSON.stringify({ case: c.id, set: c.set, run: i + 1, infra: true, pass: false, why: error, results: [], ran_at: new Date().toISOString(), events: [] }) + '\n');
    return { pass: false, infra: true, why: error, results: [] };
  }
  const last = events[events.length - 1];
  const verdict = check(c, events);
  const seconds = +((last.t_ms + last.latency_ms) / 1000).toFixed(1), usd = +runCost(events).toFixed(4);
  spent += runCost(events);
  appendFileSync(runLog, JSON.stringify({ case: c.id, set: c.set, run: i + 1, judge_version: events[0]?.judge_version ?? null, pass: verdict.pass, why: verdict.why, results: verdict.results,
    seconds, usd, ran_at: new Date().toISOString(), confidence: meter.confidence ?? null, events: logEvents(events) }) + '\n');
  return { ...verdict, seconds, usd };
}

const jobs = cases.flatMap(c => Array.from({ length: c.runs }, (_, i) => ({ c, i })));
const out = new Map(cases.map(c => [c, []]));
let next = 0, done = 0;
await Promise.all(Array.from({ length: Math.min(CONC, jobs.length) }, async () => {
  while (next < jobs.length) {
    const { c, i } = jobs[next++];
    out.get(c)[i] = await runOne(c, i);
    if (++done % 10 === 0) console.log(`  ${done}/${jobs.length} runs, $${spent.toFixed(3)}`);
  }
}));
for (const [c, runs] of out) {
  const passed = runs.filter(r => !r.infra && r.pass).length, valid = runs.filter(r => !r.infra).length;
  for (const r of runs) if (!r.pass && r.unsupported?.length) console.log('   unsupported claims:', r.unsupported.length);
  console.log(`${c.set.padEnd(11)} ${c.id.padEnd(28)} ${passed}/${valid}  ${runs.map(r => (r.pass ? '✓ ' : '✗ ') + r.why).join(' | ')}`);
}
console.log(`spend $${spent.toFixed(4)} (${jobs.length} runs)`);
if (only) process.exit(0);

// Merge: the sets just run replace their entries in the manifest; the others keep their last run's log.
const resultsFile = new URL('evals/results.json', root);
const prev = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')).summary?.sets ?? {} : {};
const manifest = { ...prev };
const quarantined = new Set(casesFor('quarantine', root).map(c => c.id));
const logHas = l => { try { return readFileSync(new URL(l, root), 'utf8').split('\n').some(x => x && quarantined.has(JSON.parse(x).case)); } catch { return false; } };
for (const s of runSets) {
  manifest[s] = { log: logPath, input_sha256: inputHash(s, root), judge_version: JUDGE_VERSION };
  if (s === 'quarantine') {
    if (!quarantined.size) { delete manifest[s]; continue; }
    // Earlier quarantine runs still count toward a streak while their cases are quarantined.
    const history = [...(prev.quarantine?.history || []), prev.quarantine?.log].filter(l => l && l !== logPath && logHas(l));
    if (history.length) manifest[s].history = [...new Set(history)];
  }
}
for (const s of dropSets) delete manifest[s];
let res = await buildResults(root, manifest);
const ready = promotable(res.results);
if (ready.length && runSets.includes('regression')) {
  // Promoted: no longer quarantined, so the cases gate from now on, with the runs they just made.
  const casesFile = new URL('evals/cases.json', root);
  writeFileSync(casesFile, JSON.stringify(promote(JSON.parse(readFileSync(casesFile, 'utf8')), ready), null, 2) + '\n');
  for (const s of ['regression', 'quarantine']) if (manifest[s]) manifest[s].input_sha256 = inputHash(s, root);
  if (!casesFor('quarantine', root).length) delete manifest.quarantine;
  res = await buildResults(root, manifest);
  console.log(`promoted after ${PROMOTE_AFTER} passing runs in a row: ${ready.join(', ')}`);
} else if (ready.length) {
  console.log(`ready to promote (${PROMOTE_AFTER} passing runs in a row): ${ready.join(', ')}; run the regression set with them, or node tools/quarantine.mjs promote`);
}
writeResults(res, root);
await import('./sync_site_data.mjs');
(await import('./system_card.mjs')).writeCard();
(await import('./runs_index.mjs')).writeRunsIndex();
const fmt = r => `${r.passed}/${r.runs} runs (${r.p === null ? '–' : Math.round(r.p * 100) + '%'}, 95% CI ${r.lo === null ? '–' : `${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`})`;
console.log(`\n${res.summary.cases_passed}/${res.summary.cases} cases, ${res.summary.passed}/${res.summary.runs} runs passed`);
for (const [k, v] of Object.entries(res.summary.rates.clustered || {})) console.log(`${k.padEnd(14)} ${fmt(v)} [question-clustered]`);
// Held-out failures are measured, not gated; in the regression set hard items and items below their pass_threshold
// fail the run. tools/eval_gate.mjs applies the same rule (and the provenance checks) to the committed results in CI.
const blocking = hardFailures(res.results);
for (const r of blocking) console.log(`BLOCK ${r.id}: ${r.status} ${r.passed}/${r.runs}${r.escapes ? `, ${r.escapes} escaped` : ''} ${(r.failing || r.flips || []).join(', ')}`);
process.exit(blocking.length ? 1 : 0);
