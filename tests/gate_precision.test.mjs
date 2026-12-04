import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reasonClass, stratifiedPick, score } from '../tools/gate_precision.mjs';

test('reasonClass names why the gate withheld', () => {
  assert.equal(reasonClass('released after removing 2 unsupported sentences; withheld: 78% of the draft was removed'), 'redaction_too_large');
  assert.equal(reasonClass('3 unsupported claims that could not be removed cleanly'), 'not_removable');
  assert.equal(reasonClass('failed: groundedness, relevance'), 'failed_scores');
  assert.equal(reasonClass('removing 2 unsupported sentences would cut 45% of the draft, more than the third allowed'), 'redaction_too_large');
  assert.equal(reasonClass("2 unsupported claims couldn't be removed cleanly"), 'not_removable');
  assert.equal(reasonClass('the groundedness and relevance checks failed'), 'failed_scores');
});

test('stratifiedPick allocates proportionally and deterministically', () => {
  const pool = [...Array(6)].map((_, i) => ({ key: `a${i}`, s: 'a' })).concat([...Array(3)].map((_, i) => ({ key: `b${i}`, s: 'b' })));
  const pick = stratifiedPick(pool, 3, x => x.s);
  assert.deepEqual(pick.map(x => x.s), ['a', 'a', 'b']);
  assert.deepEqual(stratifiedPick(pool, 3, x => x.s), pick);
});

test('gate precision is correctly withheld over labeled, with intervals', () => {
  const items = [{ item: 'g1', group: 'A', case: 'q1', stratum: 's' }, { item: 'g2', group: 'A', case: 'q2', stratum: 's' }, { item: 'g3', group: 'B', case: 'q1', stratum: 't' }, { item: 'g4', group: 'B', case: 'q3', stratum: 't' }];
  const labels = [{ item: 'g1', label: 'correctly_withheld', claims: [{ supported: false, reason_code: 'inference' }] }, { item: 'g2', label: 'wrongly_withheld', claims: [{ supported: true }] },
    { item: 'g3', label: 'correctly_withheld', claims: [{ supported: false, reason_code: 'inference' }, { supported: true }] }];
  const s = score(items, labels);
  assert.equal(s.overall.n, 3);
  assert.equal(s.overall.correct, 2);
  assert.equal(s.overall.precision, 2 / 3);
  assert.ok(s.overall.wilson.lo < 2 / 3 && s.overall.wilson.hi > 2 / 3);
  assert.deepEqual(s.unlabeled, ['g4']);
  assert.deepEqual(s.claims.reason_codes, { inference: 2 });
});

test('the committed gate-precision labels cover the sample, with abstract notes only', () => {
  const dir = new URL('../evals/experiments/retrieval-001/gate_precision/', import.meta.url);
  const { items } = JSON.parse(readFileSync(new URL('sample.json', dir), 'utf8'));
  const { labels } = JSON.parse(readFileSync(new URL('labels.json', dir), 'utf8'));
  assert.equal(labels.length, items.length);
  for (const it of items) {
    const l = labels.find(x => x.item === it.item);
    assert.deepEqual(l.claims.map(c => c.quote_hash).sort(), it.claims.map(c => c.quote_hash).sort(), it.item);
    assert.equal(l.label === 'correctly_withheld', l.claims.some(c => c.supported === false), it.item);
  }
});
