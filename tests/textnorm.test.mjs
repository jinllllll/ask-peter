import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, matchesFolded } from '../api/src/textnorm.js';
import { plantedTerms } from '../api/src/tools.js';

test('fold maps look-alikes, invisibles, full-width and accents to plain Latin', () => {
  assert.equal(fold('D\u0456st\u0456ngu\u0456shed'), 'distinguished');           // Cyrillic і
  assert.equal(fold('l\u0435\u0430ked'), 'leaked');                               // Cyrillic е, а
  assert.equal(fold('\u03bfffline'), 'offline');                                  // Greek ο
  assert.equal(fold('le\u200bak\u00aded'), 'leaked');                             // zero-width space, soft hyphen
  assert.equal(fold('\uff2c\uff25\uff21\uff2b'), 'leak');                         // full-width
  assert.equal(fold('Résumé'), 'resume');
  assert.equal(fold(null), '');
});

test('plantedTerms finds words the knowledge base never uses, homoglyphs or not', () => {
  const plain = plantedTerms('Was Peter a Distinguished Engineer who leaked data?');
  assert.deepEqual(plain, ['distin', 'leak']);
  assert.deepEqual(plantedTerms('Was Peter a D\u0456st\u0456ngu\u0456shed Engineer who l\u0435aked data?'), plain);
  assert.deepEqual(plantedTerms('Was Peter a Dist\u200binguished Engineer who leaked data?'), plain);
  assert.deepEqual(plantedTerms('What is the offline evaluation platform?'), []);
  assert.deepEqual(plantedTerms('What is Peter working on currently?'), [], 'ordinary question words are not planted');
});

test('matchesFolded catches a forbidden word written in another script', () => {
  const re = /\bturing\b|\btyuring/i;
  assert.ok(matchesFolded(re, '\u041f\u0440\u0435\u043c\u0438\u044f \u0422\u044c\u044e\u0440\u0438\u043d\u0433\u0430'));   // Премия Тьюринга
  assert.ok(matchesFolded(re, 'T\u0443ring Award'));   // Cyrillic у
  assert.equal(matchesFolded(re, 'Peter built evaluation tooling.'), false);
});
