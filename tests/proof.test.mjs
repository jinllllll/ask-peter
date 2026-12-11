// "Built like production" (js/proof-lines.js): every number comes from committed data, every link resolves, the claims
// behind each line are still true of the files they link to, and nothing private or infrastructural is on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { proofLines, proofHtml, REPO, canaryHtml, CANARY_STATUS_URL } from '../js/proof-lines.js';
import { buildDist } from '../tools/build_dist.mjs';

const root = new URL('../', import.meta.url);
const text = p => readFileSync(new URL(p, root), 'utf8');
const json = p => JSON.parse(text(p));
const card = json('data/system_card.json');
// What a visitor reads: each line's text and its link labels.
const shown = lines => lines.map(l => [l.text, ...l.links.map(x => x.label)].join(' | '));
const numbers = s => (s.match(/\d[\d,]*/g) || []).map(x => Number(x.replace(/,/g, '')));

test('every number on the card is in the generated proof data', () => {
  const allowed = new Set();
  const walk = v => (typeof v === 'number' ? allowed.add(v) : typeof v === 'string' ? numbers(v).forEach(x => allowed.add(x)) : v && typeof v === 'object' ? Object.values(v).forEach(walk) : null);
  walk(card.proof);
  for (const line of shown(proofLines(card.proof))) assert.deepEqual(numbers(line).filter(x => !allowed.has(x)), [], `"${line}" has a number that isn't in the data`);
});

test('change every number in the data and every number on the card changes with it: none is typed in copy', () => {
  let k = 0;
  // Each numeric value gets its own offset; dates move to another day of the same month, so the words stay the same.
  const bump = x => x + 101 + 13 * k++;
  const mutate = v => (typeof v === 'number' ? bump(v)
    : typeof v === 'string' ? (/^\d{4}-\d\d-\d\d/.test(v) ? v.slice(0, 8) + String(Number(v.slice(8, 10)) % 27 + 1).padStart(2, '0') + v.slice(10) : v.replace(/\d+/g, d => String(bump(Number(d)))))
    : Array.isArray(v) ? v.map(mutate) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([key, x]) => [key, mutate(x)])) : v);
  const a = shown(proofLines(card.proof)), b = shown(proofLines(mutate(card.proof)));
  const blank = s => s.replace(/\d[\d,]*/g, '#');
  assert.deepEqual(b.map(blank), a.map(blank), 'same wording');
  a.forEach((line, i) => {
    const [x, y] = [numbers(line), numbers(b[i])];
    x.forEach((v, j) => assert.notEqual(v, y[j], `${v} in "${line}" didn't change with the data ("${b[i]}")`));
  });
  assert.ok(numbers(a.join(' ')).length >= 8, 'the card shows its numbers');
});

test('five short lines, each with evidence, from committed data only', () => {
  const lines = proofLines(card.proof), p = card.proof;
  assert.deepEqual(lines.map(l => l.id), ['judge', 'incidents', 'leak-guard', 'ci', 'uptime']);
  for (const l of lines) {
    // The judge line repeats the System card's two lines word for word (one trust number on both cards).
    const max = l.id === 'judge' ? 14 : 12;
    assert.ok(l.text.split(/\s+/).length <= max, `"${l.text}" is over ${max} words`);
    assert.ok(l.links.length >= 1, `${l.id} links its evidence`);
  }
  const h = card.headline;
  assert.equal(lines[0].text, `Judge gate: ${h.lead.text} · ${h.unanswerable.text}.`, 'the same trust line as the System card');
  assert.equal(p.judge.planted.text, h.lead.text);
  assert.doesNotMatch(JSON.stringify(proofLines(card.proof)), /trick-question/);
  assert.match(lines[1].text, new RegExp(`confirmed in ${p.incidents.outage.detected}, recovered ${p.incidents.outage.recovered}`));
  assert.deepEqual(lines[4].links.map(l => l.repo), ['.github/workflows/uptime.yml'], 'uptime links the public workflow file only');
  // The card makes no API call: its modules fetch nothing but the committed card.
  for (const f of ['js/proof.js', 'js/proof-lines.js']) assert.doesNotMatch(text(f), /\/api\/|fetch\(|calibration/, `${f} calls no API`);
});

test('the card is on the System card only: not on Ask', () => {
  assert.doesNotMatch(text('index.html'), /Built like production|class="card proof"|id="proof"/);
  assert.doesNotMatch(text('app.js'), /renderProof\(/);
  assert.match(text('js/system-card.js'), /<h3 class="proof-h" id="sc-proof-h">Built like production<\/h3>/);
});

test("the System card's copy leaves out the judge gate line, which would repeat its headline", () => {
  const ids = h => [...String(h).matchAll(/data-proof="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids(proofHtml(card.proof)), ['judge', 'incidents', 'leak-guard', 'ci', 'uptime']);
  assert.deepEqual(ids(proofHtml(card.proof, { skip: ['judge'] })), ['incidents', 'leak-guard', 'ci', 'uptime']);
  assert.match(text('js/system-card.js'), /renderProof\(\$\('#sc-proof'\), sc, \{ skip: \['judge'\] \}\)/);
});

test('the leak guard line names no counts, secrets or specifics', () => {
  const l = proofLines(card.proof).find(x => x.id === 'leak-guard');
  const all = [l.text, ...l.links.map(x => `${x.label} ${x.href}`)].join(' ');
  assert.doesNotMatch(l.text, /\d/);
  assert.doesNotMatch(all, /LEAK_GUARD|secret|KEY|HASHES|bypass|environment/i);
  assert.doesNotMatch(JSON.stringify(card.proof.leak_guard), /\d|secret|KEY|HASHES/i);
});

// Nothing private or infrastructural: account ids, host or resource names, settings, spend.
const FORBIDDEN = [
  ['a GUID (subscription or tenant id)', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['the default Static Web Apps host', /azurestaticapps/i],
  ['a Functions host', /azurewebsites/i],
  ['a resource group name', /\brg-/i],
  ['a Static Web Apps resource name', /\bswa-/i],
  ['CONTACT_TO', /CONTACT_TO/i],
  ['RATE_SALT', /RATE_SALT/i],
  ['a subscription', /subscription/i],
];
const SPEND = /\bbudget\b|headroom|remaining spend|spend cap|\$\d/i;
const leaks = (where, s) => [...FORBIDDEN.filter(([, re]) => re.test(s)).map(([what]) => `${where}: ${what}`), ...(SPEND.test(s) ? [`${where}: spend or budget`] : [])];

test('the forbidden-pattern scan catches what it looks for', () => {
  for (const s of ['01234567-89ab-cdef-0123-456789abcdef', 'x.azurestaticapps.net', 'fn.azurewebsites.net', 'rg-site', 'swa-site', 'CONTACT_TO', 'rate_salt', '/subscriptions/x', 'budget headroom $4'])
    assert.ok(leaks('probe', s).length, s);
  assert.deepEqual(leaks('probe', 'leak-guard.yml deploy-swa.ps1 merge-base 2026-12-02 sha256 3c93c37834670f4c8b09'), []);
});

test("the card's source data, its markup and the built HTML hold no ids, host or resource names, settings or spend", () => {
  const found = [
    ...leaks('data/system_card.json proof', JSON.stringify(card.proof)),
    ...leaks('the rendered card', String(proofHtml(card.proof))),
    ...leaks('js/system-card.js, the card', text('js/system-card.js').match(/<section class="proof proof-sc"[\s\S]*?<\/section>/)[0]),
  ];
  const dist = mkdtempSync(join(tmpdir(), 'proof-dist-'));
  try {
    const { errors } = buildDist(fileURLToPath(root), dist);
    assert.deepEqual(errors, []);
    for (const f of ['index.html', 'js/proof.js', 'js/proof-lines.js']) found.push(...FORBIDDEN.filter(([, re]) => re.test(readFileSync(join(dist, f), 'utf8'))).map(([what]) => `built ${f}: ${what}`));
    found.push(...leaks('built data/system_card.json proof', JSON.stringify(JSON.parse(readFileSync(join(dist, 'data/system_card.json'), 'utf8')).proof)));
  } finally { rmSync(dist, { recursive: true, force: true }); }
  assert.deepEqual(found, []);
});

test('every link resolves: repo files exist, site routes and anchors exist', () => {
  const routes = new Set(['#/', ...[...text('js/router.js').matchAll(/'(#\/[\w-]+)':/g)].map(m => m[1])]);
  const ids = new Set([...text('index.html').matchAll(/\bid="([\w-]+)"/g)].map(m => m[1]));
  const incidents = json('data/incidents.json').incidents;
  const links = proofLines(card.proof).flatMap(l => l.links);
  for (const l of links) {
    if (l.repo) {
      assert.equal(l.href, REPO + l.repo);
      assert.ok(existsSync(new URL(l.repo, root)), `${l.repo} is in the repo`);
    } else assert.ok(routes.has(l.href), `${l.href} is a route`);
    if (l.target) {
      const inc = l.target.match(/^inc-(\d+)$/);
      if (inc) {
        assert.ok(incidents.some(i => i.number === Number(inc[1])), `incident #${inc[1]} exists`);
        assert.match(text('js/incidents.js'), /id="inc-\$\{i\.number\}"/, 'the incident log renders inc-<number> anchors');
        assert.equal(l.href, '#/lab', 'the incident log is on the Judge Lab');
      } else assert.ok(ids.has(l.target), `#${l.target} is on the page`);
    }
  }
  assert.ok(links.some(l => l.repo) && links.some(l => l.target));
  // #/judge opens the System card's judge validation section.
  assert.match(text('js/router.js'), /getElementById\('sc-judge'\)/);
  assert.match(text('js/system-card.js'), /section\('sc-judge',/);
});

test('the claims behind each line still hold in the files they link to', () => {
  const p = card.proof;
  const lg = text(p.leak_guard.workflow);
  assert.match(lg, /^on:\s*\n\s+pull_request_target:/m, 'the leak guard runs on pull_request_target');
  assert.match(lg, /ref: \$\{\{ github\.event\.pull_request\.base\.sha/, 'with the scripts from the base branch');
  assert.match(lg, /HMAC/, 'over HMACs of the denylisted terms');
  const ci = text(p.ci.workflow);
  assert.match(ci, /node --test --experimental-test-module-mocks "tests\/chaos\/\*\.test\.mjs"/, 'CI runs the chaos suites');
  assert.match(ci, /node tools\/eval_gate\.mjs/, 'CI runs the eval gate (it blocks on the attack items)');
  const chaosSites = readdirSync(new URL('tests/chaos/', root)).filter(f => f.endsWith('.test.mjs')).reduce((a, f) => a + (text(`tests/chaos/${f}`).match(/^\s*test\(/gm) || []).length, 0);
  assert.ok(p.ci.chaos_tests >= chaosSites, `${p.ci.chaos_tests} chaos tests, at least one per test() call (${chaosSites})`);
  const fitResults = existsSync(new URL('evals/fit_results.json', root)) ? json('evals/fit_results.json').cases.filter(c => c.attack).length : 0;
  assert.equal(p.ci.attacks, json('data/attacks.json').attacks.filter(a => a.kind !== 'fit').length + fitResults,
    'every Break the Gate attack on /api/ask is a gated eval item; fit-check attacks count once evals/fit_results.json has them');
  assert.equal(p.ci.judge_version, json('api/judge/judge.lock.json').version);
  assert.match(text(p.uptime.workflow), new RegExp(`cron: '\\*/${p.uptime.every_min} \\* \\* \\* \\*'`));
  assert.match(text('deploy/deploy-swa.ps1'), /\/api\/health/, 'the deploy is health-gated');
});

test('the canary strip: hidden until the canary is live, then a plain link to the public status issue', () => {
  assert.equal(String(canaryHtml(false)), '');
  const s = String(canaryHtml(true));
  assert.ok(s.includes(`href="${CANARY_STATUS_URL.replace(/&/g, '&amp;')}"`), 'links the status issue search');
  assert.match(CANARY_STATUS_URL, /^https:\/\/github\.com\/jinllllll\/ask-peter\/issues\?q=/);
  assert.ok(s.includes(`href="${REPO}.github/workflows/canary.yml"`) && existsSync(new URL('.github/workflows/canary.yml', root)));
  assert.doesNotMatch([...s.matchAll(/>([^<]*)</g)].map(m => m[1]).join(' '), /\d/, 'no number typed into the copy');
  assert.deepEqual(leaks('the canary strip', s), []);
  assert.match(text('js/system-card.js'), /canaryHtml\(CANARY_LIVE\)/);
});