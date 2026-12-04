import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askLink, cleanQuestion, prefillFrom, PREFILL_MAX } from '../js/ask-prefill.js';

test('a #/?q= hash gives back its question; anything else gives nothing', () => {
  assert.equal(prefillFrom(askLink("What's Peter's role?")), "What's Peter's role?");
  assert.equal(prefillFrom('#/?q=What%20has%20Peter+built%3F'), 'What has Peter built?');
  assert.equal(prefillFrom('#/resume'), '');
  assert.equal(prefillFrom('#/?other=1'), '');
  assert.equal(prefillFrom('#/?q=%E0%A4%A'), '', 'a malformed escape is ignored');
  assert.equal(prefillFrom('#/?a=1&q=Hi'), 'Hi');
});

test('the prefill sanitizer leaves one plain line no longer than the Ask box allows', () => {
  assert.equal(cleanQuestion('  Who\u0000 is\r\n\tPeter?\u202e\u200b  '), 'Who is Peter?');
  assert.equal(cleanQuestion('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>', 'markup stays text (it only ever goes into .value)');
  assert.equal(cleanQuestion('a'.repeat(500)).length, PREFILL_MAX);
  assert.equal(Array.from(cleanQuestion('😀'.repeat(300))).length, PREFILL_MAX, 'never cuts a character in half');
  assert.equal(cleanQuestion(null), '');
});
