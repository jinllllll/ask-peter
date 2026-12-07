// The visitor cookie on the real /api/ask handler: issued on the streamed answer and on refusals when it's missing or
// forged, read back as the per-visitor key when it's valid, and never issued to the canary. The cookie's own rules and
// the limits keyed on it are unit-tested in tests/visitor_cookie.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MOCKS_AVAILABLE, ask, loadHandler, scenario, verdict, storage } from './harness.mjs';

const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
const handler = MOCKS_AVAILABLE ? await loadHandler() : null;
const reset = () => { storage.counted = []; storage.visitorIds = []; storage.visitorLimit = null; };
const setCookie = r => r.res.headers['Set-Cookie'];
const pair = r => setCookie(r).split(';')[0];

test('a cookie-less question streams back a visitor cookie, and the next question is counted under it', { skip }, async () => {
  reset();
  scenario({ judge: verdict() });
  const first = await ask(handler);
  assert.equal(first.res.status, 200);
  assert.ok(first.events.some(e => e.type === 'judge'), 'the answer streamed');
  assert.match(setCookie(first), /^__Secure-vid=[\w-]{22}\.[0-9a-z]+\.[\w-]{43}; Max-Age=86400; Path=\/api; HttpOnly; Secure; SameSite=Lax$/);
  scenario({ judge: verdict() });
  const second = await ask(handler, undefined, { headers: { cookie: pair(first) } });
  assert.equal(second.res.status, 200);
  assert.equal(setCookie(second), undefined, 'a valid cookie is not reissued');
  assert.equal(storage.visitorIds[0], null, 'the first question was counted by IP');
  assert.equal(storage.visitorIds[1], pair(first).split('=')[1].split('.')[0], 'the second by the cookie id');
  for (const l of [...first.logs, ...second.logs]) assert.ok(!l.includes(storage.visitorIds[1]), 'the id never reaches a log line');
});

test('a forged cookie counts as cookie-less and gets a fresh one', { skip }, async () => {
  reset();
  scenario({ judge: verdict() });
  const forged = `__Secure-vid=${'a'.repeat(22)}.${Math.floor(Date.now() / 1000).toString(36)}.${'b'.repeat(43)}`;
  const r = await ask(handler, undefined, { headers: { cookie: forged } });
  assert.equal(storage.visitorIds[0], null);
  assert.ok(setCookie(r) && pair(r) !== forged);
});

test('refusals carry the cookie; a cookie-less visitor refused on its address may retry once', { skip }, async () => {
  reset();
  storage.visitorLimit = { ok: false, limit: 'visitor', retryAfter: 600 };
  const r = await ask(handler);
  assert.equal(r.res.status, 429);
  assert.equal(r.res.jsonBody.retry_with_cookie, true);
  assert.equal(r.res.jsonBody.limits.ipPerHour, 20);
  assert.ok(setCookie(r));
  const again = await ask(handler, undefined, { headers: { cookie: pair(r) } });
  assert.equal(again.res.status, 429);
  assert.equal(again.res.jsonBody.retry_with_cookie, undefined, 'a visitor with a cookie has used its own allowance: no retry');
  assert.equal(setCookie(again), undefined);
  storage.visitorLimit = { ok: false, limit: 'network', retryAfter: 600 };
  const net = await ask(handler);
  assert.equal(net.res.jsonBody.limit, 'network');
  assert.equal(net.res.jsonBody.retry_with_cookie, undefined, 'the address backstop is full: a cookie would not help');
});

test('the canary gets no visitor cookie and is not counted as a visitor', { skip }, async () => {
  reset();
  const token = 'chaos-canary-token-visitor-cookie-0123456789abcdef';
  Object.assign(process.env, { CANARY_ENABLED: 'true', CANARY_TOKEN_SHA256: createHash('sha256').update(token).digest('hex') });
  try {
    scenario({ judge: verdict() });
    const r = await ask(handler, undefined, { headers: { 'x-canary-token': token } });
    assert.equal(r.res.headers['X-Canary'], 'ok');
    assert.equal(setCookie(r), undefined);
    assert.deepEqual(storage.visitorIds, []);
  } finally { delete process.env.CANARY_ENABLED; delete process.env.CANARY_TOKEN_SHA256; }
});
