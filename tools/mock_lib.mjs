// Mock interview (design: PR Q). The deterministic half of the recorder (tools/record_mock.mjs) and the checker test
// runner (tools/run_mock_checker.mjs): the freeze, the checker call, the release projection, attempt provenance and
// spend accounting, plus (re-exported from api/src/mock/core.js, shared with the live run on the site) the interviews,
// the interviewer's reply schema and question checks, the model-input allowlists, the checker's code checks and the
// outcome classes. No network here; every model call and storage handle is passed in.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shareSnapshot } from '../api/src/share.js';
import { callJudge, runCost } from '../api/src/agent.js';
import { MAX_TURNS, MAX_REGENERATIONS, INTERVIEWS, KB_IDS, plain, checkerInput, parseCheckerReply, scoreChecker, callReserveUsd } from '../api/src/mock/core.js';
import { recorderHeadroom, checkAndCountRecorder, reserveRecorderCall, settleRecorderCall } from '../api/src/ratelimit.js';

export const INTERVIEWER = Object.freeze({
  prompt: 'api/mock/interviewer-v2.md', model: 'gpt-4.1-mini', temperature: 0.7, max_tokens: 150,
  response_format: 'json_object', max_turns: MAX_TURNS, max_regenerations: MAX_REGENERATIONS, max_input_chars: 12000,
});
export const CHECKER_LOCK = 'api/judge/goal.lock.json';
export const CHECKER_MAX_INPUT_CHARS = 16000;
export const CHECKER_ATTEMPTS = 2;           // one retry when the call fails or its reply can't be read
// $2 for PR Q, plus $1.50 approved for the honest rerun after the agent's role/ownership fix and $2.00 more for the
// route fixes, their rerun and hero Take 3, and $1.50 for the escape fix's final rerun (the eval runs reserve here too: tools/mock_ledger.mjs).
export const BUILD_CEILING_USD = 7;
// api/src/functions/ask.js reserves this for one agent run (its worst case); tests/mock.test.mjs keeps the two equal.
export const AGENT_RUN_RESERVE_USD = 0.035;

// The selection rule, published verbatim before recording (design §4.2).
export const SELECTION_RULE = "For each interview, Take 1 is the first attempted run after the freeze, whatever its outcome. Incomplete and partial runs are published too, with retry counts and termination reasons. If Take 1 misses a question or contains a wrong answer, we fix the KB or agent, log an incident ('found by mock interview'), re-freeze, and record Take 2 under the same rule. All attempts stay public.";

/* ---------------- hashing ---------------- */

export const sha256 = t => createHash('sha256').update(t, 'utf8').digest('hex');
/** Text as hashed: LF line ends, without a final newline (a CRLF checkout hashes the same as the git blob). */
export const lf = t => String(t).replace(/\r\n/g, '\n').replace(/\n$/, '');
export const textHash = t => sha256(lf(t));
/** JSON with sorted keys, so equal objects hash equal. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const objectHash = v => sha256(canonical(v));
const rootDir = root => (root instanceof URL ? fileURLToPath(root) : resolve(String(root)));
const readText = (root, p) => readFileSync(join(rootDir(root), p), 'utf8');
export const fileHash = (root, p) => textHash(readText(root, p));

/* ---------------- the checker call ---------------- */

/** The checker's lock and prompt; throws when the prompt no longer matches its lock. */
export function checkerPrompt(root, lockPath = CHECKER_LOCK) {
  const lock = JSON.parse(readText(root, lockPath));
  const text = lf(readText(root, lock.prompt));
  if (sha256(text) !== lock.sha256) throw new Error(`${lock.prompt} does not match ${lockPath}: a changed checker prompt needs a new version and lock`);
  return { lock, text };
}

/**
 * Runs the checker (gpt-5-mini through callJudge, the one way a judge model is called) on the allowlisted input,
 * metered like every recorder call, with one retry when a call fails or its reply can't be read; then the code checks.
 * Returns { ok, attempts, error, results }.
 */
export async function runChecker({ llm, deployment, root, goal, checklist, turns, ctx, ref = null, timeoutMs = 90000, lockPath = CHECKER_LOCK }) {
  const { lock, text } = checkerPrompt(root, lockPath);
  const input = checkerInput({ goal, checklist, turns });
  if (input.length > CHECKER_MAX_INPUT_CHARS) return { ok: false, attempts: 0, error: 'input_too_large', results: scoreChecker(null, { checklist, turns }) };
  const messages = [{ role: 'system', content: text }, { role: 'user', content: input }];
  const usd = callReserveUsd(lock.model, text.length + input.length, lock.max_completion_tokens);
  let items = null, attempts = 0, error = null;
  while (!items && attempts < CHECKER_ATTEMPTS) {
    attempts++;
    try {
      const out = await metered(ctx, { kind: 'checker', model: lock.model, usd, ref }, async () => {
        const meter = { started: 0, finished: 0 };
        const { tokens, response } = await callJudge(llm, { deployment, model: lock.model, lock }, messages, meter, { timeout: timeoutMs });
        return { cost: response?.usage ? runCost([{ model: lock.model, tokens }]) : usd, content: response?.choices?.[0]?.message?.content };
      });
      items = parseCheckerReply(out.content);
      error = items ? null : 'unreadable_reply';
    } catch (e) {
      if (e instanceof BudgetError || e instanceof AccountingError) { error = e instanceof BudgetError ? e.code : 'accounting_unreachable'; break; }
      error = 'call_failed';
    }
  }
  return { ok: Boolean(items), attempts, error, results: scoreChecker(items, { checklist, turns }) };
}

/* ---------------- release projection ---------------- */

const pickAnswer = a => ({ text: String(a.text ?? ''), released: a.released === true, withheld: a.withheld === true, declined: a.declined === true,
  truncated: a.truncated === true, citations: Array.isArray(a.citations) ? a.citations.filter(id => KB_IDS.has(id)) : [],
  ...(a.error ? { error: String(a.error).slice(0, 40) } : {}) });
const pickResult = r => ({ item: r.item, status: r.status, turn: r.turn, quote: r.status === 'answered' ? r.quote : '', checker_status: r.checker_status, failed: [...r.failed], ...(r.demoted ? { demoted: r.demoted } : {}) });

/**
 * The published take, built field by field from explicit allowlists: per turn the cleaned question, its target, its
 * regenerations, the released answer and the visitor-visible events projected through shareSnapshot() (no drafts,
 * removed sentences, judge rationales, claims or transcripts); then the checklist results, retries, termination,
 * frozen hashes, model ids, date and attempt id. Nothing else of a run is copied.
 */
export function buildTake(s) {
  return {
    v: 1,
    slug: s.slug, take: s.take, attempt_id: s.attemptId,
    goal: s.goal, checklist: s.checklist.map(({ id, label, text }) => ({ id, label, text })),
    recorded_at: s.recordedAt, date: s.recordedAt.slice(0, 10),
    outcome: s.outcome, outcome_reason: s.outcomeReason, termination: s.termination,
    turns: s.turns.map(t => ({ turn: t.turn, question: t.question, checklist_item: t.checklist_item, regenerations: t.regenerations,
      answer: pickAnswer(t.answer), events: shareSnapshot(t.events || []) })),
    checklist_results: s.results.map(pickResult),
    retries: { total: s.retries.reduce((a, r) => a + r.regenerations, 0), per_turn: s.retries.map(r => ({ turn: r.turn, regenerations: r.regenerations, reasons: [...r.reasons] })) },
    checker: { ok: s.checkerOk === true, attempts: s.checkerAttempts ?? 0 },
    models: { ...s.models },
    frozen: { ...s.frozen },
    ai_generated: true,
    review: null,
  };
}

/** Copy summary (design §12.4): the first line, name, title, up to 3 bullets (whole quoted sentences only, never cut), permalink and résumé. */
export function copySummary(take, { name, title, permalink, resume }) {
  const month = new Date(`${take.date}T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const label = id => take.checklist.find(c => c.id === id);
  const bullets = [];
  for (const r of take.checklist_results) {
    if (bullets.length < 2 && r.status === 'answered' && r.quote && r.quote.length <= 140) bullets.push(`${label(r.item).label}: "${plain(r.quote)}"`);
  }
  const hidden = take.checklist_results.find(r => r.status === 'not_shown');
  if (hidden) bullets.push(`Not shown by the agent: ${label(hidden.item).text}. Ask Peter.`);
  return [`From peterjin.dev · recorded ${month} · AI-generated answers, checked by AI`, name, title, ...bullets.map(b => `- ${b}`), permalink, resume].join('\n');
}

/* ---------------- the freeze ---------------- */

// The agent as a visitor meets it (its commit is checked file by file), and the code that guards the recorder.
export const AGENT_FILES = ['api/src/agent.js', 'api/src/gate.js', 'api/src/gate_view.js', 'api/src/claims.js', 'api/src/tools.js', 'api/src/positions.js',
  'api/src/judge.js', 'api/src/textnorm.js', 'api/src/limits.js', 'api/src/credential.js', 'api/judge/judge.lock.json'];
export const GUARD_FILES = ['api/src/client.js', 'api/src/share.js', 'api/src/gate.js', 'api/src/gate_view.js', 'api/src/mock/core.js', 'tools/mock_lib.mjs', 'tools/record_mock.mjs', 'tools/mock_env.mjs',
  'tools/figures_guard.py', '.github/scripts/leak_guard.mjs'];
export const KB_FILE = 'api/data/kb.json';

/** The freeze as the files are now: `agentCommit`, `judgeVersion` and the models come from the caller. */
/**
 * What changed between freezes, published in freeze.json (each take records the freeze it was recorded under). The
 * selection rule stays as it is; a change that alters what a take asks is disclosed here and in the incident log.
 */
export const FREEZE_CHANGES = [
  { from_take: 2, change: "interviewer-v2 (never a domain name; asks every item before any follow-up), checker goal-v2 with code rules for owned and scope items, and the agent's ownership route.", incidents: ['recorder domain scrub', 'checker leniency', 'agent ownership miss'] },
  { from_take: 3, slug: 'hero', change: "Checklist item 4 \"something not shown publicly\" replaced by \"a lesson he learned or what he'd do differently\": the old item invited the agent to probe confidential work and couldn't be answered honestly from a public knowledge base. The ownership route now fires only on questions that ask what he owned or his role, and the recorder ends a screen once every item has a released answer.", incidents: ['ownership-route over-capture', 'checklist item design'] },
];

export function computeFreeze(root, { agentCommit, frozenAt, judgeVersion, agentModel, judgeModel }) {
  const lock = JSON.parse(readText(root, CHECKER_LOCK));
  const agentFiles = [...AGENT_FILES, `api/judge/${judgeVersion}.md`];
  const interviews = INTERVIEWS.map(i => ({ slug: i.slug, goal: i.goal, checklist: i.checklist.map(c => ({ ...c })) }));
  const f = {
    v: 1,
    frozen_at: frozenAt,
    selection_rule: SELECTION_RULE,
    interviews,
    goal_set_sha256: objectHash(interviews),
    interviewer: { ...INTERVIEWER, prompt_sha256: fileHash(root, INTERVIEWER.prompt) },
    checker: { prompt: lock.prompt, lock: CHECKER_LOCK, version: lock.version, prompt_sha256: fileHash(root, lock.prompt), model: lock.model, effort: lock.effort,
      max_completion_tokens: lock.max_completion_tokens, attempts: CHECKER_ATTEMPTS },
    guards: Object.fromEntries(GUARD_FILES.map(p => [p, fileHash(root, p)])),
    agent: { commit: agentCommit, model: agentModel, judge_model: judgeModel, judge_version: judgeVersion, files: Object.fromEntries(agentFiles.map(p => [p, fileHash(root, p)])) },
    kb_sha256: fileHash(root, KB_FILE),
    changes: FREEZE_CHANGES.map(c => ({ ...c })),
  };
  f.interviewer.params_sha256 = objectHash({ ...INTERVIEWER, prompt_sha256: f.interviewer.prompt_sha256 });
  return f;
}
const freezeBody = f => Object.fromEntries(Object.entries(f).filter(([k]) => k !== '_help' && k !== 'freeze_sha256'));
export const freezeHash = f => objectHash(freezeBody(f));

/** Paths (dotted) where two freezes differ. */
export function freezeDiff(a, b, path = '') {
  const A = path ? a : freezeBody(a), B = path ? b : freezeBody(b);
  if (A && B && typeof A === 'object' && typeof B === 'object' && Array.isArray(A) === Array.isArray(B)) {
    const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort();
    return keys.flatMap(k => freezeDiff(A[k], B[k], path ? `${path}.${k}` : k));
  }
  return canonical(A) === canonical(B) ? [] : [path || '(root)'];
}

/** Hashes a take carries: what it was recorded under. */
export const frozenHashes = f => ({
  freeze_sha256: freezeHash(f), interviewer_prompt_sha256: f.interviewer.prompt_sha256, interviewer_params_sha256: f.interviewer.params_sha256,
  checker_prompt_sha256: f.checker.prompt_sha256, checker_version: f.checker.version, goal_set_sha256: f.goal_set_sha256,
  guards_sha256: objectHash(f.guards), agent_commit: f.agent.commit, agent_files_sha256: objectHash(f.agent.files), kb_sha256: f.kb_sha256,
});

/* ---------------- files written atomically under a lock ---------------- */

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Runs `fn` holding `<file>.lock` (exclusive create), so two processes can't interleave a read-modify-write. */
export function withFileLock(file, fn, { tries = 100, staleMs = 60000 } = {}) {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) { unlinkSync(lock); continue; } } catch { /* gone already */ }
      if (i >= tries) throw new Error(`${lock} is held by another process`);
      sleepSync(50);
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* already gone */ } }
}
export const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
export function writeJson(file, v) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(v, null, 1) + '\n');
  renameSync(tmp, file);
}

/* ---------------- attempt provenance ---------------- */

export const ATTEMPTS_HELP = 'Mock interview attempts (tools/record_mock.mjs). An attempt is written, with its frozen hashes, before its first model call; Take N is the Nth attempt for an interview, whatever its outcome. An attempt still "started" (a crash or a kill) blocks the next one until it is finalized as incomplete (--finalize-incomplete), and then it is published as that take. A new take needs a new freeze.';
export class ProvenanceError extends Error { constructor(code, message) { super(message); this.code = code; } }
const attemptsFile = dataDir => join(dataDir, 'attempts.json');

/** Persists a new attempt before any model call; refuses while one is unfinished or when this freeze already had one. */
export function startAttempt(dataDir, { slug, freeze, at = new Date() }) {
  const file = attemptsFile(dataDir);
  return withFileLock(file, () => {
    const doc = readJson(file, { _help: ATTEMPTS_HELP, attempts: [] });
    const mine = doc.attempts.filter(a => a.slug === slug);
    const open = mine.find(a => a.status === 'started');
    if (open) throw new ProvenanceError('unfinished', `attempt ${open.attempt_id} (take ${open.take}) never finished: finalize it with --finalize-incomplete ${slug}; it will be published as take ${open.take}`);
    const hashes = frozenHashes(freeze);
    if (mine.some(a => a.hashes?.freeze_sha256 === hashes.freeze_sha256)) {
      throw new ProvenanceError('refreeze_required', `${slug} already has an attempt under this freeze: Take ${mine.length + 1} needs a fix and a re-freeze first (the selection rule)`);
    }
    const take = mine.length + 1;
    const attempt = { attempt_id: `${slug}-take${take}-${at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`, slug, take, status: 'started', started_at: at.toISOString(), hashes };
    doc.attempts.push(attempt);
    writeJson(file, doc);
    return attempt;
  });
}

/** Closes an attempt: `status` is finished (the take file is written) or blocked (a guard stopped the file). */
export function finishAttempt(dataDir, attemptId, fields) {
  const file = attemptsFile(dataDir);
  return withFileLock(file, () => {
    const doc = readJson(file, null);
    const a = doc?.attempts.find(x => x.attempt_id === attemptId);
    if (!a) throw new ProvenanceError('unknown_attempt', `no attempt ${attemptId}`);
    if (a.status !== 'started') throw new ProvenanceError('already_closed', `attempt ${attemptId} is already ${a.status}`);
    Object.assign(a, fields);
    writeJson(file, doc);
    return a;
  });
}
export const openAttempt = (dataDir, slug) => readJson(attemptsFile(dataDir), { attempts: [] }).attempts.find(a => a.slug === slug && a.status === 'started') ?? null;

/* ---------------- spend: the build ceiling and production accounting ---------------- */

export const LEDGER_HELP = `Cumulative model spend of the mock-interview build (PR Q): every recorder and checker-test call, and each eval rerun the build needs (tools/mock_ledger.mjs), is reserved here before it is made and settled after, and nothing starts past the $${BUILD_CEILING_USD} ceiling. A call that never returned stays charged at its reservation.`;
export class BudgetError extends Error { constructor(code, message) { super(message); this.code = code; } }
export class AccountingError extends Error { constructor(message, cause) { super(message); this.cause = cause; } }
const usd6 = v => Math.round(v * 1e6) / 1e6;
export const ledgerTotal = doc => usd6(doc.calls.reduce((a, c) => a + (c.status === 'reserved' ? c.reserved_usd : c.cost_usd), 0));

/** The build-ceiling ledger in `file` (data/mock/spend.json). reserve() and settle() persist before returning. */
export function buildLedger(file, { ceiling = BUILD_CEILING_USD, tool = 'record_mock', help = LEDGER_HELP, now = () => new Date() } = {}) {
  const load = () => readJson(file, { _help: help, ceiling_usd: ceiling, total_usd: 0, calls: [] });
  const save = doc => { doc.total_usd = ledgerTotal(doc); writeJson(file, doc); };
  return {
    file,
    total: () => ledgerTotal(load()),
    left: () => usd6(load().ceiling_usd - ledgerTotal(load())),
    reserve({ kind, model, usd, ref = null }) {
      return withFileLock(file, () => {
        const doc = load();
        if (ledgerTotal(doc) + usd > doc.ceiling_usd + 1e-9) throw new BudgetError('build_ceiling', `the $${doc.ceiling_usd} build ceiling would be passed (spent or reserved: $${ledgerTotal(doc).toFixed(4)})`);
        const id = `c${doc.calls.length + 1}`;
        doc.calls.push({ id, at: now().toISOString(), tool, kind, model, ref, reserved_usd: usd6(usd), cost_usd: null, status: 'reserved' });
        save(doc);
        return id;
      });
    },
    settle(id, cost, status = 'settled') {
      return withFileLock(file, () => {
        const doc = load();
        const c = doc.calls.find(x => x.id === id);
        if (!c) throw new Error(`no ledger entry ${id}`);
        Object.assign(c, { cost_usd: usd6(cost), status });
        save(doc);
      });
    },
  };
}

/** Production accounting (api/src/ratelimit.js) on one table; each reservation keeps the instant it was made, so it settles on that UTC day. */
export function tableAccounting({ table, now = () => new Date() } = {}) {
  const o = table ? { table } : {};
  return {
    headroom: () => recorderHeadroom(now(), o),
    countQuestion: () => checkAndCountRecorder(now(), o),
    async reserve(usd) { const at = now(); return (await reserveRecorderCall(usd, at, o)) ? { at } : null; },
    settle: (r, cost, usd) => settleRecorderCall(cost, usd, r.at, o),
  };
}

/**
 * One metered model call: the build ledger and production accounting both reserve `usd` first (a refusal or an
 * unreachable table stops it before the call), then the call runs and both settle to its measured cost; a call that
 * throws (it never returned, or returned no usage) stays charged at its full reservation. `call` returns { cost, ... }.
 */
export async function metered({ ledger, acct, spent }, { kind, model, usd, ref }, call) {
  const entry = ledger.reserve({ kind, model, usd, ref });
  let r;
  try { r = await acct.reserve(usd); } catch (e) { ledger.settle(entry, 0, 'released'); throw new AccountingError('spend accounting is unreachable', e); }
  if (!r) { ledger.settle(entry, 0, 'released'); throw new BudgetError('daily_budget', 'the recorder or site-wide daily budget would be passed'); }
  let cost = usd, ok = false;
  try {
    const out = await call();
    cost = Number.isFinite(out?.cost) ? out.cost : usd;
    ok = true;
    return out;
  } finally {
    if (spent) spent.push({ kind, model, usd: cost, ok });
    let settled = true;
    try { await acct.settle(r, cost, usd); } catch { settled = false; }
    ledger.settle(entry, settled ? cost : usd, ok && settled ? 'settled' : 'charged');
    if (!settled) throw new AccountingError('spend settlement failed: the reservation stays charged');   // eslint-disable-line no-unsafe-finally
  }
}

// The pure half lives in api/src/mock/core.js (the live run on the site uses it too); re-exported here so the recorder,
// the checker test runner and their tests keep one import.
export {
  MAX_TURNS, MAX_REGENERATIONS, QUESTION_MAX, STATUSES, OUTCOMES, INTERVIEWS, interviewFor, parseInterviewerReply, unresolvedReference,
  questionProblems, REJECTION_NOTES, releasedText, interviewerInput, checkerInput, plain, sentenceUnits, hasNegation, negationGuard,
  quoteCheck, matchQuote, TWO_PART, twoParts, withoutContrast, showsAbsence, turnTargets, parseCheckerReply, ITEM_RULES, scoreChecker, INFRA_TERMINATIONS, allCovered, outcomeOf,
  visitorEvents, callReserveUsd, usageCost, WITHHELD,
} from '../api/src/mock/core.js';
