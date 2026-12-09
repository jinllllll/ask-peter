// The visitor cookie (api/src/visitor_cookie.js) and the per-visitor hourly limits keyed on it (api/src/ratelimit.js
// checkAndCount, checkAndCountFit), on an in-memory table. The handler-level checks (Set-Cookie on the streamed answer,
// never for the canary) are in tests/chaos/stream.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const { checkAndCount, checkAndCountFit, LIMITS, FIT_LIMITS, dayKey } = await import('../api/src/ratelimit.js');
const { mintVisitor, verifyVisitor, visitorFromRequest, cookieValue, setCookieHeader, VISITOR_COOKIE } = await import('../api/src/visitor_cookie.js');

function memoryTable() {
  const rows = new Map();
  let etag = 0;
  const err = code => Object.assign(new Error(String(code)), { statusCode: code });
  return {
    rows,
    async getEntity(pk, rk) { const r = rows.get(`${pk}|${rk}`); if (!r) throw err(404); return { ...r }; },
    async createEntity(e) { const k = `${e.partitionKey}|${e.rowKey}`; if (rows.has(k)) throw err(409); rows.set(k, { ...e, etag: `e${++etag}` }); },
    async updateEntity(e, mode, o) {
      const k = `${e.partitionKey}|${e.rowKey}`, r = rows.get(k);
      if (!r) throw err(404);
      if (o?.etag && o.etag !== r.etag) throw err(412);
      rows.set(k, { ...r, ...e, etag: `e${++etag}` });
    },
  };
}
const AT = new Date('2026-12-04T10:23:00Z');
const NAT = '203.0.113.7';
const req = cookie => new Request('http://localhost/api/ask', { method: 'POST', headers: cookie ? { cookie } : {} });
const ask = (t, visitorId, ip = NAT) => checkAndCount(ip, AT, { table: t, visitorId });

test('limits: 5 an hour per visitor, 20 per IP address, unchanged daily caps', () => {
  assert.equal(LIMITS.perVisitorPerHour, 5);
  assert.equal(LIMITS.ipPerHour, 20, 'RATE_IP_PER_HOUR defaults to 20');
  assert.equal(FIT_LIMITS.ipPerHour, 4, 'FIT_IP_PER_HOUR defaults to 4');
});

test('two visitor cookies behind one IP address each get 5 an hour', async () => {
  const t = memoryTable();
  const a = mintVisitor(AT.getTime()).id, b = mintVisitor(AT.getTime()).id;
  for (let i = 1; i <= 5; i++) assert.equal((await ask(t, a)).ok, true, `a: question ${i}`);
  assert.deepEqual([(await ask(t, a)).ok, (await ask(t, a)).limit], [false, 'visitor'], 'a: the 6th is refused');
  for (let i = 1; i <= 5; i++) assert.equal((await ask(t, b)).ok, true, `b: question ${i}, behind the same address`);
  assert.equal((await ask(t, b)).limit, 'visitor');
  assert.equal((await ask(t, null)).ok, true, 'the address itself, cookie-less, still has its own 5');
  assert.ok(![...t.rows.keys()].some(k => k.includes(a) || k.includes(b) || k.includes(NAT)), 'no raw id or IP stored');
});

test('cookie-less requests keep the old per-IP limit of 5', async () => {
  const t = memoryTable();
  for (let i = 1; i <= 5; i++) assert.deepEqual(await ask(t, null).then(r => [r.ok, r.visitorRemaining]), [true, 5 - i]);
  const r = await ask(t, null);
  assert.equal(r.limit, 'visitor');
  assert.equal(r.retryAfter, 37 * 60, 'until the top of the hour');
  assert.equal((await ask(t, null, '203.0.113.8')).ok, true, 'another address is another visitor');
});

test('the per-IP backstop caps one address at 20 an hour, however many cookies it shows', async () => {
  const t = memoryTable();
  const ids = Array.from({ length: 5 }, () => mintVisitor(AT.getTime()).id);
  let ok = 0;
  for (const id of ids) for (let i = 0; i < 5; i++) if ((await ask(t, id)).ok) ok++;
  assert.equal(ok, 20);
  const r = await ask(t, mintVisitor(AT.getTime()).id);
  assert.deepEqual([r.ok, r.limit], [false, 'network']);
  assert.equal((await ask(t, null)).limit, 'network', 'cookie-less requests count against the backstop too');
  assert.equal((await ask(t, ids[0], '198.51.100.1')).limit, 'visitor', "a cookie's 5 follow it to another address");
  assert.equal((await ask(t, mintVisitor(AT.getTime()).id, '198.51.100.1')).ok, true, 'another address has its own backstop');
});

test('a refused visitor never uses up the shared backstop', async () => {
  const t = memoryTable();
  const a = mintVisitor(AT.getTime()).id;
  for (let i = 0; i < 30; i++) await ask(t, a);
  const backstop = [...t.rows.entries()].find(([k]) => k.includes('|ip-'))[1];
  assert.equal(backstop.count, 5);
});

test('the site-wide daily count and spend cap still hold with a cookie', async () => {
  const t = memoryTable();
  await t.createEntity({ partitionKey: `g-${dayKey(AT)}`, rowKey: 'all', count: LIMITS.globalPerDay });
  assert.equal((await ask(t, mintVisitor(AT.getTime()).id)).limit, 'global');
  const s = memoryTable();
  await s.createEntity({ partitionKey: `g-${dayKey(AT)}`, rowKey: 'spend', microusd: Math.round(LIMITS.dailyUsd * 1e6) });
  assert.equal((await ask(s, mintVisitor(AT.getTime()).id)).limit, 'budget');
  assert.equal(s.rows.size, 1, 'nothing counted once the budget is gone');
});

test('fit check: 1 an hour per cookie, 1 per cookie-less address, 4 per address in all', async () => {
  const t = memoryTable();
  const fit = id => checkAndCountFit(NAT, AT, { table: t, visitorId: id });
  assert.equal((await fit(null)).ok, true);
  assert.equal((await fit(null)).limit, 'visitor');
  const ids = Array.from({ length: 4 }, () => mintVisitor(AT.getTime()).id);
  const got = [];
  for (const id of ids) got.push((await fit(id)).ok);
  assert.deepEqual(got, [true, true, true, false], 'the 5th check from the address');
  assert.equal((await fit(ids[3])).limit, 'network', 'refused by the backstop without using its own check');
  assert.equal((await fit(ids[0])).limit, 'network');
  assert.equal((await checkAndCountFit('198.51.100.1', AT, { table: t, visitorId: ids[0] })).limit, 'visitor', 'its own check is used');
  assert.equal((await checkAndCountFit('198.51.100.1', AT, { table: t, visitorId: ids[3] })).ok, true, 'its own check is still there');
});

test('visitor cookie: signed random id, verified in constant shape, 24 hours', () => {
  const now = AT.getTime();
  const { id, value } = mintVisitor(now);
  assert.match(id, /^[A-Za-z0-9_-]{22}$/, '128 random bits, nothing else');
  assert.equal(verifyVisitor(value, now), id);
  assert.equal(verifyVisitor(value, now + 86400e3), id, 'valid for 24 hours');
  assert.equal(verifyVisitor(value, now + 86401e3), null, 'not a second longer, whatever the browser keeps');
  assert.equal(verifyVisitor(value, now - 3600e3), null, 'not from the future');
  assert.notEqual(mintVisitor(now).id, id);
  const [, issued, sig] = value.split('.');
  const other = mintVisitor(now).id;
  for (const forged of [`${other}.${issued}.${sig}`, `${id}.${(parseInt(issued, 36) + 60).toString(36)}.${sig}`, `${id}.${issued}.${'A'.repeat(43)}`,
    value.slice(0, -1), `${value}x`, '', 'garbage', null]) {
    assert.equal(verifyVisitor(forged, now), null, `forged: ${forged}`);
  }
  const otherKey = Buffer.alloc(32, 7);
  assert.equal(verifyVisitor(mintVisitor(now, otherKey).value, now), null, 'signed with another key');
});

test('visitor cookie: issued only on a 2xx or a 429, never on a refused request (no free cookies)', async () => {
  const { issueCookie } = await import('../api/src/visitor_cookie.js');
  const h = { 'Set-Cookie': 'x', 'Retry-After': '9' };
  for (const s of [200, 201, 429]) assert.deepEqual(issueCookie(s, h), h, `${s} keeps it`);
  for (const s of [400, 403, 404, 413, 503]) assert.deepEqual(issueCookie(s, h), { 'Retry-After': '9' }, `${s} drops it`);
  const { fitHandlers } = await import('../api/src/fit_http.js');
  const { FitCache } = await import('../api/src/fit.js');
  const fit = over => fitHandlers({ enabled: () => true, cache: new FitCache(), limits: { check: async () => over, cacheHit: async () => ({ ok: true }), reserve: async () => true, settle: async () => {} } });
  const post = body => new Request('http://localhost/api/fit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7' }, body: JSON.stringify(body) });
  const ctx = { log() {}, error() {} };
  const bad = await fit({ ok: true }).fit(post({ jd: 'too short' }), ctx);
  assert.equal(bad.status, 400);
  assert.ok(!('Set-Cookie' in bad.headers), 'a malformed request mints no cookie');
  const limited = await fit({ ok: false, limit: 'visitor', retryAfter: 60 }).fit(post({ jd: 'Senior Software Engineer, AI Evaluation. Build offline evaluation platforms and LLM-as-a-judge evaluators for model launches.' }), ctx);
  assert.equal(limited.status, 429);
  assert.ok(limited.headers['Set-Cookie']?.startsWith(`${VISITOR_COOKIE}=`), 'a refused-for-rate 429 still issues it, so the visitor is counted as themselves next time');
});

test('visitor cookie: VISITOR_COOKIE_KEY, when set, signs it independently of RATE_SALT', () => {
  const now = AT.getTime();
  const before = mintVisitor(now).value;
  process.env.VISITOR_COOKIE_KEY = 'rotate-me-independently';
  try {
    assert.equal(verifyVisitor(before, now), null, 'a cookie signed under the RATE_SALT-derived key is re-issued');
    const { id, value } = mintVisitor(now);
    assert.equal(verifyVisitor(value, now), id);
  } finally { delete process.env.VISITOR_COOKIE_KEY; }
  assert.ok(verifyVisitor(before, now), 'unset, the RATE_SALT-derived key is back');
});

test('visitorFromRequest: a valid cookie is used as is; a missing, forged or expired one gets a fresh cookie', () => {
  const now = AT.getTime();
  const { id, value } = mintVisitor(now);
  assert.deepEqual(visitorFromRequest(req(`theme=dark; ${VISITOR_COOKIE}=${value}`), now), { id, setCookie: null });
  for (const cookie of [null, `${VISITOR_COOKIE}=${value.slice(0, -2)}xx`, `${VISITOR_COOKIE}=${mintVisitor(now - 2 * 86400e3).value}`, `vid=${value}`]) {
    const v = visitorFromRequest(req(cookie), now);
    assert.equal(v.id, null, `${cookie}: counted as cookie-less`);
    const fresh = cookieValue(v.setCookie.split(';')[0]);
    assert.ok(verifyVisitor(fresh, now), `${cookie}: a fresh, valid cookie`);
    assert.notEqual(fresh, value);
  }
});

test('visitor cookie attributes: HttpOnly, Secure, SameSite=Lax, Path=/api, 24 h, nothing else', () => {
  const { value } = mintVisitor(AT.getTime());
  const parts = setCookieHeader(value).split('; ');
  assert.equal(parts[0], `${VISITOR_COOKIE}=${value}`);
  assert.ok(VISITOR_COOKIE.startsWith('__Secure-'), 'a browser only accepts it over HTTPS');
  assert.deepEqual(parts.slice(1).sort(), ['HttpOnly', 'Max-Age=86400', 'Path=/api', 'SameSite=Lax', 'Secure']);
  assert.equal(cookieValue(`a=1; ${VISITOR_COOKIE}=x; ${VISITOR_COOKIE}=y`), 'x');
  assert.equal(cookieValue('a=1'), null);
});

test('fit check handler: keyed on the visitor cookie, and issues one when it is missing', async () => {
  const { fitHandlers } = await import('../api/src/fit_http.js');
  const seen = [];
  const h = fitHandlers({ limits: { check: async (ip, at, o) => { seen.push(o?.visitorId ?? null); return { ok: false, limit: 'network', retryAfter: 60 }; } }, enabled: () => true });
  const post = cookie => h.fit(new Request('http://localhost/api/fit', { method: 'POST', body: JSON.stringify({ jd: 'Senior engineer, evaluation platforms. '.repeat(10) }),
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7, 20.42.0.1', ...(cookie ? { cookie } : {}) } }), { log() {}, error() {} });
  const first = await post();
  assert.equal(first.status, 429);
  assert.equal(first.jsonBody.limit, 'network');
  const issued = first.headers['Set-Cookie'];
  assert.match(issued, /^__Secure-vid=.+; Path=\/api; HttpOnly; Secure; SameSite=Lax$/);
  const again = await post(issued.split(';')[0]);
  assert.equal(again.headers['Set-Cookie'], undefined);
  assert.deepEqual([seen[0], seen[1]?.length], [null, 22]);
});
