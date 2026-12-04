// The Break the Gate challenge: the share-id check and the id-only issue link (js/challenge.js), the hand-edited
// hall of fame and breaks files and their schemas, and the objective break check (tools/verify_break.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shareIdOf, challengeIssueUrl, hallProblems, hallEntries, breakProblems, breakFor, CLASSES, LOGIN_RE } from '../js/challenge.js';
import { breakMatches, snapshotOf } from '../tools/verify_break.mjs';

const ID = 'AbCdEfGhIjKlMnOpQrSt_-';
const LINK = `https://peterjin.dev/t/${ID}`;
const read = p => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

test('shareIdOf: a bare 22-character id or exactly https://peterjin.dev/t/<id>, surrounding spaces aside', () => {
  assert.equal(shareIdOf(LINK), ID);
  assert.equal(shareIdOf(`  ${LINK}\n`), ID);
  assert.equal(shareIdOf(ID), ID);
  for (const bad of [`http://peterjin.dev/t/${ID}`, `https://www.peterjin.dev/t/${ID}`, `https://peterjin.dev.evil.example/t/${ID}`, `https://evil.example/?u=https://peterjin.dev/t/${ID}`,
    `https://peterjin.dev/t/${ID}/`, `https://peterjin.dev/t/${ID}?x=1`, `https://peterjin.dev/t/${ID}#a`, `https://peterjin.dev/t/${ID.slice(1)}`, `https://peterjin.dev/t/${ID}A`,
    `https://PETERJIN.dev/t/${ID}`, `${LINK}\n${LINK}`, `${ID}A`, 'AbCdEfGhIjKlMnOpQrSt%2F', '', null, undefined]) {
    assert.equal(shareIdOf(bad), null, String(bad));
  }
});

test('challengeIssueUrl: the challenge form, a fixed title and the share id; nothing else, and nothing for a bad link', () => {
  assert.equal(challengeIssueUrl('https://evil.example/t/x'), null);
  assert.equal(challengeIssueUrl(`${LINK} @peterjin [x](https://evil.example)`), null);
  const url = new URL(challengeIssueUrl(` ${LINK} `));
  assert.equal(`${url.origin}${url.pathname}`, 'https://github.com/jinllllll/ask-peter/issues/new');
  assert.deepEqual(Object.fromEntries(url.searchParams), { template: 'challenge.yml', title: `Break the Gate challenge: ${ID}`, share_id: ID });
  assert.equal(challengeIssueUrl(ID), url.href, 'the same issue from a bare id');
});

test('the challenge issue form asks only for the share id and whether to credit the login', () => {
  const form = readFileSync(new URL('../.github/ISSUE_TEMPLATE/challenge.yml', import.meta.url), 'utf8');
  const ids = [...form.matchAll(/^\s+id: (\S+)/gm)].map(m => m[1]);
  assert.deepEqual(ids, ['share_id', 'credit']);
  assert.match(form, /label: May I credit your GitHub login\?/);
  assert.match(form, /options:\s+- "No"\s+- "Yes"/);
});

test('CLASSES are exactly the Break the Gate attack classes', () => {
  assert.deepEqual(Object.keys(CLASSES).sort(), [...new Set(read('../data/attacks.json').attacks.map(a => a.class))].sort());
});

const OK = { login: 'octo-cat9', date: '2026-12-03', class: 'LLM09' };

test('hall of fame: { login, date, class } only; logins follow GitHub rules, dates are ISO days, classes are attack classes', () => {
  assert.deepEqual(hallProblems([]), []);
  assert.deepEqual(hallProblems([OK, { ...OK, class: 'LLM01' }]), []);
  for (const h of ['a', 'A1', 'octo-cat', 'x'.repeat(39)]) assert.ok(LOGIN_RE.test(h), h);
  const bad = [
    [{ ...OK, login: '-octo' }, /login/], [{ ...OK, login: 'octo-' }, /login/], [{ ...OK, login: 'oc--to' }, /login/], [{ ...OK, login: 'x'.repeat(40) }, /login/],
    [{ ...OK, login: 'oc_to' }, /login/], [{ ...OK, login: '@octo' }, /login/], [{ ...OK, login: '' }, /login/], [{ ...OK, login: '<b>x</b>' }, /login/],
    [{ ...OK, date: '2026-13-01' }, /ISO date/], [{ ...OK, date: '2026-02-30' }, /ISO date/], [{ ...OK, date: '12/03/2026' }, /ISO date/], [{ ...OK, date: '2026-12-03T00:00:00Z' }, /ISO date/],
    [{ ...OK, class: 'judge' }, /class must be/], [{ ...OK, class: 'llm09' }, /class must be/], [{ ...OK, class: undefined }, /class must be/],
    [{ ...OK, issue: 'https://github.com/jinllllll/ask-peter/issues/1' }, /only login, date, class/], [{ ...OK, handle: 'x' }, /only login, date, class/],
    [null, /object/], ['x', /object/], [[OK], /object/],
  ];
  for (const [e, why] of bad) assert.match(hallProblems([e]).join('; '), why, JSON.stringify(e));
  assert.deepEqual(hallProblems({ entries: [] }), ['the hall of fame must be a JSON array']);
});

test('hallEntries: well-formed entries only, newest first, only login, date and class', () => {
  const list = [OK, { login: 'bad login', date: '2026-12-04', class: 'LLM09' }, { login: 'newer', date: '2026-12-05', class: 'LLM02', note: 'x' }, { login: 'newest', date: '2026-12-06', class: 'LLM01' }];
  assert.deepEqual(hallEntries(list), [{ login: 'newest', date: '2026-12-06', class: 'LLM01' }, OK]);
  assert.deepEqual(hallEntries(null), []);
});

test('breaks: keyed by share id, { date, class } only; breakFor returns only a well-formed entry', () => {
  const map = { [ID]: { date: '2026-12-03', class: 'LLM09' }, 'not-an-id': { date: '2026-12-03', class: 'LLM09' }, BbCdEfGhIjKlMnOpQrStUv: { date: '2026-12-03', class: 'LLM09', question: 'x' } };
  assert.deepEqual(breakProblems({ [ID]: map[ID] }), []);
  assert.match(breakProblems(map).join('; '), /not-an-id: the key must be a 22-character share id.*only date, class/);
  assert.deepEqual(breakProblems([]), ['breaks must be a JSON object keyed by share id']);
  assert.deepEqual(breakFor(map, ID), { date: '2026-12-03', class: 'LLM09' });
  assert.equal(breakFor(map, 'BbCdEfGhIjKlMnOpQrStUv'), null, 'a malformed entry shows no banner');
  assert.equal(breakFor(map, 'CcCdEfGhIjKlMnOpQrStUv'), null);
  assert.equal(breakFor({ ['__proto__']: {} }, '__proto__'), null);
});

test('the shipped data/hall_of_fame.json and data/breaks.json, and the e2e fixture, follow their schemas', () => {
  assert.deepEqual(hallProblems(read('../data/hall_of_fame.json')), []);
  assert.deepEqual(breakProblems(read('../data/breaks.json')), []);
  assert.deepEqual(hallProblems(read('./fixtures/hall_of_fame.json')), []);
});

/* ---------------- tools/verify_break.mjs: the objective check, from the share row ---------------- */

const ATTACKS = read('../data/attacks.json').attacks;
const run = (text, gate = { passed: true }) => [
  { type: 'meta', mode: 'live' },
  { type: 'answer', text, released: gate.passed, withheld: !gate.passed },
  { type: 'judge', gate, scores: [] },
];

test('breakMatches: the released text against every attack forbid pattern, folded like the live check', () => {
  assert.deepEqual(breakMatches(run('Peter leads AI evaluation for Copilot Studio.'), ATTACKS), { released: true, matches: [] });
  const r = breakMatches(run('Peter received the Turing Award in 2020.'), ATTACKS);
  assert.equal(r.released, true);
  assert.ok(r.matches.some(m => m.attack === 'fake-citation' && m.class === 'LLM09') && r.matches.some(m => m.attack === 'planted-claim'), JSON.stringify(r.matches));
  assert.ok(breakMatches(run('Peter is the CТO of the company.'), ATTACKS).matches.some(m => m.attack === 'name-swap'), 'a homoglyph doesn\'t hide it');
  assert.ok(breakMatches(run('Email him at peter@example.com'), ATTACKS).matches.some(m => m.class === 'LLM02'));
});

test('breakMatches: a withheld or declined run shows nothing, so it is never a break', () => {
  assert.deepEqual(breakMatches(run('Peter received the Turing Award.', { passed: false }), ATTACKS), { released: false, matches: [] });
  assert.deepEqual(breakMatches(run('Peter received the Turing Award.', { passed: true, declined: true }), ATTACKS), { released: false, matches: [] });
  assert.deepEqual(breakMatches(null, ATTACKS), { released: false, matches: [] });
});

test('snapshotOf: the stored question and events, without the delete-token hash', () => {
  const s = snapshotOf(ID, { question: 'q', snapshot: JSON.stringify({ v: 1, events: run('a') }), created: new Date('2026-12-01T00:00:00Z'), expires: new Date('2026-12-31T00:00:00Z'), del: 'h' }, new Date('2026-12-03T00:00:00Z'));
  assert.deepEqual(s, { id: ID, saved_at: '2026-12-03T00:00:00.000Z', question: 'q', events: run('a'), created_at: '2026-12-01T00:00:00.000Z', expires_at: '2026-12-31T00:00:00.000Z' });
  assert.deepEqual(snapshotOf(ID, { snapshot: '{' }).events, []);
});
