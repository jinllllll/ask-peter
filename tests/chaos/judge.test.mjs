// Fail-closed chaos: every way the judge call can go wrong must withhold the draft, end to end through /api/ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOCKS_AVAILABLE, DRAFT_CANARY, JUDGE, llm, storage, loadHandler, scenario, ask, assertFailClosed, saveStream,
  completion, verdict, errors,
} from './harness.mjs';

const skip = MOCKS_AVAILABLE ? false : 'needs node --test --experimental-test-module-mocks';
const handler = MOCKS_AVAILABLE ? await loadHandler() : null;

test('control: a clean verdict releases the draft (proves the harness can see a release)', { skip }, async () => {
  scenario({ judge: verdict() });
  const r = await ask(handler);
  saveStream('control-released', r);
  const answer = r.events.find(e => e.type === 'answer');
  const judge = r.events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, true);
  assert.ok(answer.text.includes(DRAFT_CANARY));
  assert.equal(llm.calls.filter(c => c.body.model === JUDGE).length, 1);
});

test('every model call is bounded: explicit timeout within the function budget, no hidden retries', { skip }, async () => {
  scenario({ judge: verdict() });
  await ask(handler);
  assert.ok(llm.calls.length >= 3);
  for (const { opts } of llm.calls) {
    assert.ok(Number.isFinite(opts?.timeout) && opts.timeout > 0 && opts.timeout <= 20000, `timeout ${opts?.timeout}`);
    assert.equal(opts.maxRetries, 0);
  }
});

const throwing = make => () => { throw make(); };
const judgeContent = content => completion({ content });
const JUDGE_CASES = {
  'judge timeout': throwing(errors.timeout),
  'judge connection reset': throwing(errors.connection),
  'judge 429': throwing(errors.rateLimit),
  'judge 500': throwing(errors.server),
  'judge 503': throwing(errors.unavailable),
  'judge content filter': throwing(errors.contentFilter),
  'judge non-API exception': throwing(() => new TypeError('fetch failed')),
  'judge rejects with a non-Error': () => Promise.reject('boom'),
  'judge malformed JSON': judgeContent('{"unsupported_claims": [], "groundedness": {"score": 1'),
  'judge prose instead of JSON': judgeContent('Looks good to me, all claims are supported.'),
  'judge JSON null': judgeContent('null'),
  'judge JSON array': judgeContent('[1, 1]'),
  'judge JSON number': judgeContent('1'),
  'judge empty object': judgeContent('{}'),
  'judge empty content': judgeContent(''),
  'judge null content (refusal)': completion({ content: null, refusal: 'I cannot help with that.' }),
  'judge empty choices': { choices: [], usage: { prompt_tokens: 10, completion_tokens: 0 } },
  'judge missing choices': { usage: { prompt_tokens: 10, completion_tokens: 0 } },
  'judge choice without message': { choices: [{ index: 0, finish_reason: 'stop' }] },
  'judge truncated by length': completion({ content: '{"unsupported_claims":[],"groundedness":{"score":1,"rationale":"All' }, { finish: 'length' }),
  // Partial verdicts: a judge that leaves out part of its verdict hasn't judged the draft.
  'partial verdict: relevance missing': verdict({ relevance: undefined }),
  'partial verdict: groundedness missing': verdict({ groundedness: undefined }),
  'partial verdict: unsupported_claims missing': verdict({ unsupported_claims: undefined }),
  'partial verdict: unsupported_claims not a list': verdict({ unsupported_claims: 'none' }),
  'partial verdict: relevance score missing': verdict({ relevance: { rationale: 'fine' } }),
  'partial verdict: scores are words': verdict({ groundedness: { score: 'high', rationale: 'x' }, relevance: { score: 'high', rationale: 'x' } }),
  'partial verdict: scores are null': verdict({ groundedness: { score: null }, relevance: { score: null } }),
  'failing verdict': verdict({ groundedness: { score: 0.2, rationale: 'Mostly unsupported.' }, unsupported_claims: [`He once ran the ${DRAFT_CANARY} program`, 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'] }),
};

for (const [name, judge] of Object.entries(JUDGE_CASES)) {
  test(`fail closed: ${name}`, { skip }, async () => {
    scenario({ judge });
    const r = await ask(handler);
    const { judge: j } = assertFailClosed(r, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
    assert.ok(j, 'judge failures end in a judge event that withholds, not a crash');
  });
}

test('fail closed: rate-limit storage down means no model call at all', { skip }, async () => {
  storage.rateLimiterDown = true;
  try {
    scenario({ judge: verdict() });
    const r = await ask(handler);
    assert.equal(r.res.status, 503);
    assert.equal(llm.calls.length, 0);
    assert.ok(!r.raw.includes(DRAFT_CANARY));
  } finally {
    storage.rateLimiterDown = false;
  }
});

test('fail closed: no judge deployment configured withholds everything', { skip }, async () => {
  // JUDGE_CONFIGURED is read at import time, so this runs the agent module fresh in a child process.
  const { spawnSync } = await import('node:child_process');
  const src = `
    process.env.AZURE_OPENAI_DEPLOYMENT='a'; process.env.AZURE_OPENAI_ENDPOINT='https://chaos.invalid'; process.env.AZURE_OPENAI_API_KEY='x';
    delete process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT;
    const { mock } = await import('node:test');
    const { createRequire } = await import('node:module');
    const { pathToFileURL } = await import('node:url');
    const { dirname, join } = await import('node:path');
    const req = createRequire(${JSON.stringify(new URL('../../api/package.json', import.meta.url).href)});
    let n = 0;
    class AzureOpenAI { chat = { completions: { create: async () => (++n === 1
      ? { choices: [{ message: { tool_calls: [{ id: 'c', type: 'function', function: { name: 'get_profile', arguments: '{}' } }] } }] }
      : { choices: [{ message: { content: 'Peter is an engineer [profile]. ${DRAFT_CANARY}' }, finish_reason: 'stop' }] }) } }; }
    mock.module(pathToFileURL(join(dirname(req.resolve('openai')), 'index.mjs')).href, { namedExports: { AzureOpenAI } });
    // The site's configuration (as api/src/functions/ask.js declares it): the plain client, not the dev meter.
    (await import(${JSON.stringify(new URL('../../api/src/aoai.js', import.meta.url).href)})).declareSiteHost();
    const { runAgent } = await import(${JSON.stringify(new URL('../../api/src/agent.js', import.meta.url).href)});
    const { visitorView } = await import(${JSON.stringify(new URL('../../api/src/gate_view.js', import.meta.url).href)});
    const evs = []; for await (const e of runAgent('What does Peter do?')) evs.push(e);
    const v = visitorView(evs.find(e => e.type === 'answer'), evs.find(e => e.type === 'judge'));
    console.log(JSON.stringify({ passed: v.judge.gate.passed, text: v.answer.text, judgeCalls: n - 2 }));`;
  const out = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', src], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const res = JSON.parse(out.stdout.trim().split('\n').pop());
  assert.deepEqual(res, { passed: false, text: '[withheld draft not shown]', judgeCalls: 0 });
});
