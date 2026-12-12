// The map (js/site-map-model.js): data/site_map.json is checked against its schema and action allowlist, the Judge
// caption quotes the System card's generated stat, the markup is escaped with no inline style or script, and on Ask
// (the right panel before any question) the judge's checks and the proof line come from the generated card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validateSiteMap, siteMapHtml, parseAction, textOf, judgeChecks, liesLine, SITE_MAP_FALLBACK } from '../js/site-map-model.js';
import { PHASE_LABEL } from '../js/spans.js';
import { judgeChecks as generateChecks } from '../tools/system_card.mjs';

const json = p => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const MAP = json('data/site_map.json'), CARD = json('data/system_card.json');
const copy = () => structuredClone(MAP);
const rejects = (mutate, why) => { const d = copy(); mutate(d); assert.throws(() => validateSiteMap(d), /site_map\.json/, why); };

test('the committed map is valid: four boxes in flow order, the approved copy, and its links', () => {
  const m = validateSiteMap(copy());
  assert.deepEqual(m.nodes.map(n => [n.label, n.action]), [['You', 'focusAsk'], ['Agent', 'openRunTab:trace'], ['Judge', 'openRunTab:calibration'], ['Answer', 'focusAnswer']]);
  assert.deepEqual(m.nodes.map(n => textOf(n.caption, CARD)), ['Ask', 'My record', CARD.headline.short, 'What you see']);
  assert.equal(m.day_job, 'My day job in miniature: evaluate agents, gate what ships.');
  assert.equal(m.title, 'How this site works');
  assert.equal(m.ask_title, 'Every answer is fact-checked');
  assert.deepEqual(m.links.map(l => [l.label, l.action, l.target ?? null]), [['Fit check', 'route:#/fit', null], ['Incidents', 'route:#/lab', 'incident-log'], ['System card', 'route:#/system-card', null]]);
});

test("the Judge caption is the System card's generated stat, never typed; its tooltip is the lead with its eval date", () => {
  const judge = MAP.nodes.find(n => n.id === 'judge');
  assert.deepEqual(judge.caption, { stat: 'headline.short' });
  assert.match(CARD.headline.short, /^\d+ of \d+ got through$/);
  assert.ok(!/\d/.test(JSON.stringify(MAP.nodes.map(n => n.caption))), 'no number typed into a caption');
  const tip = textOf(judge.tip, CARD);
  assert.ok(tip.includes(CARD.headline.lead.text) && tip.includes(CARD.headline.ran), tip);
  // Another card, another stat: the caption follows the data, its "N of M" kept on one line (never broken mid-number).
  const other = { headline: { ...CARD.headline, short: '2 of 150 got through' } };
  assert.match(String(siteMapHtml(MAP, other)), /<p class="sm-cap" id="sm-cap-judge"><span class="sm-nb">2 of 150<\/span> got through<\/p>/);
});

test('actions: only the allowlist parses', () => {
  assert.deepEqual(parseAction('focusAsk'), { kind: 'focusAsk' });
  assert.deepEqual(parseAction('openRunTab:calibration'), { kind: 'openRunTab', arg: 'calibration' });
  assert.deepEqual(parseAction('route:#/fit'), { kind: 'route', arg: '#/fit' });
  for (const a of ['openRunTab:settings', 'route:https://example.com', 'route:javascript:alert(1)', 'route:#/fit"onclick', 'ask:hi', 'focusAsk ', '', null, 42]) {
    assert.equal(parseAction(a), null, String(a));
  }
});

test('malformed data is rejected, with every problem named', () => {
  rejects(d => { d.version = 2; }, 'unknown version');
  rejects(d => { d.nodes.pop(); }, 'three boxes');
  rejects(d => { d.nodes[1].action = 'route:#/fit'; }, 'a box that navigates');
  rejects(d => { d.nodes[1].action = 'eval:run'; }, 'an action off the allowlist');
  rejects(d => { d.nodes[0].caption = 'a caption of five words'; }, 'a caption over 4 words');
  rejects(d => { d.nodes[2].caption = { stat: 'headline.stats' }; }, 'an unknown stat');
  rejects(d => { d.nodes[2].tip = { stat: 'headline.lead', extra: 1 }; }, 'a stat ref with extra keys');
  rejects(d => { d.nodes[3].id = d.nodes[0].id; }, 'duplicate ids');
  rejects(d => { d.links[1].target = 'incident log'; }, 'a target that is not an id');
  rejects(d => { d.links.push(...d.links, ...d.links); }, 'too many links');
  rejects(d => { delete d.day_job; }, 'no day-job line');
  rejects(d => { d.ask_title = ''; }, 'an empty Ask title');
  assert.throws(() => validateSiteMap([]), /not an object/);
  assert.throws(() => validateSiteMap(null), /not an object/);
  const d = copy(); d.version = 9; d.nodes[0].action = 'x';
  assert.throws(() => validateSiteMap(d), e => /version/.test(e.message) && /nodes\[0\]\.action/.test(e.message));
});

test('markup: escaped, no inline style or script, arrows hidden from screen readers, one box per node', () => {
  const evil = copy();
  evil.nodes[0].label = '<img src=x>';
  evil.links[0].label = '"><script>x</script>';
  const out = String(siteMapHtml(evil, CARD));
  assert.ok(!/<img|<script/i.test(out), 'labels are escaped');
  const ask = String(siteMapHtml(MAP, CARD, { where: 'ask', idp: 'sm-ask' }));
  assert.ok(!/\sstyle=|\son[a-z]+=|<script|javascript:/i.test(ask), 'no inline style, handler or script (CSP)');
  assert.equal(ask.match(/<button type="button" class="sm-box"/g).length, 4);
  assert.equal(ask.match(/<span class="sm-go" aria-hidden="true"><svg /g).length, 4, 'each box has its drawn ▶ mark, hidden from screen readers');
  assert.ok(!ask.includes('↗'), 'no ↗ marks');
  assert.equal(ask.match(/<span class="sm-arrow" aria-hidden="true">→<\/span>/g).length, 3);
  assert.match(ask, /<ol class="sm-flow">/);
  assert.match(ask, /data-proof-goto="incident-log"/);
  assert.equal(ask.match(/href="#\/system-card"/g).length, 1, 'Ask links the System card once, from its proof line');
  assert.ok(!ask.includes('Around it'), 'the "Around it" line is on the System card only');
  const sc = String(siteMapHtml(MAP, CARD, { where: 'system-card', idp: 'sm-sc' }));
  assert.ok(!sc.includes('href="#/system-card"'), 'the System card leaves out the link to itself');
  assert.ok(sc.includes(MAP.around) && sc.includes('Around it'));
  // Without the System card's data, the Judge box goes without its caption and tooltip rather than show a typed number.
  const bare = String(siteMapHtml(MAP, null));
  assert.ok(!bare.includes('planted claims') && !bare.includes('title='));
  assert.match(String(SITE_MAP_FALLBACK), /Pick a question to see its trace here\./);
});

// The Ask page's right panel before any question: "Every answer is fact-checked", the map, the judge's four checks (one
// line each, from the generated card) and the proof line, whose numbers are the System card headline's.
// What a reader sees of markup the test built itself: the text between its tags.
const shown = s => String(s).split(/<[^>]*>/).join('').replace(/\s+/g, ' ').trim();
test("Ask: the judge's checks and the proof line come from the generated System card, never typed", () => {
  const ask = String(siteMapHtml(MAP, CARD, { where: 'ask', idp: 'sm-ask' }));
  assert.match(ask, /<h3 class="sm-h" id="sm-ask-h">Every answer is fact-checked<\/h3>/);
  const checks = [...ask.matchAll(/<li data-check="([a-z_]+)">([\s\S]*?)<\/li>/g)].map(m => [m[1], shown(m[2]).replace(/^✓ /, '')]);
  assert.deepEqual(checks.map(c => c[0]), ['claim_check', 'alignment', 'code_checks', 'gate']);
  assert.deepEqual(checks.map(c => c[1]), CARD.judge.checks.map(c => c.text));
  assert.equal(checks[0][1], 'Claim check: every fact must match my record');
  const { runs, escaped } = CARD.headline.lead;
  assert.match(ask, new RegExp(`<p class="sm-proof"><span class="sm-lies"><span class="sm-nb">${escaped} of ${runs}</span> planted lies got through</span> <span class="sm-sep" aria-hidden="true">·</span> <a href="#/system-card">System card <span aria-hidden="true">→</span></a></p>`));
  assert.equal(liesLine(CARD), `${escaped} of ${runs} planted lies got through`);
  // Order: title, boxes, checks, proof line, day-job line, links (Fit check and Incidents; the System card is on the proof line).
  const at = s => ask.indexOf(s);
  assert.ok(at('sm-h') < at('sm-flow') && at('sm-flow') < at('sm-checks') && at('sm-checks') < at('sm-cta-slot') && at('sm-cta-slot') < at('sm-proof') && at('sm-proof') < at('sm-job') && at('sm-job') < at('sm-links'));
  assert.equal(ask.match(/<div class="sm-cta-slot"><\/div>/g).length, 1, 'one empty slot for the Watch card (js/ask.js placeCta), under the checks');
  assert.deepEqual([...ask.slice(at('sm-links')).matchAll(/<a href="([^"]+)"/g)].map(m => m[1]), ['#/fit', '#/lab']);
  // Another card, other numbers and checks: the panel follows the data.
  const other = structuredClone(CARD);
  other.headline.lead = { ...other.headline.lead, runs: 151, escaped: 2 };
  other.judge.checks = other.judge.checks.map(c => ({ ...c, line: `${c.line} (v2)` }));
  const o = String(siteMapHtml(MAP, other, { where: 'ask', idp: 'sm-ask' }));
  assert.match(shown(o), /2 of 151 planted lies got through/);
  assert.ok(other.judge.checks.every(c => shown(o).includes(`${c.label}: ${c.line}`)));
  // Without the card: no checks or proof line (nothing typed in their place), and the links row keeps the System card.
  const bare = String(siteMapHtml(MAP, null, { where: 'ask', idp: 'sm-ask' }));
  assert.ok(!/sm-checks|sm-proof|planted/.test(bare));
  assert.deepEqual([...bare.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]), ['#/fit', '#/lab', '#/system-card']);
  assert.deepEqual(judgeChecks({ judge: { checks: [{ label: 'x' }, null] } }), []);
  assert.equal(liesLine({ headline: { lead: { runs: '136' } } }), null);
});

test('Ask: the System card keeps its own title, no checks and "planted claims"; "planted lies" is said on the Ask panel only', () => {
  const sc = String(siteMapHtml(MAP, CARD, { where: 'system-card', idp: 'sm-sc' }));
  assert.match(sc, /<h3 class="sm-h" id="sm-sc-h">How this site works<\/h3>/);
  assert.ok(!/sm-checks|sm-proof|sm-cta-slot|planted lies/.test(sc));
  const root = new URL('../', import.meta.url);
  const files = ['index.html', 'app.js', ...readdirSync(new URL('js/', root)).filter(f => f.endsWith('.js')).map(f => `js/${f}`), 'data/system_card.json', 'data/site_map.json'];
  const where = files.filter(f => /planted lies/i.test(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(where, ['js/site-map-model.js']);
  assert.match(CARD.headline.lead.text, /planted claims/);
});

test("the judge's checks (generated) are the trace's judge steps and name real defenses", () => {
  const ids = new Set(CARD.defenses.map(d => d.id));
  assert.deepEqual(CARD.judge.checks.map(c => c.label), ['Claim check', 'Alignment', 'Code checks', 'Gate']);
  for (const c of CARD.judge.checks) {
    assert.ok(PHASE_LABEL[c.phase]?.includes(c.label.toLowerCase()), `${c.label} is the trace's ${c.phase} step`);
    assert.ok(c.defenses.every(d => ids.has(d)), `${c.id}: ${c.defenses}`);
    assert.equal(c.text, `${c.label}: ${c.line}`);
    assert.ok(c.text.split(/\s+/).length <= 12, `"${c.text}" is one short line`);
  }
  assert.deepEqual(generateChecks(), CARD.judge.checks, 'the committed card has the generator\'s checks');
  const bad = (c, re) => assert.throws(() => generateChecks([{ id: 'x', label: 'Claim check', line: 'y', phase: 'claim_check', defenses: [], ...c }]), re);
  bad({ label: 'Fact check' }, /isn't the trace's claim_check step/);
  bad({ defenses: ['no_such_defense'] }, /no defense no_such_defense/);
});
