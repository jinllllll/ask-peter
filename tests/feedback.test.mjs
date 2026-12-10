// Visitor feedback (api/src/feedback.js): the schema, same-origin JSON only, one rating per answer and one dispute per
// verdict per visitor cookie, the per-IP caps, failing closed, live-eval ratings and disputes checked against the run,
// no text stored, the quarantine hookup for Ask answers, the Lab's disputes line and the System card's counts.
// In-memory storage (tests/mock_helpers.mjs memoryTable); no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { memoryTable, ROOT } from './mock_helpers.mjs';

process.env.RATE_SALT ??= 'feedback-test-salt';
const F = await import('../api/src/feedback.js');
const { signLabelRef } = await import('../api/src/labels.js');
const { countFeedback, cookieHash, LIMITS } = await import('../api/src/ratelimit.js');
// Small caps for the tests (FEEDBACK_IP_PER_HOUR and DISPUTE_IP_PER_HOUR set these when the API starts).
Object.assign(LIMITS, { ratingsPerIpPerHour: 12, disputesPerIpPerHour: 8 });
const { questionTag } = await import('../api/src/quarantine.js');
const { disputeStats, mockHandlers } = await import('../api/src/mock/live.js');
const { feedbackCounts, disputeLine, DISPUTE_CI_MIN } = await import('../js/feedback-model.js');
const { feedbackSection } = await import('../tools/system_card.mjs');
const { promote } = await import('../tools/quarantine_lib.mjs');
const { reviewRows } = await import('../tools/list_feedback.mjs');

/** memoryTable plus the ETag-checked batch the label partition is written with. */
function txTable() {
  const t = memoryTable();
  t.submitTransaction = async actions => {
    if (t.down) throw Object.assign(new Error('503'), { statusCode: 503 });
    for (const [kind, e, , o] of actions) {
      const r = t.row(e.partitionKey, e.rowKey);
      if (kind === 'create' ? r : !r || (o?.etag && o.etag !== r.etag)) throw Object.assign(new Error('conflict'), { statusCode: kind === 'create' ? 409 : 412 });
    }
    for (const [kind, e, mode] of actions) kind === 'create' ? await t.createEntity(e) : await t.updateEntity(e, mode);
  };
  return t;
}

const RUN = 'A'.repeat(22), RUN2 = 'B'.repeat(22);
const shown = text => ({ text, released: true, withheld: false, declined: false, truncated: false, citations: [] });
const turnOf = (turn, checklist_item, answer, verdict = 'passed') => ({ turn, question: `Q${turn}?`, checklist_item, reason: '', reason_source: 'code', regenerations: 0, reasons: [], reask: false, asked: true, answer, verdict, escape: false, checked: true, ms: {}, cost: {} });
const result = (item, status, turn) => ({ item, status, turn, quote: '', failed: [] });
// An ended judge-wrong run: turn 1 asked detect (answered), turn 2 trust (withheld, not shown), turn 3 example (missed).
const ENDED = {
  v: 1, goal: 'judge-wrong', created_at: '2026-12-09T10:00:00.000Z', expires_at: Date.parse('2026-12-09T10:30:00Z'), status: 'ended', stop_reason: null, termination: 'done',
  turns: [turnOf(1, 'detect', shown('He reviews disagreements.')), turnOf(2, 'trust', { ...shown('[withheld]'), released: false, withheld: true }, 'withheld'), turnOf(3, 'example', shown('He has a website.'))],
  results: [result('detect', 'answered', 1), result('trust', 'not_shown', 2), result('example', 'missed', 3)], extra_usd: 0, lease: null, recorded: true,
};
function world({ runs = { [RUN]: ENDED }, transcripts = {}, quarantine = false } = {}) {
  const labels = txTable(), rl = memoryTable(), staged = [];
  const store = {
    async getRun(id) { if (store.down) throw new Error('down'); return runs[id] ? { state: structuredClone(runs[id]), etag: 'e' } : null; },
    async getTranscript(id) { return transcripts[id] ? structuredClone(transcripts[id]) : null; },
  };
  const h = F.feedbackHandlers({
    table: async () => labels, runs: store, now: () => Date.parse('2026-12-09T12:00:00Z'), purge: async () => {},
    count: (ip, kind, at) => countFeedback(ip, kind, at, { table: rl }),
    stage: async a => { staged.push(a); return { result: quarantine === 'limited' ? 'limited' : 'staged', limit: 'visitor', retryAfter: 60 }; },
  });
  return { h, labels, rl, store, staged };
}
const req = (body, { ip = '198.51.100.7', cookie = null, headers = {} } = {}) => new Request('http://localhost:7071/api/feedback', {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': `${ip}, 20.42.0.1`, ...(cookie ? { cookie } : {}), ...headers },
});
const cookieOf = r => r.headers['Set-Cookie']?.split(';')[0] ?? null;
const agg = (w, k) => { const { partitionKey, rowKey, etag, ...c } = w.labels.row('label', `~agg|${k}`) || {}; return c; };
const JUDGE = { scores: [{ metric: 'groundedness', score: 1, pass: true }, { metric: 'relevance', score: 0.9, pass: true }] };
const withEnv = async (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};

test('schema: fixed choices only; no free-text field, a reason only with 👎, a suggestion only with 👎, ids and verdicts checked', () => {
  const ref = signLabelRef({ judge: JUDGE });
  const ok = b => F.parseFeedback(b).item, err = b => F.parseFeedback(b).error?.error;
  assert.equal(ok({ mode: 'answer', ref, vote: 'down', reason: 'vague' }).reason, 'vague');
  assert.equal(ok({ mode: 'feedback', ref, vote: 'up' }).mode, 'answer', 'the older /api/label form');
  assert.equal(err({ mode: 'answer', ref, vote: 'up', comment: 'great' }), 'bad_field', 'no free text');
  assert.equal(err({ mode: 'turn', run_id: RUN, turn: 1, vote: 'down', note: 'x' }), 'bad_field');
  assert.equal(err({ mode: 'answer', ref, vote: 'up', reason: 'wrong' }), 'bad_reason');
  assert.equal(err({ mode: 'answer', ref, vote: 'down', reason: 'rude' }), 'bad_reason');
  assert.equal(err({ mode: 'answer', ref, vote: 'meh' }), 'bad_vote');
  assert.equal(err({ mode: 'answer', ref: { ...ref, sig: 'x'.repeat(43) }, vote: 'up' }), 'bad_ref');
  assert.equal(err({ mode: 'answer', ref, vote: 'down', question: 'Who is Peter?' }), 'bad_field', 'a question only with the opt-in');
  assert.equal(err({ mode: 'answer', ref, vote: 'down', quarantine: 'yes' }), 'bad_quarantine');
  assert.equal(err({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up', suggest: true }), 'bad_suggest');
  assert.equal(err({ mode: 'turn', run_id: 'short', turn: 1, vote: 'up' }), 'bad_run');
  assert.equal(err({ mode: 'turn', run_id: RUN, turn: 5, vote: 'up' }), 'bad_turn');
  assert.equal(err({ mode: 'dispute', run_id: RUN, turn: 1, item: 'detect', verdict: 'unscored' }), 'bad_verdict');
  assert.equal(err({ mode: 'dispute', run_id: RUN, turn: 1, item: 'De tect', verdict: 'answered' }), 'bad_item');
  assert.equal(err({ mode: 'label', vote: 'up' }), 'bad_mode');
  assert.equal(err([1, 2]), 'bad_request');
});

test('origin: cross-site, non-JSON and foreign-origin posts are refused before anything is counted or a cookie issued', async () => {
  const w = world();
  const body = { mode: 'turn', run_id: RUN, turn: 1, vote: 'up' };
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'content-type': 'text/plain' }, { origin: 'https://evil.example' }]) {
    const r = await w.h.post(req(body, { headers }));
    assert.equal(r.status, 403);
    assert.equal(r.headers['Set-Cookie'], undefined);
  }
  assert.equal((await w.h.post(req('{"mode":'))).status, 400, 'malformed JSON');
  assert.equal(w.rl.rows.size + w.labels.rows.size, 0);
});

test('one rating per answer per visitor cookie: a new vote replaces it; another cookie is another rating', async () => {
  const w = world();
  const ref = signLabelRef({ judge: JUDGE });
  const first = await w.h.post(req({ mode: 'answer', ref, vote: 'up' }));
  assert.equal(first.status, 200);
  assert.equal(first.jsonBody.stored, 'new');
  const cookie = cookieOf(first);
  assert.match(cookie, /^__Secure-vid=/, 'a cookie-less request is issued the visitor cookie');
  const again = { mode: 'answer', ref, vote: 'down', reason: 'wrong' };
  assert.equal((await w.h.post(req(again, { cookie }))).jsonBody.stored, 'changed');
  const same = await w.h.post(req(again, { cookie }));
  assert.equal(same.jsonBody.stored, 'same');
  assert.equal(same.headers['Set-Cookie'], undefined, 'a visitor with the cookie is not issued another');
  assert.deepEqual(agg(w, 'feedback'), { up: 0, down: 1, wrong: 1, unanswered: 0, vague: 0, suggested: 0 });
  assert.equal((await w.h.post(req({ mode: 'answer', ref, vote: 'down', reason: 'vague' }, { cookie }))).jsonBody.stored, 'changed');
  assert.equal((await w.h.post(req({ mode: 'answer', ref, vote: 'up' }))).jsonBody.stored, 'new', 'another visitor');
  assert.deepEqual(agg(w, 'feedback'), { up: 1, down: 1, wrong: 0, unanswered: 0, vague: 1, suggested: 0 });
  const rows = [...w.labels.rows.values()].filter(r => r.rowKey.startsWith('fb-'));
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.rowKey.startsWith(`fb-${ref.rid}.1~`)), 'keyed by run id and turn');
  assert.deepEqual(Object.keys(agg(w, 'day|20261209-feedback')).sort(), ['down', 'suggested', 'unanswered', 'up', 'vague', 'wrong']);
});

test('per-IP caps: FEEDBACK_IP_PER_HOUR ratings and DISPUTE_IP_PER_HOUR disputes an hour, whatever cookies are shown', async () => {
  const w = world();
  const ip = '203.0.113.50';
  for (let i = 0; i < 12; i++) assert.equal((await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }, { ip }))).status, 200);
  const over = await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }, { ip }));
  assert.equal(over.status, 429);
  assert.equal(over.jsonBody.limit, 'network');
  assert.ok(Number(over.headers['Retry-After']) > 0);
  assert.equal((await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }, { ip: '203.0.113.51' }))).status, 200, 'another address');
  const d = { mode: 'dispute', run_id: RUN, turn: 1, item: 'detect', verdict: 'answered' };
  for (let i = 0; i < 8; i++) assert.equal((await w.h.post(req(d, { ip }))).status, 200, 'disputes have their own bucket');
  assert.equal((await w.h.post(req(d, { ip }))).status, 429);
});

test('fails closed: storage, the counters or the run store unreachable is a 503 with nothing stored and no cookie', async () => {
  const w = world();
  w.labels.down = true;
  const r1 = await w.h.post(req({ mode: 'answer', ref: signLabelRef({ judge: JUDGE }), vote: 'up' }));
  assert.equal(r1.status, 503);
  assert.equal(r1.headers['Set-Cookie'], undefined);
  w.labels.down = false;
  w.rl.down = true;
  assert.equal((await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }))).status, 503);
  w.rl.down = false;
  w.store.down = true;
  assert.equal((await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }))).status, 503);
  assert.equal([...w.labels.rows.keys()].filter(k => !k.includes('~agg')).length, 0);
  await withEnv({ RATE_SALT: '' }, async () => {
    delete process.env.RATE_SALT;
    assert.equal((await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 1, vote: 'up' }))).status, 503, 'no secret, no cookie or pseudonym');
  });
});

test('live-eval turns: the run must exist and the turn must have been released; the transcript stands in once the row is gone', async () => {
  const active = { ...structuredClone(ENDED), status: 'active', recorded: false, results: null };
  active.turns.push({ ...turnOf(4, 'trust', null), answer: null, checked: false });
  const w = world({ runs: { [RUN]: active }, transcripts: { [RUN2]: { v: 1, status: 'ended', turns: ENDED.turns.map(t => ({ ...t, answer: { text: t.answer.text, released: t.answer.released, withheld: t.answer.withheld, error: null } })), results: ENDED.results } } });
  const rate = (run_id, turn) => w.h.post(req({ mode: 'turn', run_id, turn, vote: 'down', reason: 'unanswered' }));
  assert.equal((await rate('C'.repeat(22), 1)).jsonBody.error, 'run_not_found');
  assert.equal((await rate(RUN, 2)).jsonBody.error, 'not_released', 'a withheld turn');
  const pending = await rate(RUN, 4);
  assert.equal(pending.status, 409);
  assert.equal(pending.jsonBody.error, 'answer_pending', 'asked, answer not recorded yet');
  assert.equal((await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 4, vote: 'up' }))).jsonBody.error, 'answer_pending');
  const ok = await rate(RUN, 1);
  assert.equal(ok.status, 200);
  assert.equal((await rate(RUN2, 3)).status, 200, 'from the transcript');
  assert.equal((await rate(RUN2, 4)).jsonBody.error, 'bad_turn');
  const row = [...w.labels.rows.values()].find(r => r.rowKey.startsWith(`fbt-${RUN}.1~`));
  assert.equal(row.verdict, 'passed');
  assert.deepEqual(agg(w, 'feedback-live'), { up: 0, down: 2, wrong: 0, unanswered: 2, vague: 0, suggested: 0 });
});

test('disputes: once the run ends, on the last turn that asked the item, with its verdict; one per verdict per cookie', async () => {
  const reasked = structuredClone(ENDED);
  reasked.turns.push(turnOf(4, 'trust', shown('He promotes on agreement.')));
  reasked.turns[3].reask = true;
  reasked.results[1] = result('trust', 'answered', 4);
  const active = { ...structuredClone(ENDED), status: 'active' };
  const w = world({ runs: { [RUN]: ENDED, [RUN2]: reasked, ['C'.repeat(22)]: active } });
  const d = (over, o) => w.h.post(req({ mode: 'dispute', run_id: RUN, turn: 1, item: 'detect', verdict: 'answered', ...over }, o));
  assert.equal((await d({ run_id: 'C'.repeat(22) })).jsonBody.error, 'run_active');
  assert.equal((await d({ item: 'trust' })).jsonBody.error, 'wrong_item');
  assert.equal((await d({ verdict: 'missed' })).jsonBody.error, 'wrong_verdict');
  assert.equal((await d({ turn: 4 })).jsonBody.error, 'bad_turn');
  assert.equal((await d({ run_id: RUN2, turn: 2, item: 'trust', verdict: 'not_shown' })).jsonBody.error, 'superseded', 'a later turn re-asked it');
  assert.equal((await d({ run_id: RUN2, turn: 4, item: 'trust', verdict: 'answered' })).status, 200);
  const first = await d({ run_id: RUN, turn: 2, item: 'trust', verdict: 'not_shown' }, { ip: '192.0.2.10' });
  assert.equal(first.jsonBody.stored, 'new');
  assert.match(first.jsonBody.message, /never changed automatically/);
  const cookie = cookieOf(first);
  assert.equal((await d({ run_id: RUN, turn: 2, item: 'trust', verdict: 'not_shown' }, { cookie, ip: '192.0.2.10' })).jsonBody.stored, 'same');
  assert.equal((await d({ run_id: RUN, turn: 2, item: 'trust', verdict: 'not_shown' }, { ip: '192.0.2.11' })).jsonBody.stored, 'new', 'another visitor');
  assert.deepEqual(agg(w, 'disputes'), { n: 3, verdicts: 2, answered: 1, missed: 0, not_shown: 1 }, 'two visitors on one verdict count it once');
  const mark = w.labels.row('label', `dv-${RUN}.trust`);
  assert.deepEqual([mark.turn, mark.verdict, mark.n], [2, 'not_shown', 2]);
  assert.deepEqual(ENDED.results[1], result('trust', 'not_shown', 2), 'the verdict itself is untouched');
});

test('no text stored: rows hold fixed words, counts and pseudonyms, never the question, the cookie id or the address', async () => {
  const SENTINEL = 'Did Peter build PLATYPUS-7 at jane@example.com?';
  await withEnv({ QUARANTINE_ENABLED: 'true' }, async () => {
    const w = world();
    const ref = signLabelRef({ judge: JUDGE, question: SENTINEL });
    const r = await w.h.post(req({ mode: 'answer', ref, vote: 'down', reason: 'wrong', quarantine: true, question: SENTINEL }, { ip: '198.51.100.99' }));
    assert.equal(r.status, 200, JSON.stringify(r.jsonBody));
    await w.h.post(req({ mode: 'turn', run_id: RUN, turn: 3, vote: 'down', reason: 'vague', suggest: true }, { ip: '198.51.100.99' }));
    await w.h.post(req({ mode: 'dispute', run_id: RUN, turn: 3, item: 'example', verdict: 'missed' }, { ip: '198.51.100.99' }));
    const cookieId = decodeURIComponent(cookieOf(r).split('=')[1]).split('.')[0];
    const flat = JSON.stringify([...w.labels.rows.values()]);
    for (const bad of ['PLATYPUS', 'jane', '198.51.100', cookieId, cookieHash(cookieId), 'Q3?', 'He has a website']) assert.ok(!flat.includes(bad), `${bad} is stored`);
    const allowed = { feedback: ['vote', 'reason', 'suggest', 'day', 'judge'], 'feedback-turn': ['vote', 'reason', 'suggest', 'day', 'verdict'], dispute: ['turn', 'item', 'verdict', 'day'],
      'dispute-verdict': ['run_id', 'turn', 'item', 'verdict', 'n', 'day'], suggestion: ['run_id', 'turn', 'verdict', 'n', 'day'] };
    for (const row of w.labels.rows.values()) {
      if (row.rowKey.startsWith('~agg|')) { assert.ok(Object.entries(row).every(([k, v]) => ['partitionKey', 'rowKey', 'etag'].includes(k) || Number.isInteger(v)), row.rowKey); continue; }
      const { partitionKey, rowKey, etag, mode, ...rest } = row;
      assert.deepEqual(Object.keys(rest).sort(), [...allowed[mode]].sort(), `${mode} row fields`);
      assert.ok(['', 'wrong', 'unanswered', 'vague', undefined].includes(rest.reason));
    }
    assert.equal(w.staged[0].question, SENTINEL, 'the opted-in question goes only to the quarantine pipeline (scrubbed there)');
  });
});

test('quarantine hookup: "Suggest this as a test case" on an Ask 👎 is the existing pipeline, under its rules', async () => {
  const q = 'Has Peter shipped an eval platform?';
  await withEnv({ QUARANTINE_ENABLED: 'true' }, async () => {
    const w = world();
    const ref = signLabelRef({ judge: JUDGE, question: q });
    assert.equal(ref.qh, questionTag(q));
    const body = { mode: 'answer', ref, vote: 'down', reason: 'unanswered', quarantine: true, question: q };
    assert.equal((await w.h.post(req({ ...body, question: 'Something else?' }))).jsonBody.error, 'question_mismatch');
    assert.equal((await w.h.post(req({ ...body, vote: 'up', reason: undefined }))).jsonBody.error, 'bad_quarantine');
    const r = await w.h.post(req(body));
    assert.equal(r.status, 200);
    assert.deepEqual(r.jsonBody.quarantine, { kept: true, days: 30 });
    assert.equal(w.staged.length, 1);
    assert.deepEqual([w.staged[0].question, w.staged[0].ref.rid], [q, ref.rid]);
    assert.match(w.staged[0].visitor, /^[0-9a-f]{32}$/, 'its per-visitor cap is the daily IP hash, as before');
    const cookie = cookieOf(r);
    await w.h.post(req(body, { cookie }));
    assert.equal(agg(w, 'feedback').suggested, 1, 'a suggestion counts once per rating');
    const lim = world({ quarantine: 'limited' });
    const over = await lim.h.post(req(body));
    assert.equal(over.status, 429);
    assert.equal(over.jsonBody.error, 'quarantine_limited');
    assert.equal(over.jsonBody.stored, 'new', 'the vote is still saved');
    assert.equal(agg(lim, 'feedback').suggested, 0);
  });
  const off = world();
  const r = await off.h.post(req({ mode: 'answer', ref: signLabelRef({ judge: JUDGE }), vote: 'down', quarantine: true, question: q }));
  assert.equal(r.jsonBody.error, 'quarantine_disabled', 'off unless QUARANTINE_ENABLED=true');
  assert.equal(off.staged.length, 0);
});

test('live-eval suggestions: one row per suggested turn, naming the run and turn, for local review', async () => {
  const w = world();
  const s = { mode: 'turn', run_id: RUN, turn: 1, vote: 'down', suggest: true };
  const a = await w.h.post(req(s));
  assert.equal(a.jsonBody.suggested, true);
  await w.h.post(req(s, { cookie: cookieOf(a) }));
  await w.h.post(req(s, { ip: '192.0.2.77' }));
  const sg = w.labels.row('label', `sg-${RUN}.1`);
  assert.deepEqual([sg.run_id, sg.turn, sg.n, sg.verdict], [RUN, 1, 2, 'passed']);
  assert.equal(agg(w, 'feedback-live').suggested, 2);
  const review = reviewRows([...w.labels.rows.values()]);
  assert.deepEqual(review.suggestions.map(x => [x.run_id, x.turn, x.visitors]), [[RUN, 1, 2]]);
  assert.ok(!JSON.stringify(review).includes('~'), 'the review never lists a per-visitor row');
});

test('the Lab line: k disputed of n scored verdicts, the interval only from 10 disputes; /api/mock/stats carries it', async () => {
  const recs = [{ outcome: 'all_answered', answered: 3, missed: 0, not_shown: 0 }, { outcome: 'some_missed', answered: 1, missed: 1, not_shown: 1 }, { outcome: 'stopped', answered: 1, missed: 0, not_shown: 0, unscored: 2 }, { outcome: 'bogus', answered: 9 }];
  const d = disputeStats({ verdicts: 2 }, recs);
  assert.deepEqual([d.k, d.n], [2, 7]);
  assert.equal(disputeStats({ verdicts: 99 }, recs).k, 7, 'never more than the verdicts');
  assert.equal(disputeLine(d), 'Visitors disagreed with the goal checker on 2 of 7 verdicts');
  const nine = disputeStats({ verdicts: DISPUTE_CI_MIN - 1 }, Array(20).fill({ outcome: 'all_answered', answered: 3 }));
  assert.equal(disputeLine(nine), 'Visitors disagreed with the goal checker on 9 of 60 verdicts', 'no CI below 10');
  assert.match(disputeLine(disputeStats({ verdicts: DISPUTE_CI_MIN }, Array(20).fill({ outcome: 'all_answered', answered: 3 }))), /^Visitors disagreed with the goal checker on 10 of 60 verdicts \(17%, 95% CI 9–28%\)$/);
  assert.equal(disputeLine(null), null);
  const h = mockHandlers({ store: { listOutcomes: async () => recs }, disputes: async () => ({ verdicts: 2 }), enabled: () => true });
  const r = await h.stats(new Request('http://localhost/api/mock/stats'));
  assert.deepEqual([r.jsonBody.disputes.k, r.jsonBody.disputes.n], [2, 7]);
  const down = mockHandlers({ store: { listOutcomes: async () => recs }, disputes: async () => { throw new Error('down'); }, enabled: () => true });
  const r2 = await down.stats(new Request('http://localhost/api/mock/stats'));
  assert.equal(r2.status, 200);
  assert.equal(r2.jsonBody.disputes, null, 'the run numbers still show');
});

test('System card counts: rated, the 👍 rate with n and suggested from the API; accepted generated from evals/cases.json', () => {
  const cal = { feedback: { up: 6, down: 2, suggested: 1 }, feedback_live: { up: 1, down: 1, suggested: 2 } };
  assert.deepEqual(feedbackCounts(cal, 3).map(l => [l.key, l.value]), [['rated', '10'], ['up', '70% (n = 10)'], ['suggested', '3'], ['accepted', '3']]);
  assert.deepEqual(feedbackCounts({}, undefined).map(l => l.value), ['0', '— (n = 0)', '0', '—']);
  const dir = join(ROOT, 'tests', `.tmp-feedback-${process.pid}`);
  mkdirSync(join(dir, 'evals'), { recursive: true });
  try {
    const doc = { cases: [
      { id: 'q-a', quarantine: { source: 'visitor-feedback', since: '2026-12-01', expires: '2026-12-31', owner: 'peter' } },
      { id: 'q-b', origin: 'live-eval' }, { id: 'q-c', quarantine: { source: 'challenge' } }, { id: 'reg' },
    ] };
    writeFileSync(join(dir, 'evals', 'cases.json'), JSON.stringify(doc));
    assert.equal(feedbackSection(new URL(`file:///${dir.replace(/\\/g, '/')}/`)).accepted, 2);
    const promoted = promote(doc, ['q-a']).cases[0];
    assert.deepEqual(promoted, { id: 'q-a', origin: 'visitor-feedback' }, 'a promoted case keeps where it came from');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
