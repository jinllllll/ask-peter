// The daily canary, server side: token verification (api/src/canary.js) and its counter and budget
// (api/src/ratelimit.js, on an in-memory table). The handler-level check that a canary run records nothing is in
// tests/chaos/canary.test.mjs; the job's pass rules and drift alarm are in tests/canary_job.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, timingSafeEqual } from 'node:crypto';

process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const { tokenMatches, isCanary } = await import('../api/src/canary.js');
const { checkAndCountCanary, reserveCanaryRun, settleCanaryRun, reserveSpend, addSpend, canaryShareUsd, CANARY_LIMITS, LIMITS, dayKey } = await import('../api/src/ratelimit.js');
const { CANARY_RUNS_PER_DAY } = await import('../api/src/limits.js');

const sha = t => createHash('sha256').update(t).digest('hex');
const TOKEN = 'a'.repeat(64);
const req = headers => new Request('http://localhost/api/ask', { method: 'POST', headers });

/* ---------------- token ---------------- */

test('tokenMatches: compares 32-byte digests in constant time, whatever the token length', () => {
  const calls = [];
  const spy = (a, b) => { calls.push([a.length, b.length]); return timingSafeEqual(a, b); };
  assert.equal(tokenMatches(TOKEN, sha(TOKEN), spy), true);
  assert.equal(tokenMatches(TOKEN.slice(1) + 'b', sha(TOKEN), spy), false, 'same length, one character off');
  assert.equal(tokenMatches('short', sha(TOKEN), spy), false);
  assert.equal(tokenMatches('x'.repeat(5000), sha(TOKEN), spy), false);
  assert.deepEqual(calls, [[32, 32], [32, 32], [32, 32], [32, 32]], 'every comparison went through the constant-time compare, 32 bytes each');
  assert.equal(tokenMatches(TOKEN, sha(TOKEN).toUpperCase()), true, 'the setting may be upper-case hex');
  for (const bad of ['', 'not-hex', sha(TOKEN).slice(2), undefined]) assert.equal(tokenMatches(TOKEN, bad), false, `setting ${bad}`);
  for (const t of [null, undefined, '']) assert.equal(tokenMatches(t, sha(TOKEN)), false);
  assert.equal(tokenMatches(sha(TOKEN), sha(TOKEN)), false, 'sending the hash itself is not the token');
});

test('isCanary: only the right token with the switch on; anything else is a visitor', () => {
  const saved = { e: process.env.CANARY_ENABLED, h: process.env.CANARY_TOKEN_SHA256 };
  try {
    process.env.CANARY_TOKEN_SHA256 = sha(TOKEN);
    delete process.env.CANARY_ENABLED;
    assert.equal(isCanary(req({ 'x-canary-token': TOKEN })), false, 'off by default');
    process.env.CANARY_ENABLED = 'true';
    assert.equal(isCanary(req({ 'x-canary-token': TOKEN })), true);
    assert.equal(isCanary(req({ 'x-canary-token': 'b'.repeat(64) })), false, 'wrong token');
    assert.equal(isCanary(req({})), false, 'missing token');
    delete process.env.CANARY_TOKEN_SHA256;
    assert.equal(isCanary(req({ 'x-canary-token': TOKEN })), false, 'no hash configured');
    process.env.CANARY_TOKEN_SHA256 = sha(TOKEN);
    process.env.CANARY_ENABLED = 'TRUE';
    assert.equal(isCanary(req({ 'x-canary-token': TOKEN })), false, 'only the exact word true switches it on');
  } finally {
    for (const [k, v] of [['CANARY_ENABLED', saved.e], ['CANARY_TOKEN_SHA256', saved.h]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

/* ---------------- counter and budget ---------------- */

// Enough of TableClient for the counters: point reads, creates and ETag-checked merges.
function memoryTable() {
  const rows = new Map();
  let etag = 0;
  const err = code => Object.assign(new Error(String(code)), { statusCode: code });
  return {
    rows,
    row: (pk, rk) => rows.get(`${pk}|${rk}`),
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
const AT = new Date('2026-12-04T01:23:00Z');
const PK = `g-${dayKey(AT)}`;
const RESERVE = 0.035;   // api/src/functions/ask.js's worst-case reservation

test('canary bucket: 7 runs a day, its own counter, and each run also takes a site-wide slot', async () => {
  assert.equal(CANARY_LIMITS.perDay, CANARY_RUNS_PER_DAY);
  assert.equal(CANARY_LIMITS.dailyUsd, 0.05, 'CANARY_DAILY_USD_CAP defaults to $0.05');
  const t = memoryTable();
  for (let i = 1; i <= 7; i++) {
    const r = await checkAndCountCanary(AT, { table: t });
    assert.deepEqual(r, { ok: true, visitorRemaining: 7 - i, bucket: 'canary' });
  }
  assert.equal((await checkAndCountCanary(AT, { table: t })).limit, 'canary', 'the 8th run of the day is refused');
  assert.equal(t.row(PK, 'all').count, 7, 'refused runs take no site-wide slot');
  assert.ok(![...t.rows.keys()].some(k => /^v-/.test(k)), 'no per-visitor row');
  assert.equal((await checkAndCountCanary(new Date('2026-12-05T01:23:00Z'), { table: t })).ok, true, 'a new UTC day, a new bucket');
});

test('canary bucket: the site-wide daily count and spend cap still apply', async () => {
  const t = memoryTable();
  await t.createEntity({ partitionKey: PK, rowKey: 'all', count: LIMITS.globalPerDay });
  assert.equal((await checkAndCountCanary(AT, { table: t })).limit, 'global');
  const s = memoryTable();
  await s.createEntity({ partitionKey: PK, rowKey: 'spend', microusd: Math.round(LIMITS.dailyUsd * 1e6) });
  assert.equal((await checkAndCountCanary(AT, { table: s })).limit, 'budget');
  assert.equal(s.row(PK, 'canary'), undefined, 'a refused run takes no canary slot');
  const c = memoryTable();
  await c.createEntity({ partitionKey: PK, rowKey: 'canary-spend', microusd: 50000 });
  assert.equal((await checkAndCountCanary(AT, { table: c })).limit, 'budget', 'the canary budget is used up');
});

test('canary budget: seven typical runs fit in $0.05 and count in the site-wide spend too', async () => {
  const t = memoryTable();
  await addSpend(0.2, AT, { table: t });   // visitors' spend so far today
  for (let i = 0; i < 7; i++) {
    assert.equal(await reserveCanaryRun(RESERVE, AT, { table: t }), true, `run ${i + 1}`);
    await settleCanaryRun(0.0035, RESERVE, AT, { table: t });
  }
  assert.equal(t.row(PK, 'canary-spend').microusd, 24500);
  assert.equal(t.row(PK, 'spend').microusd, 200000 + 24500, 'canary spend is part of the day\'s spend');
});

test('canary budget: a run is refused once its share would pass the canary cap, holding nothing', async () => {
  const t = memoryTable();
  await t.createEntity({ partitionKey: PK, rowKey: 'canary-spend', microusd: 45000 });
  assert.equal(await reserveCanaryRun(RESERVE, AT, { table: t }), false);
  assert.equal(t.row(PK, 'canary-spend').microusd, 45000);
  assert.equal(t.row(PK, 'spend'), undefined, 'nothing reserved site-wide');
  assert.ok(canaryShareUsd() > 0.007 && canaryShareUsd() < 0.0072, 'a share is a seventh of the canary budget');
});

test('canary budget: the site-wide cap refuses a canary run and gives its canary share back', async () => {
  const t = memoryTable();
  assert.equal(await reserveSpend(LIMITS.dailyUsd - 0.01, AT, { table: t }), true);
  assert.equal(await reserveCanaryRun(RESERVE, AT, { table: t }), false);
  assert.equal(t.row(PK, 'canary-spend').microusd, 0, 'the canary share was released');
  assert.equal(t.row(PK, 'spend').microusd, Math.round((LIMITS.dailyUsd - 0.01) * 1e6), 'nothing added site-wide');
});

test('canary budget: an expensive run settles to its measured cost and stops the next one', async () => {
  const t = memoryTable();
  assert.equal(await reserveCanaryRun(RESERVE, AT, { table: t }), true);
  await settleCanaryRun(0.032, RESERVE, AT, { table: t });   // the worst case the code allows
  assert.equal(t.row(PK, 'canary-spend').microusd, 32000);
  assert.equal(t.row(PK, 'spend').microusd, 32000);
  assert.equal(await reserveCanaryRun(RESERVE, AT, { table: t }), true, '$0.032 + a share is still under $0.05');
  await settleCanaryRun(0.032, RESERVE, AT, { table: t });
  assert.equal(await reserveCanaryRun(RESERVE, AT, { table: t }), false, 'past the cap: no more canary runs today');
});
