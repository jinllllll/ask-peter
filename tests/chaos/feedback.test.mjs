// Visitor feedback through the real handlers (POST /api/feedback, the older POST /api/label mode 'feedback', GET
// /api/calibration and GET /api/mock/stats), with the real feedback, labels, rate-limit and live-run store modules on an
// in-memory Table storage (no network, no model): a rating and its cookie, a live-eval turn checked against the run's
// row, a dispute checked against its transcript, the counts the System card and the Judge Lab read, and storage down.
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

Object.assign(process.env, { RATE_SALT: 'chaos-feedback-salt', RATE_STORAGE_CONNECTION_STRING: 'memory' });

const tables = new Map();
const rowsOf = name => (tables.has(name) ? tables.get(name) : tables.set(name, new Map()).get(name));
const err = code => Object.assign(new Error(String(code)), { statusCode: code });
let etags = 0, down = false;
const cmp = { eq: (a, b) => a === b, lt: (a, b) => a < b, le: (a, b) => a <= b, gt: (a, b) => a > b, ge: (a, b) => a >= b };
const FIELD = { PartitionKey: 'partitionKey', RowKey: 'rowKey' };
const matches = (row, filter) => !filter || filter.split(' and ').every(c => {
  const m = c.trim().match(/^(\w+) (eq|lt|le|gt|ge) '((?:[^']|'')*)'$/);
  return m && cmp[m[2]](String(row[FIELD[m[1]] ?? m[1]] ?? ''), m[3].replace(/''/g, "'"));
});
class MemoryTable {
  constructor(name) { this.rows = rowsOf(name); }
  static fromConnectionString(_, name) { return new MemoryTable(name); }
  async createTable() {}
  async getEntity(pk, rk) { if (down) throw err(503); const r = this.rows.get(`${pk}|${rk}`); if (!r) throw err(404); return { ...r }; }
  async createEntity(e) { if (down) throw err(503); const k = `${e.partitionKey}|${e.rowKey}`; if (this.rows.has(k)) throw err(409); this.rows.set(k, { ...e, etag: `e${++etags}` }); }
  async updateEntity(e, mode, o) {
    if (down) throw err(503);
    const k = `${e.partitionKey}|${e.rowKey}`, r = this.rows.get(k);
    if (!r) throw err(404);
    if (o?.etag && o.etag !== r.etag) throw err(412);
    this.rows.set(k, { ...(mode === 'Merge' ? r : {}), ...e, etag: `e${++etags}` });
    return { etag: `e${etags}` };
  }
  async upsertEntity(e) { this.rows.set(`${e.partitionKey}|${e.rowKey}`, { ...e, etag: `e${++etags}` }); }
  async deleteEntity(pk, rk) { if (!this.rows.delete(`${pk}|${rk}`)) throw err(404); }
  async submitTransaction(actions) {
    if (down) throw err(503);
    for (const [kind, e, , o] of actions) {
      const r = this.rows.get(`${e.partitionKey}|${e.rowKey}`);
      if (kind === 'create' ? r : !r || (o?.etag && o.etag !== r.etag)) throw err(kind === 'create' ? 409 : 412);
    }
    for (const [kind, e, mode] of actions) kind === 'create' ? await this.createEntity(e) : await this.updateEntity(e, mode);
  }
  async *listEntities(o) { if (down) throw err(503); for (const r of [...this.rows.values()]) if (matches(r, o?.queryOptions?.filter)) yield { ...r }; }
}
const odata = (strings, ...vals) => strings.reduce((out, s, i) => out + s + (i < vals.length ? `'${String(vals[i] instanceof Date ? vals[i].toISOString() : vals[i]).replace(/'/g, "''")}'` : ''), '');

const handlers = {};
if (MOCKS) {
  const tablesEsm = join(dirname(requireApi.resolve('@azure/data-tables')), '..', 'esm', 'index.js');
  assert.ok(existsSync(tablesEsm), `@azure/data-tables ESM entry not found at ${tablesEsm}`);
  mock.module(pathToFileURL(tablesEsm).href, { namedExports: { TableClient: MemoryTable, odata } });
  mock.module(pathToFileURL(requireApi.resolve('@azure/functions')).href, { namedExports: { app: { setup() {}, http(name, o) { handlers[name] = o.handler; } } } });
  for (const f of ['feedback', 'labels', 'mock']) await import(new URL(`src/functions/${f}.js`, api).href);
}
const { signLabelRef } = MOCKS ? await import(new URL('src/labels.js', api).href) : {};

const RUN = 'F'.repeat(22), OLD = 'G'.repeat(22);
const ctx = { error() {}, log() {} };
const quiet = async fn => { const saved = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = saved; } };
const post = (route, body, { ip = '198.51.100.40', cookie = null, headers = {} } = {}) => quiet(() => handlers[route](new Request(`http://localhost:7071/api/${route}`, {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': `${ip}, 20.42.0.1`, ...(cookie ? { cookie } : {}), ...headers },
}), ctx));
const get = route => quiet(() => handlers[route](new Request(`http://localhost:7071/api/${route.replace('-', '/')}`, { headers: { 'sec-fetch-site': 'same-origin' } }), ctx));
const turn = (n, item, released = true) => ({ turn: n, question: `Question ${n}?`, checklist_item: item, reason: '', reason_source: 'code', regenerations: 0, reasons: [], reask: false, asked: true,
  answer: { text: released ? 'A released answer.' : '[withheld]', released, withheld: !released, declined: false, truncated: false, citations: [] }, verdict: released ? 'passed' : 'withheld', escape: false, checked: true,
  ms: { plan: 1, answer: 1, check: 1 }, cost: { interviewer: 0, agent: 0, checker: 0 } });

function seed() {
  const now = Date.now();
  // An active run (its row) and an older run whose row is gone (its transcript), plus two outcome records.
  rowsOf('mockruns').set(`run|${RUN}`, { partitionKey: 'run', rowKey: RUN, etag: 'r1', expires: new Date(now + 600000),
    state: JSON.stringify({ v: 1, goal: 'judge-wrong', created_at: new Date(now).toISOString(), expires_at: now + 600000, status: 'active', turns: [turn(1, 'detect'), turn(2, 'trust', false)], results: null, recorded: false }) });
  rowsOf('mocktranscripts').set(`run|${OLD}`, { partitionKey: 'run', rowKey: OLD, etag: 't1', day: '2026-12-08', expires: '2027-01-07',
    doc: JSON.stringify({ v: 1, goal: 'judge-wrong', status: 'ended', turns: [turn(1, 'detect'), turn(2, 'trust'), turn(3, 'example')],
      results: [{ item: 'detect', status: 'answered', turn: 1 }, { item: 'trust', status: 'missed', turn: 2 }, { item: 'example', status: 'not_shown', turn: 3 }] }) });
  for (const [i, rec] of [{ outcome: 'some_missed', answered: 1, missed: 1, not_shown: 1 }, { outcome: 'all_answered', answered: 3, missed: 0, not_shown: 0 }].entries()) {
    rowsOf('mockruns').set(`outcome|o${i}`, { partitionKey: 'outcome', rowKey: `o${i}`, rec: JSON.stringify({ v: 1, date: '2026-12-08', goal: 'judge-wrong', turns: 3, items: 3, verdicts: [], escapes: 0, released_turns: 3, ...rec }) });
  }
}

test('an Ask rating through POST /api/feedback (and the older /api/label form) issues the cookie, keys on it, and shows in /api/calibration', { skip }, async () => {
  const ref = signLabelRef({ judge: { scores: [{ metric: 'groundedness', score: 1, pass: true }] } });
  const r = await post('feedback', { mode: 'answer', ref, vote: 'down', reason: 'wrong' });
  assert.equal(r.status, 200, JSON.stringify(r.jsonBody));
  const cookie = r.headers['Set-Cookie'].split(';')[0];
  assert.match(r.headers['Set-Cookie'], /HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await post('label', { mode: 'feedback', ref, vote: 'up' }, { cookie })).jsonBody.stored, 'changed', 'the old route reaches the same rating');
  assert.equal((await post('feedback', { mode: 'answer', ref, vote: 'up' }, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const cal = (await get('calibration')).jsonBody;
  assert.deepEqual(cal.feedback, { up: 1, down: 0, wrong: 0, unanswered: 0, vague: 0, suggested: 0 });
  assert.deepEqual(cal.disputes, { n: 0, verdicts: 0, answered: 0, missed: 0, not_shown: 0 });
});

test('a live-eval turn is rated against its run row, a verdict disputed against its transcript; the Lab gets k of n', { skip }, async () => {
  seed();
  assert.equal((await post('feedback', { mode: 'turn', run_id: RUN, turn: 2, vote: 'up' })).jsonBody.error, 'not_released');
  const s = await post('feedback', { mode: 'turn', run_id: RUN, turn: 1, vote: 'down', reason: 'vague', suggest: true });
  assert.equal(s.status, 200, JSON.stringify(s.jsonBody));
  assert.equal((await post('feedback', { mode: 'dispute', run_id: RUN, turn: 1, item: 'detect', verdict: 'answered' })).jsonBody.error, 'run_active');
  assert.equal((await post('feedback', { mode: 'dispute', run_id: OLD, turn: 2, item: 'trust', verdict: 'missed' })).status, 200);
  assert.equal((await post('feedback', { mode: 'dispute', run_id: OLD, turn: 3, item: 'example', verdict: 'answered' })).jsonBody.error, 'wrong_verdict');
  const cal = (await get('calibration')).jsonBody;
  assert.deepEqual([cal.feedback_live.down, cal.feedback_live.vague, cal.feedback_live.suggested, cal.disputes.verdicts, cal.disputes.missed], [1, 1, 1, 1, 1]);
  process.env.MOCK_LIVE_ENABLED = 'true';
  try {
    const st = (await get('mock-stats')).jsonBody;
    assert.deepEqual([st.disputes.k, st.disputes.n], [1, 6], '1 disputed of 6 scored verdicts');
  } finally { delete process.env.MOCK_LIVE_ENABLED; }
  const labels = [...rowsOf('labels').values()];
  assert.ok(labels.some(r => r.rowKey === `sg-${RUN}.1` && r.run_id === RUN && r.turn === 1), 'the suggestion names the run and turn');
  assert.ok(!JSON.stringify(labels).includes('released answer') && !JSON.stringify(labels).includes('Question'), 'no text in the labels table');
});

test('storage down: a rating fails closed with no cookie', { skip }, async () => {
  down = true;
  try {
    const r = await post('feedback', { mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }, { ip: '192.0.2.200' });
    assert.equal(r.status, 503);
    assert.equal(r.headers['Set-Cookie'], undefined);
  } finally { down = false; }
});
