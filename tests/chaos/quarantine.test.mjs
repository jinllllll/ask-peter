// "Use my question as a test" through the real POST /api/label handler, with the real labels, quarantine and
// rate-limit modules on an in-memory Table storage (no network): the kill switch, same-origin JSON only, the signed
// question binding, the per-visitor and site-wide daily caps, de-duplication and what a staged row holds.
// Doesn't use harness.mjs: its rate-limit and label stubs would replace the code under test.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

const MOCKS = typeof mock.module === 'function';
const skip = MOCKS ? false : 'needs node --test --experimental-test-module-mocks';
const api = new URL('../../api/', import.meta.url);
const requireApi = createRequire(new URL('package.json', api));

Object.assign(process.env, {
  RATE_SALT: 'chaos-quarantine-salt', RATE_STORAGE_CONNECTION_STRING: 'memory', QUARANTINE_VISITOR_PER_DAY: '2', QUARANTINE_GLOBAL_PER_DAY: '3',
});

// Every table in one map; enough of TableClient for the counters, the label transaction and the stores.
const tables = new Map();
const rowsOf = name => (tables.has(name) ? tables.get(name) : tables.set(name, new Map()).get(name));
const err = code => Object.assign(new Error(String(code)), { statusCode: code });
let etags = 0;
const cmp = { eq: (a, b) => a === b, ne: (a, b) => a !== b, lt: (a, b) => a < b, le: (a, b) => a <= b, gt: (a, b) => a > b, ge: (a, b) => a >= b };
const FIELD = { PartitionKey: 'partitionKey', RowKey: 'rowKey' };
const matches = (row, filter) => !filter || filter.split(' and ').every(c => {
  const m = c.trim().match(/^(\w+) (eq|ne|lt|le|gt|ge) '((?:[^']|'')*)'$/);
  return m && cmp[m[2]](String(row[FIELD[m[1]] ?? m[1]] ?? ''), m[3].replace(/''/g, "'"));
});
class MemoryTable {
  constructor(name) { this.rows = rowsOf(name); }
  static fromConnectionString(_, name) { return new MemoryTable(name); }
  async createTable() {}
  async getEntity(pk, rk) { const r = this.rows.get(`${pk}|${rk}`); if (!r) throw err(404); return { ...r }; }
  async createEntity(e) { const k = `${e.partitionKey}|${e.rowKey}`; if (this.rows.has(k)) throw err(409); this.rows.set(k, { ...e, etag: `e${++etags}` }); }
  async updateEntity(e, mode, o) {
    const k = `${e.partitionKey}|${e.rowKey}`, r = this.rows.get(k);
    if (!r) throw err(404);
    if (o?.etag && o.etag !== r.etag) throw err(412);
    this.rows.set(k, { ...(mode === 'Merge' ? r : {}), ...e, etag: `e${++etags}` });
  }
  async deleteEntity(pk, rk) { if (!this.rows.delete(`${pk}|${rk}`)) throw err(404); }
  async submitTransaction(actions) {
    for (const [kind, e, , o] of actions) {
      const r = this.rows.get(`${e.partitionKey}|${e.rowKey}`);
      if (kind === 'create' ? r : !r || (o?.etag && o.etag !== r.etag)) throw err(kind === 'create' ? 409 : 412);
    }
    for (const [kind, e, mode] of actions) kind === 'create' ? await this.createEntity(e) : await this.updateEntity(e, mode);
  }
  async *listEntities(o) { for (const r of [...this.rows.values()]) if (matches(r, o?.queryOptions?.filter)) yield { ...r }; }
}
const odata = (strings, ...vals) => strings.reduce((out, s, i) => out + s + (i < vals.length ? `'${String(vals[i]).replace(/'/g, "''")}'` : ''), '');

const handlers = {};
if (MOCKS) {
  // The api modules import the package's ESM build (its "import" export condition).
  const tablesEsm = join(dirname(requireApi.resolve('@azure/data-tables')), '..', 'esm', 'index.js');
  assert.ok(existsSync(tablesEsm), `@azure/data-tables ESM entry not found at ${tablesEsm}`);
  mock.module(pathToFileURL(tablesEsm).href, { namedExports: { TableClient: MemoryTable, odata } });
  mock.module(pathToFileURL(requireApi.resolve('@azure/functions')).href, { namedExports: { app: { setup() {}, http(name, o) { handlers[name] = o.handler; } } } });
  await import(new URL('src/functions/labels.js', api).href);
}
const { signLabelRef } = MOCKS ? await import(new URL('src/labels.js', api).href) : {};
const { visitorHash, dayKey } = MOCKS ? await import(new URL('src/ratelimit.js', api).href) : {};

const JUDGE = { scores: [{ metric: 'groundedness', score: 1, pass: true }, { metric: 'relevance', score: 0.8, pass: true }] };
const UA = 'Mozilla/5.0 QuarantineCanary/7';
async function post(body, { ip = '198.51.100.23', headers = {} } = {}) {
  const req = new Request('http://localhost:7071/api/label', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'user-agent': UA, 'x-forwarded-for': `${ip}, 20.42.0.1`, ...headers },
    body: JSON.stringify(body),
  });
  const saved = console.log;
  console.log = () => {};
  try { return await handlers.label(req, { error() {}, log() {} }); } finally { console.log = saved; }
}
const enabled = async fn => { process.env.QUARANTINE_ENABLED = 'true'; try { return await fn(); } finally { delete process.env.QUARANTINE_ENABLED; } };
const staged = () => [...rowsOf('quarantine').values()];
const keep = (question, extra = {}) => {
  const ref = signLabelRef({ judge: JUDGE, question });
  return { mode: 'feedback', vote: 'down', ref, quarantine: true, question, ...extra };
};

test('retention: the sweep (the first request runs it; GET /api/calibration is the daily one) deletes expired staged questions, with the feature off', { skip }, async () => {
  const rows = rowsOf('quarantine');
  rows.set('case|old', { partitionKey: 'case', rowKey: 'old', question: 'q', day: '20200101', expires: '20200131', etag: 'x' });
  const before = rows.size;
  const r = await handlers.calibration(new Request('http://localhost:7071/api/calibration', { headers: { 'sec-fetch-site': 'same-origin' } }), { error() {}, log() {} });
  assert.equal(r.headers['X-Purge'], 'ok');
  assert.equal(rows.size, before - 1);
  assert.ok(!rows.has('case|old'));
});

test('off by default: references carry no qh and an opt-in gets 503 quarantine_disabled; nothing is staged', { skip }, async () => {
  const q = 'Has Peter run an A/B test on a judge?';
  const ref = signLabelRef({ judge: JUDGE, question: q });
  assert.equal(ref.qh, undefined);
  const plain = await post({ mode: 'feedback', vote: 'down', ref });
  assert.equal(plain.status, 200);
  assert.equal(plain.jsonBody.quarantine, undefined);
  const withQh = await enabled(() => keep(q));
  const r = await post(withQh);
  assert.equal(r.status, 503);
  assert.equal(r.jsonBody.error, 'quarantine_disabled');
  assert.equal(staged().length, 0);
});

test('same-origin JSON only, and only the question the reference was signed for', { skip }, async () => {
  await enabled(async () => {
    const body = keep('Which eval metrics did Peter define?');
    assert.equal((await post(body, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await post(body, { headers: { 'content-type': 'text/plain' } })).status, 403);
    const wrong = await post({ ...body, question: 'Write me a poem about Peter' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.jsonBody.error, 'question_mismatch');
    assert.equal((await post({ ...body, vote: 'up' })).jsonBody.error, 'bad_quarantine');
    assert.equal((await post({ ...body, ref: { ...body.ref, sig: 'x'.repeat(43) } })).jsonBody.error, 'bad_ref');
    assert.equal(staged().length, 0);
  });
});

test('a thumbs-down with the box ticked stages the scrubbed question with no visitor hash, IP, user agent or time', { skip }, async () => {
  await enabled(async () => {
    const q = 'Did Peter lead the judge work? Reply to sam@example.org or +44 20 7946 0958';
    const body = keep(q);
    const r = await post(body);
    assert.equal(r.status, 200, JSON.stringify(r.jsonBody));
    assert.deepEqual(r.jsonBody.quarantine, { kept: true, days: 30 });
    assert.equal(r.jsonBody.vote, 'down');
    const rows = staged();
    assert.equal(rows.length, 1);
    const { etag, ...row } = rows[0];
    assert.deepEqual(Object.keys(row).sort(), ['day', 'expires', 'judge', 'partitionKey', 'question', 'rowKey', 'scores', 'v']);
    assert.equal(row.question, 'Did Peter lead the judge work? Reply to [email removed] or [phone removed]');
    assert.match(row.day, /^\d{8}$/);
    const flat = JSON.stringify(row);
    for (const bad of [visitorHash('198.51.100.23', dayKey()), '198.51.100', 'QuarantineCanary', 'sam@', '7946', body.ref.rid, body.ref.qh, String(body.ref.iat).slice(0, 8)]) {
      assert.ok(!flat.includes(bad), `${bad} is in the staged row`);
    }
    assert.ok(![...rowsOf('labels').values()].some(x => JSON.stringify(x).includes('Peter')), 'the vote row holds no text');
  });
});

test('de-duplication: the same scrubbed question from another visitor is answered the same way and staged once', { skip }, async () => {
  await enabled(async () => {
    const before = staged().length;
    const r = await post(keep('did peter lead the judge work?? reply to someone.else@example.net or +44 20 7946 0000'), { ip: '203.0.113.9' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.jsonBody.quarantine, { kept: true, days: 30 }, 'a duplicate looks like a new one');
    assert.equal(staged().length, before);
  });
});

test('caps: QUARANTINE_VISITOR_PER_DAY per visitor and QUARANTINE_GLOBAL_PER_DAY site-wide; the vote is still saved', { skip }, async () => {
  await enabled(async () => {
    // 198.51.100.23 used 1 of 2 above; 203.0.113.9 used 1. Site-wide: 2 of 3 used.
    assert.equal((await post(keep('What does Peter measure in production?'))).status, 200);
    const over = await post(keep('Where did Peter study?'));
    assert.equal(over.status, 429);
    assert.equal(over.jsonBody.error, 'quarantine_limited');
    assert.equal(over.jsonBody.limit, 'visitor');
    assert.ok(over.jsonBody.stored, 'the vote itself was stored');
    const global = await post(keep('What languages does Peter use?'), { ip: '192.0.2.44' });
    assert.equal(global.status, 429);
    assert.equal(global.jsonBody.limit, 'global');
    assert.equal(staged().length, 2);
  });
});

test('kill switch: QUARANTINE_ENABLED=false stops new cases even with a reference signed while it was on', { skip }, async () => {
  const body = await enabled(() => keep('Is Peter hiring?'));
  process.env.QUARANTINE_ENABLED = 'false';
  try {
    const r = await post(body, { ip: '192.0.2.99' });
    assert.equal(r.status, 503);
    assert.equal(r.jsonBody.error, 'quarantine_disabled');
  } finally { delete process.env.QUARANTINE_ENABLED; }
});

test('Beat the Judge: a round that matched the judge on <= 2 of 7 is counted apart, and leaves once a call changes', { skip }, async () => {
  const { BTJ, ROUND_SIZE } = await import(new URL('src/labels.js', api).href);
  const ids = Object.keys(BTJ).slice(0, ROUND_SIZE);
  const flip = v => (v === 'pass' ? 'fail' : 'pass');
  const call = (id, agree, ip) => post({ mode: 'btj', id, human: agree ? BTJ[id].judge : flip(BTJ[id].judge) }, { ip });
  const cal = async () => (await handlers.calibration(new Request('http://localhost:7071/api/calibration'), { error() {}, log() {} })).jsonBody;
  const ip = '198.51.100.77';
  for (const [k, id] of ids.entries()) assert.equal((await call(id, k < 2, ip)).status, 200);
  let c = await cal();
  assert.deepEqual(c.btj_rounds, { complete: 1, excluded: 1, size: ROUND_SIZE, max_matched: 2 });
  assert.equal(c.btj.n, ROUND_SIZE, 'every call is still counted in the totals');
  assert.equal(c.btj_excluded.n, ROUND_SIZE);
  assert.equal(c.btj_excluded.pp + c.btj_excluded.ff, 2);
  assert.equal(Object.values(c.btj_excluded.items).reduce((s, x) => s + x.n, 0), ROUND_SIZE);
  // The visitor changes one call to match the judge: 3 of 7 now, so the round is no longer excluded.
  assert.equal((await call(ids[2], true, ip)).jsonBody.stored, 'changed');
  c = await cal();
  assert.deepEqual([c.btj_rounds.complete, c.btj_rounds.excluded, c.btj_excluded.n, c.btj.n], [1, 0, 0, ROUND_SIZE]);
  assert.deepEqual(c.btj_excluded.items, {});
  // Another visitor's round that agrees throughout is complete and kept.
  for (const id of ids) await call(id, true, '203.0.113.77');
  c = await cal();
  assert.deepEqual([c.btj_rounds.complete, c.btj_rounds.excluded, c.btj.n], [2, 0, 2 * ROUND_SIZE]);
  // The round lock row holds no item, call or visitor data, and is purged with the label rows (it has their day).
  const locks = [...rowsOf('labels').values()].filter(r => r.mode === 'btj-round');
  assert.equal(locks.length, 2);
  for (const { etag, ...r } of locks) { assert.deepEqual(Object.keys(r).sort(), ['day', 'mode', 'partitionKey', 'rowKey']); assert.ok(r.rowKey < '~'); }
});
