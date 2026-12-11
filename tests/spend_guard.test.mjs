// The spend guard: every model call in this repo goes through api/src/aoai.js, which meters anything that isn't the site
// (eval, build and dev tools) on the monthly dev cap. This fails if any other tracked file imports the Azure OpenAI or
// OpenAI SDK, constructs a client, calls the endpoint itself, or claims to be the site outside api/src/functions/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SELF = 'tests/spend_guard.test.mjs';
const CLIENT = 'api/src/aoai.js';
const CODE = /\.(m?js|cjs|ts|py|ps1|sh|ya?ml)$/;
const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(f => CODE.test(f) && f !== SELF);
const read = f => readFileSync(join(ROOT, f), 'utf8');

const RULES = [
  ['imports the OpenAI SDK', /(?:from\s*|require\s*\(\s*|import\s*\(\s*)['"](?:openai|@azure\/openai)(?:\/[^'"]*)?['"]|^\s*(?:from|import)\s+openai\b/m],
  ['constructs a model client', /new\s+(?:Azure)?OpenAI\s*\(|\bAzureOpenAI\s*\(/],
  ['calls the model endpoint directly', /openai\.azure\.com|cognitiveservices\.azure\.com\/\.default|\/openai\/deployments\/|\/chat\/completions\b|services\.ai\.azure\.com/],
];

test('only api/src/aoai.js imports the SDK, makes a client or reaches the endpoint', () => {
  assert.ok(files.length > 100 && files.includes(CLIENT), 'the scan sees the repository');
  const hits = [];
  for (const f of files) {
    if (f === CLIENT) continue;
    const s = read(f);
    for (const [what, re] of RULES) if (re.test(s)) hits.push(`${f} ${what}`);
  }
  assert.deepEqual(hits, [], 'model calls must go through api/src/aoai.js getClient() (the dev-metered client outside the site)');
  const c = read(CLIENT);
  assert.equal((c.match(/new AzureOpenAI\(/g) || []).length, 1, 'aoai.js makes clients in one place');
});

// An import, require, dynamic import or URL of a file under a functions/ folder (how the chaos tests load them).
const LOADS_FUNCTIONS = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|new\s+URL\s*\(\s*)['"`][^'"`]*\bfunctions\/[^'"`]*['"`]/;

test('only the Functions entry points declare the site; no tool or script loads them', () => {
  // Tests may declare it (on fakes); nothing that ships or runs as a tool may.
  const declares = files.filter(f => f !== CLIENT && !f.startsWith('tests/') && /declareSiteHost\s*\(/.test(read(f)));
  assert.ok(declares.length > 0);
  assert.deepEqual(declares.filter(f => !/^api\/src\/functions\/[^/]+\.js$/.test(f)), [], 'outside tests, declareSiteHost() only in api/src/functions/*.js');
  const loaders = files.filter(f => !f.startsWith('tests/') && !f.startsWith('api/src/functions/') && LOADS_FUNCTIONS.test(read(f)));
  assert.deepEqual(loaders, [], 'outside tests, nothing imports the Functions entry points (that would make a tool the site, unmetered)');
  for (const f of ['ask', 'contact', 'fit', 'mock']) assert.match(read(`api/src/functions/${f}.js`), /^declareSiteHost\(\);$/m, `${f}.js declares the site`);
});

test('the rules catch what they are meant to', () => {
  const caught = s => RULES.filter(([, re]) => re.test(s)).map(([w]) => w);
  for (const s of ["import { AzureOpenAI } from 'openai';", "const { OpenAI } = require('openai')", "await import('openai')", 'from openai import AzureOpenAI', 'import openai']) {
    assert.ok(caught(s).includes('imports the OpenAI SDK'), s);
  }
  assert.ok(caught('const c = new AzureOpenAI({ endpoint })').length);
  for (const s of ["fetch('https://x.openai.azure.com/openai/deployments/gpt-5-mini/chat/completions')", 'curl https://x.cognitiveservices.azure.com/openai/deployments/d']) {
    assert.ok(caught(s).includes('calls the model endpoint directly'), s);
  }
  assert.deepEqual(caught("import { getClient } from '../api/src/agent.js';"), []);
  for (const l of ["import '../api/src/functions/ask.js';", "await import(new URL('src/functions/ask.js', api).href)", "import { x } from './functions/fit.js'"]) assert.match(l, LOADS_FUNCTIONS, l);
  assert.doesNotMatch('// the handler (api/src/functions/ask.js) reserves', LOADS_FUNCTIONS);
});
