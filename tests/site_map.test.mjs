// "How this site works" (js/site-map-model.js): data/site_map.json is checked against its schema and action allowlist,
// the Judge caption quotes the System card's generated stat, and the markup is escaped with no inline style or script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSiteMap, siteMapHtml, parseAction, textOf, SITE_MAP_FALLBACK } from '../js/site-map-model.js';

const json = p => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const MAP = json('data/site_map.json'), CARD = json('data/system_card.json');
const copy = () => structuredClone(MAP);
const rejects = (mutate, why) => { const d = copy(); mutate(d); assert.throws(() => validateSiteMap(d), /site_map\.json/, why); };

test('the committed map is valid: four boxes in flow order, the approved copy, and its links', () => {
  const m = validateSiteMap(copy());
  assert.deepEqual(m.nodes.map(n => [n.label, n.action]), [['You', 'focusAsk'], ['Agent', 'openRunTab:trace'], ['Judge', 'openRunTab:calibration'], ['Answer', 'focusAnswer']]);
  assert.deepEqual(m.nodes.map(n => textOf(n.caption, CARD)), ['Ask', 'My record', CARD.headline.short, 'What you see']);
  assert.equal(m.day_job, 'My day job in miniature: evaluate agents, gate what ships.');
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
  assert.match(ask, /href="#\/system-card"/);
  assert.ok(!ask.includes('Around it'), 'the "Around it" line is on the System card only');
  const sc = String(siteMapHtml(MAP, CARD, { where: 'system-card', idp: 'sm-sc' }));
  assert.ok(!sc.includes('href="#/system-card"'), 'the System card leaves out the link to itself');
  assert.ok(sc.includes(MAP.around) && sc.includes('Around it'));
  // Without the System card's data, the Judge box goes without its caption and tooltip rather than show a typed number.
  const bare = String(siteMapHtml(MAP, null));
  assert.ok(!bare.includes('planted claims') && !bare.includes('title='));
  assert.match(String(SITE_MAP_FALLBACK), /Pick a question to see its trace here\./);
});
