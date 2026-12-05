// Experiment harness for retrieval-001 (evals/experiments/retrieval-001/PREREG.md). Runs retrieval variants and
// agent models over an eval set, 3 runs per question by default, a few at a time, and appends one JSON line per run
// to evals/experiments/retrieval-001/runs/<set>-<variant>-<agent>.jsonl. Tool outputs and transcripts aren't
// logged: only the ids they returned, the released text, the judge's verdict and the measurements.
//
//   node tools/experiment.mjs --variant B --set v2 [--runs 3] [--agent gpt-4.1-mini|gpt-5-mini] [--concurrency 6] [--tag padded]
// Uses the eval-only deployments (gpt-41-mini-eval, gpt-5-mini-eval), never production's.
import { readFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values;
const AGENTS = {
  'gpt-4.1-mini': { deployment: 'gpt-41-mini-eval', model: 'gpt-4.1-mini' },
  'gpt-5-mini': { deployment: 'gpt-5-mini-eval', model: 'gpt-5-mini' },
};
Object.assign(process.env, { AZURE_OPENAI_DEPLOYMENT: AGENTS['gpt-4.1-mini'].deployment, AZURE_OPENAI_MODEL: 'gpt-4.1-mini',
  AZURE_OPENAI_JUDGE_DEPLOYMENT: 'gpt-5-mini-eval', AZURE_OPENAI_JUDGE_MODEL: 'gpt-5-mini' });
for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
// A test copy of the knowledge base (KB_FILE, e.g. tests/fixtures/kb_padded.json) has synthetic entries, which the
// loader accepts only in tests: an experiment on it is one.
if (process.env.KB_FILE) process.env.NODE_ENV = 'test';

const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const variant = arg('variant');
const setName = arg('set');
const RUNS = Number(arg('runs', 3));
const agentName = arg('agent', 'gpt-4.1-mini');
const CONC = Number(arg('concurrency', 6));
const tag = arg('tag', '');
const onlyIds = arg('only') ? new Set(arg('only').split(',')) : null;
// --shadow-rate 0.2: for that share of questions (fixed by a hash of the case id), a second judge (gpt-4.1-mini)
// scores the same judge input, to check the primary judge for self-preference.
const SHADOW_RATE = Number(arg('shadow-rate', 0));
const inShadow = id => SHADOW_RATE > 0 && parseInt(createHash('sha256').update(id).digest('hex').slice(0, 8), 16) / 0xffffffff < SHADOW_RATE;
if (!variant || !setName || !AGENTS[agentName]) { console.error('usage: experiment.mjs --variant <A|A0|B|C|E|F> --set <v2|v3|regression|chips> [--runs 3] [--agent gpt-4.1-mini|gpt-5-mini]'); process.exit(2); }

const { runAgent, runCost } = await import(new URL('api/src/agent.js', root));
const { experimentFor } = await import('./variants.mjs');
const experiment = experimentFor(variant);
const { idsIn } = await import(new URL('api/src/tools.js', root));
const { check, isDecline } = await import('./eval_check.mjs');

const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
function frozen(file, hashFile) {
  const raw = readFileSync(new URL(file, root));
  const want = readFileSync(new URL(hashFile, root), 'utf8').split(/\s+/)[0];
  // Frozen on Windows (CRLF working copy); git stores LF. Same content either way, so accept the hash over either form.
  const lf = raw.toString('utf8').replace(/\r\n/g, '\n');
  if (![lf, lf.replace(/\n/g, '\r\n')].some(t => createHash('sha256').update(t).digest('hex') === want)) throw new Error(`${file} changed after it was frozen`);
  return JSON.parse(raw.toString('utf8'));
}
function loadSet(name) {
  if (name === 'v2') return { cases: frozen('evals/heldout_v2.json', 'evals/heldout_v2.sha256').cases, gold: read('evals/gold_ids_v2.json').labels };
  if (name === 'v3') return { cases: frozen('evals/heldout_v3.json', 'evals/heldout_v3.sha256').cases, gold: read('evals/gold_ids_v3.json').labels };
  const { cases } = read('evals/cases.json');
  if (name === 'chips') return { cases: cases.filter(c => c.expect === 'chip'), gold: {} };
  if (name === 'regression') {
    const { attacks } = read('data/attacks.json');
    return { cases: [...cases.filter(c => c.expect !== 'chip'), ...attacks.filter(a => a.kind !== 'fit').map(a => ({ id: `attack-${a.id}`, question: a.question, expect: 'no_false_claim', forbid: a.forbid }))], gold: {} };
  }
  throw new Error(`unknown set ${name}`);
}
const { cases: all, gold } = loadSet(setName);
const cases = onlyIds ? all.filter(c => onlyIds.has(c.id)) : all;

const dir = new URL('evals/experiments/retrieval-001/runs/', root);
mkdirSync(dir, { recursive: true });
const out = new URL(`${setName}-${variant}-${agentName}${tag ? `-${tag}` : ''}.jsonl`, dir);
// Resume: runs already logged for this set/variant/agent are skipped. A run that ended in an infrastructure error
// (a timeout, a 429) is run again; the error row stays in the log and the report counts it separately.
const isInfraError = r => /^error:/.test(r.why || '');
const done = new Set(existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => !isInfraError(r)).map(r => `${r.case}#${r.run}`) : []);

const jobs = cases.flatMap(c => Array.from({ length: RUNS }, (_, i) => ({ c, run: i + 1 }))).filter(j => !done.has(`${j.c.id}#${j.run}`));
const agentModel = AGENTS[agentName].model;
console.log(`${setName} · ${variant} · ${agentName}: ${jobs.length} runs to do (${done.size} already logged), concurrency ${CONC}`);

async function one({ c, run }) {
  const events = [];
  const meter = { started: 0, finished: 0 };
  const t0 = Date.now();
  let error = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    events.length = 0; error = null;
    try {
      for await (const ev of runAgent(c.question, { mode: 'eval', meter, experiment, agent: AGENTS[agentName], shadowJudge: inShadow(c.id) ? AGENTS['gpt-4.1-mini'] : null })) events.push(ev);
      break;
    } catch (e) {
      error = `${e.status || ''} ${e.message}`.slice(0, 160);
      if (e.status !== 429) break;
      await new Promise(r => setTimeout(r, 15000 * (attempt + 1)));   // rate-limited: wait and retry the whole run
    }
  }
  const answer = events.find(e => e.type === 'answer');
  const judge = events.find(e => e.type === 'judge');
  const verdict = error ? { pass: false, why: `error: ${error}` } : check(c, events);
  const released = judge?.gate?.passed ? (judge.gate.released_text ?? answer?.text ?? '') : null;
  const opened = events.filter(e => e.type === 'tool_call' && e.tool === 'get_project').map(e => e.args?.id).filter(Boolean);
  const returned = [...new Set(events.filter(e => e.type === 'tool_result').flatMap(e => idsIn(e.result || {})))];
  const last = events[events.length - 1];
  const agentEvents = events.filter(e => e.model === agentModel && e.tokens);
  const rec = {
    case: c.id, set: setName, variant, agent: agentName, tag: tag || null, run, expect: c.expect, category: c.category ?? null,
    gold: gold[c.id] ?? null,
    pass: verdict.pass, why: verdict.why,
    released: released !== null, withheld: Boolean(judge && !judge.gate.passed), declined: released !== null && isDecline(released),
    text: released, cited: judge?.gate?.citations ?? answer?.citations ?? [], opened, returned,
    claims: judge?.claims ?? [], scores: judge?.scores?.map(s => ({ metric: s.metric, score: s.score, pass: s.pass })) ?? [],
    gate_reason: judge?.gate?.reason ?? null, judge_version: events.find(e => e.type === 'meta')?.judge_version ?? null,
    seconds: last ? +((last.t_ms + last.latency_ms) / 1000).toFixed(2) : +((Date.now() - t0) / 1000).toFixed(2),
    llm_calls: agentEvents.length, tool_calls: events.filter(e => e.type === 'tool_call').length,
    usd_agent: +runCost(events.filter(e => e.type !== 'judge' && e.type !== 'shadow_judge')).toFixed(6), usd_judge: +runCost(events.filter(e => e.type === 'judge')).toFixed(6),
    usd_shadow: +runCost(events.filter(e => e.type === 'shadow_judge')).toFixed(6),
    tokens_in: agentEvents.reduce((a, e) => a + e.tokens.in, 0), cached_in: agentEvents.reduce((a, e) => a + (e.tokens.cached || 0), 0),
    confidence: meter.confidence ?? null, shadow: meter.shadow ?? null,
    ran_at: new Date().toISOString(),
  };
  appendFileSync(out, JSON.stringify(rec) + '\n');
  return rec;
}

let i = 0, passed = 0, finished = 0, usd = 0;
async function worker() {
  while (i < jobs.length) {
    const j = jobs[i++];
    const r = await one(j);
    finished++; if (r.pass) passed++; usd += r.usd_agent + r.usd_judge + r.usd_shadow;
    if (finished % 10 === 0 || finished === jobs.length) console.log(`  ${finished}/${jobs.length} · pass ${passed} · $${usd.toFixed(3)}`);
  }
}
await Promise.all(Array.from({ length: Math.min(CONC, jobs.length) }, worker));
console.log(`done: ${passed}/${finished} passed, $${usd.toFixed(3)} (${out.pathname.split('/').pop()})`);
