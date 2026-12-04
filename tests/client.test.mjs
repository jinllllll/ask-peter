import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIp, normalizeIp } from '../api/src/client.js';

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
