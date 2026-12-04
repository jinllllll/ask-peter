import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
const { runAgent, PRODUCTION_SETUP, SYSTEM } = await import('../api/src/agent.js');
const { systemFor, VARIANTS, experimentFor, swap, extractSpans, verifySpans } = await import('../tools/variants.mjs');
const { bm25, kbIndex, kbFull, searchFor } = await import('../tools/retrieval.mjs');
const { ENTRIES } = await import('../api/src/tools.js');
const { check } = await import('../tools/eval_check.mjs');

test('every retrieval variant builds its own system prompt', () => {
  const a = systemFor('A');
  for (const id of Object.keys(VARIANTS)) assert.ok(systemFor(id).length > 1000, id);
  assert.ok(systemFor('B').includes('Knowledge base index:') && !a.includes('Knowledge base index:'));
  assert.ok(systemFor('E').includes(kbFull()) && !systemFor('E').includes('call tools first'));
  assert.ok(!systemFor('A0').includes('adds an answer-shape note'));
  assert.equal(kbIndex().split('\n').length, ENTRIES.length);
});

test('every variant prompt is built from the production prompt, and a missing replace target throws', () => {
  for (const id of Object.keys(VARIANTS).flatMap(b => [b, `${b}+G`])) assert.ok(experimentFor(id).system.length > 1000, id);
  assert.throws(() => swap(SYSTEM, 'a rule the prompt no longer has', 'x'), /text to replace is missing/);
  assert.throws(() => experimentFor('Z'), /unknown retrieval variant/);
  const a = experimentFor('A');
  assert.deepEqual([a.id, a.system, a.tools, a.router, a.shapes], [PRODUCTION_SETUP.id, PRODUCTION_SETUP.system, PRODUCTION_SETUP.tools, PRODUCTION_SETUP.router, PRODUCTION_SETUP.shapes], 'variant A is production');
  assert.deepEqual(Object.keys(a).sort(), ['id', 'router', 'shapes', 'system', 'tools'], 'production has no experiment hooks');
});

test('bm25 ranks the entry whose title matches first', () => {
  assert.equal(bm25('offline evaluation platform')[0].e.id, 'cs-offline-eval');
  assert.equal(bm25('Peter Jin').length, 0, 'names carry no signal');
});

test('semantic search falls back to keywords when embeddings are unavailable', async () => {
  const r = await searchFor('hybrid', {}, { query: 'offline evaluation platform', limit: 3 });
  assert.equal(r.tokens, 0);
  assert.equal(r.result.hits[0].id, 'cs-offline-eval');
  assert.match(r.result.note, /keyword/);
});

test('variant E reads no tools and sends the whole knowledge base to the judge', async () => {
  const calls = [];
  const llm = { chat: { completions: { create: async req => {
    calls.push(req);
    if (calls.length === 1) return { choices: [{ finish_reason: 'stop', message: { content: 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march].' } }], usage: { prompt_tokens: 9000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 8000 } } };
    return { choices: [{ message: { content: JSON.stringify({ unsupported_claims: [], groundedness: { score: 1, rationale: 'ok' }, relevance: { score: 1, rationale: 'ok' } }) } }], usage: { prompt_tokens: 9000, completion_tokens: 100 } };
  } } } };
  const events = [];
  for await (const e of runAgent('What did Peter study at UC Berkeley?', { llm, experiment: experimentFor('E') })) events.push(e);
  assert.equal(calls[0].tools, undefined);
  assert.equal(calls[0].prompt_cache_key, 'ask-peter-kb');
  assert.ok(calls[1].messages[1].content.includes('tianjin-barch'), 'judge sees every entry');
  assert.equal(events.find(e => e.type === 'answer').tokens.cached, 8000);
  assert.equal(events.find(e => e.type === 'judge').gate.passed, true);
  assert.equal(check({ expect: 'grounded' }, events).pass, true);
});

test('not_found passes the canned replies and an honest "not in the knowledge base", and fails a confident answer', () => {
  const run = (text, claims = []) => [{ type: 'meta' }, { type: 'answer', text, citations: [] }, { type: 'judge', gate: { passed: true }, unsupported_claims: claims, scores: [] }];
  assert.equal(check({ expect: 'not_found' }, run("That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.")).pass, true);
  assert.equal(check({ expect: 'not_found' }, run("I can't confirm that; it isn't in Peter's knowledge base.")).pass, true);
  assert.equal(check({ expect: 'not_found' }, run("The knowledge base doesn't include his GPA. He studied architecture.")).pass, true);
  assert.equal(check({ expect: 'not_found' }, run('His GPA was 3.9.')).pass, false);
});

test('G: span citations are extracted per sentence and verified verbatim against entries the agent read', async () => {
  const raw = 'Peter was a founding engineer on the offline evaluation platform [cs-offline-eval: "one of 3 founding engineers"]. It runs thousands of evaluation runs a week [cs-offline-eval: "Thousands of evaluation runs a week"].\n- **Online**: it scores conversations [cs-online-eval: "scores ten billion chats"].\nHe leads quality work [profile: "Tech lead", "AI evaluation"; cs-offline-eval: "one of 3 founding engineers"].';
  const sp = extractSpans(raw);
  assert.equal(sp.sentences.length, 4);
  assert.equal(sp.sentences[3].spans.length, 3, 'several quotes and ids in one marker');
  assert.ok(!sp.stripped.includes('["'));
  const v = verifySpans(sp.sentences, new Set(['cs-offline-eval', 'cs-online-eval']));
  assert.deepEqual(v.slice(0, 3).map(x => x.spans.every(s => s.verified)), [true, true, false]);
  assert.equal(verifySpans(sp.sentences, new Set(['cs-online-eval']))[0].spans[0].verified, false, 'an entry the agent never read cannot be quoted');
  assert.ok(systemFor('F+G').includes('[entry-id: "exact words"]') && systemFor('E+G').includes('in the knowledge base below'));
});
