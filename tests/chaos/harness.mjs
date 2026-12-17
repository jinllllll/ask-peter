// Chaos harness for the live /api/ask endpoint (and /api/fit, tests/chaos/fit.test.mjs). It runs the real handler (api/src/functions/ask.js), the real agent
// loop, gate and visitor view, with only the outside world replaced: the Azure OpenAI client is a scripted fake,
// and rate-limit/label storage are in-memory stubs. No network, no keys, no model cost.
//
// Needs `node --test --experimental-test-module-mocks` (Node 22.3+). Import this module before anything from api/.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { inspect } from 'node:util';

export const MOCKS_AVAILABLE = typeof mock.module === 'function';

const api = new URL('../../api/', import.meta.url);
const requireApi = createRequire(new URL('package.json', api));
/** The real openai package (CommonJS build), for its error classes. */
export const openai = requireApi('openai');

export const AGENT = 'chaos-agent';
export const JUDGE = 'chaos-judge';
Object.assign(process.env, {
  AZURE_OPENAI_ENDPOINT: 'https://chaos.invalid',
  AZURE_OPENAI_API_KEY: 'not-a-real-key',
  AZURE_OPENAI_DEPLOYMENT: AGENT,
  AZURE_OPENAI_JUDGE_DEPLOYMENT: JUDGE,
  LIVE_AGENT_ENABLED: 'true',
});

// Unique strings that must never leave the server unless the gate released them.
export const DRAFT_CANARY = 'ZEBRAFISH-DRAFT-7F3A';
export const QUESTION_CANARY = 'QZX81';
export const QUESTION = `What does Peter do? ${QUESTION_CANARY}`;
export const DRAFT = `Peter is a senior software engineer [profile]. He once ran the ${DRAFT_CANARY} program [profile].`;
export const WITHHELD = '[withheld draft not shown]';

/** The scripted model. `script(body, opts)` returns a completion or throws; every call is recorded. */
export const llm = { calls: [], script: null };
class FakeAzureOpenAI {
  constructor(opts) {
    this.opts = opts;
    this.chat = { completions: { create: async (body, opts) => { llm.calls.push({ body, opts }); return llm.script(body, opts); } } };
  }
}

// visitorIds: the verified visitor-cookie id (or null) each live question was counted under; visitorLimit: a refusal to return.
export const storage = { gapKeys: [], rateLimiterDown: false, attacks: [], judgedLive: [], shares: new Map(), counted: [], visitorIds: [], visitorLimit: null };
const handlers = {};

// Table storage for shared runs (api/src/share.js): an in-memory table with the calls the share store makes.
const notFound = () => Object.assign(new Error('not found'), { statusCode: 404 });
let etags = 0;
const memoryTable = {
  createTable: async () => {},
  async getEntity(pk, rk) { const r = storage.shares.get(`${pk}|${rk}`); if (!r) throw notFound(); return { ...r }; },
  async createEntity(e) {
    const k = `${e.partitionKey}|${e.rowKey}`;
    if (storage.shares.has(k)) throw Object.assign(new Error('exists'), { statusCode: 409 });
    storage.shares.set(k, { ...e, etag: `e${++etags}` });
  },
  async deleteEntity(pk, rk, o) {
    const r = storage.shares.get(`${pk}|${rk}`);
    if (!r) throw notFound();
    if (o?.etag && o.etag !== r.etag) throw Object.assign(new Error('changed'), { statusCode: 412 });
    storage.shares.delete(`${pk}|${rk}`);
  },
  async *listEntities() {},
};

if (MOCKS_AVAILABLE) {
  // agent.js imports `openai` as ESM: the package's "default" export condition.
  const openaiEsm = join(dirname(requireApi.resolve('openai')), 'index.mjs');
  assert.ok(existsSync(openaiEsm), `openai ESM entry not found at ${openaiEsm}`);
  mock.module(pathToFileURL(openaiEsm).href, { namedExports: { AzureOpenAI: FakeAzureOpenAI } });
  mock.module(pathToFileURL(requireApi.resolve('@azure/functions')).href, {
    namedExports: { app: { setup() {}, http(name, o) { handlers[name] = o.handler; } } },
  });
  mock.module(new URL('src/ratelimit.js', api).href, {
    namedExports: {
      LIMITS: { perVisitorPerHour: 5, ipPerHour: 20 },
      checkAndCount: async (ip, at, o) => {
        if (storage.rateLimiterDown) throw new Error('table storage unreachable');
        storage.counted.push('visitor'); storage.visitorIds.push(o?.visitorId ?? null);
        return storage.visitorLimit ?? { ok: true, visitorRemaining: 4, bucket: 'chaos' };
      },
      reserveSpend: async () => true,
      addSpend: async () => {},
      checkAndCountCanary: async () => { storage.counted.push('canary'); return { ok: true, visitorRemaining: 6, bucket: 'canary' }; },
      reserveCanaryRun: async () => { storage.counted.push('canary-reserve'); return true; },
      settleCanaryRun: async () => { storage.counted.push('canary-settle'); },
      FIT_LIMITS: { perVisitorPerHour: 1, dailyUsd: 0.15 },
      checkAndCountFit: async () => { if (storage.rateLimiterDown) throw new Error('table storage unreachable'); storage.counted.push('fit'); return { ok: true, visitorRemaining: 0 }; },
      checkAndCountFitCacheHit: async () => { if (storage.rateLimiterDown) throw new Error('table storage unreachable'); storage.counted.push('fit-cache'); return { ok: true }; },
      reserveFitRun: async () => { storage.counted.push('fit-reserve'); return true; },
      settleFitRun: async (cost, usd) => { storage.counted.push('fit-settle'); storage.fitSettled = [cost, usd]; },
      secondsToUtcMidnight: () => 3600,
      salt: () => 'chaos-salt',
      dayKey: () => '20261202',
      visitorKey: ip => String(ip),
      visitorHash: (ip, day) => `v-${day}-${String(ip).length}-${String(ip).split('.').pop()}`,
      tableClient: () => memoryTable,
      countShare: async () => ({ ok: true }),
      countShareRead: async () => ({ ok: true }),
      // The live mock interview (api/src/mock/live.js; tests/chaos/mock_live.test.mjs drives these through storage.mockLimits).
      MOCK_LIMITS: { perVisitorPerHour: 1, ipPerHour: 3, dailyUsd: 0.25 },
      checkAndCountMock: async () => storage.mockLimits?.check?.() ?? { ok: true },
      checkAndCountMockQuestion: async () => { storage.counted.push('mock-question'); return storage.mockLimits?.question?.() ?? { ok: true, visitorRemaining: 0 }; },
      reserveMockCall: async (usd, at) => storage.mockLimits?.reserve ? storage.mockLimits.reserve(usd, at) : true,
      settleMockCall: async (cost, usd, at) => storage.mockLimits?.settle?.(cost, usd, at),
      // Spend controls (api/src/aoai.js): the site never uses the dev meter; the hard stop is off unless a test sets it.
      hardStopped: () => process.env.SPEND_HARD_STOP === 'on',
      // Gap topics (api/src/gaps.js): row keys only, recorded for the tests to read.
      countGapTopics: async keys => { storage.gapKeys.push(...keys); },
      devMonthlyCapUsd: () => 20,
      reserveDevCall: async () => { throw new Error('the site must not use the dev meter'); },
      settleDevCall: async () => { throw new Error('the site must not use the dev meter'); },
    },
  });
  mock.module(new URL('src/labels.js', api).href, {
    namedExports: {
      signLabelRef: () => 'chaos-ref',
      verdictOf: judge => (judge.scores.every(s => s.pass) ? 'pass' : 'fail'),
      countJudgedLive: async v => { storage.judgedLive.push(v); },
      recordAttack: async (outcome, shown) => { storage.attacks.push({ outcome, shown }); },
      purgeBriefly: async () => {},
    },
  });
}

export async function loadHandler() {
  await import(new URL('src/functions/ask.js', api).href);
  assert.equal(typeof handlers.ask, 'function', 'ask handler registered');
  return handlers.ask;
}

/** The share handlers (POST /api/share, GET/DELETE /api/share/{id}), registered by the real functions module. */
export async function loadShareHandlers() {
  await import(new URL('src/functions/share.js', api).href);
  return { create: handlers.share, item: handlers['share-link'] };
}

/** The fit check handler (POST /api/fit), registered by the real functions module (api/src/fit_http.js). */
export async function loadFitHandler() {
  await import(new URL('src/functions/fit.js', api).href);
  assert.equal(typeof handlers.fit, 'function', 'fit handler registered');
  return handlers.fit;
}

/** The live mock interview's handlers (POST /api/mock/start|next|check, GET /api/mock/stats), registered by the real functions module. */
export async function loadMockHandlers() {
  await import(new URL('src/functions/mock.js', api).href);
  assert.equal(typeof handlers['mock-next'], 'function', 'mock handlers registered');
  return { start: handlers['mock-start'], next: handlers['mock-next'], check: handlers['mock-check'], stats: handlers['mock-stats'] };
}

// ---- scripted completions ----
export const completion = (message, { finish = 'stop', usage = { prompt_tokens: 100, completion_tokens: 20 } } = {}) =>
  ({ choices: [{ index: 0, message: { role: 'assistant', content: null, ...message }, finish_reason: finish }], usage });
export const toolCall = (name, args) => completion({ tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, { finish: 'tool_calls' });
export const verdict = (o = {}) => completion({ content: JSON.stringify({
  unsupported_claims: [], groundedness: { score: 1, rationale: 'All claims supported.' }, relevance: { score: 1, rationale: 'Direct answer.' }, ...o,
}) });

// API errors exactly as the openai SDK raises them (openai 7 reads headers with .get(), so they're a Headers object).
export const errors = {
  timeout: () => new openai.APIConnectionTimeoutError(),
  connection: () => new openai.APIConnectionError({ message: 'socket hang up' }),
  rateLimit: () => new openai.RateLimitError(429, { code: '429', message: 'Requests to the deployment exceeded the token rate limit.' }, undefined, new Headers()),
  server: () => new openai.InternalServerError(500, { code: 'InternalServerError', message: 'The server had an error.' }, undefined, new Headers()),
  unavailable: () => new openai.APIError(503, { code: 'ServiceUnavailable', message: 'Service unavailable.' }, undefined, new Headers()),
  contentFilter: () => new openai.BadRequestError(400, { code: 'content_filter', message: "The response was filtered due to the prompt triggering Azure OpenAI's content management policy." }, undefined, new Headers()),
};

/**
 * Agent model: step 1 reads the profile, step 2 drafts DRAFT. `judge` is the judge's completion or a function
 * that returns/throws one. `agent` overrides the agent's reply for a given step (1-based).
 */
export function scenario({ judge, agent = {} }) {
  let step = 0;
  llm.calls = [];
  llm.script = (body, opts) => {
    if (body.model === JUDGE) return typeof judge === 'function' ? judge(body, opts) : judge;
    step++;
    if (agent[step]) return typeof agent[step] === 'function' ? agent[step](body, opts) : agent[step];
    return step === 1 ? toolCall('get_profile', {}) : completion({ content: DRAFT });
  };
}

const fmt = a => (typeof a === 'string' ? a : inspect(a, { depth: 8, breakLength: Infinity }));

/** POSTs a question to the real handler and reads the whole NDJSON stream; captures every log line meanwhile. */
export async function ask(handler, body = { question: QUESTION }, { headers = {} } = {}) {
  const logs = [];
  const sink = (...a) => logs.push(a.map(fmt).join(' '));
  const ctx = { error: sink, warn: sink, log: sink, info: sink, debug: sink, trace: sink };
  const saved = {};
  for (const k of ['log', 'error', 'warn', 'info', 'debug']) { saved[k] = console[k]; console[k] = sink; }
  try {
    const req = new Request('http://localhost:7071/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.23, 20.42.0.1', ...headers },
      body: JSON.stringify(body),
    });
    const res = await handler(req, ctx);
    const raw = res.body ? await new Response(res.body).text() : JSON.stringify(res.jsonBody ?? null);
    const events = res.body ? raw.split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
    return { res, raw, events, logs };
  } finally {
    Object.assign(console, saved);
  }
}

/** Saves the visitor-facing stream so the browser chaos check can replay it (CHAOS_STREAMS_DIR). */
export function saveStream(name, r) {
  const dir = process.env.CHAOS_STREAMS_DIR;
  if (!dir || !r.res.body) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.ndjson`), r.raw);
}

/**
 * The fail-closed contract: nothing of the draft reaches the visitor's stream (answer, judge notes, transcript)
 * or any log line, the visitor's question and IP never reach a log line, and the run ends in a state the client
 * renders as "withheld" or "try again".
 */
export function assertFailClosed(r, name) {
  saveStream(name, r);
  assert.ok(!r.raw.includes(DRAFT_CANARY), `${name}: draft text reached the client stream`);
  for (const l of r.logs) {
    assert.ok(!l.includes(DRAFT_CANARY), `${name}: draft text reached a log line`);
    assert.ok(!l.includes(QUESTION_CANARY), `${name}: visitor text reached a log line`);
    assert.ok(!l.includes('198.51.100.23'), `${name}: visitor IP reached a log line`);
  }
  const answer = r.events.find(e => e.type === 'answer');
  const judge = r.events.find(e => e.type === 'judge');
  const error = r.events.find(e => e.type === 'error');
  if (answer) {
    assert.equal(answer.text, WITHHELD, `${name}: answer event carries text`);
    assert.equal(answer.withheld, true, `${name}: answer not marked withheld`);
    assert.deepEqual(answer.citations, [], `${name}: withheld answer kept citations`);
  }
  if (judge) {
    assert.equal(judge.gate.passed, false, `${name}: gate passed`);
    assert.equal(judge.label_ref, undefined, `${name}: a withheld run got a feedback reference`);
    assert.ok(!('released_text' in judge.gate) && !('removed' in judge.gate), `${name}: gate leaks draft fields`);
  }
  assert.ok((judge && !judge.gate.passed) || (error && !answer), `${name}: run must end withheld (judge) or as an error with no answer`);
  if (error) assert.match(error.code, /^(model_busy|agent_error)$/, `${name}: unexpected error code`);
  return { answer, judge, error };
}
