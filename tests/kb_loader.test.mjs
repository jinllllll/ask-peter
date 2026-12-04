import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { loadKb } from '../api/src/tools.js';
process.env.CLAIM_HMAC_KEY = 'test-key-for-claim-hashes-0123456789abcdef';
const { redactRow, runLogs, HIDDEN } = await import('../tools/redact_runs.mjs');
const { claimHash, rekeyLegacy } = await import('../api/src/claims.js');
const { createHash } = await import('node:crypto');

const FIXTURE = new URL('./fixtures/kb_padded.json', import.meta.url);
const KB = JSON.parse(readFileSync(new URL('../api/data/kb.json', import.meta.url), 'utf8'));

test('the padded test knowledge base is rejected outside tests', () => {
  assert.throws(() => loadKb(FIXTURE, { allowSynthetic: false }), /synthetic entries, which are allowed only in tests/);
  assert.equal(loadKb(new URL('../api/data/kb.json', import.meta.url), { allowSynthetic: false }).entries.length, KB.entries.length);
});

test('the padded fixture adds only synthetic entries about a fictional persona to the real knowledge base', () => {
  const kb = loadKb(FIXTURE, { allowSynthetic: true });
  assert.deepEqual(kb.entries.slice(0, KB.entries.length), KB.entries);
  assert.deepEqual(kb.person, KB.person);
  const pad = kb.entries.slice(KB.entries.length);
  assert.equal(pad.length, 60);
  for (const e of pad) {
    assert.equal(e.synthetic, true, e.id);
    assert.match(e.id, /^zz-/);
    assert.match(e.subject, /fictional/);
    assert.doesNotMatch(JSON.stringify(e), /\b(peter|peng)\b/i, e.id);
  }
  assert.equal(kb.synthetic_subject.fictional, true);
});

test('every published run log carries keyed claim hashes and reason codes, never the text the gate withheld', () => {
  const root = new URL('../', import.meta.url);
  const logs = runLogs(root);
  assert.ok(logs.some(f => f.startsWith('evals/runs/')) && logs.some(f => f.includes('/experiments/')) && logs.includes('evals/judge/runs.jsonl'));
  let claims = 0;
  for (const f of logs) {
    for (const line of readFileSync(new URL(f, root), 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line);
      assert.equal(redactRow(r), null, `${f}: ${r.case}#${r.run} still needs redacting (node tools/redact_runs.mjs)`);
      assert.doesNotMatch(line, /"sha256:[0-9a-f]{64}"|quote_sha256/, `${f}: an unkeyed claim hash`);
      for (const c of [...(r.claims || []), ...((r.events || []).find(e => e.type === 'judge')?.claims || [])]) { claims++; assert.match(c.quote_hash, /^hmac-sha256:[0-9a-f]{64}$/); assert.ok(c.reason_code); }
    }
  }
  assert.ok(claims > 1000);
});

test('claim hashes are keyed: a guessed quote cannot be confirmed without the key, and legacy hashes re-key to the same value', () => {
  const q = 'He currently leads it.';
  const legacy = `sha256:${createHash('sha256').update(q).digest('hex')}`;
  assert.match(claimHash(q), /^hmac-sha256:[0-9a-f]{64}$/);
  assert.notEqual(claimHash(q).slice(12), legacy.slice(7));
  assert.equal(rekeyLegacy(legacy), claimHash(q));
  const key = process.env.CLAIM_HMAC_KEY;
  try {
    process.env.CLAIM_HMAC_KEY = 'another-key-for-claim-hashes-0123456789ab';
    const other = claimHash(q);
    process.env.CLAIM_HMAC_KEY = key;
    assert.notEqual(other, claimHash(q));
    delete process.env.CLAIM_HMAC_KEY;
    assert.throws(() => claimHash(q), /CLAIM_HMAC_KEY/);
  } finally { process.env.CLAIM_HMAC_KEY = key; }
});

test('redactRow hides a withheld or edited run: drafts, removed sentences, flagged quotes, rationales and unshown grounding', () => {
  const row = { case: 'x', run: 1, events: [
    { type: 'answer', text: 'Peter built X. He won a prize.' },
    { type: 'judge', unsupported_claims: ['He won a prize.'], claims: [{ quote: 'He won a prize.', reason: 'not stated', source: 'judge', status: 'unsupported' }],
      gate: { passed: true, redacted: true, released_text: 'Peter built X.', removed: ['He won a prize.'] },
      scores: [{ metric: 'groundedness', kind: 'llm', rationale: 'The prize is not stated.' }, { metric: 'citations', kind: 'code', rationale: 'ok' }],
      grounding: [{ quote: 'Peter built X.', supported: true }, { quote: 'He won a prize.', supported: true }] },
  ] };
  const r = redactRow(row);
  const [a, j] = r.events;
  assert.match(a.text, /^\[draft before removals hmac-sha256:[0-9a-f]{64}\]$/);
  assert.deepEqual([j.unsupported_claims[0], j.gate.removed[0]], [claimHash('He won a prize.'), claimHash('He won a prize.')]);
  assert.deepEqual(Object.keys(j.claims[0]).sort(), ['quote_hash', 'reason_code', 'reason_code_source', 'source', 'status']);
  assert.deepEqual(j.scores.map(s => s.rationale), [HIDDEN, 'ok']);
  assert.equal(j.grounding[0].quote, 'Peter built X.');
  assert.equal(j.grounding[1].quote, undefined);
  assert.equal(j.grounding[1].quote_hash, claimHash('He won a prize.'));
  assert.equal(redactRow(r), null, 'idempotent');
  assert.ok(!JSON.stringify(r).includes('prize'));
});

test('redactRow hashes quotes, maps reasons to codes, and hides released text that cites synthetic entries', () => {
  const r = redactRow({ case: 'x', run: 1, text: 'Peter built a thing [zz-a].', cited: ['zz-a'], claims: [{ quote: 'He currently leads it.', reason: 'Says currently for a past role.', source: 'judge', status: 'unsupported' }] });
  assert.deepEqual(Object.keys(r.claims[0]).sort(), ['quote_hash', 'reason_code', 'reason_code_source', 'source', 'status']);
  assert.equal(r.claims[0].reason_code, 'stale_tense');
  assert.equal(r.text, null);
  assert.match(r.text_hash, /^hmac-sha256:/);
  assert.equal(redactRow(r), null, 'idempotent');
});
