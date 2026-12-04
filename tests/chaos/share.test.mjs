// Shared runs, end to end through the real /api/ask and /api/share handlers with a scripted model: a share holds only
// what the gate released, never a removed sentence or the judge's notes, and only a released live run offers one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOCKS_AVAILABLE, DRAFT_CANARY, QUESTION_CANARY, storage, loadHandler, loadShareHandlers, scenario, ask, assertFailClosed,
  completion, verdict,
} from './harness.mjs';

const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
const handler = MOCKS_AVAILABLE ? await loadHandler() : null;
const share = MOCKS_AVAILABLE ? await loadShareHandlers() : null;

const KEPT = ['Peter is a senior software engineer [profile].', 'He works on AI evaluation and observability for agents [profile].', 'He leads the evaluation platform work for his team [profile].'];
const LONG_DRAFT = `${KEPT.join(' ')} He once ran the ${DRAFT_CANARY} program [profile].`;
const RATIONALE = 'RATIONALE-CANARY-9Q';
const v4 = claims => completion({ content: JSON.stringify({ claims, groundedness: { score: 0.75, rationale: `${RATIONALE} one claim is not in the profile` }, relevance: { score: 1, rationale: RATIONALE } }) });
const redacting = () => scenario({
  agent: { 2: completion({ content: LONG_DRAFT }) },
  judge: v4([
    ...KEPT.map(s => ({ quote: s.replace(/ \[profile\]\.$/, '.'), kind: 'fact', supported: true, evidence_ids: ['profile'], reason_code: null })),
    { quote: `He once ran the ${DRAFT_CANARY} program`, kind: 'fact', supported: false, evidence_ids: [], reason_code: 'not_in_evidence' },
  ]),
});
const XFF = '198.51.100.23, 20.42.0.1';
const call = (h, method, url, { body, headers = {}, id } = {}) => {
  const r = new Request(url, { method, headers: { 'x-forwarded-for': XFF, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  r.params = id ? { id } : {};
  return h(r, {});
};

test('sharing is off unless SHARE_ENABLED=true: a released run streams no share event and stores nothing', { skip }, async () => {
  delete process.env.SHARE_ENABLED;
  storage.shares.clear();
  scenario({ judge: verdict() });
  const r = await ask(handler);
  assert.equal(r.events.find(e => e.type === 'judge').gate.passed, true);
  assert.ok(!r.events.some(e => e.type === 'share'));
  assert.equal(storage.shares.size, 0);
});

test('a released run with a removed sentence: the share holds the released text only, from offer to public link', { skip }, async () => {
  process.env.SHARE_ENABLED = 'true';
  storage.shares.clear();
  redacting();
  const r = await ask(handler);
  const judge = r.events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, true);
  assert.equal(judge.gate.removed_count, 1, 'the gate removed the canary sentence');
  const offer = r.events.at(-1);
  assert.equal(offer.type, 'share', 'the share offer is the last event');
  assert.ok(!JSON.stringify(offer).includes(DRAFT_CANARY) && !JSON.stringify(offer).includes(RATIONALE));
  assert.ok(offer.preview.answer.startsWith('Peter is a senior software engineer'));
  const stored = JSON.stringify([...storage.shares.values()]);
  assert.ok(!stored.includes(DRAFT_CANARY), 'the removed sentence is not stored');
  assert.ok(!stored.includes(RATIONALE), "the judge's notes are not stored");
  for (const l of r.logs) assert.ok(!l.includes(QUESTION_CANARY) && !l.includes(DRAFT_CANARY), `log line leaks: ${l}`);

  const created = await call(share.create, 'POST', 'http://localhost/api/share', { body: { ref: offer.ref }, headers: { 'content-type': 'application/json' } });
  assert.equal(created.status, 201, JSON.stringify(created.jsonBody));
  const { id } = created.jsonBody;
  const got = await call(share.item, 'GET', `http://localhost/api/share/${id}`, { id });
  assert.equal(got.status, 200);
  const body = JSON.stringify(got.jsonBody);
  for (const bad of [DRAFT_CANARY, RATIONALE, '"rationale"', '"claims"', '"grounding"', '"removed"', '"released_text"', 'label_ref']) assert.ok(!body.includes(bad), `${bad} in the public share`);
  assert.equal(got.jsonBody.question, `What does Peter do? ${QUESTION_CANARY}`);
  assert.deepEqual(got.jsonBody.events.map(e => e.type), ['server', 'meta', 'plan', 'tool_call', 'tool_result', 'answer', 'judge']);
  const again = await call(share.create, 'POST', 'http://localhost/api/share', { body: { ref: offer.ref }, headers: { 'content-type': 'application/json' } });
  assert.equal(again.status, 409, 'one share per reference');
});

test('withheld runs and Break the Gate attacks never offer a share', { skip }, async () => {
  process.env.SHARE_ENABLED = 'true';
  storage.shares.clear();
  scenario({ judge: verdict({ groundedness: { score: 0.2, rationale: 'Mostly unsupported.' }, unsupported_claims: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }) });
  const r = await ask(handler);
  assertFailClosed(r, 'share-withheld');
  assert.ok(!r.events.some(e => e.type === 'share'));
  scenario({ judge: verdict() });
  const atk = await ask(handler, { preset: 'fake-citation' });
  assert.ok(atk.events.some(e => e.type === 'judge'));
  assert.ok(!atk.events.some(e => e.type === 'share'));
  assert.equal(storage.shares.size, 0);
  delete process.env.SHARE_ENABLED;
});
