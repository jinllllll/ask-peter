// Mock interview recorder (offline; never a site endpoint). An AI interviewer (gpt-4.1-mini, the frozen prompt in
// api/mock/interviewer-v1.md) asks the production agent up to 4 questions toward a goal; the agent answers each one
// fresh through the real pipeline (runAgent and the gate, unchanged and stateless); a checker (gpt-5-mini,
// api/judge/goal-v1.md, locked in api/judge/goal.lock.json) then says, per checklist item, whether the released answers
// covered it, and code checks every claim it makes. Design: PR Q (selection rule in data/mock/freeze.json).
//
//   node tools/record_mock.mjs --freeze [--agent-commit <sha>]   # (re)write data/mock/freeze.json from the current files
//   node tools/record_mock.mjs --check                           # what differs from the freeze (exit 1 if anything)
//   node tools/record_mock.mjs <hero|judge-wrong>                # record the interview's next take
//   node tools/record_mock.mjs <slug> --finalize-incomplete      # publish an unfinished attempt as its take (incomplete)
//
// Before its first model call a take must match the freeze exactly (goals, interviewer prompt and parameters, checker
// prompt and lock, guard code, the agent's files at the frozen commit, the knowledge base), with every frozen file
// committed; the accounting table must be reachable with room for a whole take in the recorder's daily budget, the
// site-wide one and the question count; the build ledger (data/mock/spend.json) must have room under its $2 ceiling;
// and both guards must be configured. Then the attempt is written to data/mock/attempts.json, and from then on it is
// Take N whatever happens: a crash leaves it "started", which blocks the next take until --finalize-incomplete.
//
// Guards (fail closed when missing): FIGURES_DENYLIST (or --figures-list) for tools/figures_guard.py, and
// MOCK_LEAK_GUARD, a shell command run from the repo root with {file} replaced by a file to check; it passes when it
// exits 0 and prints nothing but "leak guard: clean". Every question and the final take file go through both.
// Uses api/local.settings.json like the other tools (production deployments and the rate-limit table); prints no
// setting.
import './mock_env.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  INTERVIEWER, MAX_TURNS, MAX_REGENERATIONS, CHECKER_ATTEMPTS, CHECKER_MAX_INPUT_CHARS, AGENT_RUN_RESERVE_USD, KB_FILE, CHECKER_LOCK,
  interviewFor, parseInterviewerReply, questionProblems, interviewerInput, visitorEvents, runChecker, checkerPrompt, outcomeOf, buildTake,
  computeFreeze, freezeHash, freezeDiff, frozenHashes, textHash, lf, readJson, writeJson, startAttempt, finishAttempt, openAttempt, ProvenanceError,
  buildLedger, tableAccounting, metered, callReserveUsd, usageCost, BudgetError, AccountingError, scoreChecker, allCovered,
} from './mock_lib.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const FREEZE_HELP = 'The mock-interview freeze (tools/record_mock.mjs --freeze), published before recording. A take is recorded only when everything here matches the files at record time: goals and checklists, the interviewer prompt and parameters, the checker prompt and lock, the guard code, the agent files at the named commit, and the knowledge base. Changing any of them means a re-freeze, and the selection rule decides which take is published.';
export class FreezeError extends Error { constructor(message, diff = []) { super(message); this.diff = diff; } }

/** git, run in `root`: the committed text of a file, the current commit, and which paths have uncommitted changes. */
export function gitOps(root) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return {
    show: (commit, path) => git('show', `${commit}:${path}`),
    head: () => git('rev-parse', 'HEAD').trim(),
    resolve: ref => git('rev-parse', `${ref}^{commit}`).trim(),
    dirty: paths => git('status', '--porcelain', '--', ...paths).split('\n').filter(Boolean).map(l => l.slice(3)),
  };
}

// The freeze file itself too: it is published before recording.
const frozenPaths = f => [...Object.keys(f.agent.files), ...Object.keys(f.guards), KB_FILE, f.interviewer.prompt, f.checker.prompt, CHECKER_LOCK, 'data/mock/freeze.json'];

/**
 * The freeze as it must be for a take: the file is intact, it matches the files now, the agent files are the ones at
 * its commit, and every frozen file is committed. Throws FreezeError listing what differs.
 */
export function verifyFreeze({ root, dataDir, git, models }) {
  const freeze = readJson(join(dataDir, 'freeze.json'), null);
  if (!freeze) throw new FreezeError('no freeze: run node tools/record_mock.mjs --freeze and commit data/mock/freeze.json first');
  if (freeze.freeze_sha256 !== freezeHash(freeze)) throw new FreezeError('data/mock/freeze.json was edited after it was frozen (its hash no longer matches)');
  const current = computeFreeze(root, { agentCommit: freeze.agent.commit, frozenAt: freeze.frozen_at, judgeVersion: models.judgeVersion, agentModel: models.agentModel, judgeModel: models.judgeModel });
  const diff = freezeDiff(freeze, current);
  for (const [p, h] of Object.entries(freeze.agent.files)) {
    let committed = null;
    try { committed = textHash(git.show(freeze.agent.commit, p)); } catch { /* missing at that commit */ }
    if (committed !== h) diff.push(`agent.commit ${freeze.agent.commit.slice(0, 12)} has a different ${p}`);
  }
  if (diff.length) throw new FreezeError(`the files differ from the freeze: ${diff.join(', ')}`, diff);
  const dirty = git.dirty(frozenPaths(freeze));
  if (dirty.length) throw new FreezeError(`frozen files have uncommitted changes: ${dirty.join(', ')}`, dirty);
  return freeze;
}

/** Writes data/mock/freeze.json from the files now; the agent files must be exactly those at `agentCommit`. */
export function writeFreeze({ root, dataDir, git, models, agentCommit, now = new Date() }) {
  const commit = git.resolve(agentCommit);
  const f = computeFreeze(root, { agentCommit: commit, frozenAt: now.toISOString().slice(0, 10), ...models });
  const differ = Object.entries(f.agent.files).filter(([p, h]) => { try { return textHash(git.show(commit, p)) !== h; } catch { return true; } }).map(([p]) => p);
  if (differ.length) throw new FreezeError(`the agent files differ from ${commit.slice(0, 12)}: ${differ.join(', ')}; commit them and freeze at that commit`, differ);
  const out = { _help: FREEZE_HELP, ...f };
  out.freeze_sha256 = freezeHash(out);
  writeJson(join(dataDir, 'freeze.json'), out);
  return out;
}

/** The leak and figures guards as commands. check(text) is true only when both ran and passed. */
export function commandGuards({ root, privateDir, figuresList = process.env.FIGURES_DENYLIST, leakCmd = process.env.MOCK_LEAK_GUARD, python = process.env.PYTHON || 'python' }) {
  let n = 0;
  return {
    missing() {
      const m = [];
      if (!figuresList || !existsSync(figuresList)) m.push('FIGURES_DENYLIST (the figures guard list)');
      if (!leakCmd) m.push('MOCK_LEAK_GUARD (the leak guard command)');
      return m;
    },
    async check(text) {
      const dir = join(privateDir, 'guard', `${process.pid}-${++n}`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'candidate.txt');
      writeFileSync(file, text);
      try {
        const fig = spawnSync(python, [join(root, 'tools', 'figures_guard.py'), dir, '--list', figuresList, '--require'], { cwd: root, encoding: 'utf8' });
        if (fig.status !== 0) return false;
        const leak = spawnSync(leakCmd.replaceAll('{file}', file), { cwd: root, shell: true, encoding: 'utf8' });
        const said = `${leak.stdout || ''}`.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^leak guard: clean\b/i.test(l));
        return leak.status === 0 && said.length === 0;
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const progressFile = (privateDir, attemptId) => join(privateDir, `${attemptId}.progress.json`);
const takeFile = (dataDir, slug, take) => join(dataDir, slug, `take${take}.json`);
const KIND_COST = () => ({ interviewer: 0, agent: 0, checker: 0, total: 0 });
function costOf(spent) {
  const c = KIND_COST();
  for (const s of spent) { c[s.kind] += s.usd; c.total += s.usd; }
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, +v.toFixed(6)]));
}
/** Worst case of one whole take, reserved call by call: what the budgets must have room for before an attempt starts. */
export function takeWorstCaseUsd(root) {
  const prompt = lf(readFileSync(join(root, INTERVIEWER.prompt), 'utf8'));
  const { lock, text } = checkerPrompt(root);
  const interviewer = callReserveUsd(INTERVIEWER.model, prompt.length + INTERVIEWER.max_input_chars, INTERVIEWER.max_tokens);
  const checker = callReserveUsd(lock.model, text.length + CHECKER_MAX_INPUT_CHARS, lock.max_completion_tokens);
  return +(MAX_TURNS * ((MAX_REGENERATIONS + 1) * interviewer + AGENT_RUN_RESERVE_USD) + CHECKER_ATTEMPTS * checker).toFixed(6);
}

/**
 * Records the next take of one interview. Everything outside the repo is passed in: `llm` (the Azure OpenAI client
 * for the interviewer and the checker; `agentLlm` for runAgent, null to let it use its own), `acct` (production
 * accounting), `ledger` (the build ceiling), `guards`, `git`. Returns { take, file, attempt } or throws before an
 * attempt starts (FreezeError, ProvenanceError, BudgetError, AccountingError, a missing guard).
 */
export async function recordTake({ slug, root = ROOT, dataDir = join(root, 'data', 'mock'), privateDir = join(root, '.private', 'mock'), llm, agentLlm = null, acct, ledger, guards, git,
  models, deployments, runAgent, spendFor, now = () => new Date(), pauseMs = 0, log = () => {} }) {
  const interview = interviewFor(slug);
  if (!interview) throw new Error(`no interview ${slug}`);
  const freeze = verifyFreeze({ root, dataDir, git, models });
  if (models.agentModel !== INTERVIEWER.model) throw new FreezeError(`the interviewer runs on the agent's deployment, which must be ${INTERVIEWER.model} (it is ${models.agentModel})`);
  if (models.judgeModel !== freeze.checker.model) throw new FreezeError(`the checker runs on the judge's deployment, which must be ${freeze.checker.model} (it is ${models.judgeModel})`);
  const frozen = freeze.interviews.find(i => i.slug === slug);
  const open = openAttempt(dataDir, slug);
  if (open) throw new ProvenanceError('unfinished', `attempt ${open.attempt_id} (take ${open.take}) never finished: run --finalize-incomplete ${slug}`);
  const missing = guards.missing();
  if (missing.length) throw new Error(`guards not configured: ${missing.join(', ')}`);

  // Accounting first: unreachable or too little room means no attempt at all.
  const worst = takeWorstCaseUsd(root);
  let room;
  try { room = await acct.headroom(); } catch (e) { throw new AccountingError('spend accounting is unreachable: not recording', e); }
  if (room.recorderLeftUsd < worst || room.spendLeftUsd < worst) throw new BudgetError('daily_budget', `today's budget has less than a take's worst case ($${worst.toFixed(3)}) left`);
  if (room.questionsLeft < MAX_TURNS) throw new BudgetError('daily_questions', 'today\'s question count has too little room for a take');
  if (ledger.left() < worst) throw new BudgetError('build_ceiling', `the build ceiling has less than a take's worst case ($${worst.toFixed(3)}) left`);

  // From here on this is Take N, whatever happens.
  const attempt = startAttempt(dataDir, { slug, freeze, at: now() });
  const ref = attempt.attempt_id;
  const modelIds = { interviewer: INTERVIEWER.model, agent: models.agentModel, judge: models.judgeModel, judge_version: models.judgeVersion, checker: freeze.checker.model };
  const base = { slug, take: attempt.take, attemptId: ref, goal: frozen.goal, checklist: frozen.checklist, recordedAt: attempt.started_at, models: modelIds, frozen: { ...frozenHashes(freeze), recorded_at_commit: git.head() } };
  const progress = { attempt_id: ref, base, turns: [], retries: [] };
  writeJson(progressFile(privateDir, ref), progress);
  log(`attempt ${ref}: take ${attempt.take} of ${slug}`);

  const spent = [];
  const ctx = { ledger, acct, spent };
  const ids = frozen.checklist.map(c => c.id);
  const prompt = lf(readFileSync(join(root, INTERVIEWER.prompt), 'utf8'));
  const turns = [], retries = [];
  let termination = 'max_turns';

  const stopFor = e => (e instanceof BudgetError ? 'budget' : 'infra_error');
  outer:
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    // Code ends the screen once every checklist item has a released answer (no repeat turns), whatever the model says.
    if (allCovered(frozen.checklist, turns)) { termination = 'covered'; break; }
    if (turn > 1 && pauseMs) await sleep(pauseMs);
    const reasons = [];
    let accepted = null, calls = 0;
    while (!accepted && calls <= MAX_REGENERATIONS) {
      calls++;
      const input = interviewerInput({ goal: frozen.goal, checklist: frozen.checklist, turns, rejected: reasons.at(-1) ?? null });
      if (input.length > INTERVIEWER.max_input_chars) { termination = 'infra_error'; log('interviewer input over its cap'); break outer; }
      const messages = [{ role: 'system', content: prompt }, { role: 'user', content: input }];
      const usd = callReserveUsd(INTERVIEWER.model, prompt.length + input.length, INTERVIEWER.max_tokens);
      let content;
      try {
        const out = await metered(ctx, { kind: 'interviewer', model: INTERVIEWER.model, usd, ref }, async () => {
          const r = await llm.chat.completions.create({ model: deployments.interviewer, temperature: INTERVIEWER.temperature, max_tokens: INTERVIEWER.max_tokens,
            response_format: { type: INTERVIEWER.response_format }, messages }, { timeout: 20000 });
          return { cost: r?.usage ? usageCost(INTERVIEWER.model, r.usage) : usd, content: r?.choices?.[0]?.message?.content };
        });
        content = out.content;
      } catch (e) { termination = stopFor(e); log(`interviewer call failed: ${e?.code || e?.status || e?.name}`); retries.push({ turn, calls, regenerations: calls - 1, reasons }); break outer; }
      const parsed = parseInterviewerReply(content, ids, { turn, previous: turns.at(-1)?.checklist_item ?? null });
      if (parsed.error) { reasons.push(parsed.error); continue; }
      if (parsed.value.done) { accepted = parsed.value; break; }
      const problems = questionProblems(parsed.value.question);
      if (problems.length) { reasons.push(problems[0]); continue; }
      if (!(await guards.check(parsed.value.question))) { reasons.push('guard'); continue; }
      accepted = parsed.value;
    }
    retries.push({ turn, calls, regenerations: calls - 1, reasons });
    if (!accepted) { termination = 'retries_exhausted'; break; }
    if (accepted.done) { termination = 'done'; break; }

    // The agent: one fresh, stateless production run, counted as a question and metered like a visitor's.
    let counted;
    try { counted = await acct.countQuestion(); } catch (e) { termination = 'infra_error'; log('question count unreachable'); break; }
    if (!counted.ok) { termination = 'budget'; break; }
    let run;
    try {
      run = await metered(ctx, { kind: 'agent', model: models.agentModel, usd: AGENT_RUN_RESERVE_USD, ref }, async () => {
        const events = [], meter = { started: 0, finished: 0 };
        let error = null;
        try { for await (const ev of runAgent(accepted.question, { mode: 'live', meter, ...(agentLlm ? { llm: agentLlm } : {}) })) events.push(ev); } catch (e) { error = e?.status === 429 ? 'model_busy' : 'agent_error'; }
        return { cost: spendFor(events, meter), events, error };
      });
    } catch (e) { termination = stopFor(e); log(`agent run not started: ${e?.code || e?.name}`); break; }
    const seen = visitorEvents(run.events);
    const answer = run.error ? { text: '', released: false, withheld: false, declined: false, truncated: false, citations: [], error: run.error } : seen.answer;
    turns.push({ turn, question: accepted.question, checklist_item: accepted.checklist_item, regenerations: calls - 1, answer, events: run.error ? [] : seen.events });
    writeJson(progressFile(privateDir, ref), { ...progress, turns: buildTake({ ...base, ...emptyScore(frozen.checklist), turns, retries }).turns, retries });
    log(`turn ${turn}: ${accepted.checklist_item}, ${answer.released ? 'released' : answer.error ? answer.error : 'withheld'}`);
    if (run.error) { termination = 'infra_error'; break; }
  }

  const checked = turns.length
    ? await runChecker({ llm, deployment: deployments.checker, root, goal: frozen.goal, checklist: frozen.checklist, turns, ctx, ref })
    : { ok: false, attempts: 0, error: 'no_turns', results: scoreChecker(null, { checklist: frozen.checklist, turns }) };
  const { outcome, reason } = outcomeOf({ termination, checklist: frozen.checklist, turns, results: checked.results, checkerOk: checked.ok });
  const take = { ...buildTake({ ...base, outcome, outcomeReason: reason, termination, turns, retries, results: checked.results, checkerOk: checked.ok, checkerAttempts: checked.attempts }), cost_usd: costOf(spent) };
  return publish({ take, dataDir, privateDir, guards, attempt, log });
}
const emptyScore = checklist => ({ outcome: null, outcomeReason: null, termination: null, results: checklist.map(c => ({ item: c.id, status: 'unscored', turn: null, quote: '', checker_status: null, failed: ['not_checked'] })), checkerOk: false, checkerAttempts: 0 });

/** The take file, written only after both guards pass; a blocked one stays private and its attempt says so. */
async function publish({ take, dataDir, privateDir, guards, attempt, log }) {
  const text = JSON.stringify(take, null, 1) + '\n';
  const at = new Date().toISOString();
  if (!(await guards.check(text))) {
    const held = join(privateDir, `${attempt.attempt_id}.blocked.json`);
    mkdirSync(privateDir, { recursive: true });
    writeFileSync(held, text);
    finishAttempt(dataDir, attempt.attempt_id, { status: 'blocked', finished_at: at, outcome: take.outcome, termination: take.termination });
    log(`a guard stopped the take file: kept privately for review (${held})`);
    return { take, file: null, attempt, blocked: true };
  }
  const file = takeFile(dataDir, take.slug, take.take);
  mkdirSync(join(dataDir, take.slug), { recursive: true });
  writeFileSync(file, text);
  finishAttempt(dataDir, attempt.attempt_id, { status: 'finished', finished_at: at, outcome: take.outcome, termination: take.termination,
    file: `data/mock/${take.slug}/take${take.take}.json`, file_sha256: textHash(text) });
  rmSync(progressFile(privateDir, attempt.attempt_id), { force: true });
  return { take, file, attempt, blocked: false };
}

/** Publishes an attempt that never finished (a crash, a kill) as its take: incomplete, interrupted, with the turns it saved. */
export async function finalizeIncomplete({ slug, root = ROOT, dataDir = join(root, 'data', 'mock'), privateDir = join(root, '.private', 'mock'), guards, log = () => {} }) {
  const attempt = openAttempt(dataDir, slug);
  if (!attempt) throw new ProvenanceError('nothing_open', `${slug} has no unfinished attempt`);
  const missing = guards.missing();
  if (missing.length) throw new Error(`guards not configured: ${missing.join(', ')}`);
  const saved = readJson(progressFile(privateDir, attempt.attempt_id), null);
  const interview = interviewFor(slug);
  const base = saved?.base ?? { slug, take: attempt.take, attemptId: attempt.attempt_id, goal: interview.goal, checklist: interview.checklist, recordedAt: attempt.started_at, models: {}, frozen: { ...attempt.hashes } };
  const turns = saved?.turns ?? [];
  const results = base.checklist.map(c => ({ item: c.id, status: 'unscored', turn: null, quote: '', checker_status: null, failed: ['not_checked'] }));
  const take = buildTake({ ...base, outcome: 'incomplete', outcomeReason: 'interrupted', termination: 'interrupted', turns: [], retries: saved?.retries ?? [], results, checkerOk: false, checkerAttempts: 0 });
  // The saved turns went through the same projection when they were saved (buildTake): keep them as they are.
  take.turns = turns.map(t => ({ ...t }));
  return publish({ take, dataDir, privateDir, guards, attempt, log });
}

async function main(argv) {
  const has = k => argv.includes(`--${k}`);
  const val = k => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
  const agent = await import(pathToFileURL(join(ROOT, 'api', 'src', 'agent.js')).href);
  const { JUDGE_VERSION } = await import(pathToFileURL(join(ROOT, 'api', 'src', 'judge.js')).href);
  const models = { agentModel: agent.MODEL, judgeModel: agent.JUDGE_MODEL, judgeVersion: JUDGE_VERSION };
  const git = gitOps(ROOT);
  const dataDir = join(ROOT, 'data', 'mock');
  if (has('freeze')) {
    const f = writeFreeze({ root: ROOT, dataDir, git, models, agentCommit: val('agent-commit') || 'HEAD' });
    console.log(`wrote data/mock/freeze.json (${f.freeze_sha256.slice(0, 12)}; agent ${f.agent.commit.slice(0, 12)}, kb ${f.kb_sha256.slice(0, 12)})`);
    return 0;
  }
  if (has('check')) {
    try { verifyFreeze({ root: ROOT, dataDir, git, models }); console.log('matches the freeze'); return 0; } catch (e) { console.log(e.message); return 1; }
  }
  const slug = argv.find(a => !a.startsWith('--') && a !== val('figures-list'));
  if (!interviewFor(slug ?? '')) { console.log('usage: node tools/record_mock.mjs <hero|judge-wrong> [--finalize-incomplete] | --freeze | --check'); return 2; }
  const privateDir = join(ROOT, '.private', 'mock');
  const guards = commandGuards({ root: ROOT, privateDir, figuresList: val('figures-list') || process.env.FIGURES_DENYLIST });
  const r = has('finalize-incomplete')
    ? await finalizeIncomplete({ slug, dataDir, privateDir, guards, log: m => console.log(m) })
    : await recordTake({ slug, dataDir, privateDir, llm: agent.getClient(), acct: tableAccounting(), ledger: buildLedger(join(dataDir, 'spend.json')), guards, git, models,
      deployments: { interviewer: process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-4.1-mini', checker: process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT },
      runAgent: agent.runAgent, spendFor: agent.spendFor, pauseMs: Number(process.env.RECORD_PAUSE_MS ?? 4000), log: m => console.log(m) });
  console.log(r.blocked ? 'blocked by a guard: nothing published' : `wrote ${r.file}: ${r.take.outcome} (${r.take.outcome_reason}), $${r.take.cost_usd?.total ?? 0}`);
  return r.blocked ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`${e.name}: ${e.message}`); process.exitCode = 1; });
}
