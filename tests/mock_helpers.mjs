// Shared fixtures for the mock-interview tests (tests/mock.test.mjs, tests/chaos/mock.test.mjs): a scripted model for
// the interviewer, the agent, the judge and the checker; an in-memory table for the real spend helpers; git and
// guard stubs; a scratch data folder. No network.
import { mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const SENTINEL = 'QUOKKA-SENTINEL-5D2E';

/** Enough of TableClient for the counters and the live mock run store: point reads, creates, ETag-checked merges and replaces, upserts, deletes and partition listings (as in tests/canary.test.mjs). */
export function memoryTable() {
  const rows = new Map();
  let etag = 0;
  const err = code => Object.assign(new Error(String(code)), { statusCode: code });
  return {
    rows,
    down: false,
    row: (pk, rk) => rows.get(`${pk}|${rk}`),
    async createTable() {},
    async getEntity(pk, rk) { if (this.down) throw err(503); const r = rows.get(`${pk}|${rk}`); if (!r) throw err(404); return { ...r }; },
    async createEntity(e) { if (this.down) throw err(503); const k = `${e.partitionKey}|${e.rowKey}`; if (rows.has(k)) throw err(409); rows.set(k, { ...e, etag: `e${++etag}` }); return { etag: `e${etag}` }; },
    async updateEntity(e, mode, o) {
      if (this.down) throw err(503);
      const k = `${e.partitionKey}|${e.rowKey}`, r = rows.get(k);
      if (!r) throw err(404);
      if (o?.etag && o.etag !== r.etag) throw err(412);
      rows.set(k, { ...(mode === 'Replace' ? {} : r), ...e, etag: `e${++etag}` });
      return { etag: `e${etag}` };
    },
    async upsertEntity(e) { if (this.down) throw err(503); rows.set(`${e.partitionKey}|${e.rowKey}`, { ...e, etag: `e${++etag}` }); return { etag: `e${etag}` }; },
    async deleteEntity(pk, rk) { if (this.down) throw err(503); if (!rows.delete(`${pk}|${rk}`)) throw err(404); },
    // Only the partition of an OData filter is honored ("PartitionKey eq 'x'"); callers re-check the rest in code.
    async *listEntities(o) {
      if (this.down) throw err(503);
      const pk = /PartitionKey eq '([^']*)'/.exec(o?.queryOptions?.filter || '')?.[1];
      for (const r of [...rows.values()]) if (pk === undefined || r.partitionKey === pk) yield { ...r };
    },
  };
}

export const completion = (content, { usage = { prompt_tokens: 900, completion_tokens: 60 }, finish = 'stop', tool_calls } = {}) =>
  ({ choices: [{ index: 0, message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) }, finish_reason: tool_calls ? 'tool_calls' : finish }], usage });
export const toolCall = (name, args = {}) => completion(null, { tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
export const ask = (question, checklist_item, done = false) => completion(JSON.stringify({ question, checklist_item, done }));
export const verdict = ({ pass = true, rationale = 'All claims supported.' } = {}) => completion(JSON.stringify({
  unsupported_claims: [], groundedness: { score: pass ? 1 : 0, rationale }, relevance: { score: pass ? 1 : 0, rationale },
}));

const systemOf = body => String(body.messages?.[0]?.content ?? '');
export const isInterviewer = body => systemOf(body).startsWith('You are the interviewer');
export const isChecker = body => systemOf(body).startsWith('You check a recorded mock screen');

/**
 * A scripted Azure OpenAI client. `interviewer`, `checker`: arrays of replies (or functions) used in order; `drafts`:
 * the agent's draft per question (in order); `judge(body, turn)`: the verdict for that turn. Every call is recorded.
 */
export function scriptedModel({ interviewer = [], drafts = [], judge = () => verdict(), checker = [] }) {
  const s = { calls: [], i: 0, c: 0, turn: 0 };
  const next = (list, k) => { const r = list[Math.min(s[k]++, list.length - 1)]; return typeof r === 'function' ? r() : r; };
  s.chat = { completions: { create: async body => {
    s.calls.push(body);
    if (isInterviewer(body)) return next(interviewer, 'i');
    if (isChecker(body)) return next(checker, 'c');
    if (body.response_format?.type === 'json_object' && !body.tools) return judge(body, s.turn);
    // The agent: read the profile first, then draft from it.
    if (body.messages.at(-1)?.role === 'tool') { const d = drafts[s.turn++] ?? drafts.at(-1); return typeof d === 'function' ? d() : completion(d); }
    return toolCall('get_profile');
  } } };
  return s;
}

/** git as the recorder sees it: every file committed exactly as it is now. */
export const gitStub = (over = {}) => ({ show: (c, p) => readFileSync(join(ROOT, p), 'utf8'), head: () => 'f'.repeat(40), resolve: () => 'f'.repeat(40), dirty: () => [], ...over });
/** Guards that pass everything except text containing `blocked`. */
export const guardsStub = (blocked = null) => ({ missing: () => [], checked: [], async check(t) { this.checked.push(t); return !(blocked && t.includes(blocked)); } });

/** A scratch folder under tests/ (gitignored: tests/.tmp-*). */
export function scratch(name) {
  const dir = join(ROOT, 'tests', `.tmp-mock-${name}-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return { dir, dataDir: join(dir, 'data'), privateDir: join(dir, 'private'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export const HERO_QUESTIONS = [
  ['What system did Peter own end to end, and what was his role in it?', 'owned'],
  ['What is the scope of the agent runtime configuration control plane Peter built?', 'scope'],
  ['What is a trade-off Peter made when he built the agent runtime configuration control plane?', 'decision'],
  ["What is a lesson Peter learned, or what would he do differently?", 'lesson'],
];
export const DRAFTS = [
  'Peter is a senior software engineer [profile]. He builds agentic platforms and AI evaluation infrastructure [profile].',
  'Peter is a platform engineer [profile]. He builds the infrastructure that lets LLM agents be evaluated in production [profile].',
  'Peter has 5+ years at Microsoft [profile]. He works across agent evaluation and experimentation [profile].',
  "That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.",
];
/** A checker reply for the hero interview with the drafts above. */
export const heroChecker = (over = {}) => completion(JSON.stringify({ items: [
  { item: 'owned', status: 'answered', turn: 1, quote: 'Peter is a senior software engineer.' },
  { item: 'scope', status: 'answered', turn: 2, quote: 'He builds the infrastructure that lets LLM agents be evaluated in production.' },
  { item: 'decision', status: 'missed', turn: 3, quote: '' },
  { item: 'lesson', status: 'not_shown', turn: 4, quote: '' },
  ...(over.extra || []),
].map(x => ({ ...x, ...(over[x.item] || {}) })) }), { usage: { prompt_tokens: 2000, completion_tokens: 900 } });
