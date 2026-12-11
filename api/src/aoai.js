// The one place an Azure OpenAI client is made: tests/spend_guard.test.mjs fails if any other file imports the SDK,
// constructs a client or calls the endpoint itself. There are two kinds of caller.
//
// - The site. The Functions host loads api/src/functions/*.js, and the ones that reach a model call declareSiteHost().
//   They get the plain client: every site path already reserves and settles each run against the site's daily meter
//   (ratelimit.js), and the monthly hard stop (SPEND_HARD_STOP=on, set by .github/workflows/spend-guard.yml) refuses
//   every call.
// - Everything else: eval, build and dev tools, local scripts, anything that imports api/src without the Functions host.
//   It gets the metered client: before each model call it reserves the call's worst case on this month's dev spend row
//   (ratelimit.js reserveDevCall, capped by DEV_MONTHLY_USD_CAP) and settles to the measured cost after. No reservation
//   (the cap would be passed, or the meter can't be reached) means no call. It only reaches the eval deployments
//   (production deployment names are mapped to them), so the site's capacity is never shared with a tool.
import { AzureOpenAI } from 'openai';
import { getBearerTokenProvider } from '@azure/identity';
import { credential } from './credential.js';
import { PRICES } from './prices.js';
import { reserveDevCall, settleDevCall, devMonthlyCapUsd, hardStopped } from './ratelimit.js';

export { hardStopped };

let siteHost = false;
/** Called only by api/src/functions/*.js (the Functions host's entry points): this process is the site. */
export function declareSiteHost() { siteHost = true; }

export class SpendError extends Error {
  constructor(code, message, cause) { super(message, cause ? { cause } : undefined); this.name = 'SpendError'; this.code = code; }
}

const clients = new Map();
let tokenProvider;
function raw({ timeout, maxRetries }) {
  const key = `${timeout}|${maxRetries}`;
  if (clients.has(key)) return clients.get(key);
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  if (!endpoint) throw new Error('AZURE_OPENAI_ENDPOINT is not set');
  const opts = { endpoint, apiVersion: process.env.AZURE_OPENAI_API_VERSION || '2025-04-01-preview', timeout, maxRetries };
  if (process.env.AZURE_OPENAI_API_KEY) opts.apiKey = process.env.AZURE_OPENAI_API_KEY;
  // Keyless: Entra ID (Azure CLI locally, managed identity where available).
  else opts.azureADTokenProvider = (tokenProvider ??= getBearerTokenProvider(credential(), 'https://cognitiveservices.azure.com/.default'));
  const c = new AzureOpenAI(opts);
  clients.set(key, c);
  return c;
}

/**
 * The model client. On the site: the plain client (refusing every call while the hard stop is on). Anywhere else: the
 * dev-metered client on the eval deployments. `timeout` and `maxRetries` are the SDK's (the metered client retries
 * itself, so each attempt is reserved).
 */
export function getClient({ timeout = 20000, maxRetries = 1 } = {}) {
  if (siteHost) return siteClient(raw({ timeout, maxRetries }));
  return meteredClient(raw({ timeout, maxRetries: 0 }), devMeter(), { retries: maxRetries });
}

const surface = create => Object.freeze({
  chat: Object.freeze({ completions: Object.freeze({ create: create('chat') }) }),
  embeddings: Object.freeze({ create: create('embeddings') }),
});
// Looked up at call time, so a client without one of the two (a test fake) still works for the other.
const callOf = (inner, kind) => (body, opts) => (kind === 'embeddings' ? inner.embeddings.create(body, opts) : inner.chat.completions.create(body, opts));

function siteClient(inner) {
  return surface(kind => {
    const call = callOf(inner, kind);
    return (req, opts) => {
      if (hardStopped()) return Promise.reject(new SpendError('hard_stop', 'live AI is switched off (SPEND_HARD_STOP)'));
      return call(req, opts);
    };
  });
}

/** Acquires (or reuses) the Entra token, when keyless, so a run's latencies measure the model, not auth. */
export async function warmUp() { if (tokenProvider) await tokenProvider(); }

/* ---------------- the dev meter ---------------- */

// Tools only reach these deployments; the production names map to their eval twins (same models, own small capacity).
export const DEV_DEPLOYMENTS = {
  'gpt-4.1-mini': 'gpt-41-mini-eval', 'gpt-41-mini-eval': 'gpt-41-mini-eval',
  'gpt-5-mini': 'gpt-5-mini-eval', 'gpt-5-mini-eval': 'gpt-5-mini-eval',
  'text-embedding-3-small': 'text-embedding-3-small',
};
const MODEL_OF = { 'gpt-41-mini-eval': 'gpt-4.1-mini', 'gpt-5-mini-eval': 'gpt-5-mini', 'text-embedding-3-small': 'text-embedding-3-small' };
// A chat call that sets no output cap gets this one, so its reservation is a real bound.
export const DEFAULT_OUTPUT_CAP = 16384;
const CHARS_PER_TOKEN = 3;   // conservative: English text runs about 4 characters a token

export function devDeployment(name) {
  const d = Object.hasOwn(DEV_DEPLOYMENTS, String(name)) ? DEV_DEPLOYMENTS[name] : null;
  if (!d) throw new SpendError('deployment', `dev tools can't call deployment "${name}": only ${Object.keys(DEV_DEPLOYMENTS).join(', ')}`);
  return d;
}

/** The worst case of one call (USD): its input at about 3 characters a token plus its full output cap, `n` times. */
export function reserveUsd(kind, body) {
  const p = PRICES[MODEL_OF[body.model]];
  const chars = JSON.stringify(kind === 'embeddings' ? body.input ?? '' : [body.messages ?? [], body.tools ?? []]).length;
  const inTok = Math.ceil(chars / CHARS_PER_TOKEN) + 64;
  if (kind === 'embeddings') return (inTok * p.in) / 1e6;
  const outTok = (body.max_completion_tokens ?? body.max_tokens) * (body.n || 1);
  return (inTok * p.in + outTok * p.out) / 1e6;
}

/** The measured cost of a call from its usage (USD), or null when it reported none. */
export function usageCost(kind, deployment, usage) {
  const p = PRICES[MODEL_OF[deployment]];
  if (!usage || !Number.isFinite(usage.prompt_tokens)) return null;
  if (kind === 'embeddings') return (usage.prompt_tokens * p.in) / 1e6;
  const cached = Math.min(usage.prompt_tokens_details?.cached_tokens || 0, usage.prompt_tokens);
  return ((usage.prompt_tokens - cached) * p.in + cached * (p.cached ?? p.in) + (usage.completion_tokens || 0) * p.out) / 1e6;
}

// A request Azure refused (4xx) is never billed; anything else that failed (5xx, timeout, dropped connection) might be.
const refused = e => Number.isInteger(e?.status) && e.status >= 400 && e.status < 500;
const retryAfterMs = e => {
  const h = Number(e?.headers?.get?.('retry-after') ?? e?.headers?.['retry-after']);
  return Number.isFinite(h) && h > 0 ? Math.min(h, 30) * 1000 : null;
};

/** The dev spend row in Table Storage: this month's reserve/settle (ratelimit.js). */
export function devMeter({ table, now = () => new Date() } = {}) {
  const o = table ? { table } : {};
  return {
    cap: () => devMonthlyCapUsd(),
    async reserve(usd) { const at = now(); return (await reserveDevCall(usd, at, o)) ? { at } : null; },
    settle: (r, cost, usd) => settleDevCall(cost, usd, r.at, o),
  };
}

/**
 * Wraps a client so that every call reserves on `meter` first and settles after: a refused or unreachable
 * reservation means no call (fail closed). A call that fails without a 4xx stays charged at its reservation; a 4xx is
 * released. Retries (a 429 up to 4 times, other transient failures up to `retries`) each reserve again. Only
 * chat.completions.create and embeddings.create exist on the result, and streaming is refused (it can't be settled).
 */
export function meteredClient(inner, meter, { retries = 1, sleep = ms => new Promise(r => setTimeout(r, ms)), warn = m => console.warn(m) } = {}) {
  return surface(kind => {
    const call = callOf(inner, kind);
    return async (req = {}, opts) => {
      if (req.stream) throw new SpendError('stream', 'a streamed call can\'t be metered: dev tools must not stream');
      const body = { ...req, model: devDeployment(req.model) };
      if (kind === 'chat' && body.max_completion_tokens == null && body.max_tokens == null) body.max_completion_tokens = DEFAULT_OUTPUT_CAP;
      const usd = reserveUsd(kind, body);
      for (let attempt = 0, throttled = 0; ; attempt++) {
        let r;
        try { r = await meter.reserve(usd); } catch (e) { throw new SpendError('meter_unreachable', `the dev spend meter couldn't reserve (${e?.message || 'unreachable'}), so no model call was made`, e); }
        if (!r) {
          let cap = '';
          try { cap = ` ($${meter.cap()})`; } catch { /* the cap is invalid: still refused */ }
          throw new SpendError('dev_cap', `this month's dev spend cap${cap} would be passed, so no model call was made (DEV_MONTHLY_USD_CAP)`);
        }
        let res, err, cost = usd;
        try {
          res = await call(body, opts);
          cost = usageCost(kind, body.model, res?.usage) ?? usd;
        } catch (e) { err = e; if (refused(e)) cost = 0; }
        try { await meter.settle(r, cost, usd); } catch { warn(`dev spend meter: a settle failed; the call stays charged at $${usd.toFixed(6)}`); }
        if (!err) return res;
        if (opts?.signal?.aborted) throw err;
        if (err.status === 429 && throttled < 4) { throttled++; attempt--; await sleep(retryAfterMs(err) ?? 2000 * throttled); continue; }
        if (attempt < retries && (err.status == null || err.status >= 500)) { await sleep(retryAfterMs(err) ?? 1000 * (attempt + 1)); continue; }
        throw err;
      }
    };
  });
}
