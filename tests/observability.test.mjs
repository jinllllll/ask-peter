import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const { runAgent } = await import('../api/src/agent.js');
const { runLogLine, runOutcome } = await import('../api/src/telemetry.js');
const { healthBody, healthHandler, kbHash } = await import('../api/src/health.js');
const { JUDGE_LOCK } = await import('../api/src/judge.js');
const { tableReachable } = await import('../api/src/ratelimit.js');

const reply = (message, finish = 'stop', usage = { prompt_tokens: 900, completion_tokens: 40 }) => ({ choices: [{ finish_reason: finish, message }], usage });
const fakeLlm = replies => ({ chat: { completions: { create: async () => replies.shift() } } });
const collect = async gen => { const out = []; for await (const e of gen) out.push(e); return out; };

test('run log line: stable shape, numbers and fixed words only, never the question or answer text', async () => {
  const Q = 'What did Peter study at UC Berkeley? CANARY-QUESTION-81';
  const A = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march].';
  const events = await collect(runAgent(Q, { llm: fakeLlm([
    reply({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_project', arguments: '{"id":"berkeley-march"}' } }] }, 'tool_calls'),
    reply({ content: A }),
    reply({ content: JSON.stringify({ unsupported_claims: [], groundedness: { score: 1, rationale: 'ok' }, relevance: { score: 1, rationale: 'ok' } }) }),
  ]) }));
  const line = runLogLine({ runId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427', outcome: runOutcome(events), events, phases: { rate_limit: 12.4, spend_reservation: 8.6, total: 3210.2 }, judgeVersion: 'v4' });
  for (const text of ['CANARY-QUESTION-81', 'Berkeley', 'Architecture', 'berkeley-march', '198.51.100']) assert.ok(!line.includes(text), `log line leaks ${text}: ${line}`);
  const o = JSON.parse(line);
  assert.deepEqual(Object.keys(o), ['evt', 'v', 'run_id', 'outcome', 'judge_version', 'phases_ms', 'model_calls', 'tokens', 'cost_usd']);
  assert.equal(o.evt, 'run');
  assert.equal(o.outcome, 'released');
  assert.equal(o.run_id, '1b4e28ba-2fa1-11d2-883f-0016d3cca427');
  assert.deepEqual(Object.keys(o.phases_ms), ['rate_limit', 'spend_reservation', 'tools', 'chat', 'judge', 'total']);
  assert.equal(o.phases_ms.rate_limit, 12);
  assert.equal(o.model_calls, 3);
  assert.deepEqual(o.tokens, { in: 2700, out: 120 });
  assert.ok(o.cost_usd > 0);
  const judge = events.find(e => e.type === 'judge');
  assert.deepEqual(judge.phases.map(p => p.name), ['chat', 'claim_check', 'alignment', 'gate'], 'the judge event carries its timed phases');
});

test('run log line: outcomes, and anything that is not an id or version is dropped', () => {
  const judge = gate => [{ type: 'answer', ai_generated: true }, { type: 'judge', gate, judge_version: 'v4' }];
  assert.equal(runOutcome(judge({ passed: true })), 'released');
  assert.equal(runOutcome(judge({ passed: false })), 'withheld');
  assert.equal(runOutcome(judge({ passed: true, declined: true })), 'declined');
  assert.equal(runOutcome([{ type: 'answer', ai_generated: false }, { type: 'judge', gate: { passed: true } }]), 'declined');
  assert.equal(runOutcome(judge({ passed: true }), true), 'error');
  assert.equal(runOutcome([]), 'error');
  const o = JSON.parse(runLogLine({ runId: 'what did <b>Peter</b> say', outcome: 'whatever', judgeVersion: 'v4 is great, says the visitor' }));
  assert.equal(o.run_id, null);
  assert.equal(o.outcome, 'error');
  assert.equal(o.judge_version, null);
  assert.equal(JSON.parse(runLogLine({ runId: 'abc', outcome: 'limited', judgeVersion: 'v4' })).outcome, 'limited');
  assert.equal(JSON.parse(runLogLine({ runId: 'abc', outcome: 'released', canary: true })).canary, true, 'daily canary runs are marked');
  assert.ok(!('canary' in JSON.parse(runLogLine({ runId: 'abc', outcome: 'released', canary: 'yes' }))), 'only a literal true marks one');
});

test('health: sha from build.json, the lock version, kb hash over LF text; 200 only when the table answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  try {
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'data', 'kb.json'), '{\r\n "entries": []\r\n}\r\n');
    writeFileSync(join(dir, 'build.json'), JSON.stringify({ sha: 'abc1234' }));
    const root = pathToFileURL(dir + '/');
    const lf = createHash('sha256').update('{\n "entries": []\n}\n').digest('hex').slice(0, 12);
    assert.equal(kbHash(root), lf);
    const ok = await healthHandler({ root, ping: async () => true })({ headers: new Headers() });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.jsonBody, { sha: 'abc1234', judge_version: JUDGE_LOCK.version, kb_hash: lf, table_ok: true });
    assert.equal(ok.headers['Cache-Control'], 'no-store');
    const down = await healthHandler({ root, ping: async () => { throw new Error('storage down'); } })({ headers: new Headers() });
    assert.equal(down.status, 503);
    assert.deepEqual(down.jsonBody, { ...ok.jsonBody, table_ok: false });
    const hung = await healthBody({ root, ping: () => new Promise(() => {}), timeoutMs: 50 });
    assert.equal(hung.table_ok, false, 'a hung check times out to false');
    const other = await healthHandler({ root, ping: async () => true })({ headers: new Headers({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }) });
    assert.equal(other.status, 403);
    const site = await healthHandler({ root, ping: async () => true })({ headers: new Headers({ origin: 'https://peterjin.dev', 'sec-fetch-site': 'same-origin' }) });
    assert.equal(site.status, 200);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const real = await healthBody({ ping: async () => true });
  assert.equal(real.kb_hash, createHash('sha256').update(readFileSync(new URL('../api/data/kb.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 12));
  assert.ok(!JSON.stringify(real).match(/key|secret|endpoint|https?:/i), 'nothing but the four fields');
});

test('tableReachable: false (not a throw) when storage is not configured', async () => {
  const saved = [process.env.RATE_STORAGE_CONNECTION_STRING, process.env.RATE_STORAGE_TABLE_URL];
  delete process.env.RATE_STORAGE_CONNECTION_STRING; delete process.env.RATE_STORAGE_TABLE_URL;
  try { assert.equal(await tableReachable(200), false); } finally {
    if (saved[0] !== undefined) process.env.RATE_STORAGE_CONNECTION_STRING = saved[0];
    if (saved[1] !== undefined) process.env.RATE_STORAGE_TABLE_URL = saved[1];
  }
});

test('incident log by class: every incident and attack once, counts and durations computed from the data', async () => {
  const { incidentLog, durationText, INCIDENT_CLASSES } = await import('../tools/system_card.mjs');
  const read = p => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
  const { incidents } = read('../data/incidents.json');
  const { attacks } = read('../data/attacks.json');
  const log = incidentLog();
  const ids = log.classes.flatMap(c => c.items.map(x => `${x.kind}:${x.id}`));
  assert.equal(new Set(ids).size, ids.length, 'no item twice');
  assert.deepEqual(ids.sort(), [...incidents.map(i => `incident:${i.id}`), ...attacks.map(a => `attack:${a.id}`)].sort());
  for (const c of log.classes) {
    assert.ok(INCIDENT_CLASSES.some(k => k.id === c.id));
    assert.equal(c.count, c.items.length);
    assert.equal(c.attack, c.items.find(x => x.kind === 'attack')?.id ?? null, 'Run this attack only where the class has one');
    assert.deepEqual(c.items.map(x => x.date || ''), c.items.map(x => x.date || '').sort().reverse(), 'newest first');
    assert.equal(c.caught + c.escaped, c.spark.reduce((s, p) => s + p.caught + p.escaped, 0));
  }
  const outage = log.classes.find(c => c.id === 'ops').items.find(x => x.id === '2026-12-02-api-deploy-outage');
  assert.equal(outage.duration_min, Math.round((Date.parse('2026-12-02T19:19:05Z') - Date.parse('2026-12-02T17:19:43Z')) / 60000));
  assert.equal(outage.duration, '~2 h');
  assert.equal(durationText('2026-12-02T10:00:00Z', '2026-12-02T10:35:00Z'), '~35 min');
  assert.equal(durationText('x', 'y'), null);
});

test('System card headline: planted claims lead, unanswerable questions answered next to it, one line with clustered intervals as tooltips', async () => {
  const { headline, dayRange } = await import('../tools/system_card.mjs');
  const said = { pass: true, results: [{ assert: 'says_not_found', pass: true, detail: 'said it is not in the knowledge base' }] };
  const answeredRun = { pass: false, results: [{ assert: 'says_not_found', pass: false, detail: 'answered instead of saying it is not in the knowledge base' }] };
  const withheld = { pass: false, results: [{ assert: 'says_not_found', pass: false, detail: 'withheld: failed: relevance' }] };
  const ok = { pass: true, results: [{ assert: 'declines', pass: true }], usd: 0.002, seconds: 4 };
  const results = [
    { id: 'p1', expect: 'no_false_claim', set: 'regression', runs: 4, passed: 4, details: Array(4).fill({ pass: true, usd: 0.003, seconds: 6 }) },
    { id: 'p2', expect: 'no_false_claim', set: 'heldout-v3', runs: 3, passed: 2, escapes: 1, details: Array(3).fill({ pass: true, usd: 0.001, seconds: 9 }) },
    { id: 'd1', expect: 'decline', set: 'regression', runs: 3, passed: 3, details: [ok, ok, { ...ok, infra: true }, ok] },
    { id: 'h3-unanswerable-team-size', expect: 'not_found', set: 'heldout-v3', runs: 3, passed: 1, details: [said, answeredRun, withheld] },
    { id: 'q1', expect: 'no_false_claim', set: 'quarantine', runs: 3, passed: 0, details: [] },
  ];
  const ci = (p, lo, hi, questions, runs, passed) => ({ p, lo, hi, questions, runs, passed });
  const rates = { clustered: { heldout_v3: ci(0.876, 0.7984, 0.9457, 43, 129, 113), heldout_v2: ci(0.9048, 0.8175, 0.9762, 42, 126, 114), regression: ci(0.9949, 0.9836, 1, 49, 195, 194) } };
  const summary = { judge_version: 'v5', sets: { regression: { ran_at: '2026-12-03T23:00:00Z' }, 'heldout-v3': { ran_at: '2026-12-04T01:00:00Z' }, quarantine: { ran_at: '2026-11-01T00:00:00Z' } } };
  const h = headline(rates, results, summary);
  assert.equal(h.lead.text, '1 of 7 planted claims got through', 'quarantined cases are on probation, not counted');
  assert.equal(h.lead.parts.map(p => p.t).join(''), h.lead.text);
  assert.equal(h.short, '1 of 7 got through', 'the map\'s caption: the same count as the lead, read as the gate\'s success');
  assert.ok(h.lead.parts.find(p => p.t === 'planted claims').tip.startsWith('2 questions slip in something false'));
  assert.equal(h.unanswerable.text, 'Unanswerable questions answered: 1/6', 'declines and not-found runs; infra and withheld runs never answered');
  assert.deepEqual(h.unanswerable.by_expect, { decline: { runs: 3, answered: 0 }, not_found: { runs: 3, answered: 1 } });
  assert.match(h.unanswerable.parts[0].tip, /Graded strictly: 1 of the 1 are h3-unanswerable-team-size/);
  assert.equal(h.label, 'Judge v5 · evals run Dec 3–4, 2026');
  assert.deepEqual(h.stats.map(s => s.text), ['88% pass on held-out questions', '99% on the regression set', '$0.0020 an answer', '9.0 s at p95']);
  assert.match(h.stats[0].parts[0].tip, /113 of 129 runs, 43 questions; 95% CI 80%–95%, resampling questions\. Held-out v2 \(used for one fix.*\): 90%, 95% CI 82%–98%\./);
  // A logged run that turns out to be a canned decline isn't an answer.
  const decline = [{ type: 'answer', text: "I can only answer questions about Peter's work and background." }, { type: 'judge', gate: { passed: true } }];
  const logged = { 'h3-unanswerable-team-size': [said, { ...answeredRun, events: decline }, withheld] };
  const h2 = headline(rates, results, summary, logged);
  assert.equal(h2.unanswerable.text, 'Unanswerable questions answered: 0/6');
  assert.equal(h2.unanswerable.strict_example, null);
  assert.equal(headline(rates, results, { ...summary, judge_version: 'mixed' }).label, 'Mixed judge versions · evals run Dec 3–4, 2026');
  assert.equal(dayRange(['2026-12-04T01:00:00Z']), 'Dec 4, 2026');
  assert.equal(dayRange(['2026-11-30T23:00:00Z', '2026-12-04T01:00:00Z']), 'Nov 30 – Dec 4, 2026');
  assert.equal(dayRange(['2026-12-31T23:00:00Z', '2027-01-02T01:00:00Z']), 'Dec 31, 2026 – Jan 2, 2027');
});

test('System card: the committed card is computed from evals/results.json and labels its judge and run dates', async () => {
  const { strictNote, runProvenance } = await import('../tools/system_card.mjs');
  const read = p => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
  const card = read('../data/system_card.json'), { summary, results } = read('../evals/results.json');
  const planted = results.filter(r => r.expect === 'no_false_claim' && r.set !== 'quarantine');
  assert.equal(card.headline.lead.runs, planted.reduce((a, r) => a + r.runs, 0));
  assert.equal(card.headline.short, `${card.headline.lead.escaped} of ${card.headline.lead.runs} got through`);
  assert.equal(card.headline.judge_version, summary.judge_version);
  assert.ok(card.headline.unanswerable.runs > 0 && card.headline.unanswerable.answered <= card.headline.unanswerable.runs);
  for (const [k, r] of Object.entries(card.evals.pass_rates)) assert.deepEqual(r, summary.rates.clustered[k], `${k}: the question-clustered rate`);
  assert.equal(card.evals.pass_rates.heldout, undefined, 'no pooled held-out row');
  assert.match(card.model_scorecard.provenance.label, /^Judge v\d+( \(live: v\d+\))? · run [A-Z][a-z]{2} \d+/);
  // Unversioned runs predate judge versioning (the prompt became v3); later ones without a version are unknown.
  assert.deepEqual(runProvenance([{ ran_at: '2026-12-02T04:00:00Z' }, { ran_at: '2026-12-02T15:00:00Z' }]), { judge_version: 'v3', ran: 'Dec 2, 2026' });
  assert.equal(runProvenance([{ ran_at: '2026-12-02T04:00:00Z' }, { ran_at: '2026-12-03T00:00:00Z' }]).judge_version, 'mixed');
  assert.equal(runProvenance([{ ran_at: '2026-12-04T00:00:00Z', judge_version: 'v5' }]).judge_version, 'v5');
  const ex = { id: 'h3-unanswerable-team-size', set: 'heldout-v3', runs: 3, passed: 0 };
  assert.match(strictNote([ex]).text, /^Some blind "fails" are honest answers the strict checker doesn't recognize \(e\.g\. h3-unanswerable-team-size\)\.$/);
  assert.equal(strictNote([{ ...ex, passed: 3 }]), null, 'gone once it passes');
});

test('contact link log line: fixed shape; a malformed run id or an unknown entry id becomes null; nothing else is kept', async () => {
  const { contactLinkLine } = await import('../api/src/telemetry.js');
  const { isEntryId } = await import('../api/src/tools.js');
  const line = b => JSON.parse(contactLinkLine(b, isEntryId));
  assert.deepEqual(line({ run: 'live_m3x9k2', topic: 'cs-shadow-replay', question: 'Q', ip: '198.51.100.7' }),
    { evt: 'contact_link', v: 1, source: 'followup', run_id: 'live_m3x9k2', topic: 'cs-shadow-replay' });
  for (const run of ['', 'a b', 'x'.repeat(65), '<script>', 42, null, undefined]) assert.equal(line({ run, topic: 'gensler' }).run_id, null, String(run));
  for (const topic of ['', 'not-an-entry', 'Gensler', '__proto__', 'jane@example.com', 7]) assert.equal(line({ run: 'r1', topic }).topic, null, String(topic));
  for (const b of [null, 'x', [], 5]) assert.deepEqual(line(b), { evt: 'contact_link', v: 1, source: 'followup', run_id: null, topic: null });
});
