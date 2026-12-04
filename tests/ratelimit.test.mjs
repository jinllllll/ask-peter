import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RATE_SALT = 'test-salt-not-a-secret';
const { visitorKey, visitorHash } = await import('../api/src/ratelimit.js');

test('visitorKey: IPv4 as is, IPv6 on its /64', () => {
  assert.equal(visitorKey('203.0.113.7'), '203.0.113.7');
  assert.equal(visitorKey('2001:DB8:abcd:0012:1::5'), '2001:db8:abcd:12::/64');
  assert.equal(visitorKey('2001:db8:abcd:12:ffff:ffff:ffff:ffff'), '2001:db8:abcd:12::/64');
  assert.equal(visitorKey('2001:db8::1'), visitorKey('2001:0db8:0000:0000:9:9:9:9'));
  assert.notEqual(visitorKey('2001:db8:abcd:12::1'), visitorKey('2001:db8:abcd:13::1'));
  assert.equal(visitorKey('::ffff:198.51.100.1'), '::ffff:198.51.100.1', 'v4-mapped stays per address');
});

test('visitorHash: one pseudonym per /64 per day, rotating daily, never the raw IP', () => {
  const a = visitorHash('2001:db8:abcd:12::1', '20261201');
  assert.equal(a, visitorHash('2001:db8:abcd:12:aaaa::2', '20261201'), 'same /64, same day');
  assert.notEqual(a, visitorHash('2001:db8:abcd:12::1', '20261202'), 'rotates daily');
  assert.notEqual(a, visitorHash('2001:db8:abcd:13::1', '20261201'));
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(visitorHash('203.0.113.7', '20261201'), visitorHash('203.0.113.8', '20261201'));
  const salted = visitorHash('203.0.113.7', '20261201');
  process.env.RATE_SALT = 'another-salt';
  assert.notEqual(visitorHash('203.0.113.7', '20261201'), salted, 'depends on the salt');
  process.env.RATE_SALT = 'test-salt-not-a-secret';
});
