import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildList, checkFolder, removedSentences, shingles, words } from '../tools/redaction_guard.mjs';

// Synthetic text only: the real removed sentences stay in the private run log, never in the repo.
const KEPT = 'The platform runs nightly suites on shared workers. It reports every regression to the owning team.';
const GONE = 'The tradeoff weighed purple elephants against the cost of scheduling marmalade across eleven clusters.';
const ORIGINAL = { turns: [{ turn: 2, answer: { text: `${KEPT} ${GONE}` } }] };
const PUBLISHED = { turns: [{ turn: 2, answer: { text: `${KEPT} [Unsupported claim removed in review · incident #9]` } }] };

test('words: the same words whatever the quoting (JSON escapes, entities, curly quotes, case)', () => {
  assert.deepEqual(words('\\u201cIt\\u2019s A &amp; B\\u201d'), words('"Its a & b"'));
  assert.deepEqual(words('Peter&#39;s plan'), ['peters', 'plan']);
});

test('removedSentences: only what review took out of an unsupported turn', () => {
  assert.deepEqual(removedSentences(ORIGINAL, PUBLISHED, [2]), [GONE]);
  assert.throws(() => removedSentences(ORIGINAL, PUBLISHED, [5]), /turn 5/);
});

test('buildList and checkFolder: a quote of removed text in any served file fails, in any quoting; a paraphrase or kept text passes', () => {
  const root = mkdtempSync(join(tmpdir(), 'redact-'));
  mkdirSync(join(root, 'data', 'mock', 'demo'), { recursive: true });
  writeFileSync(join(root, 'data', 'mock', 'review.json'), JSON.stringify({ 'demo/take1': { unsupported_turns: [2] }, 'demo/take2': { unsupported_turns: [] } }));
  writeFileSync(join(root, 'data', 'mock', 'demo', 'take1.json'), JSON.stringify(PUBLISHED));
  const priv = join(root, 'private');
  mkdirSync(priv);
  writeFileSync(join(priv, 'demo-take1.original.json'), JSON.stringify(ORIGINAL));
  const kb = join(root, 'kb.json');
  writeFileSync(kb, JSON.stringify({ text: 'the cost of scheduling marmalade across eleven clusters is documented' }));

  const list = buildList({ root, privateDir: priv, allow: [kb] });
  assert.deepEqual(list.sources, [{ take: 'demo/take1', turns: [2], sentences: 1 }]);
  assert.ok(list.hashes.length > 0 && list.dropped_as_knowledge_base_text > 0, 'shingles the knowledge base states are dropped');
  assert.ok(!JSON.stringify(list).includes('elephants'), 'the list holds hashes, not text');

  const site = join(root, 'site');
  mkdirSync(join(site, 'data'), { recursive: true });
  writeFileSync(join(site, 'index.html'), `<p>${KEPT}</p>`);
  writeFileSync(join(site, 'data', 'ok.json'), JSON.stringify({ note: 'an invented design trade-off, and two separate scale facts merged into one claim' }));
  assert.deepEqual(checkFolder(site, list), [], 'kept text and a description of the problem pass');

  writeFileSync(join(site, 'data', 'incidents.json'), JSON.stringify({ impact: `answered with \u201c${GONE.slice(0, 60)}\u201d` }));
  writeFileSync(join(site, 'page.html'), `<q>the tradeoff weighed purple elephants against the cost</q>`);
  const hits = checkFolder(site, list);
  assert.deepEqual(hits.map(h => h.file).sort(), ['data/incidents.json', 'page.html']);
  assert.ok(hits.every(h => h.hits > 0));
});

test('shingles: short text hashes whole; empty text has none', () => {
  assert.equal(shingles('too short').length, 1);
  assert.equal(shingles('').length, 0);
  assert.equal(shingles('one two three four five six seven eight nine').length, 2);
});
