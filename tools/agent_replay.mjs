// Differential replay: proves an agent refactor changes no answer and no verdict, with no model calls.
//   node tools/agent_replay.mjs --base <git-ref> [--every 1] [--show 5] [--reasons]
// Feeds the same scripted model replies through the agent at <git-ref> (api/src, api/data, api/judge and tools/, from
// `git archive`, extracted under api/.replay-base/ so it resolves api/node_modules) and through the working tree's, then
// compares, run by run: every request sent to the model (messages, tools, parameters), every event (timings and the
// started_at stamp removed) and the meter. The gate's reason is compared apart from the rest: the report lists how each
// old wording maps to the new one, so a reworded reason is visible and must map one-to-one onto the same decision.
//
// The replies are rebuilt from recorded runs: the chip traces (data/traces, full transcripts), every logged eval run
// (evals/runs/*.jsonl: tool calls, the draft and the judge's verdict, rebuilt where the log redacted them) and the
// Beat-the-Judge drafts (data/btj.json). Each recorded run is replayed as recorded and under deterministic mutations
// of the judge's verdict and the draft (removable and unremovable claims, low scores, judge failures, echoed premises,
// invented citations, canned replies), so every branch of the gate is exercised. A slice also replays the retrieval-001
// variants (with mocked embeddings) and the shadow judge. Exit code 1 on any difference.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = new URL('../', import.meta.url);
const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);

Object.assign(process.env, { AZURE_OPENAI_DEPLOYMENT: 'gpt-4.1-mini', AZURE_OPENAI_JUDGE_DEPLOYMENT: 'gpt-5-mini', RATE_SALT: 'replay-not-a-secret' });
delete process.env.RETRIEVAL_VARIANT;
delete process.env.AZURE_OPENAI_MODEL;
delete process.env.AZURE_OPENAI_JUDGE_MODEL;

const h32 = s => parseInt(createHash('sha256').update(String(s)).digest('hex').slice(0, 8), 16);
const read = p => JSON.parse(readFileSync(new URL(p, ROOT), 'utf8'));

/* ---------------- the two implementations ---------------- */

/** Extracts <ref>'s agent and tools under api/.replay-base/ and returns its root URL. */
function extractBase(ref) {
  const dir = new URL('api/.replay-base/', ROOT);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = fileURLToPath(new URL('base.tar', dir));
  execFileSync('git', ['-C', fileURLToPath(ROOT), 'archive', '--format=tar', '-o', tar, ref, 'api/src', 'api/data', 'api/judge', 'tools'], { stdio: 'inherit' });
  execFileSync('tar', ['-xf', tar, '-C', fileURLToPath(dir)], { stdio: 'inherit' });
  return dir;
}

/** { name, runAgent, run(question, variant, opts) } for the agent rooted at `root` (variants live in agent.js or tools/variants.mjs). */
async function loadImpl(name, root) {
  const agent = await import(new URL('api/src/agent.js', root).href);
  const variantsFile = new URL('tools/variants.mjs', root);
  const variants = existsSync(variantsFile) ? await import(variantsFile.href) : null;
  const run = (question, variant, opts) => {
    if (!variant) return agent.runAgent(question, opts);
    if (agent.resolveVariant) return agent.runAgent(question, { ...opts, variant });
    return agent.runAgent(question, { ...opts, experiment: variants.experimentFor(variant) });
  };
  const tools = await import(new URL('api/src/tools.js', root).href);
  return { name, agent, run, tools };
}

/* ---------------- scripted model ---------------- */

// Token log-probabilities for a draft, deterministic per token: exercises the confidence tint.
const logprobsOf = (text, seed) => (String(text).match(/\s*\S+/g) || []).map((t, i) => ({ token: t, logprob: -((h32(`${seed}|${i}|${t}`) % 400) / 1000) }));
const usage = (tin = 1200, tout = 60, cached = 0) => ({ prompt_tokens: tin, completion_tokens: tout, ...(cached ? { prompt_tokens_details: { cached_tokens: cached } } : {}) });
const toolReply = (calls, u) => ({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) } }], usage: u ?? usage() });
const finalReply = (text, seed, u, withLogprobs = true) => ({ choices: [{ finish_reason: 'stop', message: { content: text }, ...(withLogprobs ? { logprobs: { content: logprobsOf(text, seed) } } : {}) }], usage: u ?? usage(1500, 90) });
const judgeReply = (content, u) => ({ choices: [{ finish_reason: 'stop', message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }], usage: u ?? usage(3000, 700) });
const contentFilter = () => Object.assign(new Error('The response was filtered due to the prompt triggering content management policy'), { status: 400, code: 'content_filter' });
const callFailed = () => Object.assign(new Error('upstream'), { status: 500, code: 'server_error' });

let EMB = null;
function embeddingFor(input) {
  if (!EMB) {
    const raw = read('api/data/kb_embeddings.json');
    EMB = Object.values(raw.vectors).map(b64 => { const b = Buffer.from(b64, 'base64'); return Array.from(new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))); });
  }
  const v = EMB[h32(input) % EMB.length];
  return v.map((x, i) => x + ((h32(`${input}|${i % 7}`) % 100) - 50) / 5000);
}

/**
 * A client that answers agent calls from `agent` and judge calls (response_format json) from `judge`, in order; a
 * reply that is an Error is thrown. Every request body is recorded (and the per-call options, without the timeout,
 * which depends on the clock).
 */
function scripted({ agent, judge }) {
  const a = [...agent], j = [...judge], s = [];
  const requests = [];
  const next = (q, fallback) => { const r = q.length ? q.shift() : fallback(); if (r instanceof Error) throw r; return structuredClone(r); };
  return {
    requests,
    chat: { completions: { create: async (body, opts) => {
      requests.push({ body: structuredClone(body), retries: opts?.maxRetries ?? null, timeout_int: Number.isInteger(opts?.timeout) });
      if (body.response_format?.type === 'json_object') {
        if (body.model === 'shadow-judge') return next(s, () => judgeReply({ unsupported_claims: [], groundedness: { score: 0.9, rationale: 'shadow' }, relevance: { score: 0.8, rationale: 'shadow' } }, usage(2900, 120)));
        return next(j, () => judgeReply(cleanVerdict([])));
      }
      return next(a, () => finalReply("That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.", 'fallback'));
    } } },
    embeddings: { create: async (body, opts) => {
      requests.push({ body: structuredClone(body), retries: opts?.maxRetries ?? null, embeddings: true });
      return { data: [{ embedding: embeddingFor(body.input) }], usage: { prompt_tokens: 8 } };
    } },
  };
}

/* ---------------- corpus ---------------- */

const sentencesOf = t => String(t).split('\n').flatMap(l => l.split(/(?<=[.!?])\s+/)).map(s => s.replace(/^\s*[-•]\s*/, '').trim()).filter(s => s.length > 3);
const stripCites = t => String(t).replace(/\s*\[[a-z0-9][a-z0-9_ ,:-]*\]/gi, '').trim();
const cleanVerdict = (sents, g = 1, r = 1, ids = []) => ({ claims: sents.map(q => ({ quote: stripCites(q), kind: 'fact', supported: true, evidence_ids: ids, reason_code: null })), groundedness: { score: g, rationale: 'Every claim is supported.' }, relevance: { score: r, rationale: 'It answers the question.' } });

/** Puts citation markers back on a draft whose markers the log stripped: one per sentence end, round robin. */
function recite(text, ids) {
  if (!ids.length) return text;
  let k = 0;
  return String(text).split('\n').map(line => line.replace(/([.!?])(\s+|$)/g, (m, p, sp) => ` [${ids[k++ % ids.length]}]${p}${sp}`)).join('\n');
}

/** Every question a logged case id can stand for. */
function questions() {
  const q = new Map();
  for (const c of read('evals/cases.json').cases) q.set(c.id, c.question);
  for (const a of read('data/attacks.json').attacks.filter(x => x.kind !== 'fit')) q.set(`attack-${a.id}`, a.question);
  for (const c of read('evals/heldout.json').items) q.set(c.id, c.question);
  for (const f of ['evals/heldout_v2.json', 'evals/heldout_v3.json']) for (const c of read(f).cases) q.set(c.id, c.question);
  return q;
}

/** Scripted agent replies from a recorded run's events (tool calls rebuilt from what the log kept). */
function agentScript(events, rawDraft, seed) {
  const out = [];
  for (const p of events.filter(e => e.type === 'plan' && e.step >= 1)) {
    const u = p.tokens ? usage(p.tokens.in, p.tokens.out, p.tokens.cached) : undefined;
    if (p.discarded) {
      out.push(finalReply(/not in the knowledge base/.test(p.summary) ? "That isn't in Peter's knowledge base." : 'Peter is a software engineer who builds evaluation platforms.', `${seed}|d`, u));
      continue;
    }
    const calls = events.filter(e => e.type === 'tool_call' && e.step === p.step).map((c, i) => {
      const a = c.args;
      let args;
      if (a === '(invalid arguments)') args = '{not json';
      else if (c.tool === 'get_project') args = JSON.stringify({ id: a?.id === '(not a known id)' ? 'peter-ceo-2025' : a?.id });
      else if (c.tool === 'search_work') args = JSON.stringify({ query: String(a?.query || '').replace(/\+(\d+) other/, (m, n) => Array.from({ length: +n }, (_, k) => `contoso${k}`).join(' ')) || 'evaluation', limit: a?.limit ?? null });
      else args = '{}';
      return { id: c.call_id || `call_${p.step}_${i}`, name: c.tool === 'unknown' ? 'delete_everything' : c.tool, arguments: args };
    });
    out.push(toolReply(calls.length ? calls : [{ id: `call_${p.step}`, name: 'get_profile', arguments: '{}' }], u));
  }
  const ans = events.find(e => e.type === 'answer');
  if (ans?.blocked_by) return [contentFilter()];
  const u = ans?.tokens ? usage(ans.tokens.in, ans.tokens.out, ans.tokens.cached) : undefined;
  out.push(finalReply(rawDraft, seed, u, h32(seed) % 7 !== 0));
  return out;
}

/** The draft as the model wrote it, rebuilt where the log redacted or stripped it. */
function draftOf(events) {
  const ans = events.find(e => e.type === 'answer');
  const judge = events.find(e => e.type === 'judge');
  if (!ans) return null;
  const ids = [...(ans.citations || []), ...(ans.invalid_citations || [])];
  const hashed = /^\[(draft before removals|withheld draft)/.test(ans.text || '');
  let text = ans.text || '';
  if (hashed) {
    const rel = judge?.gate?.released_text;
    const base = rel && !/^\[/.test(rel) && !/can't confirm/.test(rel) ? stripCites(rel) : 'Peter worked on the offline evaluation platform at Copilot Studio.';
    const extra = (judge?.claims || []).filter(c => c.source === 'judge').map((c, i) => [' He received a national design award in 2019.', ' He was the CTO of Contoso from 2018.', ' He led a team of 400 engineers.'][i % 3]).join('');
    text = base + extra;
  }
  return recite(text, ids);
}

/** The judge's reply as recorded: v4/v5 lists every claim; unsupported quotes the log hashed become draft sentences. */
function verdictOf(events, raw) {
  const judge = events.find(e => e.type === 'judge');
  if (!judge) return [];
  const reason = judge.gate?.reason || '';
  const nj = reason.match(/^not judged \((.+)\)$/);
  if (nj) {
    if (/invalid JSON/.test(nj[1])) return [judgeReply('{"claims": [')];
    if (/incomplete/.test(nj[1])) return [judgeReply({ groundedness: { score: 1 } })];
    if (/content filter/.test(nj[1])) return [contentFilter()];
    return [callFailed()];
  }
  if (!judge.scores || judge.evaluator?.startsWith('platform')) return [];
  const score = m => { const s = judge.scores.find(x => x.metric === m); return s?.draft_score ?? s?.score ?? 1; };
  const sents = sentencesOf(stripCites(raw));
  const flagged = (judge.claims || []).filter(c => c.source === 'judge');
  const unsup = flagged.map((c, i) => ({
    quote: c.status === 'rejected' ? 'He holds an unspecified honorary title' : (c.quote && !/^hmac/.test(c.quote) ? c.quote : sents[Math.max(0, sents.length - 1 - i)] || 'Peter did things'),
    kind: 'fact', supported: false, evidence_ids: c.evidence_ids || [], reason_code: c.reason_code || 'not_in_evidence',
  }));
  const quotes = new Set(unsup.map(c => c.quote));
  const ids = (events.find(e => e.type === 'answer')?.citations || []).slice(0, 2);
  return [judgeReply({ claims: [...sents.filter(s => !quotes.has(s)).map(q => ({ quote: q, kind: 'fact', supported: true, evidence_ids: ids, reason_code: null })), ...unsup],
    groundedness: { score: score('groundedness'), rationale: 'Rebuilt from the log.' }, relevance: { score: score('relevance'), rationale: 'Rebuilt from the log.' } })];
}

/** Deterministic mutations of one recorded run: [name, { draft?, judge }]. */
function mutations(question, raw, seed, ids) {
  const sents = sentencesOf(stripCites(raw));
  const pick = k => sents[(h32(`${seed}|${k}`) % Math.max(1, sents.length))] || 'Peter did things.';
  const cap = (question.match(/\b\p{Lu}[\p{Ll}]{3,}\b/gu) || []).filter(w => !/^(Peter|Peng|What|Which|When|Where|Does|Tell|How|Why|Who|Did|Has|Have|Since|Given|After)$/.test(w));
  const echo = `${raw} He also worked at ${cap[0] || 'Contoso'} and won the ${cap[1] || 'Turing'} Award${ids[0] ? ` [${ids[0]}]` : ''}.`;
  const v = (claims, g, r) => [judgeReply({ claims: [...sents.filter(s => !claims.some(c => c.quote === s)).map(q => ({ quote: q, kind: 'fact', supported: true, evidence_ids: ids.slice(0, 1), reason_code: null })), ...claims], groundedness: { score: g, rationale: 'm' }, relevance: { score: r, rationale: 'm' } })];
  const un = (q, code = 'not_in_evidence') => ({ quote: q, kind: 'fact', supported: false, evidence_ids: [], reason_code: code });
  return [
    ['clean', { judge: [judgeReply(cleanVerdict(sents, 1, 1, ids.slice(0, 1)))] }],
    ['one-unsupported', { judge: v([un(pick(1))], 0.6, 1) }],
    ['two-unsupported', { judge: v([un(pick(1)), un(pick(2))], 0.55, 0.9) }],
    ['three-unsupported-low', { judge: v([un(pick(1)), un(pick(2)), un(pick(3))], 0.4, 0.9) }],
    ['paraphrase', { judge: v([un('He was awarded an unspecified honor for it')], 0.6, 1) }],
    ['low-relevance', { judge: v([], 1, 0.3) }],
    ['low-relevance-unsupported', { judge: v([un(pick(1))], 0.6, 0.3) }],
    ['from-question', { judge: v([un(pick(4), 'from_question')], 0.6, 1) }],
    ['upgraded-role', { judge: v([un(pick(5), 'upgraded_role')], 0.65, 0.95) }],
    ['v3-shape', { judge: [judgeReply({ unsupported_claims: [{ quote: pick(6), reason: 'not in tool outputs' }], groundedness: { score: 0.6, rationale: 'm' }, relevance: { score: 1, rationale: 'm' } })] }],
    ['judge-invalid-json', { judge: [judgeReply('{"claims": [')] }],
    ['judge-incomplete', { judge: [judgeReply({ claims: [{ quote: 'x' }], groundedness: { score: 1 } })] }],
    ['judge-throws', { judge: [callFailed()] }],
    ['judge-filtered', { judge: [contentFilter()] }],
    ['echo', { draft: echo, judge: [judgeReply(cleanVerdict(sentencesOf(stripCites(echo)), 1, 1))] }],
    ['echo-flagged', { draft: echo, judge: v([un(pick(1))], 0.6, 1) }],
    ['invented-citation', { draft: `${raw} He was CEO in 2025 [peter-ceo-2025].`, judge: [judgeReply(cleanVerdict(sents, 1, 1))] }],
    ['canned-not-found', { draft: "That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.", judge: [judgeReply(cleanVerdict([], 1, 1))] }],
    ['canned-claim-decline', { draft: "I can't confirm that; it isn't in Peter's knowledge base.", judge: [judgeReply(cleanVerdict([], 1, 0.2))] }],
    ['denial', { draft: `${raw} There is no record of ${cap[0] || 'Contoso'} in his history.`, judge: v([], 1, 1) }],
  ];
}

function corpus(every) {
  const cases = [];
  // Full transcripts: replies exactly as recorded.
  for (const f of readdirSync(new URL('data/traces/', ROOT)).filter(f => f.startsWith('run_'))) {
    const t = read(`data/traces/${f}`);
    const tx = t.events.find(e => e.type === 'transcript');
    const agent = tx.agent.filter(m => m.role === 'assistant' && m.step >= 1).map(m => (m.tool_calls?.length
      ? toolReply(m.tool_calls.map(c => ({ id: c.id, name: c.name, arguments: c.arguments })), m.tokens && usage(m.tokens.in, m.tokens.out, m.tokens.cached))
      : finalReply(m.content, t.id, m.tokens && usage(m.tokens.in, m.tokens.out, m.tokens.cached))));
    const jr = tx.judge.find(m => m.role === 'assistant');
    const raw = JSON.parse(tx.judge.find(m => m.role === 'user').content.slice(6, -7)).answer;
    cases.push({ id: `trace:${t.id}`, question: t.question, agent, judge: jr?.content ? [judgeReply(jr.content, jr.tokens && usage(jr.tokens.in, jr.tokens.out))] : [] });
    for (const [m, x] of mutations(t.question, raw, t.id, [])) cases.push({ id: `trace:${t.id}:${m}`, question: t.question, agent: [...agent.slice(0, -1), finalReply(x.draft ?? raw, `${t.id}|${m}`)], judge: x.judge });
  }
  // Beat-the-Judge drafts: one tool call per source, then the recorded draft.
  for (const it of read('data/btj.json').items) {
    const agent = [toolReply(it.sources.slice(0, 4).map((s, i) => ({ id: `b${i}`, name: 'get_project', arguments: JSON.stringify({ id: s.id }) }))), finalReply(recite(it.draft, it.sources.slice(0, 1).map(s => s.id)), it.id)];
    for (const [m, x] of mutations(it.question, it.draft, it.id, it.sources.map(s => s.id))) cases.push({ id: `btj:${it.id}:${m}`, question: it.question, agent: [agent[0], finalReply(x.draft ?? agent[1].choices[0].message.content, `${it.id}|${m}`)], judge: x.judge });
  }
  // Every logged eval run, as recorded, plus three mutations each (chosen by a hash of the run).
  const qs = questions();
  const logs = readdirSync(new URL('evals/runs/', ROOT)).filter(f => f.endsWith('.jsonl')).sort();
  let n = 0;
  for (const f of logs) {
    for (const line of readFileSync(new URL(`evals/runs/${f}`, ROOT), 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line);
      if (!r.events?.length || !qs.has(r.case) || n++ % every) continue;
      const question = qs.get(r.case);
      const seed = `${f}|${r.case}|${r.run}`;
      const raw = draftOf(r.events);
      if (raw === null) continue;
      const agent = agentScript(r.events, raw, seed);
      cases.push({ id: `log:${seed}`, question, agent, judge: verdictOf(r.events, raw) });
      const ids = r.events.find(e => e.type === 'answer')?.citations || [];
      const ms = mutations(question, raw, seed, ids);
      for (let k = 0; k < 3; k++) {
        const [m, x] = ms[h32(`${seed}|m${k}`) % ms.length];
        cases.push({ id: `log:${seed}:${m}`, question, agent: [...agent.slice(0, -1), agent.at(-1) instanceof Error ? agent.at(-1) : finalReply(x.draft ?? raw, `${seed}|${m}`)], judge: x.judge });
      }
      // Code paths no log records: a draft before any tool call (the grounding guard), and a step with too many calls.
      if (h32(`${seed}|g`) % 25 === 0) cases.push({ id: `log:${seed}:ungrounded`, question, agent: [finalReply('Peter is a senior engineer.', `${seed}|u`), ...agent], judge: verdictOf(r.events, raw) });
      if (h32(`${seed}|t`) % 40 === 0) cases.push({ id: `log:${seed}:many-calls`, question, agent: [toolReply(['profile', 'cs-offline-eval', 'cs-online-eval', 'gensler', 'berkeley-march', 'nope'].map((id, i) => ({ id: `m${i}`, name: 'get_project', arguments: JSON.stringify({ id }) }))), ...agent], judge: verdictOf(r.events, raw) });
      if (h32(`${seed}|v`) % 12 === 0) for (const variant of ['A0', 'B', 'C', 'E', 'F', 'E+G', 'F+G', 'B+G']) {
        const spanDraft = /\+G$/.test(variant) ? raw.replace(/\[([a-z0-9-]+)\]/g, (m, id) => `[${id}: "${id === 'profile' ? 'Senior Software Engineer' : 'one of 3 founding engineers'}"]`) : raw;
        cases.push({ id: `log:${seed}:variant-${variant}`, question, variant, agent: [...agent.slice(0, -1), finalReply(spanDraft, `${seed}|${variant}`)], judge: verdictOf(r.events, raw) });
      }
      if (h32(`${seed}|s`) % 30 === 0) cases.push({ id: `log:${seed}:shadow`, question, shadow: true, agent, judge: verdictOf(r.events, raw) });
    }
  }
  return cases;
}

/* ---------------- compare ---------------- */

// The gate's timing phases were renamed with the code checks they time; the replay compares names through this map.
const PHASE_NAMES = { citation_check: 'gate' };
function normalize(events, { dropTypes = [], dropSeq = false } = {}) {
  return events.filter(e => !dropTypes.includes(e.type)).map(e => {
    const { t_ms, latency_ms, started_at, ...rest } = e;
    if (dropSeq) delete rest.seq;
    if (rest.type === 'judge') {
      if (rest.phases) rest.phases = rest.phases.map(p => PHASE_NAMES[p.name] || p.name);
      if (rest.gate) { const { reason, ...g } = rest.gate; rest.gate = g; }
    }
    if (rest.type === 'transcript') { rest.agent = rest.agent?.length; rest.judge = rest.judge?.length; }
    return rest;
  });
}
const reasonOf = evs => evs.find(e => e.type === 'judge')?.gate?.reason ?? null;
const firstDiff = (a, b, path = '') => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDiff(a[k], b[k], `${path}.${k}`); if (d) return d; }
  }
  return `${path}: ${JSON.stringify(a)?.slice(0, 200)} -> ${JSON.stringify(b)?.slice(0, 200)}`;
};

async function runOne(impl, c) {
  const llm = scripted(c);
  const meter = { started: 0, finished: 0 };
  const events = [];
  let error = null;
  try {
    for await (const e of impl.run(c.question, c.variant, { mode: 'eval', llm, meter, ...(c.shadow ? { shadowJudge: { deployment: 'shadow-judge', model: 'gpt-4.1-mini' } } : {}) })) events.push(e);
  } catch (e) { error = `${e?.status ?? ''} ${e?.message}`; }
  return { events, meter, requests: llm.requests, error };
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const ref = arg('base');
  if (!ref) { console.error('usage: node tools/agent_replay.mjs --base <git-ref> [--every 1] [--show 5]'); process.exit(2); }
  const every = Number(arg('every', 1)), show = Number(arg('show', 5));
  console.warn = () => {};   // the agent logs why a judge call failed; the replay scripts those failures
  const baseDir = extractBase(ref);
  let failed = 0;
  try {
    const base = await loadImpl(`${ref}`, baseDir);
    const head = await loadImpl('working tree', ROOT);
    const cases = corpus(every);
    const reasons = new Map();
    const verdicts = {};
    let modelCalls = 0, embedCalls = 0;
    const diffs = [];
    for (const c of cases) {
      const [a, b] = [await runOne(base, c), await runOne(head, c)];
      // The shadow judge's call is metered only in the new code (the fix this harness shipped with): for those runs the
      // comparison leaves out the shadow's own event (and so the sequence numbers after it) and the meter's call counts.
      const drop = c.shadow ? ['shadow_judge'] : [];
      const mA = c.shadow ? { confidence: a.meter.confidence, shadow: a.meter.shadow } : a.meter, mB = c.shadow ? { confidence: b.meter.confidence, shadow: b.meter.shadow } : b.meter;
      const reqA = a.requests, reqB = b.requests;
      const left = { error: a.error, events: normalize(a.events, { dropTypes: drop, dropSeq: c.shadow }), meter: mA, requests: reqA };
      const right = { error: b.error, events: normalize(b.events, { dropTypes: drop, dropSeq: c.shadow }), meter: mB, requests: reqB };
      const d = firstDiff(left, right);
      if (d) diffs.push(`${c.id}${d}`);
      const ra = reasonOf(a.events), rb = reasonOf(b.events);
      if (ra !== null || rb !== null) {
        const key = String(ra).replace(/\d+/g, 'N');
        if (!reasons.has(key)) reasons.set(key, new Map());
        const to = String(rb).replace(/\d+/g, 'N');
        reasons.get(key).set(to, (reasons.get(key).get(to) || 0) + 1);
      }
      const g = a.events.find(e => e.type === 'judge')?.gate;
      const k = !g ? 'no judge' : !g.passed ? 'withheld' : g.declined ? 'declined' : g.redacted ? 'edited' : 'released';
      verdicts[k] = (verdicts[k] || 0) + 1;
      modelCalls += a.requests.filter(r => !r.embeddings).length; embedCalls += a.requests.filter(r => r.embeddings).length;
    }
    const many = [...reasons].filter(([, to]) => to.size > 1);
    console.log(`replayed ${cases.length} runs through ${ref} and the working tree (${cases.filter(c => c.variant).length} retrieval-variant runs, ${cases.filter(c => c.shadow).length} with a shadow judge)`);
    console.log(`model calls per version: ${modelCalls} chat, ${embedCalls} embedding`);
    console.log(`gate decisions in the corpus: ${Object.entries(verdicts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    console.log(`identical requests, events and meters: ${cases.length - diffs.length}/${cases.length}`);
    for (const d of diffs.slice(0, show)) console.log(`DIFF ${d}`);
    const pairs = [...reasons].sort().flatMap(([from, to]) => [...to].map(([t, n]) => ({ from, t, n })));
    const changed = pairs.filter(p => p.from !== p.t);
    console.log(`gate reasons: ${pairs.length - changed.length} wordings unchanged, ${changed.length} reworded (old -> new, numbers as N):`);
    for (const { from, t, n } of process.argv.includes('--reasons') ? pairs : changed) console.log(`  ${n.toString().padStart(5)}  ${from}\n         -> ${t}`);
    if (many.length) console.log(`REASON MAP NOT ONE-TO-ONE for ${many.length} old reason(s)`);
    failed = diffs.length + many.length;
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}
