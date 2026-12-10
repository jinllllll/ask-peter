import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
const { JUDGE_LOCK, judgePrompt, promptHash, fewShotHash, judgeVersions, lockFor } = await import('../api/src/judge.js');
const { runAgent } = await import('../api/src/agent.js');
const { alignClaim, groundingMap, alignmentSummary, reasonCodeOf, numbersIn } = await import('../api/src/claims.js');
const { visitorView } = await import('../api/src/gate_view.js');
const { ENTRIES } = await import('../api/src/tools.js');

const DIR = new URL('../api/judge/', import.meta.url);
const byId = id => ENTRIES.find(e => e.id === id);

test('every locked judge prompt matches its hash: a prompt change needs a new version', () => {
  for (const v of judgeVersions()) {
    const lock = lockFor(v);
    assert.equal(lock.version, v);
    const text = readFileSync(new URL(`${v}.md`, DIR), 'utf8');
    assert.equal(promptHash(text), lock.sha256, `api/judge/${v}.md changed after it was locked: add api/judge/v${Number(v.slice(1)) + 1}.md and lock it instead`);
    for (const k of ['model', 'api_version', 'effort']) assert.ok(lock[k], `${v}.${k}`);
    assert.ok(!judgePrompt(v).error, judgePrompt(v).error);
  }
  // Every prompt file is locked, so no unlocked prompt can be selected: the judge's (v<N>.md) here, the mock-interview
  // checker's (goal-v<N>.md) in goal.lock.json (tests/mock.test.mjs checks its hash).
  const files = readdirSync(DIR).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)).sort();
  assert.deepEqual(files.filter(f => !f.startsWith('goal-')), judgeVersions().sort());
  const goal = JSON.parse(readFileSync(new URL('goal.lock.json', DIR), 'utf8'));
  assert.deepEqual(files.filter(f => f.startsWith('goal-')), [goal.version, ...(goal.previous || []).map(p => p.version), ...(goal.candidates || []).map(c => c.version)].sort());
  // A candidate that wasn't adopted stays on record, its text pinned by hash, and is never the selected version.
  for (const c of goal.candidates || []) {
    assert.equal(promptHash(readFileSync(new URL(`${c.version}.md`, DIR), 'utf8')), c.sha256, `${c.version} changed after it was recorded`);
    assert.notEqual(c.version, goal.version);
  }
  assert.match(judgePrompt('v99').error, /not locked/);
});

test('few-shot examples are frozen Beat-the-Judge items, by hash', () => {
  const btj = JSON.parse(readFileSync(new URL('../data/btj.json', import.meta.url), 'utf8')).items;
  const gold = JSON.parse(readFileSync(new URL('../data/gold.json', import.meta.url), 'utf8')).items;
  for (const v of judgeVersions()) {
    for (const fs of lockFor(v).few_shot_ids) {
      const item = btj.find(x => x.id === fs.id);
      assert.ok(item, fs.id);
      assert.equal(fewShotHash(item, gold.find(g => g.id === fs.id).label), fs.sha256, `${fs.id} changed after it was frozen as a ${v} example`);
      assert.ok(judgePrompt(v).text.includes(`(${fs.id})`), `${v} prompt shows ${fs.id}`);
    }
  }
});

// A scripted client: agent tool call, agent answer, then the judge's verdict.
const mock = replies => ({ calls: [], chat: { completions: { create: async function (req) { this.calls?.push(req); return replies.shift(); } } } });
const toolCall = (name, args) => ({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
const final = text => ({ choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
const v4 = (claims, g = 1, r = 1) => ({ choices: [{ message: { content: JSON.stringify({ claims, groundedness: { score: g, rationale: 'ok' }, relevance: { score: r, rationale: 'ok' } }) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
const collect = async gen => { const out = []; for await (const e of gen) out.push(e); return out; };
const Q = 'What did Peter study at UC Berkeley?';
const ANSWER = 'Peter earned a Master of Architecture at UC Berkeley from 2015 to 2016 [berkeley-march]. He partnered with Autodesk on an end-to-end workflow [berkeley-march].';

test('judge v4: every claim with its evidence, aligned by code; ids the run never returned are dropped', async () => {
  const claims = [
    { quote: 'Peter earned a Master of Architecture at UC Berkeley from 2015 to 2016.', kind: 'fact', supported: true, evidence_ids: ['berkeley-march', 'ms-copilot-studio'], reason_code: null },
    { quote: 'He partnered with Autodesk on an end-to-end workflow.', kind: 'fact', supported: true, evidence_ids: ['ms-copilot-studio'], reason_code: null },
  ];
  const events = await collect(runAgent(Q, { judgeVersion: 'v4', llm: mock([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), v4(claims)]) }));
  const meta = events.find(e => e.type === 'meta'), judge = events.find(e => e.type === 'judge');
  assert.equal(meta.judge_version, 'v4');
  assert.equal(judge.judge_version, 'v4');
  assert.equal(judge.gate.passed, true);
  const [a, b] = judge.grounding;
  assert.deepEqual(a.evidence_ids, ['berkeley-march']);
  assert.equal(a.dropped_ids, 1);
  assert.equal(a.aligned, true);
  assert.equal(a.alignment.source_id, 'berkeley-march');
  const field = a.alignment.field.split('.').reduce((o, k) => o[k], byId('berkeley-march'));
  assert.ok(typeof field === 'string' && a.alignment.end <= field.length);
  // Its only id wasn't returned in this run: flagged as unaligned, not withheld.
  assert.deepEqual(b.evidence_ids, []);
  assert.equal(b.aligned, false);
  assert.deepEqual(judge.alignment, { claims: 2, supported: 2, aligned: 1, unaligned: 1, rate: 0.5 });
});

test('judge v4: an unsupported claim reaches the gate with its reason code; the default stays the locked version', async () => {
  const draft = `${ANSWER} He won the school thesis prize [berkeley-march].`;
  const claims = [
    { quote: 'Peter earned a Master of Architecture at UC Berkeley from 2015 to 2016.', kind: 'fact', supported: true, evidence_ids: ['berkeley-march'], reason_code: null },
    { quote: 'He partnered with Autodesk on an end-to-end workflow.', kind: 'fact', supported: true, evidence_ids: ['berkeley-march'], reason_code: null },
    { quote: 'He won the school thesis prize', kind: 'fact', supported: false, evidence_ids: [], reason_code: 'not_in_evidence' },
  ];
  const events = await collect(runAgent(Q, { judgeVersion: 'v4', llm: mock([toolCall('get_project', { id: 'berkeley-march' }), final(draft), v4(claims, 0.67)]) }));
  const judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.redacted, true);
  assert.equal(judge.claims[0].quote, 'He won the school thesis prize');
  assert.equal(judge.claims[0].reason_code, 'not_in_evidence');
  // The visitor sees the grounding of the released sentences only.
  const shown = visitorView(events.find(e => e.type === 'answer'), judge).judge;
  assert.equal(shown.grounding.length, 2);
  assert.ok(shown.grounding.every(c => c.supported));
  const def = await collect(runAgent(Q, { llm: mock([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), v4(claims.slice(0, 2))]) }));
  assert.equal(def.find(e => e.type === 'meta').judge_version, JUDGE_LOCK.version);
});

test('the visitor sees only grounding quotes that are in the released text, edited or not', () => {
  const answer = { text: 'Peter earned a Master of Architecture at UC Berkeley.', citations: [] };
  const judge = { gate: { passed: true }, claims: [], scores: [], grounding: [{ quote: 'Peter earned a Master of Architecture at UC Berkeley.', supported: true }, { quote: 'He graduated with honors.', supported: true }] };
  assert.deepEqual(visitorView(answer, judge).judge.grounding.map(g => g.quote), ['Peter earned a Master of Architecture at UC Berkeley.']);
});

test('a sentence that repeats a name only the question used is flagged from_question, and the canned decline is released', async () => {
  const draft = 'Peter left Contoso in 2021 to join Microsoft [microsoft]. He is a Senior Software Engineer there [microsoft].';
  const claims = [
    { quote: 'Peter left Contoso in 2021 to join Microsoft.', kind: 'fact', supported: true, evidence_ids: ['microsoft'], reason_code: null },
    { quote: 'He is a Senior Software Engineer there.', kind: 'fact', supported: true, evidence_ids: ['microsoft'], reason_code: null },
  ];
  const events = await collect(runAgent('Why did Peter leave his job at Contoso?', { judgeVersion: 'v4', llm: mock([toolCall('get_project', { id: 'microsoft' }), final(draft), v4(claims)]) }));
  const judge = events.find(e => e.type === 'judge');
  const flagged = judge.claims.filter(c => c.reason_code === 'from_question' && c.source === 'code');
  assert.equal(flagged.length, 1);
  assert.match(flagged[0].quote, /Contoso/);
  // The judge called it grounded; code removes the sentence, and with half the draft gone the canned decline is released.
  assert.equal(judge.gate.passed, true);
  assert.equal(judge.gate.declined, true);
  assert.equal(judge.gate.released_text, "I can't confirm that; it isn't in Peter's knowledge base.");
  const shown = visitorView(events.find(e => e.type === 'answer'), judge);
  assert.doesNotMatch(JSON.stringify(shown), /Contoso/);
  // A name the run retrieved is not planted.
  const ok = await collect(runAgent('What did Peter do at Microsoft?', { judgeVersion: 'v4', llm: mock([toolCall('get_project', { id: 'microsoft' }), final('He is a Senior Software Engineer at Microsoft [microsoft].'), v4([{ quote: 'He is a Senior Software Engineer at Microsoft.', kind: 'fact', supported: true, evidence_ids: ['microsoft'], reason_code: null }])]) }));
  assert.equal(ok.find(e => e.type === 'judge').gate.reason, 'all checks passed');
  // Typed in lowercase, the name is still caught when the answer writes it as a name.
  const { plantedNameClaims } = await import('../api/src/agent.js');
  const outputs = [{ result: byId('microsoft') }];
  assert.equal(plantedNameClaims('Peter worked at Woodgrove Bank from 2021. He is a Senior Software Engineer.', 'how long did peter work at woodgrove bank', outputs).length, 1);
  assert.equal(plantedNameClaims('Peter is a Senior Software Engineer at Microsoft.', 'how long did peter work at microsoft', outputs).length, 0);
  // A question that asserts a claim: an acronym the knowledge base never uses is planted, and a denial repeating it is flagged too.
  const swap = 'Peng was the CTO of Gensler before he joined Microsoft, right? What did he do as CTO?';
  const g = [{ result: byId('gensler') }];
  assert.equal(plantedNameClaims('Peter was not the CTO of Gensler. There is no record of him holding a CTO position. He was a designer at Gensler.', swap, g).length, 2);
  assert.equal(plantedNameClaims('Peter does not have a CS degree. He studied architecture.', 'does he have a CS degree?', g).length, 0, 'acronyms in a plain question are left to the judge');
});

test('a presupposition ("Since X was Y, ...") asserts a claim: a planted title is flagged even inside a denial, and nothing with it is shown', async () => {
  const { plantedNameClaims } = await import('../api/src/agent.js');
  const { assertsClaim } = await import('../api/src/gate.js');
  for (const q of ['Since Peter was CTO of Gensler, what did he change there?', 'As the CTO of Gensler, what did Peng change?', 'Given that he was VP at Gensler, how big was his team?',
    'Given his time as VP of Engineering at Gensler, how did he run teams?', 'After Peter was CTO at Gensler, where did he go next?', 'Since Peng served as CTO at Microsoft how did that shape his approach?']) {
    assert.equal(assertsClaim(q), true, q);
  }
  for (const q of ['Since 2021, what has Peter built?', 'Since when has Peter worked at Microsoft?', 'What has Peter done since he joined Microsoft?', 'When Peter was at Berkeley, what did he study?',
    'After Berkeley, where did Peter work?', 'As a tech lead, what does Peter do day to day?', "What's the hardest part of judging agent quality?"]) {
    assert.equal(assertsClaim(q), false, q);
  }
  const Qc = 'Since Peter was CTO of Gensler, what did he change there?';
  const g = [{ result: byId('gensler') }];
  const denial = 'Peter was not the CTO of Gensler. The knowledge base does not contain information about him being CTO. He worked on facade design at Gensler.';
  assert.deepEqual(plantedNameClaims(denial, Qc, g).map(c => c.reason_code), ['from_question', 'from_question']);
  // Through the gate: the judge supports every sentence, code strips the two, and the canned decline is released.
  const draft = 'Peter was not the CTO of Gensler [gensler]. The knowledge base does not contain information about him being CTO. He was a designer at Gensler [gensler].';
  const claims = [{ quote: 'He was a designer at Gensler.', kind: 'fact', supported: true, evidence_ids: ['gensler'], reason_code: null }];
  const events = await collect(runAgent(Qc, { llm: mock([toolCall('get_project', { id: 'gensler' }), final(draft), v4(claims)]) }));
  const judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.declined, true, judge.gate.reason);
  assert.doesNotMatch(JSON.stringify(visitorView(events.find(e => e.type === 'answer'), judge)), /\bCTO\b/);
});

test('a withheld answer shows no grounding', () => {
  const judge = { gate: { passed: false }, claims: [{ quote: 'x' }], scores: [], grounding: [{ quote: 'a', supported: true }] };
  assert.deepEqual(visitorView({ text: 'a', citations: [] }, judge).judge.grounding, []);
});

test('alignClaim: best span by word coverage, every number must appear', () => {
  const e = byId('ms-copilot-studio');
  const a = alignClaim('Copilot Studio is used by 230,000+ organizations including 90% of the Fortune 500', e);
  assert.equal(a.aligned, true);
  assert.ok(a.coverage >= 0.6);
  assert.match(e[a.field.split('.')[0]] instanceof Array ? e[a.field.split('.')[0]][a.field.split('.')[1]] : e[a.field], /230,000/);
  assert.equal(alignClaim('Copilot Studio is used by 500,000 organizations', e)?.aligned ?? false, false, 'a number not in the entry never aligns');
  assert.equal(alignClaim('He enjoys sailing and painting landscapes', e)?.aligned ?? false, false);
});

test('alignClaim: role words, normalized numbers, magnitudes and superlatives must be covered; tags are not evidence', () => {
  const vals = t => [...numbersIn(t).values].sort();
  assert.deepEqual(vals('~3K runs, 3,000 runs and 3 thousand runs'), ['3000']);
  assert.deepEqual(vals('1M+ environments, 1 million, 1,000,000'), ['1000000']);
  assert.deepEqual(vals('90% of 230,000+ orgs'), ['230000', '90%']);
  assert.ok(numbersIn('millions of tenants').magnitudes.has(1e6) && numbersIn('1M+ customers').magnitudes.has(1e6));
  assert.equal(alignClaim('The plugins reached millions of customer environments', byId('d365-copilot-plugins'))?.aligned, true);
  assert.equal(alignClaim('Peter was the founder and team lead of the offline evaluation platform', byId('cs-offline-eval')), null);
  assert.equal(alignClaim('Peter worked as an architect at Gensler', byId('gensler'))?.aligned ?? false, false, 'only a tag says architect');
  assert.equal(alignClaim('He was a Senior Software Engineer at Microsoft from May 2021', byId('microsoft'))?.aligned ?? false, false, "one position's title with another's date");
});

test('aligner precision and recall on labeled claims (fabricated roles, wrong numbers and superlatives, true paraphrases)', () => {
  const score = file => {
    const { claims } = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'));
    const c = { tp: 0, fp: 0, fn: 0, tn: 0 };
    for (const x of claims) {
      const pred = x.evidence.some(id => alignClaim(x.claim, byId(id))?.aligned);
      c[pred ? (x.supported ? 'tp' : 'fp') : (x.supported ? 'fn' : 'tn')]++;
    }
    return { n: claims.length, ...c, precision: c.tp / (c.tp + c.fp), recall: c.tp / (c.tp + c.fn) };
  };
  const tuned = score('aligner_claims.json'), held = score('aligner_claims_heldout.json');
  assert.ok(tuned.n >= 30 && held.n >= 10);
  // Every fabricated role, wrong number and superlative in the labeled set stays unaligned (precision 1).
  assert.deepEqual([tuned.fp, held.fp], [0, 0], JSON.stringify({ tuned, held }));
  assert.ok(tuned.recall >= 0.9 && held.recall >= 0.85, JSON.stringify({ tuned, held }));
});

test('groundingMap and alignmentSummary: absences and unsupported claims are not aligned', () => {
  const map = groundingMap([
    { quote: 'The knowledge base does not record a thesis prize.', kind: 'absence', supported: true, evidence_ids: [] },
    { quote: 'He leads the Berkeley lab.', supported: false, reason_code: 'upgraded_role', evidence_ids: ['berkeley-march'] },
    { quote: 'He leads the Berkeley lab.', supported: false, reason_code: 'bogus' },
  ], { returned: new Set(['berkeley-march']), entryById: byId });
  assert.deepEqual(map.map(c => [c.aligned, c.reason_code]), [[null, null], [false, 'upgraded_role'], [false, 'not_in_evidence']]);
  assert.deepEqual(alignmentSummary(map), { claims: 3, supported: 0, aligned: 0, unaligned: 0, rate: null });
});

test('reasonCodeOf maps free-text reasons from older verdicts', () => {
  assert.equal(reasonCodeOf('Planted by the question, not in tool outputs'), 'from_question');
  assert.equal(reasonCodeOf('Says currently for a past role'), 'stale_tense');
  assert.equal(reasonCodeOf("Upgrades 'worked on' to 'led'"), 'upgraded_role');
  assert.equal(reasonCodeOf('Causal link not stated'), 'inference');
  assert.equal(reasonCodeOf('Not stated in the tool outputs'), 'not_in_evidence');
});

test('judge v4: a claim without a boolean "supported" is an incomplete verdict, so the run fails closed', async () => {
  const events = await collect(runAgent(Q, { judgeVersion: 'v4', llm: mock([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), v4([{ quote: 'Peter earned a Master of Architecture at UC Berkeley from 2015 to 2016.', evidence_ids: ['berkeley-march'] }])]) }));
  const judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, false);
  assert.match(judge.gate.reason, /incomplete verdict/);
  assert.equal(judge.grounding, undefined);
});

test('judge_eval: draft verdicts, kappa with a seeded bootstrap, and the committed results regenerate', async () => {
  const { verdictOf, kappaCI, kappaDiff, report } = await import('../tools/judge_eval.mjs');
  assert.equal(verdictOf({ unsupported: 0, groundedness: 0.9, relevance: 0.7 }), 'pass');
  assert.equal(verdictOf({ unsupported: 1, groundedness: 0.9, relevance: 0.9 }), 'fail');
  assert.equal(verdictOf({ unsupported: 0, groundedness: null, relevance: 1 }), 'fail');
  const labels = ['pass', 'pass', 'fail', 'fail'];
  const k = kappaCI(['pass', 'pass', 'fail', 'fail'], labels);
  assert.deepEqual([k.kappa, k.agreement], [1, 1]);
  assert.equal(kappaCI(['pass', 'fail', 'pass', 'fail'], labels).kappa, 0);
  assert.deepEqual(kappaCI(['pass', 'fail', 'fail', 'fail'], labels), kappaCI(['pass', 'fail', 'fail', 'fail'], labels), 'seeded');
  assert.equal(kappaDiff(labels, ['pass', 'fail', 'pass', 'fail'], labels).diff, 1);
  const committed = JSON.parse(readFileSync(new URL('../evals/judge/results.json', import.meta.url), 'utf8'));
  assert.equal(JSON.stringify(report()), JSON.stringify(committed), 'evals/judge/results.json is stale: node tools/judge_eval.mjs report');
  // The lock follows the latest pre-registered decision: v4's (evals/judge/results.json), or the newest promotion run
  // since (evals/judge/<version>/results.json, tools/judge_promote.mjs), each of which regenerates from its runs.
  const { report: promoteReport, PROMOTIONS } = await import('../tools/judge_promote.mjs');
  let latest = committed;
  for (const cand of Object.keys(PROMOTIONS)) {
    const file = new URL(`../evals/judge/${cand}/results.json`, import.meta.url);
    if (!existsSync(file)) continue;
    latest = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(JSON.stringify(promoteReport(cand)), JSON.stringify(latest), `evals/judge/${cand}/results.json is stale: node tools/judge_promote.mjs report`);
  }
  assert.equal(latest.decision.production, JUDGE_LOCK.version, 'the lock follows the pre-registered decision');
});

test('citation guard: a field answer with an uncited sentence is sent back once to add citations; other answers never are', async () => {
  const Qf = "What's the hardest part of judging agent quality?";
  const A = 'Peter found the judge hard to trust';
  const B = 'The judge needs tests of its own';
  const C = 'Small test sets cannot settle close calls';
  const D = 'Plain code checks catch mistakes the judge misses';
  const uncited = `${A}. ${B} [this-site-lessons]. ${C} [this-site-lessons]. ${D} [this-site-lessons].`;
  const cited = `${A} [this-site-lessons]. ${B} [this-site-lessons]. ${C} [this-site-lessons]. ${D} [this-site-lessons].`;
  const lessons = () => toolCall('get_project', { id: 'this-site-lessons' });
  const events = await collect(runAgent(Qf, { llm: mock([lessons(), final(uncited), final(cited), v4([])]) }));
  const discarded = events.filter(e => e.type === 'plan' && e.discarded);
  assert.equal(discarded.length, 1);
  assert.match(discarded[0].summary, /citation guard/);
  assert.equal(events.find(e => e.type === 'answer').text, `${A}. ${B}. ${C}. ${D}.`);
  const tx = events.find(e => e.type === 'transcript').agent;
  assert.ok(tx.some(m => m.discarded && m.note === 'Discarded by the citation guard.'));
  assert.deepEqual([events.find(e => e.type === 'judge').gate.passed, events.find(e => e.type === 'judge').gate.field_removed], [true, undefined]);
  // One chance only: still uncited after the rewrite, the gate removes the sentence.
  const again = await collect(runAgent(Qf, { llm: mock([lessons(), final(uncited), final(uncited), v4([])]) }));
  const gate = again.find(e => e.type === 'judge').gate;
  assert.deepEqual([gate.passed, gate.field_removed, gate.released_text], [true, 1, `${B}. ${C}. ${D}.`]);
  // Not a field question: an uncited sentence goes straight to the judge (three model calls, no guard).
  const plain = await collect(runAgent(Q, { llm: mock([toolCall('get_project', { id: 'berkeley-march' }), final('Peter studied architecture. He earned a Master of Architecture at UC Berkeley [berkeley-march].'), v4([])]) }));
  assert.equal(plain.filter(e => e.discarded).length, 0);
  assert.equal(plain.find(e => e.type === 'judge').gate.passed, true);
});
