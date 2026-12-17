import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../.github/scripts/leak_guard.mjs', import.meta.url));
const TERM = 'Widgetron Prime';   // a made-up term standing in for the real (secret) denylist

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'leak-guard-'));
  const git = (...a) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=1+t@users.noreply.github.com', ...a], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(dir, 'clean.txt'), 'nothing to see\n');
  git('add', '.'); git('commit', '-qm', 'clean');
  return { dir, git, base: git('rev-parse', 'HEAD').trim() };
}
const env = { ...process.env, GITHUB_ACTIONS: '', LEAK_GUARD_KEY: '', LEAK_GUARD_HASHES: '' };
const KEY = execFileSync(process.execPath, [script, '--new-key'], { encoding: 'utf8', env }).trim();
// The CI secrets: an HMAC key and the HMACs of the normalized terms; the terms themselves never reach CI.
const hashesOf = terms => execFileSync(process.execPath, [script, '--hash'], { input: terms, encoding: 'utf8', env: { ...env, LEAK_GUARD_KEY: KEY } });
const run = (dir, terms, ...args) => spawnSync(process.execPath, [script, ...args], {
  cwd: dir, encoding: 'utf8', env: terms ? { ...env, LEAK_GUARD_KEY: KEY, LEAK_GUARD_HASHES: hashesOf(terms) } : env,
});

test('leak guard: the hashed denylist holds no plaintext term', () => {
  const h = hashesOf(`# comment\n${TERM}\nwidgetron-prime\n`);
  assert.equal(h.trim().split('\n').length, 1, 'variants of one term normalize to one hash');
  assert.match(h.trim(), /^14:[0-9a-f]{64}$/);
  assert.ok(!/widgetron/i.test(h));
});

test('leak guard: names only the file for a term in the tree, never the term, its index or the line', () => {
  const { dir, git } = repo();
  try {
    writeFileSync(join(dir, 'notes.md'), 'line one\nbuilt on widgetron  prime last year\n');
    git('add', '.'); git('commit', '-qm', 'notes');
    const r = run(dir, `# comment\n\n${TERM}\n`);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /notes\.md denylisted term found in tree/);
    assert.ok(!/#\d|notes\.md:\d/.test(r.stdout), 'no term index and no line number in the log');
    assert.ok(!/widgetron/i.test(r.stdout + r.stderr), 'the term must not appear in the output');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('leak guard: a term added and removed within the range is still caught, as is a commit message', () => {
  const { dir, git, base } = repo();
  try {
    writeFileSync(join(dir, 'a.txt'), `x\n${TERM}\n`);
    git('add', '.'); git('commit', '-qm', 'add');
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    git('add', '.'); git('commit', '-qm', `fix for ${TERM}`);
    assert.equal(run(dir, TERM).status, 0, 'the tree alone is clean');
    const r = run(dir, TERM, `${base}..HEAD`);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /a\.txt denylisted term found in commit [0-9a-f]{12}/);
    assert.match(r.stdout, /commit [0-9a-f]{12} \(message or author\)/);
    assert.ok(!/widgetron/i.test(r.stdout));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('leak guard: separators and camelCase humps are word edges; a term inside a longer word does not match', () => {
  const { dir, git } = repo();
  try {
    writeFileSync(join(dir, 'clean.txt'), 'electron and patronage, GITHUB, newwidgetronprimeclient\n');
    git('add', '.'); git('commit', '-qm', 'clean words');
    assert.equal(run(dir, 'tron\nhub').status, 0, 'no match inside electron, patronage or GITHUB');
    const variants = ['widgetron-prime', 'widgetron_prime', 'WidgetronPrime', 'widgetronprime', 'WIDGETRON PRIME', 'newWidgetronPrimeClient'];
    variants.forEach((v, i) => writeFileSync(join(dir, `v${i}.txt`), `x ${v} y\n`));
    git('add', '.'); git('commit', '-qm', 'variants');
    for (const term of [TERM, 'widgetron-prime', 'WidgetronPrime']) {
      const r = run(dir, term);
      assert.equal(r.status, 1, term);
      for (let i = 0; i < variants.length; i++) assert.match(r.stdout, new RegExp(`v${i}\\.txt denylisted term found in tree`), `${term} should catch ${variants[i]}`);
      assert.ok(!/clean\.txt/.test(r.stdout), 'a term run into a longer all-lowercase word is not a match');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('leak guard: fails, not passes, when the secret is not available', () => {
  const { dir } = repo();
  try {
    const r = run(dir, '');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /LEAK_GUARD_KEY or LEAK_GUARD_HASHES is not available/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('leak guard: --rev scans a commit from a bare repository with no working tree (how CI reads pull requests)', () => {
  const { dir, git, base } = repo();
  const bare = mkdtempSync(join(tmpdir(), 'leak-guard-bare-'));
  try {
    writeFileSync(join(dir, 'b.txt'), `x widgetron_prime y\n`);
    git('add', '.'); git('commit', '-qm', 'add');
    const head = git('rev-parse', 'HEAD').trim();
    execFileSync('git', ['init', '--bare', '--quiet', bare]);
    execFileSync('git', [`--git-dir=${bare}`, 'fetch', '--quiet', '--no-tags', dir, head]);
    const r = spawnSync(process.execPath, [script, '--rev', head, `${base}..${head}`], {
      cwd: tmpdir(), encoding: 'utf8', env: { ...env, GIT_DIR: bare, LEAK_GUARD_KEY: KEY, LEAK_GUARD_HASHES: hashesOf(TERM) },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /b\.txt denylisted term found in tree/);
    assert.match(r.stdout, /b\.txt denylisted term found in commit/);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(bare, { recursive: true, force: true }); }
});

test('leak guard: every new commit must have GitHub noreply author and committer emails (never printed)', () => {
  const { dir, git, base } = repo();
  try {
    const commitAs = (email, committer = email, msg = 'c') => execFileSync('git', ['-c', 'core.autocrlf=false', 'commit', '-q', '--allow-empty', '-m', msg], {
      cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'c', GIT_COMMITTER_EMAIL: committer },
    });
    commitAs('49699333+dependabot[bot]@users.noreply.github.com', 'noreply@github.com');
    commitAs('60460068+someone@users.noreply.github.com');
    const head = git('rev-parse', 'HEAD').trim();
    assert.equal(run(dir, TERM, `${base}..${head}`).status, 0, 'noreply users, bots and web-flow pass');
    commitAs('someone@corp.example', '60460068+someone@users.noreply.github.com');
    commitAs('60460068+someone@users.noreply.github.com', 'builder@corp.example');
    const r = run(dir, TERM, `${base}..HEAD`);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /commit [0-9a-f]{12}: the author email is not a GitHub noreply address/);
    assert.match(r.stdout, /commit [0-9a-f]{12}: the committer email is not a GitHub noreply address/);
    assert.ok(!/corp\.example/.test(r.stdout), 'the offending email is not printed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('leak guard: a binary file is skipped in the commit scan as in the tree scan (its name still counts); a text file is not', () => {
  const { dir, git, base } = repo();
  try {
    // Compressed media can spell a term between non-letter bytes by chance; a NUL in the first 8000 bytes marks it binary.
    writeFileSync(join(dir, 'clip.bin'), Buffer.concat([Buffer.from([0, 1, 2, 0xff]), Buffer.from(`\n${TERM}\n`), Buffer.from([0, 9])]));
    git('add', '.'); git('commit', '-qm', 'media');
    assert.equal(run(dir, TERM, `${base}..HEAD`).status, 0, 'random bytes in a binary file are not a leak');
    writeFileSync(join(dir, 'readme.txt'), `about ${TERM}\n`);
    git('add', '.'); git('commit', '-qm', 'text');
    const r = run(dir, TERM, `${base}..HEAD`);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /readme\.txt denylisted term found in commit/);
    assert.ok(!/clip\.bin/.test(r.stdout), 'the binary file is not reported');
    git('rm', '-q', 'readme.txt'); git('commit', '-qm', 'drop');
    writeFileSync(join(dir, 'widgetron-prime.bin'), Buffer.from([0, 1, 2]));
    git('add', '.'); git('commit', '-qm', 'named');
    const n = run(dir, TERM, `${base}..HEAD`);
    assert.equal(n.status, 1);
    assert.match(n.stdout, /\(file name\)/, 'the name of a binary file is still checked');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
