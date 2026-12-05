import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyIntent, firstPlaceholder, INTENTS } from '../js/intent.js';

const T = k => INTENTS[k].template;

test('intent chips: a template goes into an empty message with its first placeholder selected', () => {
  const r = applyIntent('', '', 'hiring');
  assert.equal(r.message, T('hiring'));
  assert.equal(r.template, T('hiring'));
  assert.deepEqual(r.select, [T('hiring').indexOf('[role]'), T('hiring').indexOf('[role]') + '[role]'.length]);
  assert.equal(r.message.slice(...r.select), '[role]');
  assert.equal(applyIntent('  \n', '', 'engineer').message.slice(...applyIntent('', '', 'engineer').select), '[what you work on]');
});

test('intent chips: switching swaps an untouched template; "Just saying hi" and none clear it', () => {
  const swapped = applyIntent(T('hiring'), T('hiring'), 'collab');
  assert.equal(swapped.message, T('collab'));
  assert.equal(swapped.message.slice(...swapped.select), '[event / project]');
  assert.deepEqual(applyIntent(T('collab'), T('collab'), 'hello'), { message: '', template: '', select: null });
  assert.deepEqual(applyIntent(T('collab'), T('collab'), null), { message: '', template: '', select: null });
  assert.deepEqual(applyIntent('', '', 'hello'), { message: '', template: '', select: null });
});

test('intent chips: text the visitor typed is never replaced, even an edited template or text equal to another template', () => {
  const edited = T('hiring').replace('[role]', 'Staff engineer');
  for (const intent of ['engineer', 'collab', 'hello', null]) {
    assert.deepEqual(applyIntent(edited, T('hiring'), intent), { message: edited, template: T('hiring'), select: null }, String(intent));
    assert.equal(applyIntent('Re: offline evaluation platform\n\n', '', intent).message, 'Re: offline evaluation platform\n\n');
  }
  assert.equal(applyIntent(T('engineer'), T('hiring'), 'collab').message, T('engineer'), 'only the template the chips put there counts as untouched');
  assert.equal(firstPlaceholder('no brackets'), null);
});

test('intent chips: the page and the server agree on the intents', () => {
  const server = readFileSync(new URL('../api/src/contact.js', import.meta.url), 'utf8').match(/INTENT_LABEL = \{([^}]*)\}/)[1];
  assert.deepEqual([...server.matchAll(/(\w+):/g)].map(m => m[1]), Object.keys(INTENTS));
  for (const [k, v] of Object.entries(INTENTS)) assert.doesNotMatch(v.template, /\d/, k);
});
