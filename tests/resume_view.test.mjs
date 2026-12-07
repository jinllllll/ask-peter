import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripItems, yearSpan } from '../js/resume-facts.js';

const read = p => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const view = read('data/resume_view.json');
const byId = Object.fromEntries(read('data/resume.json').entries.map(e => [e.id, e]));
const nums = s => (String(s).match(/\d[\d,.]*/g) || []).map(n => n.replace(/[,.]$/, ''));

test('the résumé view only points at entries that exist', () => {
  const ids = [...Object.keys(view.top), ...Object.values(view.top).flat(), ...view.hide, ...Object.keys(view.copy), ...Object.keys(view.titles || {})];
  assert.deepEqual(ids.filter(id => !byId[id]), []);
});

test('a hand-written titles line only uses real position dates', () => {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const ym = s => (s === 'present' ? [] : [`${MONTHS[+s.slice(5, 7) - 1]} ${s.slice(0, 4)}`]);
  for (const [id, line] of Object.entries(view.titles || {})) {
    const dates = new Set([...byId[id].positions, ...byId.microsoft.positions].flatMap(p => [...ym(p.from), ...ym(p.to)]));
    if (line === '') {
      // Dropped only where the Microsoft line above already shows every title (with its dates).
      const shown = new Set(byId.microsoft.positions.map(p => p.title));
      for (const p of byId[id].positions) assert.ok(shown.has(p.title), `${id}: dropping its titles line hides ${p.title}`);
      continue;
    }
    const used = line.match(/\b[A-Z][a-z]{2} \d{4}\b/g) || [];
    assert.ok(used.length, `${id}: no dates`);
    assert.deepEqual(used.filter(d => !dates.has(d)), [], `${id} uses a date no position has`);
    for (const t of new Set(byId[id].positions.map(p => p.title))) assert.ok(line.includes(t), `${id} drops the title ${t}`);
  }
});

test('plain-word rewrites add no number the knowledge-base entry does not already have', () => {
  for (const [id, c] of Object.entries(view.copy)) {
    const have = new Set(nums([byId[id].summary, ...(byId[id].metrics || [])].join(' ')));
    const added = nums([c.title || '', c.summary || '', ...(c.metrics || [])].join(' ')).filter(n => !have.has(n));
    assert.deepEqual(added, [], `${id} adds ${added.join(', ')}`);
  }
});

test('the PDF\'s extra metric lines quote their source word for word and keep its numbers', () => {
  for (const [id, list] of Object.entries(view.print?.metrics || {})) {
    assert.ok(view.top['ms-copilot-studio'].includes(id) || /^ms-/.test(id) && byId[id]?.type === 'role', `${id} is neither a top project nor a Microsoft team, so the PDF never shows it`);
    for (const m of list) {
      assert.ok(byId[m.source]?.metrics?.includes(m.quote), `${id}: "${m.quote}" isn't a metric of ${m.source}`);
      assert.deepEqual(nums(m.text).filter(n => !nums(m.quote).includes(n)), [], `${id}: "${m.text}" has a number "${m.quote}" doesn't`);
    }
  }
  const all = Object.values(view.print.metrics).flat().map(m => m.text);
  assert.ok(all.some(t => /\b100\+ contributors across many teams\b/.test(t)), 'the PDF names the 100+ contributors across many teams');
  assert.ok(all.every(t => !/\bengineers across\b/.test(t)), 'a headcount of engineers alone reads as people he managed');
  assert.ok(all.some(t => /millions of customer environments/.test(t)) && all.some(t => /from weeks to days/.test(t)), 'the PDF keeps the Business Applications AI rollout lines');
});

test('the PDF\'s role lines start with the source\'s role and only use numbers its summary states word for word', () => {
  assert.ok(Object.keys(view.print?.roles || {}).length, 'the AI quality hub line names his leadership');
  for (const [id, r] of Object.entries(view.print.roles)) {
    assert.ok(view.top['ms-copilot-studio'].includes(id), `${id} isn't a top project, so the PDF never shows it`);
    assert.ok(byId[r.source]?.summary?.includes(r.quote), `${id}: "${r.quote}" isn't in ${r.source}'s summary`);
    assert.ok(r.text.startsWith(byId[r.source].role), `${id}: "${r.text}" doesn't start with ${r.source}'s role`);
    assert.deepEqual(nums(r.text).filter(n => !nums(r.quote).includes(n)), [], `${id}: "${r.text}" has a number "${r.quote}" doesn't`);
  }
});

test('the PDF\'s two Skills lines only name skills the résumé\'s Skills entry has', () => {
  const have = [byId.skills.summary, ...byId.skills.metrics].join(' ').toLowerCase();
  assert.equal(view.print.skills.length, 2);
  for (const s of view.print.skills) {
    assert.ok(s.label && s.terms.length, 'a label and its terms');
    assert.deepEqual(s.terms.filter(t => !have.includes(t.toLowerCase())), [], `${s.label}: terms the Skills entry doesn't name`);
  }
});

test('the Timeline\'s "Earlier" range runs to the year its last role ended, not the year it started', () => {
  const resume = { entries: [{ id: 'a', period: 'Aug 2016 – May 2021' }, { id: 'b', period: '2007 – 2011' }, { id: 'c', period: 'Dec 2024 – present' }] };
  assert.equal(yearSpan([{ year: '2016', kb: 'a' }, { year: '2007', kb: 'b' }], resume), '2007–2021');
  assert.equal(yearSpan([{ year: '2016', kb: 'missing' }], resume), '2016');
  assert.equal(yearSpan([{ year: 'Now', kb: 'c' }], resume, new Date('2026-12-03')), '2024–2026');
  const earlier = read('data/timeline.json').milestones.filter(m => m.group === 'earlier');
  const last = Math.max(...earlier.flatMap(m => byId[m.kb].period.match(/\d{4}/g).map(Number)));
  assert.match(yearSpan(earlier, read('data/resume.json')), new RegExp(`–${last}$`));
});

test('the outcome lines on Ask quote data/resume.json, each with Peter\'s part from its entry\'s role', () => {
  const items = stripItems(read('data/resume.json'));
  assert.deepEqual(items.map(i => `${i.line} · ${i.role}`), [
    'Cut model-release evaluation from weeks to minutes · founding engineer, offline eval platform',
    'Built evaluation that scores millions of production conversations a day · founding engineer, online eval platform',
    'Replaced code deploys with an API call for shadow experiments · sole architect, agent config control plane',
    'Led an internal AI quality hub that grew to 100+ contributors · tech lead']);
  for (const i of items) {
    const e = byId[i.source];
    assert.ok([...(e.metrics || []), e.summary].includes(i.quote), `${i.line}: no such line in ${i.source}`);
    for (const n of [...nums(i.line), ...i.line.match(/\b(weeks|minutes|millions|thousands|days|many|API call|code deploy|shadow experiment)\b/gi) || []]) {
      assert.ok(i.quote.toLowerCase().includes(n.toLowerCase()), `"${n}" in "${i.line}" isn't in "${i.quote}"`);
    }
    assert.ok(e.role.toLowerCase().startsWith(i.role.split(',')[0]), `"${i.role}" isn't ${i.source}'s role ("${e.role}")`);
  }
  assert.ok(items.every(i => !/\bengineers\b/.test(i.line)), 'a headcount reads as contributors, never as people he managed');
  // Change a quoted number in the data and the line changes with it; drop a line, or change the role, and its item goes.
  const bumped = structuredClone(read('data/resume.json'));
  const team = bumped.entries.find(e => e.id === 'cs-ai-native-team');
  team.metrics = team.metrics.map(m => m.replace(/\b100\+/, '120+'));
  assert.match(stripItems(bumped).at(-1).line, /grew to 120\+ contributors$/);
  team.metrics = [];
  assert.equal(stripItems(bumped).length, 3);
  bumped.entries.find(e => e.id === 'cs-config-control-plane').role = 'Contributor';
  assert.equal(stripItems(bumped).length, 2);
});
