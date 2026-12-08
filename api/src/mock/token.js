// The mock-turn token: what lets one /api/ask request run a live mock interview's question (api/src/mock/live.js).
// POST /api/mock/next signs it for one run, one turn and two minutes; /api/ask verifies it, takes the question from
// the server's own run state (never from the request) and marks the turn asked in the same ETag-checked write, so a
// token runs at most once. HMAC-SHA256 under a key derived from RATE_SALT (label "mock-turn-v1"); no visitor data.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { salt } from '../ratelimit.js';

export const TURN_TOKEN_TTL_S = 120;
const SKEW_S = 30;
export const RUN_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const TOKEN_RE = /^([1-9])\.([0-9a-z]{1,8})\.([A-Za-z0-9_-]{43})$/;

const tokenKey = () => createHmac('sha256', salt()).update('mock-turn-v1').digest();
const mac = (key, runId, turn, exp) => createHmac('sha256', key).update(`mock-turn-v1|${runId}|${turn}|${exp}`).digest('base64url');

/** A token for `turn` of run `runId`: `<turn>.<expiry, unix seconds base 36>.<signature>`. */
export function signTurnToken(runId, turn, now = Date.now(), key = tokenKey()) {
  if (!RUN_ID_RE.test(String(runId)) || !Number.isInteger(turn) || turn < 1 || turn > 9) throw new Error('bad mock turn');
  const exp = (Math.floor(now / 1000) + TURN_TOKEN_TTL_S).toString(36);
  return `${turn}.${exp}.${mac(key, runId, turn, exp)}`;
}

/**
 * The turn a token was signed for, when it's well formed, signed for this run, unexpired and not from the future;
 * otherwise null. Single use is the run state's job (api/src/mock/live.js claimTurn).
 */
export function verifyTurnToken(token, runId, now = Date.now(), key = tokenKey()) {
  if (!RUN_ID_RE.test(String(runId))) return null;
  const m = TOKEN_RE.exec(String(token ?? ''));
  if (!m) return null;
  const [, t, exp, sig] = m;
  const left = parseInt(exp, 36) - Math.floor(now / 1000);
  if (left < 0 || left > TURN_TOKEN_TTL_S + SKEW_S) return null;
  const want = Buffer.from(mac(key, runId, Number(t), exp)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? Number(t) : null;
}
