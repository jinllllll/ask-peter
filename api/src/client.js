import { isIP } from 'node:net';

// Per-visitor key. Proxies append to X-Forwarded-For, so anything a client sends is to the LEFT of what the
// trusted edge adds. Measured on the deployed SWA Free site: the edge appends the client IP and then its own
// address, so the client is TRUSTED_PROXY_HOPS (default 1) entries from the right. A forged header can't move it.
// The global count and daily spend caps bound cost regardless.
export function normalizeIp(v) {
  let s = String(v || '').trim();
  const bracketed = s.match(/^\[([^\]]+)\](?::\d+)?$/);           // [v6]:port
  if (bracketed) s = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.replace(/:\d+$/, '');  // v4:port
  return isIP(s) ? s : null;
}
const kindOf = v => (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|127\.)/.test(v) || /^(fc|fd|fe80|::1)/i.test(v) ? 'private' : 'public');
// CLIENT_IP_HEADER names the list header to read (default x-forwarded-for): on a standalone Function App, check with
// DEBUG_VISITOR_HEADERS which header carries the client and how many hops follow it (deploy/FALLBACK.md).
// x-azure-clientip is only trusted behind the Static Web Apps edge; with API_CROSS_ORIGIN=true (the API on its own
// host) nothing guarantees who set it, so it's ignored.
export function clientIp(req) {
  const header = (process.env.CLIENT_IP_HEADER || 'x-forwarded-for').toLowerCase();
  const xff = (req.headers.get(header) || '').split(',').map(normalizeIp).filter(Boolean);
  const az = process.env.API_CROSS_ORIGIN === 'true' ? null : normalizeIp(req.headers.get('x-azure-clientip'));
  const hops = Math.max(0, Number(process.env.TRUSTED_PROXY_HOPS ?? 1));
  // Measured in production: [forged..., client, edge]. The edge's own entry is a public address; if the entries
  // to the right of the client position aren't, the chain isn't the edge's and the rightmost entry is used instead.
  const edgeOk = xff.length > hops && xff.slice(xff.length - hops).every(v => kindOf(v) === 'public');
  const ip = (edgeOk ? xff[xff.length - 1 - hops] : xff[xff.length - 1]) || az || 'unknown';
  const kind = kindOf;
  return { ip, missing: ip === 'unknown', source: xff.length ? `xff[-${Math.min(hops, xff.length - 1) + 1}]` : az ? 'azure-clientip' : 'unknown', xffCount: xff.length,
    xffKinds: xff.map(kind).join(','), lastEqualsAzure: Boolean(az && xff.length && xff[xff.length - 1] === az), firstEqualsAzure: Boolean(az && xff[0] === az), hasAzure: Boolean(az) };
}

// CSRF guard for the JSON POST endpoints. Requiring application/json forces a CORS preflight for any
// cross-origin caller, which fails because the API sends no CORS headers; Sec-Fetch-Site rejects
// cross-site requests outright in browsers that send it. Same-origin page requests pass.
// An Origin header, when present, must be one of the site's own origins.
const ORIGINS = new Set((process.env.ALLOWED_ORIGINS || 'https://peterjin.dev,https://www.peterjin.dev,http://localhost:4280')
  .split(',').map(s => s.trim().toLowerCase().replace(/\/+$/, '')).filter(Boolean));
// With API_CROSS_ORIGIN=true (the API on its own host, deploy/FALLBACK.md) the site's calls are cross-site by design:
// then an Origin header is required and must be one of ALLOWED_ORIGINS; the platform's CORS allowlist matches it.
export const originAllowed = req => ORIGINS.has((req.headers.get('origin') || '').toLowerCase());
export function crossSiteBlocked(req) {
  const ct = (req.headers.get('content-type') || '').toLowerCase();
  if (!ct.startsWith('application/json')) return true;
  if (process.env.API_CROSS_ORIGIN === 'true') return !originAllowed(req);
  return foreignOrigin(req);
}
/** The cross-site half of crossSiteBlocked, for GET endpoints: no Origin (a monitor, curl) passes. */
export function foreignOrigin(req) {
  const site = req.headers.get('sec-fetch-site');
  if (site === 'cross-site' || site === 'same-site') return true;
  const origin = req.headers.get('origin');
  return Boolean(origin) && !ORIGINS.has(origin.toLowerCase());
}

/** With REQUIRE_CLIENT_IP=true a request without a readable client address is refused (fail closed) instead of
 * sharing one 'unknown' rate-limit bucket. Off by default: the SWA edge always sends it. */
export const noClientIp = c => c.missing && process.env.REQUIRE_CLIENT_IP === 'true';

// DEBUG_VISITOR_HEADERS is an expiry time (ISO 8601), not a switch: the X-Debug-* headers are on only until then,
// and a time more than 2 hours ahead is refused, so a forgotten setting can't leave them on.
export const DEBUG_MAX_MS = 2 * 3600 * 1000;
export function debugVisitorHeadersOn(now = Date.now()) {
  const until = Date.parse(process.env.DEBUG_VISITOR_HEADERS || '');
  return Number.isFinite(until) && now < until && until - now <= DEBUG_MAX_MS;
}

/** Reads at most `max` bytes of the request body; throws BodyTooLarge beyond that instead of buffering it. */
/** A typed question as the agent runs it: control characters become spaces, bidi controls (e.g. U+202E) are dropped so
 * text can't be shown reordered, and the ends are trimmed. */
export const cleanQuestion = q => String(q ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();

export class BodyTooLarge extends Error {}
export async function readBody(req, max) {
  if (Number(req.headers.get('content-length')) > max) throw new BodyTooLarge();
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); throw new BodyTooLarge(); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
