import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist, verifyDist } from '../tools/build_dist.mjs';
import { refsOf, appModules } from '../tools/site_graph.mjs';
import { CARD, stampCard, committedStampProblems } from '../tools/card_stamp.mjs';
import { execFileSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function fixture(files) {
  const d = mkdtempSync(join(tmpdir(), 'dist-src-'));
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), text); }
  return d;
}
const SITE = {
  'index.html': '<link href="styles.css" rel="stylesheet"><script type="module" src="app.js"></script><a href="https://x.dev">x</a><a href="#/lab">lab</a>',
  'styles.css': '@font-face { src: url("fonts/a.woff2") }',
  'fonts/a.woff2': 'x',
  'app.js': "import { a } from './stats.js';\nimport './contact.js';\nfetch('/api/ask');",
  'stats.js': "export * from './lib/math.js';",
  'lib/math.js': 'export const a = 1;',
  'contact.js': "const later = () => import('./lazy.js');",
  'lazy.js': '',
};

test('the real site builds: every referenced file ships and private folders stay out', () => {
  const dist = mkdtempSync(join(tmpdir(), 'dist-'));
  try {
    const { errors, files, generated } = buildDist(ROOT, dist);
    assert.deepEqual(errors, []);
    for (const f of ['index.html', 't.html', 'js/share-page.js', 'js/share.js', 'app.js', 'stats.js', 'contact.js', 'data/system_card.json', 'data/traces/index.json']) assert.ok(files.includes(f), f);
    assert.ok(!files.some(f => /^(api|evals|tools|tests|deploy)\//.test(f)), 'no private folders');
    // The PDF résumé and the link-preview image are built at deploy time, never copied from the repo: --verify fails without them.
    assert.deepEqual(generated, ['resume.pdf', 'og.png']);
    assert.ok(!files.includes('og.png'), 'og.png is never shipped from the repo');
    assert.deepEqual(verifyDist(ROOT, dist).filter(e => /og\.png/.test(e)), ['og.png (generated) is missing from the deploy folder: run its build step']);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test('the System card: the committed copy has no commit stamp; the served copy names the deployed commit, and --verify checks it', () => {
  const card = JSON.parse(readFileSync(join(ROOT, CARD), 'utf8'));
  assert.deepEqual(committedStampProblems(card), [], 'the committed card carries no git_sha (it would name the commit before)');
  assert.equal(committedStampProblems({ ...card, git_sha: 'abc1234' }).length, 1);
  const dist = mkdtempSync(join(tmpdir(), 'dist-'));
  try {
    assert.deepEqual(buildDist(ROOT, dist).errors, []);
    assert.match(verifyDist(ROOT, dist).join('\n'), /system_card\.json is not stamped with the deployed commit/);
    execFileSync(process.execPath, [join(ROOT, 'tools', 'stamp_dist.mjs'), dist, '0000000'], { stdio: 'pipe' });
    const served = JSON.parse(readFileSync(join(dist, CARD), 'utf8'));
    assert.equal(served.git_sha, '0000000');
    assert.deepEqual({ ...served, git_sha: undefined }, { ...card, git_sha: undefined }, 'nothing else changes');
    assert.deepEqual(verifyDist(ROOT, dist).filter(e => /system_card/.test(e)), []);
    writeFileSync(join(dist, CARD), JSON.stringify({ ...served, git_sha: '1111111' }));
    assert.deepEqual(verifyDist(ROOT, dist).filter(e => /system_card/.test(e)), [`${CARD} is stamped 1111111, but the assets are 0000000: run tools/stamp_dist.mjs`]);
  } finally { rmSync(dist, { recursive: true, force: true }); }
  assert.throws(() => stampCard('{}', 'HEAD'), /not a git sha/);
});
test('a module app.js imports but the list omits fails the build, naming the file', () => {
  const src = fixture({ ...SITE, 'deploy/public-files.txt': 'index.html\nstyles.css\nfonts/\napp.js\nstats.js\nlib/\nlazy.js\n' });
  const { errors } = buildDist(src, join(src, 'out'));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /app\.js references contact\.js/);
});

test('a list entry that matches nothing fails the build', () => {
  const src = fixture({ ...SITE, 'deploy/public-files.txt': 'index.html\nstyles.css\nfonts/\napp.js\nstats.js\nlib/\ncontact.js\nlazy.js\nold-widget.js\n' });
  const { errors } = buildDist(src, join(src, 'out'));
  assert.deepEqual(errors, ['public-files.txt: "old-widget.js" matches no file']);
  assert.ok(!existsSync(join(src, 'out')), 'nothing is built from a bad list');
});

test('a "(generated)" entry may be referenced before its build step runs; --verify then requires it', () => {
  const src = fixture({ ...SITE, 'index.html': SITE['index.html'] + '<a href="out.pdf" download>PDF</a>', 'deploy/public-files.txt': 'index.html\nstyles.css\nfonts/\napp.js\nstats.js\nlib/\ncontact.js\nlazy.js\nout.pdf (generated)\n' });
  const dist = join(src, 'out');
  const { errors, generated } = buildDist(src, dist);
  assert.deepEqual(errors, []);
  assert.deepEqual(generated, ['out.pdf']);
  assert.deepEqual(verifyDist(src, dist), ['out.pdf (generated) is missing from the deploy folder: run its build step']);
  writeFileSync(join(dist, 'out.pdf'), '%PDF');
  assert.deepEqual(verifyDist(src, dist), []);
});

test("the built site never holds Peter's direct email as one string, nor a mailto for it (js/config.js assembles it at runtime)", () => {
  const parts = readFileSync(join(ROOT, 'js', 'config.js'), 'utf8').match(/EMAIL_PARTS = \['([^']+)', '([^']+)'\]/);
  assert.ok(parts, 'js/config.js keeps the address in EMAIL_PARTS');
  const needles = [`${parts[1]}@${parts[2]}`, `mailto:${parts[1]}@`];
  const dist = mkdtempSync(join(tmpdir(), 'dist-'));
  try {
    const { errors, files } = buildDist(ROOT, dist);
    assert.deepEqual(errors, []);
    const hits = files.flatMap(f => { const t = readFileSync(join(dist, f), 'latin1').toLowerCase(); return needles.filter(n => t.includes(n)).map(n => `${f}: ${n}`); });
    assert.deepEqual(hits, []);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test('the graph follows static, side-effect, re-export and dynamic imports, and skips external refs', () => {
  assert.deepEqual(refsOf('index.html', SITE['index.html']), ['styles.css', 'app.js']);
  const src = fixture(SITE);
  assert.deepEqual(appModules(src), ['contact.js', 'lazy.js', 'lib/math.js', 'stats.js']);
});

test('other top-level pages are graph entries too: an absolute-path entry module and its imports must ship', () => {
  const page = '<link rel="stylesheet" href="/styles.css"><a href="/">home</a><script type="module" src="/page.js"></script>';
  const src = fixture({ ...SITE, 't.html': page, 'page.js': "import { a } from './lib/math.js';\nimport './gone.js';", 'deploy/public-files.txt': 'index.html\nt.html\nstyles.css\nfonts/\napp.js\nstats.js\nlib/\ncontact.js\nlazy.js\npage.js\n' });
  const { errors } = buildDist(src, join(src, 'out'));
  assert.deepEqual(errors, ["page.js references gone.js, which isn't in the deploy folder: add it to deploy/public-files.txt"]);
  assert.deepEqual(appModules(src, 'page.js'), ['gone.js', 'lib/math.js']);
});
