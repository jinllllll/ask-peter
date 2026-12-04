// The daily canary (.github/workflows/canary.yml, tools/canary.mjs, docs/canary.md): a scheduled job asks production
// a fixed set of questions with an X-Canary-Token header. Off unless CANARY_ENABLED=true.
//
// A request is a canary run only when the switch is on and the sha256 of its token matches CANARY_TOKEN_SHA256,
// compared in constant time. Anything else (no header, a wrong token, the switch off, the setting missing or
// malformed) is an ordinary visitor request: no error and no header that would tell a caller a token exists.
//
// A canary run (api/src/functions/ask.js) uses its own daily bucket and spend budget (api/src/ratelimit.js) instead
// of the per-visitor hourly limit, and records nothing outside its own response: no label reference (so no labels
// and no quarantine entries), no share offer, no attack tally and no live-calibration count. Its log line says
// "canary": true.
import { createHash, timingSafeEqual } from 'node:crypto';

export const canaryEnabled = () => process.env.CANARY_ENABLED === 'true';
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Whether `token` hashes to `wantHex`. Both sides are 32-byte digests whatever the token's length, so the comparison
 * (`equal`, crypto.timingSafeEqual) always runs over the same number of bytes.
 */
export function tokenMatches(token, wantHex, equal = timingSafeEqual) {
  const want = String(wantHex ?? '').trim().toLowerCase();
  if (typeof token !== 'string' || !token || !SHA256_HEX.test(want)) return false;
  return equal(createHash('sha256').update(token, 'utf8').digest(), Buffer.from(want, 'hex'));
}

/** True only for an authenticated canary request while the canary is switched on. */
export function isCanary(req) {
  if (!canaryEnabled()) return false;
  return tokenMatches(req.headers.get('x-canary-token'), process.env.CANARY_TOKEN_SHA256);
}

/** Sent only to an authenticated canary, so the job can check it's recognized before it asks anything. */
export const CANARY_HEADERS = Object.freeze({ 'X-Canary': 'ok' });
