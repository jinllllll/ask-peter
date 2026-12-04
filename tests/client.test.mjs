import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIp, normalizeIp, noClientIp, crossSiteBlocked, debugVisitorHeadersOn } from '../api/src/client.js';

delete process.env.TRUSTED_PROXY_HOPS;   // production default: 1
const req = headers => ({ headers: new Headers(headers) });
const CLIENT = '198.51.100.23', EDGE = '203.0.113.9';

test('production chain [client, edge]: the client is one entry from the right', () => {
  assert.equal(clientIp(req({ 'x-forwarded-for': `${CLIENT}, ${EDGE}` })).ip, CLIENT);
});

test('forged entries land on the left and cannot change the key', () => {
  for (const forged of ['1.2.3.4', '1.2.3.4, 5.6.7.8', '10.0.0.1', '2001:db8::1, 9.9.9.9', 'garbage, ::1']) {
    assert.equal(clientIp(req({ 'x-forwarded-for': `${forged}, ${CLIENT}, ${EDGE}` })).ip, CLIENT, forged);
  }
  assert.equal(clientIp(req({ 'x-forwarded-for': `1.2.3.4, ${CLIENT}:5555, ${EDGE}` })).ip, CLIENT, 'port stripped');
});

test('falls back to the rightmost entry when the right-hand entries are not public', () => {
  assert.equal(clientIp(req({ 'x-forwarded-for': `${CLIENT}, 10.1.2.3` })).ip, '10.1.2.3');
  assert.equal(clientIp(req({ 'x-forwarded-for': `1.2.3.4, ${CLIENT}, 192.168.0.5` })).ip, '192.168.0.5');
  assert.equal(clientIp(req({ 'x-forwarded-for': CLIENT })).ip, CLIENT, 'a single entry is used as is');
});

test('no X-Forwarded-For: x-azure-clientip, then unknown', () => {
  assert.equal(clientIp(req({ 'x-azure-clientip': CLIENT })).ip, CLIENT);
  assert.equal(clientIp(req({})).ip, 'unknown');
  assert.equal(clientIp(req({ 'x-forwarded-for': 'not-an-ip' })).ip, 'unknown');
});

test('normalizeIp strips ports and rejects non-IPs', () => {
  assert.equal(normalizeIp('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(normalizeIp('198.51.100.23:8080'), '198.51.100.23');
  assert.equal(normalizeIp('example.com'), null);
});

// The fallback host (deploy/FALLBACK.md): the API on its own origin, called cross-site by the site.
test("cross-origin mode: only the site's own Origin passes, and an Origin is required", () => {
  const post = h => req({ 'content-type': 'application/json', ...h });
  process.env.API_CROSS_ORIGIN = 'true';
  try {
    assert.equal(crossSiteBlocked(post({ origin: 'https://peterjin.dev', 'sec-fetch-site': 'cross-site' })), false);
    assert.equal(crossSiteBlocked(post({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })), true);
    assert.equal(crossSiteBlocked(post({ 'sec-fetch-site': 'cross-site' })), true, 'no Origin');
    assert.equal(crossSiteBlocked(req({ 'content-type': 'text/plain', origin: 'https://peterjin.dev' })), true, 'not JSON');
  } finally { delete process.env.API_CROSS_ORIGIN; }
  assert.equal(crossSiteBlocked(post({ origin: 'https://peterjin.dev', 'sec-fetch-site': 'cross-site' })), true, 'same-origin mode still blocks cross-site');
});

test('CLIENT_IP_HEADER picks the header; REQUIRE_CLIENT_IP refuses a request without one', () => {
  process.env.CLIENT_IP_HEADER = 'x-client-ip';
  process.env.TRUSTED_PROXY_HOPS = '0';
  process.env.REQUIRE_CLIENT_IP = 'true';
  try {
    const c = clientIp(req({ 'x-client-ip': CLIENT, 'x-forwarded-for': '1.2.3.4' }));
    assert.equal(c.ip, CLIENT);
    assert.equal(noClientIp(c), false);
    assert.equal(noClientIp(clientIp(req({ 'x-forwarded-for': CLIENT }))), true, 'the configured header is missing: fail closed');
  } finally { delete process.env.CLIENT_IP_HEADER; delete process.env.TRUSTED_PROXY_HOPS; delete process.env.REQUIRE_CLIENT_IP; }
  assert.equal(noClientIp(clientIp(req({}))), false, 'off by default');
});

test('cross-origin mode ignores x-azure-clientip (nothing guarantees who set it) and forged entries still sit left', () => {
  Object.assign(process.env, { API_CROSS_ORIGIN: 'true', TRUSTED_PROXY_HOPS: '0', REQUIRE_CLIENT_IP: 'true' });
  try {
    const c = clientIp(req({ 'x-azure-clientip': CLIENT }));
    assert.equal(c.ip, 'unknown');
    assert.equal(noClientIp(c), true, 'only x-azure-clientip: fail closed');
    assert.equal(clientIp(req({ 'x-forwarded-for': `203.0.113.7, ${CLIENT}`, 'x-azure-clientip': '203.0.113.7' })).ip, CLIENT,
      'a forged X-Forwarded-For entry and a forged x-azure-clientip change nothing');
  } finally { for (const k of ['API_CROSS_ORIGIN', 'TRUSTED_PROXY_HOPS', 'REQUIRE_CLIENT_IP']) delete process.env[k]; }
});

test('DEBUG_VISITOR_HEADERS is an expiry of at most 2 hours, never a switch', () => {
  const now = Date.parse('2026-12-02T20:00:00Z');
  const on = v => { process.env.DEBUG_VISITOR_HEADERS = v; try { return debugVisitorHeadersOn(now); } finally { delete process.env.DEBUG_VISITOR_HEADERS; } };
  assert.equal(on('2026-12-02T21:00:00Z'), true);
  assert.equal(on('2026-12-02T19:59:59Z'), false, 'expired');
  assert.equal(on('2026-12-02T23:00:00Z'), false, 'more than 2 hours ahead is refused');
  assert.equal(on('true'), false, 'the old on switch no longer works');
  assert.equal(debugVisitorHeadersOn(now), false, 'off when unset');
});
