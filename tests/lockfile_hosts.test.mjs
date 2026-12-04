import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { checkText } = await import('../.github/scripts/lockfile_hosts.mjs');

const lock = pkgs => JSON.stringify({ name: 'x', lockfileVersion: 3, packages: { '': { name: 'x' }, ...pkgs } }, null, 2);
const pkg = (resolved, integrity = 'sha512-abc') => ({ version: '1.0.0', resolved, integrity });

test('lockfile hosts: the committed API lockfile resolves only from the public npm registry', () => {
  const problems = checkText('api/package-lock.json', readFileSync(new URL('../api/package-lock.json', import.meta.url), 'utf8'));
  assert.deepEqual(problems.filter(p => !p.warning), []);
});

test('lockfile hosts: private mirrors, plain http and missing integrity fail, with a line number; sha1 only warns', () => {
  const text = lock({
    'node_modules/a': pkg('https://registry.npmjs.org/a/-/a-1.0.0.tgz'),
    'node_modules/b': pkg('https://feeds.example.com/_packaging/npm/registry/b/-/b-1.0.0.tgz'),
    'node_modules/c': pkg('http://registry.npmjs.org/c/-/c-1.0.0.tgz'),
    'node_modules/d': pkg('https://registry.npmjs.org/d/-/d-1.0.0.tgz', ''),
    'node_modules/e': { version: '1.0.0' },
    'node_modules/f': pkg('https://registry.npmjs.org/f/-/f-1.0.0.tgz', 'sha1-abc='),
  });
  const problems = checkText('package-lock.json', text);
  assert.deepEqual(problems.filter(p => !p.warning).map(p => p.problem), ['host not on the allowlist', 'not https', 'package has no integrity hash', 'package has no resolved URL']);
  assert.deepEqual(problems.filter(p => p.warning).map(p => p.problem), ['integrity is not sha512']);
  assert.match(text.split('\n')[problems[0].line - 1], /feeds\.example\.com/);
});

test('lockfile hosts: .npmrc and yarn.lock registries are checked too', () => {
  assert.deepEqual(checkText('.npmrc', 'registry=https://registry.npmjs.org/\n'), []);
  assert.equal(checkText('api/.npmrc', 'registry=https://feeds.example.com/npm/\n')[0].problem, 'host not on the allowlist');
  assert.equal(checkText('.npmrc', '@scope:registry=https://feeds.example.com/npm/\n')[0].line, 1);
  const yarn = 'a@^1.0.0:\n  version "1.0.0"\n  resolved "https://feeds.example.com/a/-/a-1.0.0.tgz#abc"\n';
  assert.deepEqual(checkText('yarn.lock', yarn), [{ line: 3, problem: 'host not on the allowlist' }]);
});
