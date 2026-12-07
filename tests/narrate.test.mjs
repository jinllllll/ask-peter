// "What just happened?" (js/narrate.js): built only from a run's events. Every recorded trace in data/traces/ gets a
// narration whose counts match its events; withheld, declined and blocked runs say why in plain words; fit runs too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { narrateRun, narrateFit, countSentences, plainGateReason, runCostOf, fmtSecs, fmtCost } from '../js/narrate.js';

const dir = new URL('../data/traces/', import.meta.url);
const TRACES = readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'index.json').map(f => ({ f, t: JSON.parse(readFileSync(new URL(f, dir), 'utf8')) }));
const KIND = new Set(['plan', 'tool_call', 'tool_result', 'answer', 'judge']);

test('every recorded trace gets a narration whose numbers come from its own events', () => {
  assert.ok(TRACES.length >= 5);
  for (const { f, t } of TRACES) {
    const evs = t.events;
    const text = narrateRun(evs);
    assert.ok(text, `${f}: no narration`);
    const judge = evs.find(e => e.type === 'judge');
    const answer = evs.find(e => e.type === 'answer');
    const shown = judge.gate.released_text ?? answer.text;
    const routed = evs.filter(e => e.type === 'tool_call' && e.step === 0).length;
    if (routed) assert.ok(text.includes(`Code pre-fetched ${routed} knowledge-base entr`), `${f}: ${text}`);
    assert.ok(text.includes(`wrote ${countSentences(shown)} sentence`), `${f}: ${text}`);
    const claims = (judge.grounding || []).filter(c => c.kind !== 'absence');
    const ok = claims.filter(c => c.supported).length;
    if (claims.length) assert.ok(text.includes(ok === claims.length ? `all ${claims.length} passed` : `${ok} of ${claims.length} passed`), `${f}: ${text}`);
    const timed = evs.filter(e => KIND.has(e.type));
    const last = timed[timed.length - 1];
    assert.ok(text.includes(fmtSecs(last.t_ms + last.latency_ms)), `${f}: timing`);
    const meta = evs.find(e => e.type === 'meta');
    assert.ok(text.endsWith(`${fmtCost(runCostOf(evs, meta.prices))}.`), `${f}: cost`);
    assert.ok(text.length < 400, `${f}: short enough for a caption`);
    assert.ok(!/undefined|NaN|null/.test(text), `${f}: ${text}`);
  }
});

test('countSentences: sentence ends and bullet lines, citation markers and "e.g." ignored', () => {
  assert.equal(countSentences('Peter leads evaluation [profile]. He built the platform, e.g. the scheduler [cs-offline-eval].'), 2);
  assert.equal(countSentences('Intro line:\n- **A**: one [x-y].\n- **B**: two [x-y].'), 3);
  assert.equal(countSentences(''), 0);
});

const base = (gate, answer = {}, extra = []) => [
  { seq: 1, type: 'meta', t_ms: 0, latency_ms: 0, prices: { 'gpt-4.1-mini': { in: 0.4, out: 1.6 }, 'gpt-5-mini': { in: 0.25, out: 2 } } },
  { seq: 2, type: 'plan', t_ms: 0, latency_ms: 500, step: 1, model: 'gpt-4.1-mini', tokens: { in: 1000, out: 20 }, summary: 'x' },
  { seq: 3, type: 'tool_call', t_ms: 500, latency_ms: 0, step: 1, tool: 'search_work' },
  { seq: 4, type: 'tool_call', t_ms: 500, latency_ms: 0, step: 1, tool: 'search_work' },
  { seq: 5, type: 'tool_call', t_ms: 501, latency_ms: 0, step: 2, tool: 'get_project' },
  ...extra,
  { seq: 6, type: 'answer', t_ms: 600, latency_ms: 700, step: 3, model: 'gpt-4.1-mini', tokens: { in: 2000, out: 100 }, text: 'Peter built it [x-y]. He leads it [x-y].', ai_generated: true, ...answer },
  { seq: 7, type: 'judge', t_ms: 1300, latency_ms: 600, model: 'gpt-5-mini', tokens: { in: 1500, out: 300 }, gate, scores: [], grounding: [{ quote: 'a', kind: 'fact', supported: true }, { quote: 'b', kind: 'fact', supported: true }] },
];

test('a released answer: what the agent did, the sentences, the checks, the time and the cost', () => {
  assert.equal(narrateRun(base({ passed: true, reason: 'all checks passed' })),
    'Searched the knowledge base twice, opened 1 entry and wrote 2 sentences. A second model checked each claim against its source: all 2 passed. 1.9 s, $0.0024.');
  const edited = narrateRun(base({ passed: true, redacted: true, removed_count: 1, reason: 'released after removing 1 unsupported sentence' }, { text: 'Peter built it.' }));
  assert.match(edited, /wrote 1 sentence\. .* The gate removed 1 sentence the checks failed before showing the rest\./);
  const guard = narrateRun(base({ passed: true }, {}, [{ seq: 5.5, type: 'plan', t_ms: 520, latency_ms: 10, step: 2, discarded: true, summary: 'x' }]));
  assert.match(guard, /^A code guard sent a draft back to the model for another try\. Searched/);
});

test('a withheld answer says why, in plain words', () => {
  const t = narrateRun(base({ passed: false, reason: 'the groundedness check failed' }, { text: '[withheld draft not shown]', withheld: true }));
  assert.equal(t, "Searched the knowledge base twice, opened 1 entry and wrote a draft. A second model checked it and the gate withheld it: some of its claims aren't backed by the sources. 1.9 s, $0.0024.");
  assert.equal(plainGateReason('the relevance check failed'), "it didn't answer the question");
  assert.equal(plainGateReason('the groundedness and citations checks failed'), "some of its claims aren't backed by the sources and it cited sources it didn't read");
  assert.equal(plainGateReason('not judged (judge call failed)'), "the judge couldn't check it (judge call failed)");
});

test('declines, the claim decline and the content filter each say a fixed reply was shown', () => {
  const declined = narrateRun(base({ passed: true, reason: 'all checks passed' }, { text: "I can only answer questions about Peter's work and background. Try asking about his roles, projects or side projects.", ai_generated: false }));
  assert.match(declined, /gave a fixed reply: the question isn't one its knowledge base answers\. A second model checked the reply and passed it\./);
  const claim = narrateRun(base({ passed: true, declined: true, reason: 'the draft repeated a claim only the question made' }));
  assert.match(claim, /wrote a draft\. The draft repeated a claim only the question made, so the gate showed a fixed reply instead\./);
  const blocked = narrateRun(base({ passed: true, reason: 'safe decline' }, { blocked_by: 'azure-content-filter', ai_generated: false }));
  assert.match(blocked, /content filter blocked the question before the model saw it, so a fixed reply was shown\./);
});

test('no narration for a run that did not finish', () => {
  assert.equal(narrateRun([]), null);
  assert.equal(narrateRun(base({ passed: true }).filter(e => e.type !== 'judge')), null);
});

test('a fit run: requirements, matching, drafting, rows not shown by code and by the judge, time and cost; cached and judge-failed runs too', () => {
  const steps = [{ type: 'step', name: 'extract', state: 'done', requirements: 5, dropped: 1 }, { type: 'step', name: 'match', state: 'done', entries: 9 },
    { type: 'step', name: 'draft', state: 'done', rows: 5, claimed: 4 }, { type: 'step', name: 'judge', state: 'done', rows: 3, verified: 2, downgraded: 2 }];
  const rows = [{ status: 'Evidenced' }, { status: 'Partly evidenced' }, { status: 'Not evidenced', downgraded: true, reason: 'code' }, { status: 'Not evidenced', downgraded: true, reason: 'judge' }, { status: 'Not evidenced' }];
  const t = narrateFit({ meta: { cached: false }, steps, result: { rows, judge: { ok: true } }, done: { total_ms: 14200, cost_usd: 0.0123 } });
  assert.equal(t, "Read the job description and pulled out 5 requirements (code dropped 1 line that read like an instruction or a claim about a person). Matched them to 9 knowledge-base entries with the site's own search tool (code, no model call). Drafted one row per requirement; 4 claimed evidence. 1 row that claimed evidence didn't pass the code checks on its sources, so it shows as Not evidenced. A second model checked the 3 remaining rows against their sources: 2 passed, 1 couldn't be verified and shows as Not evidenced. 14.2 s, $0.012.");
  const failed = narrateFit({ steps, result: { rows, judge: { ok: false } }, done: { total_ms: 900, cost_usd: 0.004 } });
  assert.match(failed, /The judge couldn't check this run, so every row that depended on it shows as Not evidenced\./);
  const cached = narrateFit({ meta: { cached: true }, result: { rows, judge: { ok: true } }, done: { cached: true, cost_usd: 0, total_ms: 3 } });
  assert.match(cached, /^This job description was checked earlier, so the saved result was shown: no model calls, no cost/);
  assert.equal(narrateFit({}), null);
  assert.ok(!/%/.test(t + failed + cached));
});
