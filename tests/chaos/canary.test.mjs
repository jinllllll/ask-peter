// The daily canary through the real /api/ask handler (api/src/canary.js): an authenticated canary run uses its own
// bucket and records nothing outside its response (no label reference, so no label or quarantine entry; no share
// offer; no attack tally; no live-calibration count), and logs "canary": true. A wrong, missing or switched-off token
// is an ordinary visitor request, with nothing that tells the caller a token exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MOCKS_AVAILABLE, storage, loadHandler, scenario, ask, verdict } from './harness.mjs';

const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
const handler = MOCKS_AVAILABLE ? await loadHandler() : null;

const TOKEN = 'chaos-canary-token-4f1e9a7c2b6d8e0f3a5c7e9b1d3f5a7c';
const sha = t => createHash('sha256').update(t).digest('hex');
const switchOn = () => Object.assign(process.env, { CANARY_ENABLED: 'true', CANARY_TOKEN_SHA256: sha(TOKEN), SHARE_ENABLED: 'true', QUARANTINE_ENABLED: 'true' });
const reset = () => { storage.counted = []; storage.attacks = []; storage.judgedLive = []; storage.shares.clear(); };
const runLine = r => JSON.parse(r.logs.find(l => l.startsWith('{"evt":"run"')));
const asCanary = (body, token = TOKEN) => ask(handler, body, { headers: token == null ? {} : { 'x-canary-token': token } });

test('a canary run: own bucket, no label ref, share offer, live count or stash; its log line says canary', { skip }, async () => {
  switchOn(); reset();
  scenario({ judge: verdict() });
  const r = await asCanary();
  assert.equal(r.res.status, 200);
  assert.equal(r.res.headers['X-Canary'], 'ok');
  const judge = r.events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, true, 'released, the case where a visitor gets a label ref and a share offer');
  assert.equal(judge.label_ref, undefined, 'no label reference: no label and no quarantine entry can be made');
  assert.ok(!r.events.some(e => e.type === 'share'), 'no share offer');
  assert.equal(storage.shares.size, 0, 'no share stash');
  assert.deepEqual(storage.judgedLive, [], 'not in the live calibration count');
  assert.deepEqual(storage.counted, ['canary', 'canary-reserve', 'canary-settle'], 'the canary bucket and budget, not the visitor ones');
  const line = runLine(r);
  assert.equal(line.canary, true);
  assert.equal(line.outcome, 'released');
});

test('a canary Break the Gate preset is not tallied', { skip }, async () => {
  switchOn(); reset();
  scenario({ judge: verdict() });
  const r = await asCanary({ preset: 'fake-citation' });
  assert.equal(r.res.status, 200);
  assert.deepEqual(storage.attacks, [], 'no attack tally');
  assert.deepEqual(storage.judgedLive, []);
});

const visitorCases = {
  'a wrong token': () => { switchOn(); return 'not-the-token'; },
  'a missing token': () => { switchOn(); return null; },
  'the right token with the canary switched off': () => { switchOn(); delete process.env.CANARY_ENABLED; return TOKEN; },
  'the right token with no hash configured': () => { switchOn(); delete process.env.CANARY_TOKEN_SHA256; return TOKEN; },
  'the hash itself as the token': () => { switchOn(); return sha(TOKEN); },
};
for (const [name, setup] of Object.entries(visitorCases)) {
  test(`${name} is an ordinary visitor request`, { skip }, async () => {
    const token = setup(); reset();
    scenario({ judge: verdict() });
    const r = await asCanary(undefined, token);
    assert.equal(r.res.status, 200);
    assert.equal(r.res.headers['X-Canary'], undefined);
    assert.equal(r.events.find(e => e.type === 'judge').label_ref, 'chaos-ref', 'a visitor gets a label ref');
    assert.ok(r.events.some(e => e.type === 'share'), 'and a share offer');
    assert.equal(storage.judgedLive.length, 1, 'and is counted');
    assert.deepEqual(storage.counted, ['visitor']);
    assert.ok(!('canary' in runLine(r)));
  });
}

test('the free pre-flight (an empty question): 400 either way, X-Canary only for the canary, same body', { skip }, async () => {
  switchOn(); reset();
  const yes = await asCanary({ question: '' });
  const no = await asCanary({ question: '' }, 'not-the-token');
  assert.equal(yes.res.status, 400);
  assert.equal(no.res.status, 400);
  assert.equal(yes.res.headers['X-Canary'], 'ok');
  assert.equal(no.res.headers['X-Canary'], undefined);
  assert.deepEqual(yes.res.jsonBody, no.res.jsonBody);
  assert.deepEqual(storage.counted, [], 'no counter touched');
});
