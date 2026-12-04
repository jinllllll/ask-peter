// "Use my question as a test" (api/src/quarantine.js): the label_ref binding, the request checks and kill switch,
// what a staged row holds (and doesn't), de-duplication, the caps hook and expiry.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const Q = await import('../api/src/quarantine.js');
const { signLabelRef, verifyLabelRef } = await import('../api/src/labels.js');
const { visitorHash } = await import('../api/src/ratelimit.js');

const JUDGE = { scores: [{ metric: 'groundedness', score: 1, pass: true }, { metric: 'relevance', score: 0.9, pass: true }] };
const QUESTION = 'Has Peter shipped an eval platform? Mail me at jane.doe@example.com or call +1 (425) 555-0100, see https://x.dev/a and ping @jane_d';
const withEnv = async (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
const on = fn => withEnv({ QUARANTINE_ENABLED: 'true' }, fn);

/** An in-memory table with the calls the quarantine store makes (and an 'expires le' filter for the sweep). */
function memoryTable() {
  const rows = new Map();
  let etag = 0;
  const err = code => Object.assign(new Error(String(code)), { statusCode: code });
  return {
    rows,
    async getEntity(pk, rk) { const r = rows.get(`${pk}|${rk}`); if (!r) throw err(404); return { ...r }; },
    async createEntity(e) { const k = `${e.partitionKey}|${e.rowKey}`; if (rows.has(k)) throw err(409); rows.set(k, { ...e, etag: `e${++etag}` }); },
    async updateEntity(e, mode, o) { const k = `${e.partitionKey}|${e.rowKey}`; const r = rows.get(k); if (!r) throw err(404); if (o?.etag && o.etag !== r.etag) throw err(412); rows.set(k, { ...e, etag: `e${++etag}` }); },
    async deleteEntity(pk, rk) { if (!rows.delete(`${pk}|${rk}`)) throw err(404); },
    async *listEntities({ queryOptions }) {
      const [, pk, day] = queryOptions.filter.match(/PartitionKey eq '([^']*)' and expires le '(\d{8})'/);
      for (const r of [...rows.values()]) if (r.partitionKey === pk && r.expires <= day) yield { rowKey: r.rowKey };
    },
  };
}
const allow = () => { const calls = []; const f = async (v, at) => { calls.push(v); return { ok: true }; }; f.calls = calls; return f; };

test('label_ref: carries qh only while keeping questions is on; qh is signed, and older references still verify', async () => {
  await withEnv({ QUARANTINE_ENABLED: undefined }, () => {
    const off = signLabelRef({ judge: JUDGE, question: QUESTION });
    assert.equal(off.qh, undefined, 'off by default: no qh, so the browser shows no checkbox');
    assert.ok(verifyLabelRef(off));
  });
  await on(() => {
    const ref = signLabelRef({ judge: JUDGE, question: QUESTION });
    assert.match(ref.qh, /^[A-Za-z0-9_-]{22}$/);
    assert.ok(!JSON.stringify(ref).includes('jane'), 'the reference carries no text');
    assert.ok(verifyLabelRef(ref));
    assert.equal(verifyLabelRef({ ...ref, qh: Q.questionTag('another question') }), null, 'qh is covered by the signature');
    const { qh, ...stripped } = ref;
    assert.equal(verifyLabelRef(stripped), null, 'dropping qh breaks the signature');
    assert.equal(signLabelRef({ judge: JUDGE }).qh, undefined, 'no question, no qh');
  });
});

test('quarantineRequestError: kill switch first, then thumbs-down only, then the question must be the run\'s own', async () => {
  const ref = await on(() => verifyLabelRef(signLabelRef({ judge: JUDGE, question: QUESTION })));
  const body = { vote: 'down', question: QUESTION };
  await withEnv({ QUARANTINE_ENABLED: undefined }, () => assert.equal(Q.quarantineRequestError(body, ref).status, 503, 'off by default'));
  await withEnv({ QUARANTINE_ENABLED: 'false' }, () => assert.equal(Q.quarantineRequestError(body, ref).error, 'quarantine_disabled'));
  await on(() => {
    assert.equal(Q.quarantineRequestError(body, ref), null);
    assert.equal(Q.quarantineRequestError({ ...body, question: `  ${QUESTION}\u202e\n` }, ref), null, 'cleaned the way the agent ran it');
    assert.equal(Q.quarantineRequestError({ ...body, vote: 'up' }, ref).error, 'bad_quarantine');
    assert.equal(Q.quarantineRequestError({ ...body, question: 'What is Peter\'s salary?' }, ref).error, 'question_mismatch');
    assert.equal(Q.quarantineRequestError({ ...body, question: 42 }, ref).error, 'question_mismatch');
    assert.equal(Q.quarantineRequestError(body, { ...ref, qh: undefined }).error, 'bad_quarantine', 'a reference signed while it was off');
  });
});

test('caseRow: the question is scrubbed; no visitor hash, IP, user agent, run id or time of day is stored', () => {
  const now = new Date('2026-12-02T15:47:31.123Z');
  const ref = { rid: 'lv_abcdefghijkl', iat: now.getTime(), judge: 'pass', scores: { groundedness: 1, relevance: 0.9 } };
  const row = Q.caseRow({ question: QUESTION, ref, now });
  assert.deepEqual(Object.keys(row).sort(), ['day', 'expires', 'judge', 'partitionKey', 'question', 'rowKey', 'scores', 'v']);
  assert.equal(row.question, 'Has Peter shipped an eval platform? Mail me at [email removed] or call [phone removed], see [link removed] and ping [handle removed]');
  assert.equal(row.day, '20261202', 'the day only');
  assert.equal(row.expires, '20270101', '30 days later');
  assert.deepEqual(JSON.parse(row.scores), ref.scores);
  const flat = JSON.stringify(row);
  for (const bad of ['jane', '555', 'x.dev', 'lv_abcdefghijkl', '15:47', String(now.getTime()), visitorHash('198.51.100.23', '20261202')]) assert.ok(!flat.includes(bad), `${bad} is in the row`);
});

test('keepDays: 30 by default; QUARANTINE_DAYS can shorten it, never past the 30 the consent text promises', async () => {
  assert.equal(Q.keepDays(), 30);
  await withEnv({ QUARANTINE_DAYS: '7' }, () => assert.equal(Q.keepDays(), 7));
  await withEnv({ QUARANTINE_DAYS: '90' }, () => assert.equal(Q.keepDays(), 30));
});

test('caseKey: one key per scrubbed question (case, punctuation, spacing and removed details aside); keyed by the secret, not the visitor hash', async () => {
  const k = Q.caseKey('Has Peter shipped an eval platform?');
  assert.match(k, /^[0-9a-f]{32}$/);
  assert.equal(Q.caseKey('has peter  shipped an EVAL platform'), k);
  assert.notEqual(Q.caseKey('Has Peter shipped a judge?'), k);
  const ref = { judge: 'pass', scores: {} };
  assert.equal(Q.caseRow({ question: 'Email a@b.com: has Peter led a team?', ref }).rowKey, Q.caseRow({ question: 'Email z@y.org: has Peter led a team?', ref }).rowKey, 'different removed emails, one case');
  await withEnv({ RATE_SALT: 'another-salt' }, () => assert.notEqual(Q.caseKey('Has Peter shipped an eval platform?'), k, 'depends on the server secret'));
});

test('stageCase: stages once; the same scrubbed question again is a duplicate (still counted), and a cap stops it', async () => {
  const table = memoryTable();
  const count = allow();
  const ref = { judge: 'pass', scores: { relevance: 0.9 } };
  const now = new Date('2026-12-02T10:00:00Z');
  assert.deepEqual(await Q.stageCase({ visitor: 'visitor-a', question: QUESTION, ref, now }, { table, count }), { result: 'staged' });
  assert.deepEqual(await Q.stageCase({ visitor: 'visitor-b', question: QUESTION.toUpperCase().replace('JANE.DOE@EXAMPLE.COM', 'x@y.io'), ref, now }, { table, count }), { result: 'duplicate' });
  assert.equal(table.rows.size, 1);
  assert.deepEqual(count.calls, ['visitor-a', 'visitor-b'], 'a duplicate counts too, so the cap gives nothing away');
  assert.ok(![...table.rows.values()].some(r => JSON.stringify(r).includes('visitor-')), 'the visitor is only counted, never stored');
  const capped = async () => ({ ok: false, limit: 'visitor', retryAfter: 600 });
  assert.deepEqual(await Q.stageCase({ visitor: 'visitor-a', question: 'Another question about Peter', ref, now }, { table, count: capped }), { result: 'limited', limit: 'visitor', retryAfter: 600 });
  assert.equal(table.rows.size, 1, 'nothing stored past a cap');
});

test('stageCase: an expired copy the sweep has not reached is replaced with a fresh one', async () => {
  const table = memoryTable();
  const ref = { judge: 'pass', scores: {} };
  await Q.stageCase({ visitor: 'v', question: 'Did Peter build a judge?', ref, now: new Date('2026-10-01T00:00:00Z') }, { table, count: allow() });
  assert.deepEqual(await Q.stageCase({ visitor: 'v', question: 'Did Peter build a judge?', ref, now: new Date('2026-12-02T00:00:00Z') }, { table, count: allow() }), { result: 'staged' });
  const [row] = table.rows.values();
  assert.equal(row.day, '20261202');
  assert.equal(row.expires, '20270101');
});

test('purgeQuarantine: deletes rows on their expiry day and keeps the rest; a missing table is nothing to delete', async () => {
  const table = memoryTable();
  const ref = { judge: 'pass', scores: {} };
  await Q.stageCase({ visitor: 'v', question: 'old question', ref, now: new Date('2026-11-01T00:00:00Z') }, { table, count: allow() });   // expires 20261201
  await Q.stageCase({ visitor: 'v', question: 'edge question', ref, now: new Date('2026-11-02T00:00:00Z') }, { table, count: allow() });  // expires 20261202
  await Q.stageCase({ visitor: 'v', question: 'new question', ref, now: new Date('2026-11-20T00:00:00Z') }, { table, count: allow() });
  const r = await Q.purgeQuarantine(new Date('2026-12-02T08:00:00Z'), { table });
  assert.deepEqual(r, { deleted: 2, failed: 0, done: true });
  assert.deepEqual([...table.rows.values()].map(x => x.question), ['new question']);
  const gone = { async *listEntities() { throw Object.assign(new Error('TableNotFound'), { statusCode: 404 }); } };
  assert.deepEqual(await Q.purgeQuarantine(new Date(), { table: gone }), { deleted: 0, failed: 0, done: true });
});
