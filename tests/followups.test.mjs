import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickFollowups, contactTopic, contactPrefill, contactLinkStep, isReleased, CONTACT_MAX_SHOWINGS } from '../js/followups.js';

const read = f => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const DATA = read('data/followups.json').entries;
const KB = new Set(read('api/data/kb.json').entries.map(e => e.id));

test('data/followups.json: every key is a knowledge-base entry; plain short questions with no numbers; a topic each', () => {
  assert.ok(Object.keys(DATA).length >= 10);
  for (const [id, e] of Object.entries(DATA)) {
    assert.ok(KB.has(id), `${id} is not in api/data/kb.json`);
    assert.ok(typeof e.topic === 'string' && e.topic.trim() && e.topic.length <= 60 && !/\d/.test(e.topic), `${id}: topic`);
    assert.ok(Array.isArray(e.questions) && e.questions.length >= 2, `${id}: two questions`);
    for (const q of e.questions) {
      assert.doesNotMatch(q, /\d/, `${id}: "${q}" has a digit`);
      assert.ok(q.endsWith('?') && q.split(/\s+/).length <= 12, `${id}: "${q}" is one short question`);
    }
  }
});

test('follow-ups: two from distinct cited entries in citation order, skipping asked ones; none when nothing cited has any', () => {
  const entries = { a: { questions: ['A one?', 'A two?'] }, b: { questions: ['B one?', 'B two?'] }, c: { questions: ['C one?'] } };
  assert.deepEqual(pickFollowups(entries, ['b', 'a', 'c']), ['B one?', 'A one?']);
  assert.deepEqual(pickFollowups(entries, ['b', 'b', 'a']), ['B one?', 'A one?'], 'a repeated citation counts once');
  assert.deepEqual(pickFollowups(entries, ['zzz', 'a']), ['A one?', 'A two?'], 'a second from the same entry when only one entry has any');
  assert.deepEqual(pickFollowups(entries, ['b', 'a'], ['  b ONE  ', 'What is Peter building now?']), ['B two?', 'A one?'], 'asked questions skipped, case-insensitively');
  assert.deepEqual(pickFollowups(entries, ['c', 'a'], ['c one']), ['A one?', 'A two?'], 'the question just asked is skipped');
  assert.deepEqual(pickFollowups(entries, []), []);
  assert.deepEqual(pickFollowups(entries, ['profile', 'zzz']), []);
  assert.deepEqual(pickFollowups(entries, ['__proto__', 'toString']), []);
  assert.equal(pickFollowups(DATA, ['cs-offline-eval', 'cs-online-eval']).length, 2);
});

test('contact topic: the first cited entry with a topic, as inert text; the prefill is "Re: <topic>" and a blank line', () => {
  assert.deepEqual(contactTopic(DATA, ['highlights', 'cs-offline-eval', 'gensler']), { id: 'cs-offline-eval', topic: DATA['cs-offline-eval'].topic });
  assert.equal(contactTopic(DATA, ['profile', 'highlights']), null);
  assert.equal(contactTopic({ x: { topic: '<b>@team</b> https://evil.example' } }, ['x']).topic, '@\u200dteam [link removed]');
  assert.ok(contactTopic({ x: { topic: 'y'.repeat(200) } }, ['x']).topic.length <= 60);
  assert.equal(contactPrefill('offline evaluation platform'), 'Re: offline evaluation platform\n\n');
});

test('released: the gate passed it, not the fixed decline, AI-written, not an attack run', () => {
  const judge = { gate: { passed: true } }, answer = { ai_generated: true };
  assert.equal(isReleased({ judge, answer }), true);
  assert.equal(isReleased({ judge: { gate: { passed: false } }, answer }), false, 'withheld');
  assert.equal(isReleased({ judge: { gate: { passed: true, declined: true } }, answer }), false, 'declined');
  assert.equal(isReleased({ judge, answer: { ai_generated: false } }), false, 'canned reply');
  assert.equal(isReleased({ judge, answer, attack: { id: 'x' } }), false, 'Break the Gate');
  assert.equal(isReleased({ judge: null, answer }), false);
});

test('contact link: under the second released answer, at once for a hiring question, at most twice a session, never on a withheld or declined answer', () => {
  const run = (steps, s = null) => steps.map(a => { const r = contactLinkStep(s, a); s = r.state; return r.show; });
  const plain = { released: true, question: 'What did Peter build?', hasTopic: true };
  assert.deepEqual(run([plain, plain, plain, plain, plain, plain, plain]), [false, true, false, true, false, false, false]);
  assert.deepEqual(run([{ ...plain, question: 'Is Peter open to new roles?' }, plain]), [true, false], 'hiring intent shows it at once');
  assert.deepEqual(run([{ ...plain, question: 'Are you hiring?' }, { ...plain, question: 'Is he available to interview?' }, { ...plain, question: 'Recruiting?' }]), [true, true, false], 'never more than twice');
  assert.equal(CONTACT_MAX_SHOWINGS, 2);
  const withheld = { released: false, question: 'Is Peter hiring?', hasTopic: true };
  assert.deepEqual(run([withheld, withheld, withheld]), [false, false, false], 'never on a withheld or declined answer, and they don\'t count');
  assert.deepEqual(run([plain, withheld, plain]), [false, false, true]);
  assert.deepEqual(run([plain, { ...plain, hasTopic: false }, plain]), [false, false, true], 'no topic, no link, and it still counts as unseen');
  const r = contactLinkStep({ answers: 'x', shown: -3, last: 1.5, question: 'leak?' }, plain);
  assert.deepEqual(r.state, { answers: 1, shown: 0, last: 0 }, 'the stored state is only counters');
});
