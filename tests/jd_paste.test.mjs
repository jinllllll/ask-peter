import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPaste, JD_CHARS, JD_LINES } from '../js/jd-paste-model.js';

test('a paste that fits the Ask box is just a paste, however many lines', () => {
  assert.equal(classifyPaste('What does Peter own end to end?'), 'paste');
  assert.equal(classifyPaste('a\nb\nc\nd'), 'paste');
  assert.equal(classifyPaste('x'.repeat(200)), 'paste');
  assert.equal(classifyPaste('https://example.com/careers/role/123456?team=evaluation'), 'paste');
  assert.equal(classifyPaste(`  ${'x'.repeat(200)}  \n`), 'paste');   // surrounding whitespace doesn't count
});

test('a long or multi-line paste past the box is a job description; a long single paragraph is ambiguous', () => {
  assert.equal(classifyPaste('x'.repeat(JD_CHARS)), 'jd');
  assert.equal(classifyPaste(Array.from({ length: JD_LINES }, () => 'y'.repeat(70)).join('\n')), 'jd');
  assert.equal(classifyPaste('z'.repeat(250)), 'ask');
  assert.equal(classifyPaste(`${'z'.repeat(150)}\n${'z'.repeat(100)}`), 'ask');
  assert.equal(classifyPaste('é'.repeat(201)), 'ask');            // counted in characters, not bytes
});
