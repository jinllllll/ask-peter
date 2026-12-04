import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { caseStudiesHtml, seeAboveHtml } from '../js/case-studies.js';
import { esc } from '../js/html.js';
import { askLink, cleanQuestion, prefillFrom } from '../js/ask-prefill.js';

const text = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const read = p => JSON.parse(text(p));
const data = read('data/case_studies.json');
const view = read('data/resume_view.json');
const resume = Object.fromEntries(read('data/resume.json').entries.map(e => [e.id, e]));
const kb = Object.fromEntries(read('api/data/kb.json').entries.map(e => [e.id, e]));
const nums = s => (String(s).match(/\d[\d,.]*\+?/g) || []).map(n => n.replace(/[,.]$/, '')).sort();
const said = e => [e.summary, ...(e.metrics || [])].join(' \n ');
const cardText = s => [s.title, s.role, s.problem, ...s.built, ...s.metrics.map(m => m.text), ...s.decisions.flatMap(d => [d.choice, d.tradeoff])].join(' ');

test('every result chip quotes its source entry word for word in resume.json and kb.json, with the same numbers', () => {
  for (const s of data.studies) {
    assert.ok(s.metrics.length, `${s.id} has no results`);
    for (const m of s.metrics) {
      for (const [name, src] of [['resume.json', resume], ['kb.json', kb]]) {
        assert.ok(src[m.source], `${s.id}: ${m.source} is not in ${name}`);
        assert.ok(said(src[m.source]).includes(m.quote), `${s.id}: "${m.quote}" is not in ${name} ${m.source}`);
      }
      assert.deepEqual(nums(m.text), nums(m.quote), `${s.id}: "${m.text}" changes the numbers of "${m.quote}"`);
    }
  }
});

test('nothing unconfirmed is published, and no card adds a number the résumé does not have', () => {
  assert.doesNotMatch(text('data/case_studies.json'), /to confirm|\[peter/i);
  const published = new Set(nums(Object.values(resume).map(e => [e.role, said(e)].join(' ')).join(' ')));
  for (const s of data.studies) {
    const added = nums(cardText(s)).filter(n => !published.has(n));
    assert.deepEqual(added, [], `${s.id} adds ${added.join(', ')}`);
  }
});

test('each card is compact: one problem line, 1–3 bullets, a question to ask; decisions are confirmed pairs only', () => {
  const ids = new Set();
  for (const s of data.studies) {
    assert.ok(/^[a-z-]+$/.test(s.id) && !ids.has(s.id), `bad or repeated id ${s.id}`);
    ids.add(s.id);
    assert.ok(s.problem && !s.problem.includes('\n') && s.problem.length <= 140, `${s.id}: problem is one short line`);
    assert.ok(s.built.length >= 1 && s.built.length <= 3, `${s.id}: 1–3 bullets`);
    assert.ok(Array.isArray(s.decisions) && s.decisions.every(d => d.choice && d.tradeoff), `${s.id}: decisions are {choice, tradeoff}`);
    assert.equal(cleanQuestion(s.ask), s.ask, `${s.id}: the question survives the prefill sanitizer unchanged`);
  }
});

test('the cards replace the résumé projects they cover without losing any of their numbers', () => {
  for (const s of data.studies) {
    for (const id of s.covers) {
      assert.equal(resume[id]?.type, 'project', `${s.id} covers ${id}, which is not a résumé project`);
      const page = { ...resume[id], ...view.copy[id] };
      const lost = nums([page.role, said(page)].join(' ')).filter(n => !nums(cardText(s)).includes(n));
      assert.deepEqual(lost, [], `${s.id} drops ${lost.join(', ')} from ${id}`);
    }
  }
});

test('the Decisions list renders only when there are confirmed decisions', () => {
  const out = String(caseStudiesHtml(data));
  assert.equal((out.match(/class="cs-card"/g) || []).length, data.studies.length);
  assert.doesNotMatch(out, /Decisions/);
  const one = { studies: [{ ...data.studies[0], decisions: [{ choice: 'A <choice>', tradeoff: 'its cost' }, { choice: 'unconfirmed' }] }] };
  const withD = String(caseStudiesHtml(one));
  assert.match(withD, /<p class="cs-k">Decisions<\/p><ul><li><strong>A &lt;choice&gt;<\/strong> its cost<\/li><\/ul>/);
  assert.doesNotMatch(withD, /unconfirmed/);
  assert.equal(String(caseStudiesHtml(null)), '');
  assert.match(String(seeAboveHtml(data, ['cs-offline-eval'])), /data-work="work-offline-eval"/);
  assert.equal(String(seeAboveHtml(data, ['cs-online-eval'])), '');
});

test('"Ask my AI about this" links carry the question in #/?q= and come back out clean', () => {
  for (const s of data.studies) {
    const link = askLink(s.ask);
    assert.ok(String(caseStudiesHtml(data)).includes(`href="${esc(link)}"`), link);
    assert.equal(prefillFrom(link), s.ask);
  }
});
