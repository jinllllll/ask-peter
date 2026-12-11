// Spend controls (api/src/aoai.js, api/src/ratelimit.js): the dev-metered model client every eval, build and dev tool
// gets, its monthly cap, and the monthly hard stop. On an in-memory table, with a scripted inner client; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryTable } from './mock_helpers.mjs';

process.env.RATE_SALT ??= 'test-salt-not-a-secret';
delete process.env.DEV_MONTHLY_USD_CAP;
delete process.env.SPEND_HARD_STOP;
const A = await import('../api/src/aoai.js');
const R = await import('../api/src/ratelimit.js');

const AT = new Date('2026-12-31T23:59:00Z');
const usage = (i = 1000, o = 100, cached = 0) => ({ prompt_tokens: i, completion_tokens: o, prompt_tokens_details: { cached_tokens: cached } });
/** A scripted client: `replies` are results or errors (thrown), used in order; every request is recorded. */
function inner(replies = [{ usage: usage() }]) {
  const calls = [];
  let i = 0;
  const next = async body => { calls.push(body); const r = replies[Math.min(i++, replies.length - 1)]; if (r instanceof Error) throw r; return r; };
  return { calls, chat: { completions: { create: next } }, embeddings: { create: next }, responses: { create: next } };
}
const apiError = (status, headers = {}) => Object.assign(new Error(`HTTP ${status}`), { status, headers });
const row = (t, at = AT) => (t.row(`dev-${R.monthKey(at)}`, 'spend')?.microusd ?? 0) / 1e6;
const setup = ({ cap, replies, now = () => AT } = {}) => {
  if (cap === undefined) delete process.env.DEV_MONTHLY_USD_CAP; else process.env.DEV_MONTHLY_USD_CAP = String(cap);
  const t = memoryTable(), m = inner(replies);
  const llm = A.meteredClient(m, A.devMeter({ table: t, now }), { sleep: async () => {}, warn: () => {} });
  return { t, m, llm };
};
const chat = (over = {}) => ({ model: 'gpt-4.1-mini', max_tokens: 400, messages: [{ role: 'user', content: 'x'.repeat(3000) }], ...over });

test('a call reserves its worst case first, then settles the row to its measured cost', async () => {
  const { t, m, llm } = setup({ replies: [{ usage: usage(2000, 100, 1000) }] });
  const seen = [];
  const t2 = { ...t, updateEntity: async (...a) => { seen.push(a[0].microusd); return t.updateEntity(...a); }, createEntity: async e => { seen.push(e.microusd); return t.createEntity(e); } };
  const llm2 = A.meteredClient(m, A.devMeter({ table: t2, now: () => AT }), { sleep: async () => {} });
  await llm2.chat.completions.create(chat());
  const want = (1000 * 0.40 + 1000 * 0.10 + 100 * 1.60) / 1e6;
  assert.ok(Math.abs(row(t) - want) < 2e-6, `settled to the measured cost (${row(t)} vs ${want})`);
  assert.ok(seen[0] / 1e6 >= A.reserveUsd('chat', { ...chat(), model: 'gpt-41-mini-eval' }) - 1e-6 && seen[0] / 1e6 > want, 'the reservation (the first write) was the worst case, before the call');
  void llm;
});

test('fail closed: an unreachable meter, an invalid cap or a cap that would be passed means no call', async () => {
  const down = setup();
  down.t.down = true;
  await assert.rejects(down.llm.chat.completions.create(chat()), e => e.code === 'meter_unreachable');
  assert.equal(down.m.calls.length, 0, 'no model call without a reservation');

  for (const bad of ['-1', 'abc', 'Infinity']) {
    const s = setup({ cap: bad });
    await assert.rejects(s.llm.chat.completions.create(chat()), e => e.code === 'meter_unreachable', `cap ${bad}`);
    assert.equal(s.m.calls.length, 0);
  }

  const zero = setup({ cap: 0 });
  await assert.rejects(zero.llm.chat.completions.create(chat()), e => e.code === 'dev_cap' && /\$0\)/.test(e.message));
  assert.equal(zero.m.calls.length, 0);
  assert.equal(row(zero.t), 0, 'a refused reservation holds nothing');
});

test('the monthly cap boundary: a reservation that lands exactly on the cap goes through, one more micro-dollar does not', async () => {
  const body = { ...chat(), model: 'gpt-41-mini-eval' };
  const usd = A.reserveUsd('chat', body);
  const micro = Math.round(usd * 1e6);
  const { t, m, llm } = setup({ cap: (micro * 3) / 1e6, replies: [{ usage: null }] });   // no usage: each call stays charged at its reservation
  for (let i = 0; i < 3; i++) await llm.chat.completions.create(chat());
  assert.equal(t.row(`dev-${R.monthKey(AT)}`, 'spend').microusd, micro * 3, 'three reservations fill the cap exactly');
  await assert.rejects(llm.chat.completions.create(chat()), e => e.code === 'dev_cap');
  assert.equal(m.calls.length, 3, 'the fourth call was never made');

  const s = setup({ cap: (micro * 3 - 1) / 1e6, replies: [{ usage: null }] });
  for (let i = 0; i < 2; i++) await s.llm.chat.completions.create(chat());
  await assert.rejects(s.llm.chat.completions.create(chat()), e => e.code === 'dev_cap', 'one micro-dollar short of room');
  assert.equal(s.m.calls.length, 2);
});

test('the cap is per calendar month (UTC): a new month starts a new row', async () => {
  let now = AT;
  const { t, llm } = setup({ cap: 0.01, replies: [{ usage: null }], now: () => now });
  await llm.chat.completions.create(chat());
  now = new Date('2027-01-01T00:00:01Z');
  await llm.chat.completions.create(chat());
  assert.ok(row(t, AT) > 0 && row(t, now) > 0 && row(t, AT) === row(t, now), 'December and January each hold one call');
  assert.equal(R.monthKey(AT), '202612');
  assert.equal(R.devMonthlyCapUsd(), 0.01);
  delete process.env.DEV_MONTHLY_USD_CAP;
  assert.equal(R.devMonthlyCapUsd(), 20, 'the default cap');
});

test('failed calls: a 4xx is released, a timeout or 5xx stays charged; 429s and transient failures retry with a new reservation', async () => {
  const r400 = setup({ replies: [apiError(400)] });
  await assert.rejects(r400.llm.chat.completions.create(chat()), e => e.status === 400);
  assert.equal(row(r400.t), 0, 'a refused request is never billed');
  assert.equal(r400.m.calls.length, 1, 'a 4xx other than 429 is not retried');

  const timeout = setup({ replies: [new Error('timed out'), new Error('timed out')] });
  await assert.rejects(timeout.llm.chat.completions.create(chat()));
  const usd = A.reserveUsd('chat', { ...chat(), model: 'gpt-41-mini-eval' });
  assert.equal(timeout.m.calls.length, 2, 'one retry (maxRetries 1)');
  assert.ok(Math.abs(row(timeout.t) - 2 * usd) < 2e-6, 'both attempts stay charged at their worst case');

  const throttled = setup({ replies: [apiError(429, { 'retry-after': '1' }), apiError(429), { usage: usage(1000, 10) }] });
  await throttled.llm.chat.completions.create(chat());
  assert.equal(throttled.m.calls.length, 3);
  assert.ok(Math.abs(row(throttled.t) - (1000 * 0.40 + 10 * 1.60) / 1e6) < 2e-6, 'throttled attempts are released; only the answered call is charged');

  const aborted = setup({ replies: [new Error('aborted')] });
  const ac = new AbortController(); ac.abort();
  await assert.rejects(aborted.llm.chat.completions.create(chat(), { signal: ac.signal }));
  assert.equal(aborted.m.calls.length, 1, 'an aborted call is not retried');
});

test('dev calls only reach the eval deployments, with an output cap, never streamed, through two methods only', async () => {
  const { m, llm } = setup();
  await llm.chat.completions.create(chat({ model: 'gpt-4.1-mini' }));
  await llm.chat.completions.create(chat({ model: 'gpt-5-mini', max_tokens: undefined }));
  await llm.embeddings.create({ model: 'text-embedding-3-small', input: ['a', 'b'] });
  assert.deepEqual(m.calls.map(c => c.model), ['gpt-41-mini-eval', 'gpt-5-mini-eval', 'text-embedding-3-small'], 'production names map to the eval twins');
  assert.equal(m.calls[1].max_completion_tokens, A.DEFAULT_OUTPUT_CAP, 'a call without an output cap gets one, so its reservation bounds it');
  await assert.rejects(llm.chat.completions.create(chat({ model: 'gpt-4o' })), e => e.code === 'deployment');
  await assert.rejects(llm.chat.completions.create(chat({ model: 'toString' })), e => e.code === 'deployment');
  await assert.rejects(llm.chat.completions.create(chat({ stream: true })), e => e.code === 'stream');
  assert.equal(m.calls.length, 3);
  assert.deepEqual(Object.keys(llm).sort(), ['chat', 'embeddings']);
  assert.equal(llm.responses, undefined, 'nothing else on the client');
  assert.ok(Object.isFrozen(llm) && Object.isFrozen(llm.chat.completions), 'it can\'t be patched to reach the inner client');
});

test('getClient outside the Functions host is the metered client; the site gets the plain one, refused while the hard stop is on', async () => {
  process.env.AZURE_OPENAI_ENDPOINT ??= 'https://example.invalid';
  process.env.AZURE_OPENAI_API_KEY ??= 'not-a-key';
  process.env.RATE_STORAGE_CONNECTION_STRING = '';
  process.env.RATE_STORAGE_TABLE_URL = '';
  const dev = A.getClient();
  await assert.rejects(dev.chat.completions.create(chat()), e => e.code === 'meter_unreachable', 'no table configured: no call');
  A.declareSiteHost();
  const site = A.getClient();
  process.env.SPEND_HARD_STOP = 'on';
  await assert.rejects(site.chat.completions.create(chat()), e => e.code === 'hard_stop');
  delete process.env.SPEND_HARD_STOP;
});

test('the hard stop refuses every reservation and every live check, site and dev', async () => {
  const t = memoryTable();
  process.env.SPEND_HARD_STOP = 'on';
  try {
    assert.equal(R.hardStopped(), true);
    assert.equal(await R.reserveSpend(0.001, AT, { table: t }), false);
    assert.equal(await R.reserveDevCall(0.001, AT, { table: t }), false);
    assert.equal(await R.reserveFitRun(0.001, AT, { table: t }), false);
    assert.equal(await R.reserveMockCall(0.001, AT, { table: t }), false);
    assert.equal(await R.reserveCanaryRun(0.001, AT, { table: t }), false);
    assert.equal(await R.reserveRecorderCall(0.001, AT, { table: t }), false);
    const o = { table: t };
    for (const [name, r] of [['ask', await R.checkAndCount('203.0.113.7', AT, o)], ['canary', await R.checkAndCountCanary(AT, o)],
      ['fit', await R.checkAndCountFit('203.0.113.7', AT, o)], ['recorder', await R.checkAndCountRecorder(AT, o)],
      ['mock', await R.checkAndCountMock('203.0.113.7', AT, o)], ['mock question', await R.checkAndCountMockQuestion(AT, o)]]) {
      assert.deepEqual([r.ok, r.limit], [false, 'budget'], `${name}: the same budget answer as a spent day (recorded fallbacks)`);
    }
    assert.equal(t.rows.size, 0, 'nothing was counted or reserved');
  } finally { delete process.env.SPEND_HARD_STOP; }
  for (const v of ['', 'off', 'false', '0']) { process.env.SPEND_HARD_STOP = v; assert.equal(R.hardStopped(), false, `"${v}" is not a stop`); }
  delete process.env.SPEND_HARD_STOP;
  assert.equal(await R.reserveSpend(0.001, AT, { table: t }), true, 'cleared by hand: live again');
});
