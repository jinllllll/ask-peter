// GET /api/health: what is deployed and whether its storage answers. No model call, no secrets, nothing about visitors.
//   { sha, judge_version, kb_hash, table_ok }   200 when table_ok, else 503 with the same body
// sha is the short git sha deploy/deploy-swa.ps1 writes into api/build.json for each upload (null when run locally).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { JUDGE_VERSION } from './judge.js';
import { tableReachable } from './ratelimit.js';
import { foreignOrigin } from './client.js';

const API_ROOT = new URL('../', import.meta.url);
const SHA = /^[0-9a-f]{7,40}$/;
export const HEALTH_TIMEOUT_MS = 3000;
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };

/** The deployed build's sha from api/build.json, or null. */
export function buildSha(root = API_ROOT) {
  try {
    const sha = JSON.parse(readFileSync(new URL('build.json', root), 'utf8')).sha;
    return SHA.test(sha) ? sha : null;
  } catch { return null; }
}

/** First 12 hex of sha256 over api/data/kb.json with LF line endings (so any checkout hashes the same). */
export function kbHash(root = API_ROOT) {
  try {
    return createHash('sha256').update(readFileSync(new URL('data/kb.json', root), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 12);
  } catch { return null; }
}

const fixed = new Map();
const once = (k, f) => (fixed.has(k) ? fixed.get(k) : fixed.set(k, f()).get(k));

/** The health body. `ping` checks Table Storage; it's bounded by a timeout and can't throw out of here. */
export async function healthBody({ ping = () => tableReachable(HEALTH_TIMEOUT_MS - 500), root = API_ROOT, timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  let timer;
  const late = new Promise(r => { timer = setTimeout(() => r(false), timeoutMs); });
  let tableOk = false;
  try { tableOk = (await Promise.race([Promise.resolve().then(ping), late])) === true; } catch { tableOk = false; } finally { clearTimeout(timer); }
  const key = root.href;
  return { sha: once(`sha|${key}`, () => buildSha(root)), judge_version: JUDGE_VERSION, kb_hash: once(`kb|${key}`, () => kbHash(root)), table_ok: tableOk };
}

/** The HTTP handler: anonymous GET, no Origin needed; a browser on another site is refused like the POST endpoints. */
export const healthHandler = (opts = {}) => async req => {
  if (foreignOrigin(req)) return { status: 403, jsonBody: { error: 'forbidden' }, headers: HEADERS };
  const body = await healthBody(opts);
  return { status: body.table_ok ? 200 : 503, jsonBody: body, headers: HEADERS };
};
