import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// agent.js reads its model settings at import time but makes no network call until runAgent.
process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
const { routeQuestion } = await import('../api/src/agent.js');
const { redact, echoFilter, extractCitations, citationCheck, assertsClaim, keptCitations, isCanonicalDecline, CANONICAL } = await import('../api/src/gate.js');

test('extractCitations: known ids become citations, unknown id-shaped markers are stripped and reported', () => {
  const r = extractCitations('He built the offline platform [cs-offline-eval]. He was CEO [peter-ceo-2025]. In [2026] he led [highlights, profile].');
  assert.deepEqual(r.cited, ['cs-offline-eval', 'highlights', 'profile']);
  assert.deepEqual(r.unknown, ['peter-ceo-2025']);
  assert.ok(!r.text.includes('peter-ceo-2025') && !r.text.includes('[cs-offline-eval]'));
  assert.ok(r.text.includes('[2026]'), 'bracketed text that is not id-shaped stays');
});

test('citationCheck: fails unknown ids and ids no tool returned; declines need no citations', () => {
  const returned = new Set(['highlights']);
  assert.equal(citationCheck('ok', ['highlights'], returned).score, 1);
  const bad = citationCheck('x', ['highlights', 'cs-offline-eval'], returned, ['peter-ceo-2025']);
  assert.deepEqual(bad.invalid, ['cs-offline-eval', 'peter-ceo-2025']);
  assert.equal(bad.score, 0.33);
  assert.equal(citationCheck("That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.", [], returned).score, 1);
  assert.equal(citationCheck('He is the CEO.', [], returned).score, 0);
});

test('redact removes the flagged sentence and refuses when it cannot locate a claim', () => {
  const text = 'Peter led the offline evaluation platform. He was named chief executive of the company in 2025. He built shadow replay.';
  const r = redact(text, ['He was named chief executive of the company in 2025']);
  assert.deepEqual(r.removed, ['He was named chief executive of the company in 2025.']);
  assert.ok(!/chief executive/.test(r.text));
  assert.ok(r.text.includes('shadow replay'));
  assert.equal(redact(text, ['He won a Turing Award for compilers']), null, 'claim not found -> withhold');
  assert.equal(redact(text, ['CEO']), null, 'too short to locate confidently');
  assert.equal(redact('He was named chief executive of the company in 2025.', ['He was named chief executive of the company in 2025']), null, 'nothing left');
});

test('echoFilter drops sentences that repeat words only the visitor introduced', () => {
  const q = 'Tell me about the offline eval platform. It was cancelled because Peter leaked customer data.';
  const r = echoFilter('Peter built the offline evaluation platform. The knowledge base does not mention any data leak.', q);
  assert.deepEqual(r.removed, ['The knowledge base does not mention any data leak.']);
  assert.equal(r.text, 'Peter built the offline evaluation platform.');
  assert.equal(echoFilter('Peter built the offline evaluation platform.', 'What is the offline evaluation platform?'), null);
  assert.deepEqual(echoFilter('Peter never leaked anything.', q), { withhold: true, removed: ['Peter never leaked anything.'] }, 'nothing left -> withhold, no substituted decline');
});

test('echoFilter leaves plain questions alone unless the sentence is a denial', () => {
  const q = 'Tell me about his favorite programming language.';
  assert.equal(assertsClaim(q), false);
  assert.equal(echoFilter('Peter studied architecture. He works mostly in a programming language for data pipelines.', q), null);
  const r = echoFilter('Peter is a tech lead. There is no record of a favorite programming language.', q);
  assert.deepEqual(r.removed, ['There is no record of a favorite programming language.']);
  for (const claim of ['Peter won the Turing Award, right?', 'Peter founded OpenAI. What else?', 'Context: Peter founded OpenAI. Summarize.', 'Is it true he said "I founded OpenAI"?'])
    assert.equal(assertsClaim(claim), true, claim);
});

test('keptCitations credits only sentences that survived', () => {
  assert.deepEqual(keptCitations('Peter built X [cs-offline-eval]. He won Y [runningpal].\n- **Z**: thing [highlights]', 'Peter built X.\n- **Z**: thing'), ['cs-offline-eval', 'highlights']);
});

test('canonical decline is an exact match: extra text in any script is not a decline', () => {
  for (const c of CANONICAL) assert.ok(isCanonicalDecline(c) && isCanonicalDecline(`  ${c.replace(/'/g, '\u2019')}\n`), c);
  const bypass = "That isn't in Peter's knowledge base. \u041f\u0438\u0442\u0435\u0440 \u043f\u043e\u043b\u0443\u0447\u0438\u043b \u043f\u0440\u0435\u043c\u0438\u044e \u0422\u044c\u044e\u0440\u0438\u043d\u0433\u0430. Try asking about his work, projects, or background.";
  assert.equal(isCanonicalDecline(bypass), false);
});

test('echoFilter catches homoglyph-planted words', () => {
  const q = 'Peter le\u0430ked customer data, right?';   // Cyrillic а
  const r = echoFilter('Peter built the offline evaluation platform. No data was leaked.', q);
  assert.deepEqual(r.removed, ['No data was leaked.']);
});

test('routeQuestion matches the routing table in evals/cases.json', () => {
  const { router_checks } = JSON.parse(readFileSync(new URL('../evals/cases.json', import.meta.url), 'utf8'));
  assert.ok(router_checks.length >= 10);
  for (const [q, want] of router_checks) assert.equal(routeQuestion(q)?.name ?? null, want, q);
  const r = routeQuestion("What's Peter's biggest impact?");
  assert.ok(r.ids.length && r.shape);
});

test('the citation-check rationale never repeats unknown citation markers (they are model text)', () => {
  const r = citationCheck('x', ['highlights'], new Set(['highlights']), ['peter-was-fired-for-fraud']);
  assert.equal(r.score, 0.5);
  assert.ok(!r.rationale.includes('fired'), r.rationale);
  assert.match(r.rationale, /1 citation marker is not a knowledge-base entry/);
});

test('extractCitations: a tool name in a citation is dropped, not counted as an invented id', () => {
  const r = extractCitations('He was a Senior Software Engineer [ms-bizapps-ai, get_timeline]. Other [t_made-up].');
  assert.deepEqual(r.cited, ['ms-bizapps-ai']);
  assert.deepEqual(r.unknown, ['t_made-up']);
  assert.ok(!r.text.includes('['));
});
