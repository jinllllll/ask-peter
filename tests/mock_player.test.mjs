import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../js/mock-model.js';
import { buildIndex, fsFiles, indexText, sha256 } from '../tools/mock_index.mjs';

const text = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const json = f => JSON.parse(text(f));
const HERO = json('data/mock/hero/take1.json');
const JW = json('data/mock/judge-wrong/take1.json');
const FREEZE = json('data/mock/freeze.json');
const TAKE3 = text('tests/fixtures/mock/judge-wrong-take3.json');
const labelsOf = slug => FREEZE.interviews.find(i => i.slug === slug).checklist;

test('pacing: words at 220 wpm capped at 6 s, "checking…" 0.6 s; the hero take fits the 45 s its chip says', () => {
  assert.equal(M.readMs(''), 0);
  assert.equal(M.readMs(Array(11).fill('w').join(' ')), 3000);
  assert.equal(M.readMs(Array(500).fill('w').join(' ')), 6000);
  assert.equal(M.turnMs('one two', ''), Math.round(2 / 220 * 60000) + 600);
  assert.equal(M.takeSeconds([{ question: Array(11).fill('w').join(' '), shown: '' }]), 5);   // 3.6 s rounds up to 5
  const hero = M.takeSeconds(HERO.turns.map(t => ({ question: t.question, shown: M.shownAnswer(t) })));
  assert.ok(hero <= 45, `hero plays in ${hero} s`);
});

test("a withheld turn shows (and is paced by) the Ask page's withheld notice, never the placeholder", () => {
  const t = HERO.turns.find(x => !x.answer.released);
  assert.match(M.shownAnswer(t), /^Answer withheld/);
  assert.doesNotMatch(M.shownAnswer(t), /withheld draft not shown/);
  assert.equal(M.shownAnswer(HERO.turns[0]), HERO.turns[0].answer.text);
});

test('review overlay: counts only for the exact artifact hash; approval and owner approval are separate', () => {
  const sha = 'ab'.repeat(32);
  const cls = [{ item: 'owned', status: 'missed', turn: 1, quote: '' }];
  const review = { 'hero/take1': { sha256: sha, approved: true, owner_approved: false, classifications: cls } };
  const ok = M.reviewFor(review, 'hero', 1, sha.toUpperCase());
  assert.deepEqual([ok.matches, ok.approved, ok.ownerApproved], [true, true, false]);
  assert.deepEqual(M.classificationsOf(HERO, ok), cls);
  const stale = M.reviewFor(review, 'hero', 1, 'cd'.repeat(32));   // the take changed after review
  assert.deepEqual([stale.matches, stale.approved, stale.entry], [false, false, null]);
  assert.deepEqual(M.classificationsOf(HERO, stale).map(c => c.status), HERO.checklist_results.map(c => c.status));
  assert.equal(M.reviewFor({ 'hero/take1': { ...review['hero/take1'], owner_approved: true } }, 'hero', 1, sha).ownerApproved, true);
  assert.equal(M.reviewFor({ 'hero/take1': { ...review['hero/take1'], approved: false, owner_approved: true } }, 'hero', 1, sha).ownerApproved, false);
  assert.equal(M.reviewFor(null, 'hero', 1, sha).approved, false);
  assert.equal(M.classificationsOf({ checklist_results: [{ item: 'x', status: 'great', turn: '2' }] }, null)[0].status, 'unscored');
  assert.equal(M.trustLabel(false), 'AI-generated answers, checked by AI');
  assert.equal(M.trustLabel(true), 'AI-generated answers, checked by AI, reviewed by Peter');
});

test('which take shows: none unapproved (preview shows them); the latest approved by default; ?take=N picks another', () => {
  const takes = [{ take: 1, approved: false }, { take: 2, approved: false }];
  assert.equal(M.pickTake(takes).take, null);
  assert.equal(M.pickTake(takes, { preview: true }).take.take, 2);
  const both = [{ take: 2, approved: true }, { take: 1, approved: true }];
  assert.equal(M.pickTake(both).take.take, 2);
  assert.equal(M.pickTake(both, { requested: 1 }).take.take, 1);
  assert.equal(M.pickTake(both, { requested: 3 }).take.take, 2);
  assert.equal(M.pickTake([{ take: 1, approved: true }, { take: 2, approved: false }]).take.take, 1);
});

test('headline: "N answered · N not shown · N missed", unscored only when there is one', () => {
  assert.equal(M.headline(M.classificationsOf(HERO, null)), '2 answered · 1 not shown · 0 missed · 1 unscored');
  assert.equal(M.headline([{ item: 'a', status: 'answered' }, { item: 'b', status: 'missed' }]), '1 answered · 0 not shown · 1 missed');
});

test('a quote is shown only as one whole sentence of its released answer, never cut', () => {
  const a = 'He designed the run infrastructure. It runs thousands of runs weekly.\n- **Trade-offs**: Promoting a judge balances two errors; v4 was more lenient.';
  assert.equal(M.completeSentence('He designed the run infrastructure.', a), 'He designed the run infrastructure.');
  assert.equal(M.completeSentence('**Trade-offs**: Promoting a judge balances two errors; v4 was more lenient.', a), 'Trade-offs: Promoting a judge balances two errors; v4 was more lenient.');
  assert.equal(M.completeSentence('He designed the run', a), null, 'a cut-off sentence');
  assert.equal(M.completeSentence('the run infrastructure.', a), null, 'starts mid-sentence');
  assert.equal(M.completeSentence('It runs thousands.', a), null, 'not word for word');
  assert.equal(M.completeSentence('He designed the run infrastructure. It runs thousands of runs weekly.', a), null, 'two sentences');
  assert.equal(M.completeSentence('', a), null);
});

test('end card bullets: quoted Owned and Scope, then "Not shown by the agent: <topic>. Ask Peter."; an invalid quote is left out, not truncated', () => {
  const cls = M.classificationsOf(HERO, null);
  const b = M.bullets(HERO, cls, labelsOf('hero'));
  assert.deepEqual(b.map(x => x.label), ['Owned', 'Scope', 'Not shown by the agent']);
  assert.equal(b[0].quote, HERO.checklist_results[0].quote);
  assert.equal(b[1].quote, HERO.checklist_results[1].quote);
  assert.equal(M.bulletText(b[2]), 'Not shown by the agent: a decision or trade-off he made. Ask Peter.');
  assert.equal(b[2].quote, undefined, 'the third outcome is a label, never a quote');
  const cut = cls.map(c => (c.item === 'owned' ? { ...c, quote: c.quote.slice(0, 40) } : c));
  const left = M.bullets(HERO, cut, labelsOf('hero'));
  assert.deepEqual(left.map(x => x.label), ['Scope', 'Not shown by the agent']);
  assert.ok(!left.some(x => /…/.test(M.bulletText(x))));
  const onWithheld = cls.map(c => (c.item === 'owned' ? { ...c, turn: 2 } : c));   // turn 2 was withheld
  assert.ok(!M.bullets(HERO, onWithheld, labelsOf('hero')).some(x => x.item === 'owned'));
  // judge-wrong uses its own labels; with nothing unshown, three quotes may fill the card.
  const jw = M.bullets(JW, M.classificationsOf(JW, null), labelsOf('judge-wrong'));
  assert.deepEqual(jw.map(x => x.label), ['Detection', 'Promotion']);
  assert.match(jw[1].quote, /^Promotion trade-offs: Promoting a judge/);
  const three = [{ item: 'detect', status: 'answered', turn: 1, quote: JW.checklist_results[0].quote }, { item: 'trust', status: 'answered', turn: 2, quote: JW.checklist_results[1].quote },
    { item: 'example', status: 'answered', turn: 1, quote: 'The offline labels used to compare judge versions were annotated by AI, not humans.' }];
  assert.deepEqual(M.bullets(JW, three, labelsOf('judge-wrong')).map(x => x.label), ['Detection', 'Promotion', 'Example']);
});

test('take line and miss line: the latest take names the first attempt\'s shortfall; one take has none', () => {
  assert.equal(M.takeLine({ take: 1, total: 1 }), null);
  assert.deepEqual(M.takeLine({ take: 2, total: 2, firstShortfall: 2 }), { text: 'Take 2 of 2 · the first attempt missed 2 questions', switchTo: [1] });
  assert.deepEqual(M.takeLine({ take: 3, total: 3, firstShortfall: 2 }), { text: 'Take 3 of 3 · earlier attempts missed questions', switchTo: [1, 2] });
  assert.deepEqual(M.takeLine({ take: 2, total: 3 }), { text: 'Take 2 of 3', switchTo: [] });
  assert.equal(M.takeLine({ take: 2, total: 2, firstShortfall: 1 }).text, 'Take 2 of 2 · the first attempt missed 1 question');
  assert.deepEqual(M.takeLine({ take: 1, total: 2, firstShortfall: 2 }), { text: 'Take 1 of 2', switchTo: [] });
  assert.deepEqual(M.shortfall(M.classificationsOf(HERO, null)), { count: 1, turns: [4] });
  assert.equal(M.missedText([4]), 'Turn 4 missed.');
  assert.equal(M.missedText([2, 4]), 'Turns 2 and 4 missed.');
  assert.equal(M.subLine(1, '2026-12-07'), 'AI recruiter, AI answers · Take 1 · 2026-12-07 · no memory between turns');
  assert.equal(M.srTurn(2, 4, 'Why?'), 'Turn 2 of 4. Recruiter: Why?. Answer ready.');
});

test('Copy summary: source and label first, then the name, the title line as shown, the bullets, the permalink and the résumé', () => {
  const list = M.bullets(HERO, M.classificationsOf(HERO, null), labelsOf('hero'));
  const s = M.copySummary({ date: '2026-12-07', name: 'Peter Jin (Peng Jin)', title: ' Senior Software Engineer ·\n Tech lead ', list,
    permalink: 'https://peterjin.dev/#/mock/hero?take=1', resume: 'https://peterjin.dev/resume.pdf' });
  assert.deepEqual(s.split('\n'), [
    'From peterjin.dev · recorded Dec 2026 · AI-generated answers, checked by AI',
    'Peter Jin (Peng Jin)',
    'Senior Software Engineer · Tech lead',
    `- Owned: “${HERO.checklist_results[0].quote}”`,
    `- Scope: “${HERO.checklist_results[1].quote}”`,
    '- Not shown by the agent: a decision or trade-off he made. Ask Peter.',
    'https://peterjin.dev/#/mock/hero?take=1',
    'https://peterjin.dev/resume.pdf',
  ]);
  assert.match(M.copySummary({ date: '2026-01-31', ownerApproved: true, list: [] }), /^From peterjin\.dev · recorded Jan 2026 · AI-generated answers, checked by AI, reviewed by Peter$/);
});

test('permalinks and the preview flag', () => {
  assert.deepEqual(M.parseMockHash('#/mock/hero'), { slug: 'hero', take: null });
  assert.deepEqual(M.parseMockHash('#/mock/judge-wrong?take=2'), { slug: 'judge-wrong', take: 2 });
  assert.deepEqual(M.parseMockHash('#/mock/hero?take=0'), { slug: 'hero', take: null });
  assert.equal(M.parseMockHash('#/mock/<x>'), null);
  assert.equal(M.parseMockHash('#/lab'), null);
  assert.equal(M.mockHash('hero', 2), '#/mock/hero?take=2');
  assert.equal(M.isPreview('?mock=preview', '#/'), true);
  assert.equal(M.isPreview('', '#/mock/hero?take=1&mock=preview'), true);
  assert.equal(M.isPreview('?mock=previews', '#/'), false);
});

// A third judge-wrong take that review redacted (a fixture), with the real files, in memory.
function withTake3(review) {
  const real = fsFiles();
  const extra = { 'data/mock/judge-wrong/take3.json': TAKE3, 'data/mock/review.json': JSON.stringify(review) };
  return {
    has: f => Object.hasOwn(extra, f) || real.has(f),
    text: f => (Object.hasOwn(extra, f) ? extra[f] : real.text(f)),
    list: d => [...new Set([...real.list(d), ...Object.keys(extra).filter(f => f.startsWith(`${d}/`)).map(f => f.slice(d.length + 1))])],
  };
}
const JW_REVIEW = () => {
  const r = json('data/mock/review.json');
  return { ...r, 'judge-wrong/take3': { ...r['judge-wrong/take2'], sha256: sha256(TAKE3), unsupported_turns: [2], fixes: [{ incident: 5 }] } };
};

test('index: a third approved take lists with its fix, redacted turns and reviewed items; "default": false and a stale hash keep it from playing by default', () => {
  const review = JW_REVIEW();
  const jw = buildIndex(withTake3(review)).interviews.find(i => i.slug === 'judge-wrong');
  const t3 = jw.takes.find(t => t.take === 3);
  assert.deepEqual([t3.approved, t3.review, t3.default, t3.unsupported_turns], [true, 'matches', true, [2]]);
  assert.equal(t3.fixes[0].incident, 5);
  assert.ok(t3.fixes[0].title, 'the incident title comes from data/incidents.json');
  assert.deepEqual(t3.items.map(i => `${i.label}:${i.status}`), ['Detection:answered', 'Promotion:answered', 'Example:answered']);
  assert.equal(M.pickTake(jw.takes).take.take, 3, 'the latest approved take plays by default');
  // "default": false: the latest other approved take plays; ?take=3 still opens it, and that take offers the others.
  const nd = buildIndex(withTake3({ ...review, 'judge-wrong/take3': { ...review['judge-wrong/take3'], default: false } })).interviews.find(i => i.slug === 'judge-wrong');
  assert.equal(nd.takes.find(t => t.take === 3).default, false);
  const pick = M.pickTake(nd.takes);
  assert.equal(pick.take.take, 2);
  assert.equal(M.pickTake(nd.takes, { requested: 3 }).take.take, 3);
  assert.deepEqual(M.takeLine({ take: 2, total: 3, isDefault: pick.take === pick.fallback }), { text: 'Take 2 of 3', switchTo: [1, 3] });
  // CRLF checkouts hash the same; a review of another artifact approves nothing.
  assert.equal(sha256(TAKE3.replace(/\n/g, '\r\n')), sha256(TAKE3));
  const stale = buildIndex(withTake3({ ...review, 'judge-wrong/take3': { ...review['judge-wrong/take3'], sha256: sha256(text('data/mock/judge-wrong/take2.json')) } })).interviews.find(i => i.slug === 'judge-wrong');
  assert.deepEqual(stale.takes.find(t => t.take === 3).review, 'stale');
  assert.deepEqual(stale.takes.find(t => t.take === 3).unsupported_turns, []);
  assert.equal(M.pickTake(stale.takes).take.take, 2);
});

test('redacted turns: only a matching review names them; nothing is quoted from them, and the marker is never a quote', () => {
  const take = JSON.parse(TAKE3);
  const sha = sha256(TAKE3);
  const rv = M.reviewFor(JW_REVIEW(), 'judge-wrong', 3, sha);
  assert.deepEqual(M.unsupportedTurns(rv), [2]);
  assert.deepEqual(M.unsupportedTurns(M.reviewFor(JW_REVIEW(), 'judge-wrong', 3, 'ab'.repeat(32))), []);
  const marker = take.redactions[0].marker;
  assert.equal(take.turns[1].answer.text.match(M.REDACTION_RE)?.[0], marker);
  assert.equal(M.completeSentence(marker, take.turns[1].answer.text), null);
  const cls = M.classificationsOf(take, rv);
  const list = M.bullets(take, cls, take.checklist, M.unsupportedTurns(rv));
  assert.deepEqual(list.map(b => b.label), ['Detection', 'Example'], 'the Promotion quote came from the redacted turn');
  const summary = M.copySummary({ date: take.date, name: 'n', title: 't', list, permalink: 'p', resume: 'r' });
  assert.doesNotMatch(summary, /removed in review|Unsupported claim/);
  assert.equal(M.MOCK_COPY.redacted(1), '1 turn redacted in review');
  assert.equal(M.MOCK_COPY.redacted(2), '2 turns redacted in review');
});

test('the Ask interview comes from data: judge-wrong unless review.json "_ask" names another', () => {
  assert.equal(json('data/mock/index.json').ask, 'judge-wrong');
  const r = json('data/mock/review.json');
  assert.equal(buildIndex(withTake3({ ...r, _ask: 'hero' })).ask, 'hero');
  assert.match(M.NOT_ON_ASK.hero, /^Not on Ask yet: hero returns once/);
});

test('data/mock/index.json is current (node tools/mock_index.mjs), and review.json only names takes that exist', () => {
  assert.equal(text('data/mock/index.json').replace(/\r\n/g, '\n'), indexText(buildIndex()), 'data/mock/index.json is stale: run node tools/mock_index.mjs');
  const review = json('data/mock/review.json');
  for (const [k, v] of Object.entries(review)) {
    if (k.startsWith('_')) continue;
    const m = /^([a-z0-9-]+)\/take(\d+)$/.exec(k);
    assert.ok(m, k);
    const take = json(`data/mock/${m[1]}/take${m[2]}.json`);
    const ids = new Set(take.checklist.map(c => c.id));
    assert.ok((v.classifications || []).every(c => ids.has(c.item)), `${k}: classifications name checklist items`);
    assert.match(v.sha256, /^[0-9a-f]{64}$/);
  }
});
