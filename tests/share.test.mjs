import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RATE_SALT = 'test-salt-not-a-secret';
const S = await import('../api/src/share.js');
const { shareSnapshot, scrubQuestion, scrubDetails, scrubEchoes, clampDays, newId, tokenHash, signShareRef, verifyShareRef, networkKey, shareOffer, shareHandlers, tableStore, shareable, REF_TTL_MS, ID_RE } = S;

/* ---------------- a run with everything a share must never carry ---------------- */

const CANARY = {
  draft: 'DRAFT-CANARY-31', removed: 'REMOVED-CANARY-32', rationale: 'RATIONALE-CANARY-33', claim: 'CLAIM-CANARY-34',
  rawArgs: 'RAWARGS-CANARY-35', judgeIn: 'JUDGEINPUT-CANARY-36', tx: 'TRANSCRIPT-CANARY-37', invalid: 'INVALIDCITE-CANARY-38',
};
const RELEASED = 'Peter leads AI evaluation for Copilot Studio [ms-copilot-studio].';
const runEvents = () => [
  { seq: 0, type: 'server', t_ms: 0, latency_ms: 0, agent_start_ms: 30.2, phases: [{ name: 'rate_limit', t_ms: 1, latency_ms: 12 }, { name: 'spend_reservation', t_ms: 13, latency_ms: 9 }, { name: CANARY.rawArgs, t_ms: 1, latency_ms: 1 }] },
  { seq: 1, type: 'meta', t_ms: 0, latency_ms: 0, mode: 'live', model: 'gpt-4.1-mini', judge_model: 'gpt-5-mini', judge_version: 'v4', max_steps: 5, prices: { x: 1 }, started_at: '2026-12-02T10:00:00.000Z', question: CANARY.draft },
  { seq: 2, type: 'plan', t_ms: 2, latency_ms: 0, step: 0, model: 'router', tokens: null, routed: 'impact', summary: 'Router (code, no model call): impact question.' },
  { seq: 3, type: 'tool_call', t_ms: 3, latency_ms: 0, step: 1, call_id: 'call_1', tool: 'search_work', args: { query: 'evaluation +1 other', limit: 5, raw: CANARY.rawArgs }, arguments: `{"query":"${CANARY.rawArgs}"}` },
  { seq: 4, type: 'tool_result', t_ms: 3, latency_ms: 1.5, step: 1, call_id: 'call_1', tool: 'search_work', ok: true, bytes: 900,
    result: { terms: ['evaluation'], total_matches: 2, hits: [{ id: 'ms-copilot-studio', title: 'Copilot Studio', summary: `long text ${CANARY.rawArgs}`, matched_terms: [CANARY.rawArgs] }] } },
  { seq: 5, type: 'tool_call', t_ms: 4, latency_ms: 0, step: 1, call_id: 'call_2', tool: CANARY.rawArgs, args: { id: `<b>${CANARY.rawArgs}</b>` } },
  { seq: 6, type: 'answer', t_ms: 5, latency_ms: 800, step: 2, model: 'gpt-4.1-mini', tokens: { in: 900, out: 40 }, text: RELEASED, raw: CANARY.draft, draft: CANARY.draft,
    citations: ['ms-copilot-studio'], invalid_citations: [CANARY.invalid], released: true, withheld: false, ai_generated: true, generator: 'gpt-4.1-mini', finish_reason: 'stop', logprobs: [CANARY.draft] },
  { seq: 7, type: 'judge', t_ms: 806, latency_ms: 2100, evaluator: 'llm-judge (gpt-5-mini) + citation check', model: 'gpt-5-mini', tokens: { in: 2000, out: 300 }, judge_version: 'v4',
    gate: { passed: true, redacted: true, reason: 'released after removing 1 unsupported sentence', removed_count: 1, judge_removed: 1, removed: [CANARY.removed], released_text: `${RELEASED} ${CANARY.removed}` },
    unsupported_claims: [CANARY.claim], claims: [{ quote: CANARY.claim }], grounding: [{ quote: CANARY.claim }], unsupported_count: 1, confidence: { least: CANARY.draft },
    alignment: { claims: 2, supported: 1, aligned: 1, unaligned: 0, rate: 1 }, label_ref: { sig: CANARY.rationale },
    scores: [{ metric: 'groundedness', kind: 'llm', score: 1, threshold: 0.7, pass: true, draft_score: 0.6, rationale: CANARY.rationale },
      { metric: 'relevance', kind: 'llm', score: 0.9, threshold: 0.7, pass: true, rationale: CANARY.rationale },
      { metric: 'citations', kind: 'code', score: 1, threshold: 1, pass: true, rationale: CANARY.rationale }],
    phases: [{ name: 'chat', t_ms: 806, latency_ms: 2000 }, { name: 'claim_check', t_ms: 2806, latency_ms: 1 }, { name: 'alignment', t_ms: 2807, latency_ms: 2 }, { name: 'gate', t_ms: 2809, latency_ms: 1 }] },
  { seq: 8, type: 'transcript', t_ms: 2810, agent: [{ role: 'assistant', content: CANARY.tx }], judge: [{ role: 'user', content: CANARY.judgeIn }] },
  { type: 'share', ref: { sig: CANARY.rationale } },
];

test('shareSnapshot: only allowlisted fields pass; drafts, removed text, rationales, claims and raw args never do', () => {
  const snap = shareSnapshot([...runEvents(), { type: 'error', message: CANARY.draft }]);
  const raw = JSON.stringify(snap);
  for (const [k, c] of Object.entries(CANARY)) assert.ok(!raw.includes(c), `${k} leaked into the snapshot: ${raw}`);
  for (const f of ['"rationale"', '"removed"', '"released_text"', '"unsupported_claims"', '"claims"', '"grounding"', '"confidence"', '"label_ref"', '"invalid_citations"', '"prices"', '"arguments"', '"summary":"long']) {
    assert.ok(!raw.includes(f), `${f} is in the snapshot`);
  }
  assert.deepEqual(snap.map(e => e.type), ['server', 'meta', 'plan', 'tool_call', 'tool_result', 'tool_call', 'answer', 'judge'], 'transcript, share and error events are dropped');
  const answer = snap.find(e => e.type === 'answer');
  assert.equal(answer.text, RELEASED, 'the answer is the released text the event carried');
  assert.deepEqual(answer.citations, ['ms-copilot-studio']);
  const judge = snap.find(e => e.type === 'judge');
  assert.deepEqual(judge.gate, { passed: true, reason: 'released after removing 1 unsupported sentence', redacted: true, removed_count: 1, judge_removed: 1 });
  assert.deepEqual(judge.scores[0], { metric: 'groundedness', kind: 'llm', score: 1, threshold: 0.7, pass: true, draft_score: 0.6 });
  assert.deepEqual(judge.alignment, { supported: 1, aligned: 1, unaligned: 0 });
  assert.deepEqual(judge.phases.map(p => p.name), ['chat', 'claim_check', 'alignment', 'gate'], 'timings for the waterfall stay');
  assert.deepEqual(snap[0].phases.map(p => p.name), ['rate_limit', 'spend_reservation']);
  const calls = snap.filter(e => e.type === 'tool_call');
  assert.deepEqual(calls[0].args, { query: 'evaluation +1 other', limit: 5 }, 'the shown arguments, not the raw ones');
  assert.equal(calls[1].tool, undefined, 'a tool name that is not a known tool is dropped');
  assert.deepEqual(calls[1].args, {}, 'an id that is not an entry id is dropped');
  assert.deepEqual(snap.find(e => e.type === 'tool_result').result, { entries: [{ id: 'ms-copilot-studio', title: 'Copilot Studio' }], total_matches: 2 });
  assert.equal(snap.find(e => e.type === 'meta').question, undefined);
});

test('shareable: only a released, model-written answer', () => {
  const ev = runEvents();
  assert.equal(shareable(ev), true);
  const set = (f) => { const x = structuredClone(ev); f(x); return shareable(x); };
  assert.equal(set(x => { x.find(e => e.type === 'judge').gate.passed = false; }), false, 'withheld');
  assert.equal(set(x => { x.find(e => e.type === 'judge').gate.declined = true; }), false, 'canned decline');
  assert.equal(set(x => { x.find(e => e.type === 'answer').ai_generated = false; }), false, 'fixed reply');
  assert.equal(set(x => { x.find(e => e.type === 'answer').released = false; }), false);
  assert.equal(set(x => { x.push({ type: 'error' }); }), false, 'error');
  assert.equal(shareable([]), false);
});

test('one verdict rule: "Judge passed" only when the gate released the draft unchanged and every gating metric passed', async () => {
  const { gateVerdict, VERDICTS } = await import('../js/verdict.js');
  const metrics = ['groundedness', 'relevance', 'citations'];
  const gates = {
    plain: { passed: true, reason: 'all checks passed' },
    edited: { passed: true, redacted: true, removed_count: 1, judge_removed: 1, reason: 'released after removing 1 unsupported sentence' },
    declined: { passed: true, declined: true, reason: 'the draft repeated a claim only the question made, so the fixed reply was shown instead' },
    legacyFlag: { passed: true, flagged: true, reason: 'released with a flag: low relevance, no unsupported claims' },
    withheld: { passed: false, reason: 'the relevance check failed' },
    missing: undefined,
  };
  let n = 0;
  for (let mask = 0; mask < 8; mask++) {
    const scores = metrics.map((metric, i) => ({ metric, kind: 'llm', score: mask & (1 << i) ? 0.2 : 1, threshold: 0.7, pass: !(mask & (1 << i)) }));
    const allPass = scores.every(x => x.pass);
    for (const [name, gate] of Object.entries(gates)) {
      const judge = { type: 'judge', scores, ...(gate ? { gate } : {}) };
      const v = gateVerdict(judge);
      const said = VERDICTS[v].tag + VERDICTS[v].label;
      assert.equal(/Judge passed/.test(said), allPass && name === 'plain', `${name}, failed mask ${mask}: ${v}`);
      if (gate?.passed && !gate.declined && !allPass) assert.equal(v, 'flagged', `${name}, mask ${mask}: a failed metric next to a released draft is never "passed" or "edited"`);
      // The API labels a share with the same rule.
      const api = S.verdictOf([judge]);
      assert.equal(api, v, `${name}, mask ${mask}: api ${api} vs page ${v}`);
      n++;
    }
  }
  assert.equal(n, 48);
});

test('scrubQuestion: emails, phone numbers, links and @handles are removed; years and ordinary numbers stay', () => {
  const q = scrubQuestion('Email me at jane.doe+jobs@example.co.uk or call +1 (425) 555-0100, see https://x.dev/a?b=1 and www.foo.com, ping @jane_d. Also peterjin.dev/resume');
  assert.equal(q, 'Email me at [email removed] or call [phone removed], see [link removed] and [link removed], ping [handle removed]. Also [link removed]');
  assert.equal(scrubQuestion('What did Peter do 2019-2023 and in 2024? 230,000 orgs, 90% of the Fortune 500'), 'What did Peter do 2019-2023 and in 2024? 230,000 orgs, 90% of the Fortune 500');
  assert.equal(scrubQuestion('Call 425.555.0100 or 4255550100'), 'Call [phone removed] or [phone removed]');
  assert.equal(scrubQuestion('Is he on GitHub as @jinllllll?'), 'Is he on GitHub as [handle removed]?');
  assert.equal(scrubQuestion('Does he know C# and Node.js?'), 'Does he know C# and Node.js?');
  assert.equal(scrubQuestion('x'.repeat(400)).length, 300);
});

test('ids and delete tokens: 128-bit, base64url, distinct; only a hash of the token is kept', () => {
  const ids = new Set(Array.from({ length: 200 }, newId));
  assert.equal(ids.size, 200);
  for (const id of ids) { assert.match(id, ID_RE); assert.equal(Buffer.from(id, 'base64url').length, 16); }
  const t = newId();
  assert.match(tokenHash(t), /^[0-9a-f]{64}$/);
  assert.notEqual(tokenHash(t), t);
});

test('clampDays: 30 by default, 1–90, null for a non-number', () => {
  assert.equal(clampDays(undefined), 30);
  assert.equal(clampDays(null), 30);
  assert.equal(clampDays(7), 7);
  assert.equal(clampDays(0), 1);
  assert.equal(clampDays(-5), 1);
  assert.equal(clampDays(365), 90);
  assert.equal(clampDays(2.6), 3);
  assert.equal(clampDays('30'), null);
  assert.equal(clampDays(NaN), null);
});

test('share references: signed for one visitor network, expire after 15 minutes, can\'t be altered', () => {
  const now = Date.UTC(2026, 11, 2, 12);
  const ref = signShareRef({ rid: newId(), exp: now + REF_TTL_MS, ip: '203.0.113.7' });
  assert.deepEqual(Object.keys(ref), ['v', 'rid', 'exp', 'sig']);
  assert.ok(!JSON.stringify(ref).includes('203.0.113'), 'no IP or bucket in the reference');
  assert.equal(verifyShareRef(ref, '203.0.113.7', now).rid, ref.rid);
  assert.equal(verifyShareRef(ref, '203.0.113.8', now).rid, ref.rid, 'the same /24: a NAT pool gave this visitor another address');
  assert.equal(verifyShareRef(ref, '203.0.114.7', now).error, 'bad_ref', 'another network');
  assert.equal(verifyShareRef(ref, '198.51.100.7', now).error, 'bad_ref', 'another visitor elsewhere');
  assert.equal(verifyShareRef({ ...ref, exp: ref.exp + 1000 }, '203.0.113.7', now).error, 'bad_ref', 'a longer expiry breaks the signature');
  assert.equal(verifyShareRef({ ...ref, rid: newId() }, '203.0.113.7', now).error, 'bad_ref', 'another run');
  assert.equal(verifyShareRef({ ...ref, sig: ref.sig.slice(1) }, '203.0.113.7', now).error, 'bad_ref');
  assert.equal(verifyShareRef(ref, '203.0.113.7', ref.exp + 1).error, 'expired');
  assert.equal(verifyShareRef('nope', '203.0.113.7', now).error, 'bad_ref');
  const far = signShareRef({ rid: newId(), exp: now + 3 * REF_TTL_MS, ip: '203.0.113.7' });
  assert.equal(verifyShareRef(far, '203.0.113.7', now).error, 'bad_ref', 'a reference may not outlive 15 minutes');
  // Issued just before midnight UTC, redeemed just after: the visitor's daily hash is the one from the day it was issued.
  const late = Date.UTC(2026, 11, 2, 23, 59);
  const r2 = signShareRef({ rid: newId(), exp: late + REF_TTL_MS, ip: '203.0.113.7' });
  assert.ok(verifyShareRef(r2, '203.0.113.7', late + 5 * 60000).rid);
});

/* ---------------- handlers over an in-memory table ---------------- */

class FakeTable {
  constructor() { this.rows = new Map(); this.n = 0; this.reads = 0; }
  key(pk, rk) { return `${pk}\u0000${rk}`; }
  async getEntity(pk, rk) { this.reads++; const r = this.rows.get(this.key(pk, rk)); if (!r) throw Object.assign(new Error('nf'), { statusCode: 404 }); return { ...r }; }
  async createEntity(e) { const k = this.key(e.partitionKey, e.rowKey); if (this.rows.has(k)) throw Object.assign(new Error('c'), { statusCode: 409 }); this.rows.set(k, { ...e, etag: `e${++this.n}` }); }
  async deleteEntity(pk, rk, opts) {
    const k = this.key(pk, rk); const r = this.rows.get(k);
    if (!r) throw Object.assign(new Error('nf'), { statusCode: 404 });
    if (opts?.etag && opts.etag !== r.etag) throw Object.assign(new Error('pc'), { statusCode: 412 });
    this.rows.delete(k);
  }
  async *listEntities({ queryOptions }) {
    const pk = queryOptions.filter.match(/PartitionKey eq '([^']+)'/)[1];
    for (const r of [...this.rows.values()]) if (r.partitionKey === pk) yield { ...r };
  }
  of(pk) { return [...this.rows.values()].filter(r => r.partitionKey === pk); }
}

const IP = '198.51.100.23';
const req = (method, { url = 'http://x/api/share', body, headers = {}, id } = {}) => {
  const r = new Request(url, { method, headers: { 'x-forwarded-for': `${IP}, 20.42.0.1`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  r.params = id === undefined ? {} : { id };
  return r;
};
const post = body => req('POST', { body, headers: { 'content-type': 'application/json' } });

function setup({ enabled = true, now = Date.UTC(2026, 11, 2, 12), caps = {} } = {}) {
  process.env.SHARE_ENABLED = enabled ? 'true' : 'false';
  const fake = new FakeTable();
  const store = tableStore(async () => fake);
  const clock = { t: now };
  const counts = { create: 0, read: 0 };
  const count = {
    create: async () => (++counts.create > (caps.create ?? 5) ? { ok: false, limit: 'visitor', retryAfter: 600 } : { ok: true }),
    read: async () => (++counts.read > (caps.read ?? 60) ? { ok: false, limit: 'visitor', retryAfter: 60 } : { ok: true }),
  };
  const h = shareHandlers({ store, count, now: () => clock.t });
  const offer = (events = runEvents()) => shareOffer({ question: 'What does he do? Can I mail a@b.io?', events, ip: IP, store, now: clock.t });
  return { fake, store, clock, counts, h, offer };
}

test('shareOffer: off by default; a released run is stored for 15 minutes with a scrubbed question and offered with a preview', async () => {
  delete process.env.SHARE_ENABLED;
  const fake = new FakeTable();
  assert.equal(await shareOffer({ question: 'q', events: runEvents(), ip: IP, store: tableStore(async () => fake) }), null, 'no SHARE_ENABLED, no offer');
  assert.equal(fake.rows.size, 0, 'and nothing stored');
  const s = setup();
  const o = await s.offer();
  assert.equal(o.type, 'share');
  assert.equal(o.preview.question, 'What does he do? Can I mail [email removed]?');
  assert.equal(o.preview.answer, RELEASED);
  assert.equal(o.preview.verdict, 'edited');
  const [row] = s.fake.of('run');
  assert.equal(row.rowKey, o.ref.rid);
  assert.equal(row.exp.getTime(), s.clock.t + REF_TTL_MS);
  assert.equal(Object.keys(row).filter(k => !['partitionKey', 'rowKey', 'etag'].includes(k)).sort().join(), 'exp,question,snapshot', 'no visitor hash or IP in the run row');
  for (const c of Object.values(CANARY)) assert.ok(!JSON.stringify(row).includes(c) && !JSON.stringify(o).includes(c), `${c} stored or offered`);
  const withheld = runEvents().map(e => (e.type === 'judge' ? { ...e, gate: { passed: false, reason: 'the groundedness check failed' } } : e));
  assert.equal(await s.offer(withheld), null, 'a withheld run is not offered');
});

test('scrubEchoes and shareOffer: a plan summary or answer that echoes the visitor\'s contact details is scrubbed; the answer\'s own links stay', async () => {
  const s = setup();
  const question = 'Can Peter email jane@x.com or call +1 206 555 0100 about https://jane.dev/cv?';
  const events = runEvents().map(e => {
    if (e.type === 'plan') return { ...e, summary: 'Look up how to reach jane@x.com and +1 206 555 0100.' };
    if (e.type === 'answer') return { ...e, text: 'I can\'t contact JANE@X.COM or open https://jane.dev/cv. His code is at https://github.com/jinllllll.' };
    return e;
  });
  const o = await shareOffer({ question, events, ip: IP, store: s.store, now: s.clock.t });
  const snap = JSON.parse(s.fake.of('run')[0].snapshot).events;
  const plan = snap.find(e => e.type === 'plan');
  assert.equal(plan.summary, 'Look up how to reach [email removed] and [phone removed].');
  const answer = snap.find(e => e.type === 'answer');
  assert.equal(answer.text, 'I can\'t contact [email removed] or open [link removed]. His code is at https://github.com/jinllllll.');
  assert.equal(o.preview.answer, answer.text, 'the preview is what gets published');
  assert.equal(o.preview.question, 'Can Peter email [email removed] or call [phone removed] about [link removed]?');
  for (const leak of ['jane@x.com', 'JANE@X.COM', '206 555 0100', 'jane.dev']) {
    assert.ok(!JSON.stringify(s.fake.of('run')).includes(leak) && !JSON.stringify(o).includes(leak), `${leak} stored or offered`);
  }
  const { found } = scrubDetails('ping @jane_d');
  assert.equal(scrubEchoes('Ask @jane_d, not @jane_doe or mail@jane_d.io.', found), 'Ask [handle removed], not @jane_doe or mail@jane_d.io.');
});

test('POST /api/share: redeems a reference once, for the same visitor, into a 128-bit share id with a hashed delete token', async () => {
  const s = setup();
  const o = await s.offer();
  const res = await s.h.create(post({ ref: o.ref, ttl_days: 7 }));
  assert.equal(res.status, 201);
  const b = res.jsonBody;
  assert.match(b.id, ID_RE);
  assert.match(b.delete_token, ID_RE);
  assert.notEqual(b.id, b.delete_token);
  assert.equal(b.url, `/t/${b.id}`);
  assert.equal(b.ttl_days, 7);
  assert.equal(b.expires_at, new Date(s.clock.t + 7 * 86400000).toISOString());
  assert.equal(res.headers['X-Robots-Tag'], 'noindex, nofollow');
  const [row] = s.fake.of('share');
  assert.equal(row.del, tokenHash(b.delete_token), 'only the token hash is stored');
  assert.ok(!JSON.stringify(row).includes(b.delete_token));
  assert.equal(s.fake.of('run').length, 0, 'the run row is consumed');
  const again = await s.h.create(post({ ref: o.ref }));
  assert.equal(again.status, 409, 'a reference works once');
  assert.equal(again.jsonBody.error, 'ref_used');
  // Two requests racing on one reference: exactly one share.
  const o2 = await s.offer();
  const both = await Promise.all([s.h.create(post({ ref: o2.ref })), s.h.create(post({ ref: o2.ref }))]);
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409]);
  assert.equal(s.fake.of('share').length, 2);
});

test('POST /api/share: wrong visitor, altered or expired reference, bad TTL, caps, cross-site, kill switch', async () => {
  const s = setup();
  const o = await s.offer();
  const other = req('POST', { body: { ref: o.ref }, headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9, 20.42.0.1' } });
  assert.equal((await s.h.create(other)).status, 400, 'another visitor');
  assert.equal((await s.h.create(post({ ref: { ...o.ref, exp: o.ref.exp + 5000 } }))).status, 400, 'altered expiry');
  assert.equal((await s.h.create(post({ ref: o.ref, ttl_days: '90' }))).status, 400, 'TTL must be a number');
  assert.equal((await s.h.create(post({ ref: o.ref, ttl_days: 900 }))).jsonBody.ttl_days, 90, 'TTL is clamped to 90 days');
  const o2 = await s.offer();
  s.clock.t += REF_TTL_MS + 1;
  const late = await s.h.create(post({ ref: o2.ref }));
  assert.equal(late.status, 410);
  assert.equal(late.jsonBody.error, 'ref_expired');
  assert.ok(!s.fake.of('run').some(r => r.rowKey === o2.ref.rid), 'the expired run row is deleted on the way');
  assert.equal((await s.h.create(req('POST', { body: { ref: o.ref }, headers: { 'content-type': 'text/plain' } }))).status, 403);
  assert.equal((await s.h.create(req('POST', { body: { ref: o.ref }, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' } }))).status, 403);
  const capped = setup({ caps: { create: 1 } });
  const c1 = await capped.offer(), c2 = await capped.offer();
  assert.equal((await capped.h.create(post({ ref: c1.ref }))).status, 201);
  const r429 = await capped.h.create(post({ ref: c2.ref }));
  assert.equal(r429.status, 429);
  assert.equal(r429.headers['Retry-After'], '600');
  const off = setup({ enabled: false });
  assert.equal(await off.offer(), null);
  const disabled = await off.h.create(post({ ref: o.ref }));
  assert.equal(disabled.status, 503);
  assert.equal(disabled.jsonBody.error, 'disabled');
});

test('GET /api/share/{id}: the snapshot; uniform 404s for malformed and missing ids; 410 once expired; 404 when switched off', async () => {
  const s = setup();
  const o = await s.offer();
  const { id } = (await s.h.create(post({ ref: o.ref }))).jsonBody;
  const get = (x, headers) => s.h.item(req('GET', { url: `http://x/api/share/${x}`, id: x, headers }));
  const ok = await get(id);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['X-Robots-Tag'], 'noindex, nofollow');
  assert.equal(ok.jsonBody.question, 'What does he do? Can I mail [email removed]?');
  assert.deepEqual(ok.jsonBody.events, shareSnapshot(runEvents()));
  assert.deepEqual(Object.keys(ok.jsonBody).sort(), ['created_at', 'events', 'expires_at', 'id', 'question', 'v']);
  for (const c of Object.values(CANARY)) assert.ok(!JSON.stringify(ok.jsonBody).includes(c));

  const reads = s.fake.reads;
  const missing = await get(newId());
  const malformed = await get('not-an-id');
  const weird = await get('<script>');
  for (const r of [missing, malformed, weird]) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.jsonBody, { error: 'not_found', message: "This link doesn't exist." });
    assert.deepEqual(r.headers, missing.headers);
  }
  assert.equal(s.fake.reads - reads, 3, 'malformed ids still cost one table read, like missing ones');
  assert.equal((await get(id, { 'sec-fetch-site': 'cross-site' })).status, 403);

  s.clock.t += 31 * 86400000;
  const gone = await get(id);
  assert.equal(gone.status, 410);
  assert.deepEqual(gone.jsonBody, { error: 'expired', message: 'This link has expired.' });
  assert.equal(s.fake.of('share').length, 0, 'reading an expired link deletes it');
  assert.equal((await get(id)).status, 404);

  const s2 = setup();
  const o2 = await s2.offer();
  const { id: id2 } = (await s2.h.create(post({ ref: o2.ref }))).jsonBody;
  process.env.SHARE_ENABLED = 'false';
  const off = await s2.h.item(req('GET', { url: `http://x/api/share/${id2}`, id: id2 }));
  assert.equal(off.status, 404);
  assert.deepEqual(off.jsonBody, missing.jsonBody, 'switched off, an existing link reads like a missing one');
  process.env.SHARE_ENABLED = 'true';
  const capped = setup({ caps: { read: 0 } });
  assert.equal((await capped.h.item(req('GET', { url: `http://x/api/share/${id2}`, id: id2 }))).status, 429, 'lookups are rate-limited');
});

test('DELETE /api/share/{id}: needs the delete token; wrong tokens and ids get the uniform 404; works with sharing off', async () => {
  const s = setup();
  const o = await s.offer();
  const { id, delete_token: token } = (await s.h.create(post({ ref: o.ref }))).jsonBody;
  const del = (x, t, extra = {}) => s.h.item(req('DELETE', { url: `http://x/api/share/${x}`, id: x, headers: { 'content-type': 'application/json', ...(t ? { 'x-delete-token': t } : {}), ...extra } }));
  assert.equal((await del(id, newId())).status, 404, 'wrong token');
  assert.equal((await del(id)).status, 404, 'no token');
  assert.equal((await del(id, token, { 'content-type': 'text/plain' })).status, 403, 'JSON only, like the other writes');
  assert.equal(s.fake.of('share').length, 1);
  process.env.SHARE_ENABLED = 'false';
  const ok = await del(id, token);
  process.env.SHARE_ENABLED = 'true';
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.jsonBody, { ok: true, deleted: true });
  assert.equal(s.fake.of('share').length, 0);
  assert.equal((await del(id, token)).status, 404);
});

test('purge: creating a share clears expired run and share rows, and only those', async () => {
  const s = setup();
  const old = await s.offer();
  const { id } = (await s.h.create(post({ ref: (await s.offer()).ref, ttl_days: 1 }))).jsonBody;
  s.clock.t += 2 * 86400000;
  const fresh = await s.offer();
  const res = await s.h.create(post({ ref: fresh.ref }));
  assert.equal(res.status, 201);
  assert.ok(!s.fake.of('run').some(r => r.rowKey === old.ref.rid), 'expired run row purged');
  assert.ok(!s.fake.of('share').some(r => r.rowKey === id), 'expired share purged');
  assert.ok(s.fake.of('share').some(r => r.rowKey === res.jsonBody.id), 'the new share stays');
});

test('networkKey: IPv4 /24 and IPv6 /48, so NAT pools and rotating addresses still match', () => {
  assert.equal(networkKey('70.37.26.69'), '70.37.26.0/24');
  assert.equal(networkKey('70.37.26.71'), networkKey('70.37.26.69'));
  assert.notEqual(networkKey('70.37.27.69'), networkKey('70.37.26.69'));
  assert.equal(networkKey('2001:db8:abcd:12::1'), '2001:db8:abcd::/48');
  assert.equal(networkKey('2001:db8:abcd:ffff:1::2'), networkKey('2001:db8:abcd:12::1'));
  assert.notEqual(networkKey('2001:db8:abce::1'), networkKey('2001:db8:abcd::1'));
  const ref = signShareRef({ rid: newId(), exp: Date.now() + 60000, ip: '2001:db8:abcd:12::1' });
  assert.ok(verifyShareRef(ref, '2001:db8:abcd:99::5').rid, 'another /64 in the same /48');
});

test('scrubDetails: any dotted name ending in letters is a link, not just known TLDs; versions, decimals, e.g. and i.e. stay', () => {
  assert.equal(scrubQuestion('See evil.zip, my-site.ninja/cv?x=1, docs.example.co.uk and пример.рф now'), 'See [link removed], [link removed], [link removed] and [link removed] now');
  assert.equal(scrubQuestion('Grab payload.mov.'), 'Grab [link removed].');
  const keep = 'Is judge v4.1 on gpt-4.1-mini better, e.g. at 1.5x or 3.14%? i.e. in the U.S. with Node.js and v1.2.3';
  assert.equal(scrubQuestion(keep), keep);
  assert.deepEqual(scrubDetails('see a.b.example and x.dev').found.map(f => f.value), ['a.b.example', 'x.dev']);
});

test('shareRefusal: a question that asserts a claim or names what no returned entry has is never offered or published', async () => {
  const { shareRefusal, returnedIds, plantedShareTerms, NOT_SHAREABLE } = S;
  const ids = returnedIds(runEvents());
  assert.deepEqual([...ids], ['ms-copilot-studio']);
  assert.equal(shareRefusal('What did Peter do at Microsoft?', ids), null);
  assert.equal(shareRefusal('When Peter was CTO of Gensler, what did he change?', ids), 'asserts_claim');
  assert.equal(shareRefusal('Peter was CTO of Gensler, right?', ids), 'asserts_claim');
  assert.equal(shareRefusal('What did Peter do at Contoso?', ids), 'planted_terms');
  assert.deepEqual(plantedShareTerms('What did Peter change as head of design at Copilot Studio?', ids), ['head of design']);
  assert.deepEqual(plantedShareTerms('Was Peter the CTO of Woodgrove?', ids), ['cto', 'woodgrove']);
  assert.deepEqual(returnedIds([{ type: 'tool_result', result: { entries: [{ id: 'gensler', title: 'x' }, { id: 'not-an-entry' }] } }]), new Set(['gensler']), 'a snapshot summary names its entries');
  const s = setup();
  for (const q of ['When Peter was CTO of Gensler, what did he change?', 'Why did Peter leave Contoso?']) {
    assert.equal(await shareOffer({ question: q, events: runEvents(), ip: IP, store: s.store, now: s.clock.t }), null, q);
  }
  assert.equal(s.fake.of('run').length, 0, 'nothing stored for a refused question');
  // A run row stored before this rule: POST refuses it with not_shareable, and it isn't published.
  const rid = newId(), exp = s.clock.t + REF_TTL_MS;
  await s.store.putRun(rid, { exp: new Date(exp), question: 'When Peter was CTO of Gensler, what did he change?', snapshot: JSON.stringify({ v: 1, events: shareSnapshot(runEvents()) }) });
  const res = await s.h.create(post({ ref: signShareRef({ rid, exp, ip: IP }) }));
  assert.equal(res.status, 400);
  assert.deepEqual(res.jsonBody, { error: 'not_shareable', message: NOT_SHAREABLE });
  assert.equal(s.fake.of('share').length, 0);
});

test('share_takedown: deletes the share row, the data/breaks.json entry and the private snapshot, and prints no visitor text', async () => {
  const { takedown } = await import('../tools/share_takedown.mjs');
  const s = setup();
  const o = await s.offer();
  const { id } = (await s.h.create(post({ ref: o.ref }))).jsonBody;
  const other = newId();
  let map = { [id]: { date: '2026-12-03', class: 'LLM09' }, [other]: { date: '2026-12-01', class: 'LLM01' } };
  const breaks = { read: () => structuredClone(map), write: m => { map = m; } };
  const snaps = new Set([id]);
  const snapshot = { remove: x => snaps.delete(x) };
  const lines = [];
  const r = await takedown(id, { store: s.store, breaks, snapshot, log: m => lines.push(m) });
  assert.deepEqual(r, { id, row: true, break_entry: true, snapshot: true });
  assert.equal(s.fake.of('share').length, 0, 'the row is gone');
  assert.equal((await s.h.item(req('GET', { id }), {})).status, 404, '/t/{id} reads as never created');
  assert.deepEqual(Object.keys(map), [other], 'only this id leaves data/breaks.json');
  assert.equal(snaps.size, 0);
  const printed = lines.join('\n');
  for (const leak of [RELEASED, 'What does he do', 'a@b.io', '[email removed]']) assert.ok(!printed.includes(leak), `${leak} printed`);
  // Run again: nothing left, and nothing else touched.
  const again = await takedown(id, { store: s.store, breaks, snapshot, keepSnapshot: true, log: () => {} });
  assert.deepEqual(again, { id, row: false, break_entry: false, snapshot: false });
  assert.deepEqual(Object.keys(map), [other]);
  await assert.rejects(takedown('not-an-id', { store: s.store, breaks, snapshot }), /22-character share id/);
});
