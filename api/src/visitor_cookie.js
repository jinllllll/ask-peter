// The visitor cookie: a random id, HMAC-signed by the server, so visitors sharing one IP address (an office behind NAT)
// each get their own hourly allowance (api/src/ratelimit.js), and so a rating or a dispute (api/src/feedback.js) counts
// once per answer per visitor. It carries no personal data and is used for nothing else:
// not tracking, not analytics. HttpOnly, Secure, SameSite=Lax, Path=/api, 24 hours. The server also refuses a signed
// value older than that, so a copied cookie can't be replayed for longer than the browser keeps it.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { salt } from './ratelimit.js';

export const VISITOR_COOKIE = '__Secure-vid';
export const VISITOR_COOKIE_MAX_AGE = 86400;
const SKEW_S = 300;   // a clock a little ahead of the issuing instance's

// Its own key when VISITOR_COOKIE_KEY is set, so it can be rotated without touching RATE_SALT (rotating it only
// re-issues cookies); otherwise derived from RATE_SALT.
const cookieKey = () => createHmac('sha256', process.env.VISITOR_COOKIE_KEY || salt()).update('visitor-cookie-v1').digest();
const mac = (key, id, issued) => createHmac('sha256', key).update(`v1|${id}|${issued}`).digest('base64url');

/** A fresh signed value: `<id>.<issued, unix seconds base 36>.<signature>`. */
export function mintVisitor(now = Date.now(), key = cookieKey()) {
  const id = randomBytes(16).toString('base64url');
  const issued = Math.floor(now / 1000).toString(36);
  return { id, value: `${id}.${issued}.${mac(key, id, issued)}` };
}

/** The id from a signed value, or null when it's malformed, forged, expired or from the future. */
export function verifyVisitor(value, now = Date.now(), key = cookieKey()) {
  const m = /^([A-Za-z0-9_-]{22})\.([0-9a-z]{1,8})\.([A-Za-z0-9_-]{43})$/.exec(String(value ?? ''));
  if (!m) return null;
  const [, id, issued, sig] = m;
  const age = Math.floor(now / 1000) - parseInt(issued, 36);
  if (age > VISITOR_COOKIE_MAX_AGE || age < -SKEW_S) return null;
  const want = Buffer.from(mac(key, id, issued)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

/** The named cookie's value from a Cookie header (the first one, as browsers send the most specific path first). */
export function cookieValue(header, name = VISITOR_COOKIE) {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export const setCookieHeader = value => `${VISITOR_COOKIE}=${value}; Max-Age=${VISITOR_COOKIE_MAX_AGE}; Path=/api; HttpOnly; Secure; SameSite=Lax`;

/**
 * The request's visitor: `id` when it carries a valid cookie (and no `setCookie`), otherwise `id` null and a fresh
 * cookie to send back. A cookie-less or forged request is counted by IP alone, as before.
 */
export function visitorFromRequest(req, now = Date.now(), key = cookieKey()) {
  const id = verifyVisitor(cookieValue(req.headers.get('cookie')), now, key);
  if (id) return { id, setCookie: null };
  const minted = mintVisitor(now, key);
  // newId: the id the issued cookie will carry, so the request that mints it can be counted against it too
  // (api/src/ratelimit.js countVisitor); never sent back except inside the signed cookie.
  return { id: null, newId: minted.id, setCookie: setCookieHeader(minted.value) };
}

/**
 * A response's headers with the cookie kept only on a 2xx or a 429: a request the endpoint refuses as malformed,
 * cross-site, oversized or unavailable never mints one, so cookies can't be harvested for free.
 */
export function issueCookie(status, headers = {}) {
  if ((status >= 200 && status < 300) || status === 429 || !('Set-Cookie' in headers)) return headers;
  const { 'Set-Cookie': _, ...rest } = headers;
  return rest;
}

/** Response headers that issue the cookie when the request had none. */
export const cookieHeaders = visitor => (visitor?.setCookie ? { 'Set-Cookie': visitor.setCookie } : {});
