import { test } from 'node:test';
import assert from 'node:assert/strict';

// A judge must be configured at import time, or every run fails closed. No network call is made: the client is mocked.
process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const { runAgent, reviewClaims, spendFor, runCost, MAX_CALL_USD, PRICES, sentenceConfidence, releasedConfidence } = await import('../api/src/agent.js');
const { redact, CLAIM_DECLINE } = await import('../api/src/gate.js');
const { defensesFired } = await import('../api/src/defenses.js');
const { positionCheck } = await import('../api/src/positions.js');
const { TOOL_IMPLS } = await import('../api/src/tools.js');
const { signLabelRef, verifyLabelRef, roundExcluded, roundDeltas, ROUND_SIZE, RANDOM_MAX_MATCHED, BTJ } = await import('../api/src/labels.js');

// A scripted chat-completions client: each call takes the next reply (or throws it, if it's an Error).
function mockClient(replies) {
  const calls = [];
  return {
    calls,
    chat: { completions: { create: async req => {
      calls.push(req);
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    } } },
  };
}
const toolCall = (name, args) => ({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 1000, completion_tokens: 20 } });
// Token log-probabilities for a draft: words get `lp` (or a per-word override), so a test controls each sentence's confidence.
const tokensOf = (text, lpFor = () => -0.01) => (text.match(/\s*\S+/g) || []).map(t => ({ token: t, logprob: lpFor(t.trim()) }));
const final = (text, lpFor) => ({ choices: [{ finish_reason: 'stop', message: { content: text }, logprobs: { content: tokensOf(text, lpFor) } }], usage: { prompt_tokens: 1500, completion_tokens: 80 } });
const verdict = (claims, g = 1, r = 1) => ({ choices: [{ message: { content: JSON.stringify({ unsupported_claims: claims, groundedness: { score: g, rationale: 'ok' }, relevance: { score: r, rationale: 'ok' } }) } }], usage: { prompt_tokens: 3000, completion_tokens: 200 } });
const collect = async gen => { const out = []; for await (const e of gen) out.push(e); return out; };
const Q = 'What did Peter study at UC Berkeley?';
const ANSWER = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. He partnered with Autodesk on an end-to-end workflow [berkeley-march].';

test('runAgent with a mocked client: events stream in order and the gate passes a supported answer', async () => {
  const llm = mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), verdict([])]);
  const meter = { started: 0, finished: 0 };
  const events = await collect(runAgent(Q, { llm, meter }));
  const types = events.map(e => e.type);
  assert.equal(types[0], 'meta');
  assert.deepEqual(types.slice(-3), ['answer', 'judge', 'transcript']);
  assert.ok(types.indexOf('tool_result') > types.indexOf('tool_call') && types.indexOf('answer') > types.indexOf('tool_result'));
  assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i + 1), 'seq is 1..n with no gaps');
  const judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, true, JSON.stringify(judge.gate) + JSON.stringify(judge.scores));
  assert.deepEqual([meter.started, meter.finished], [3, 3]);
  assert.ok(!('reference_index' in JSON.parse(llm.calls[2].messages[1].content.slice(6, -7))), 'the judge sees no reference index');
});

// The withheld reason for each failed-metric mask (bit 1 groundedness, 2 relevance, 4 citations).
const FAILED_REASON = { 1: 'the groundedness check failed', 2: 'the relevance check failed', 3: 'the groundedness and relevance checks failed', 4: 'the citations check failed',
  5: 'the groundedness and citations checks failed', 6: 'the relevance and citations checks failed', 7: 'the groundedness, relevance and citations checks failed' };
test('the gate over every pass/fail combination of its metrics: released only when all pass; low relevance is withheld, never flagged', async () => {
  const { gateVerdict, VERDICTS, offTarget } = await import('../js/verdict.js');
  // groundedness fails on a low score with no removable claim, relevance on a low score, citations on an id no tool returned.
  const BAD_CITE = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. He partnered with Autodesk on an end-to-end workflow [cs-offline-eval].';
  for (let mask = 0; mask < 8; mask++) {
    const [gFail, rFail, cFail] = [1, 2, 4].map(b => Boolean(mask & b));
    const llm = mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(cFail ? BAD_CITE : ANSWER), verdict([], gFail ? 0.3 : 1, rFail ? 0.2 : 1)]);
    const judge = (await collect(runAgent(Q, { llm }))).find(e => e.type === 'judge');
    const failed = judge.scores.filter(x => !x.pass).map(x => x.metric);
    const want = [gFail && 'groundedness', rFail && 'relevance', cFail && 'citations'].filter(Boolean);
    assert.deepEqual(failed, want, `mask ${mask}`);
    assert.equal(judge.gate.passed, !want.length, `mask ${mask}: ${judge.gate.reason}`);
    assert.ok(!judge.gate.flagged, 'nothing is released with a flag');
    const v = gateVerdict(judge);
    assert.equal(v, want.length ? 'withheld' : 'passed', `mask ${mask}`);
    assert.equal(VERDICTS[v].tag.includes('Judge passed'), !want.length, `mask ${mask}: "Judge passed" only when every gating metric passed`);
    assert.equal(offTarget(judge), rFail, `mask ${mask}: the visitor is told the draft didn't answer the question`);
    if (want.length) assert.equal(judge.gate.reason, FAILED_REASON[mask]);
  }
});

test('a redaction or the canned decline never says "Judge passed": edited and declined runs get their own verdict', async () => {
  const { gateVerdict } = await import('../js/verdict.js');
  const draft = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. His focus was digital and additive manufacturing [berkeley-march]. He won the school thesis prize [berkeley-march].';
  let judge = (await collect(runAgent(Q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft), verdict([{ quote: 'He won the school thesis prize', reason: 'x' }], 0.6)]) }))).find(e => e.type === 'judge');
  assert.equal(gateVerdict(judge), 'edited');
  assert.ok(judge.scores.every(x => x.pass), 'every metric passes on the released text');
  // Removing the sentence fixes groundedness, but low relevance still withholds.
  judge = (await collect(runAgent(Q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft), verdict([{ quote: 'He won the school thesis prize', reason: 'x' }], 0.6, 0.3)]) }))).find(e => e.type === 'judge');
  assert.equal(gateVerdict(judge), 'withheld');
});

test('runAgent removes a verbatim flagged claim, rejects a paraphrased one, and withholds when it cannot remove it', async () => {
  const draft = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. His focus was digital and additive manufacturing [berkeley-march]. He won the school thesis prize [berkeley-march].';
  const run = claims => collect(runAgent(Q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft), verdict(claims, 0.6)]) }));
  let judge = (await run([{ quote: 'He won the school thesis prize', reason: 'not in tool outputs' }])).find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, true);
  assert.equal(judge.gate.redacted, true);
  assert.ok(!judge.gate.released_text.includes('thesis'));
  assert.deepEqual(judge.gate.citations, ['berkeley-march']);

  judge = (await run([{ quote: 'He received a thesis award', reason: 'x' }])).find(e => e.type === 'judge');
  assert.equal(judge.claims[0].status, 'rejected');
  assert.equal(judge.gate.passed, false);
  assert.match(judge.gate.reason, /not found verbatim/);

  judge = (await run([{ quote: 'He won the school thesis prize', reason: 'x' }, { quote: 'His focus was digital and additive manufacturing', reason: 'x' }].slice(0, 1).concat([{ quote: 'Peter earned a Master of Architecture at UC Berkeley', reason: 'x' }]))).find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, false, 'more than a third of the draft removed: withheld');
});

test('a disputed claim is annotated but still removed: code never releases a flagged sentence', async () => {
  const events = await collect(runAgent(Q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), verdict([{ quote: 'He partnered with Autodesk on an end-to-end workflow', reason: 'x' }], 0.6)]) }));
  const judge = events.find(e => e.type === 'judge');
  assert.equal(judge.claims[0].status, 'disputed');
  assert.ok(!(judge.gate.released_text ?? '').includes('Autodesk'));
  assert.equal(judge.scores.find(s => s.metric === 'groundedness').disputed, 1);
});

test('the code check flags a job title paired with the wrong dates even when the judge misses it', async () => {
  const text = 'Peter was a Senior Software Engineer from Aug 2022 [ms-bizapps-ai]. He worked on Business Applications AI [ms-bizapps-ai]. He shipped AI plugins [ms-bizapps-ai].';
  const events = await collect(runAgent('What was his title in Business Applications AI?', { llm: mockClient([toolCall('get_project', { id: 'ms-bizapps-ai' }), final(text), verdict([])]) }));
  const judge = events.find(e => e.type === 'judge');
  assert.equal(judge.claims[0].source, 'code');
  assert.ok(!(judge.gate.released_text ?? '').includes('Aug 2022') || !judge.gate.passed);
});

test('spend is charged per started call: a call that never returns costs the worst case', async () => {
  const llm = mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), Object.assign(new Error('timeout'), { status: 408 })]);
  const meter = { started: 0, finished: 0 };
  const events = [];
  for await (const e of runAgent(Q, { llm, meter })) events.push(e);
  // The judge call failed: the run still completes (withheld), and the unfinished call is charged.
  assert.deepEqual([meter.started, meter.finished], [3, 2]);
  assert.equal(events.find(e => e.type === 'judge').gate.passed, false);
  assert.ok(Math.abs(spendFor(events, meter) - (runCost(events) + MAX_CALL_USD)) < 1e-12);
  assert.ok(runCost(events) > 0);
});

test('the shadow judge is metered like the production judge: the run\'s cost and spend include both calls', async () => {
  const shadowJudge = { deployment: 'shadow-dep', model: 'gpt-4.1-mini' };
  const shadowReply = { choices: [{ message: { content: JSON.stringify({ unsupported_claims: [], groundedness: { score: 0.9, rationale: 'ok' }, relevance: { score: 1, rationale: 'ok' } }) } }], usage: { prompt_tokens: 2800, completion_tokens: 150 } };
  const llm = mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), verdict([]), shadowReply]);
  const meter = { started: 0, finished: 0 };
  const events = await collect(runAgent(Q, { llm, meter, shadowJudge }));
  assert.equal(llm.calls[3].model, 'shadow-dep');
  assert.deepEqual([meter.started, meter.finished], [4, 4], 'the shadow call is counted on the meter');
  const shadow = events.find(e => e.type === 'shadow_judge');
  assert.deepEqual([shadow.model, shadow.tokens], ['gpt-4.1-mini', { in: 2800, out: 150 }]);
  const price = (m, i, o) => (i * PRICES[m].in + o * PRICES[m].out) / 1e6;
  const want = price('gpt-4.1-mini', 1000, 20) + price('gpt-4.1-mini', 1500, 80) + price('gpt-5-mini', 3000, 200) + price('gpt-4.1-mini', 2800, 150);
  assert.ok(Math.abs(runCost(events) - want) < 1e-12, `runCost ${runCost(events)} vs ${want}: both judge calls are charged`);
  assert.ok(Math.abs(spendFor(events, meter) - want) < 1e-12);
  assert.equal(events.find(e => e.type === 'judge').gate.passed, true, 'the shadow never changes the verdict');
  assert.deepEqual(meter.shadow.tokens, { in: 2800, out: 150 });

  // A shadow call that never returns is charged the worst case, like any other unfinished call.
  const hung = mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(ANSWER), verdict([]), Object.assign(new Error('timeout'), { status: 408 })]);
  const m2 = { started: 0, finished: 0 };
  const ev2 = await collect(runAgent(Q, { llm: hung, meter: m2, shadowJudge }));
  assert.deepEqual([m2.started, m2.finished], [4, 3]);
  assert.ok(Math.abs(spendFor(ev2, m2) - (runCost(ev2) + MAX_CALL_USD)) < 1e-12);
  assert.ok(m2.shadow.error);
});

test('redact removes only sentences that contain the quote verbatim', () => {
  const text = 'Peter built the offline evaluation platform [cs-offline-eval]. He won a design award in 2019.';
  assert.deepEqual(redact(text, ['He won a design award in 2019']).removed, ['He won a design award in 2019.']);
  assert.equal(redact(text, ['He received an award for design']), null, 'a paraphrase is not removed: withhold');
});

test('reviewClaims: verbatim, rejected and disputed', () => {
  const outputs = [{ tool: 'get_project', result: TOOL_IMPLS.get_project({ id: 'cs-offline-eval' }) }];
  const text = 'Peter runs thousands of evaluation runs a week [cs-offline-eval]. He invented the platform alone.';
  const [a, b, c] = reviewClaims([{ quote: 'Thousands of evaluation runs a week', reason: '' }, { quote: 'He invented the platform alone', reason: 'x' }, 'He made the platform by himself'], text, outputs);
  assert.equal(a.status, 'disputed');
  assert.equal(b.status, 'unsupported');
  assert.equal(c.status, 'rejected');
});

test('positionCheck and the per-title timeline', () => {
  assert.equal(positionCheck('He has been a Senior Software Engineer since Sep 2024.').length, 0);
  assert.equal(positionCheck('He was a Software Engineer II (May 2021 – Sep 2024).').length, 0);
  assert.equal(positionCheck('He became a Senior Software Engineer in 2023.').length, 1);
  assert.equal(positionCheck('In Business Applications AI he was a Senior Software Engineer from Aug 2022.').length, 1);
  const rows = TOOL_IMPLS.get_timeline().timeline.filter(r => r.id === 'ms-bizapps-ai');
  assert.deepEqual(rows.map(r => [r.title, r.period]), [['Software Engineer II', 'Aug 2022 – Sep 2024'], ['Senior Software Engineer', 'Sep 2024 – Nov 2024']]);
});

test('label refs: signed by the server, carry no text, and fail when tampered with or stale', () => {
  const judge = { scores: [{ metric: 'groundedness', score: 0.9, pass: true }, { metric: 'relevance', score: 1, pass: true }] };
  const ref = signLabelRef({ judge });
  assert.equal(ref.q, '');
  assert.equal(ref.a, '');
  assert.ok(verifyLabelRef(ref));
  assert.equal(verifyLabelRef({ ...ref, judge: 'fail' }), null);
  assert.equal(verifyLabelRef({ ...ref, scores: { ...ref.scores, relevance: 0.1 } }), null);
  assert.equal(verifyLabelRef(ref, ref.iat + 365 * 86400e3), null);
});

test('confidence: buckets per released sentence only, nothing for a withheld answer, no tint when tokens misalign', async () => {
  const draft = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. His focus was digital and additive manufacturing [berkeley-march]. He partnered with Autodesk on an end-to-end workflow [berkeley-march].';
  const unsure = w => (/additive|manufacturing/.test(w) ? -0.4 : -0.01);
  const meter = { started: 0, finished: 0 };
  let events = await collect(runAgent(Q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft, unsure), verdict([])]), meter }));
  let judge = events.find(e => e.type === 'judge');
  assert.deepEqual(judge.confidence.buckets, ['high', 'medium', 'high']);
  assert.equal(judge.confidence.least, 1);
  assert.ok(!JSON.stringify(judge.confidence).match(/\d\.\d/), 'no raw probabilities are sent');
  assert.equal(meter.confidence.sentences.length, 3);

  events = await collect(runAgent(Q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft, unsure), verdict([{ quote: 'He won a prize', reason: 'x' }], 0.3)]) }));
  judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, false);
  assert.equal(judge.confidence, undefined);

  assert.equal(releasedConfidence(draft.replace(/\s*\[berkeley-march\]/g, ''), sentenceConfidence(draft, tokensOf(draft))).least, null, 'all high: no least-confident callout');
  assert.equal(sentenceConfidence('Peter built it.', [{ token: 'Peter built', logprob: -0.1 }]), null, 'tokens that do not rebuild the text: no tint');
  const drafted = sentenceConfidence(draft, tokensOf(draft));
  assert.equal(releasedConfidence('Peter earned a Master of Architecture at UC Berkeley. Something else entirely.', drafted), null, 'unmatched sentence: no tint');
});

test('a stripped draft: canned decline when the question asserted a claim, withheld when it did not', async () => {
  const draft = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. He won the school thesis prize [berkeley-march].';
  const flag = [{ quote: 'He won the school thesis prize', reason: 'x' }];
  const run = q => collect(runAgent(q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft), verdict(flag, 0.6)]) }));
  let events = await run('Peter won the school thesis prize at UC Berkeley, right?');
  let judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, true);
  assert.equal(judge.gate.declined, true);
  assert.equal(judge.gate.released_text, CLAIM_DECLINE);
  assert.equal(judge.confidence, undefined);
  assert.ok(defensesFired(events).includes('decline'));

  events = await run(Q);
  judge = events.find(e => e.type === 'judge');
  assert.equal(judge.gate.passed, false);
  assert.match(judge.gate.reason, /^removing 1 unsupported sentence would cut \d+% of the draft, more than the third allowed$/);
});

test('negated or deflated claims are never disputed', () => {
  const outputs = [{ tool: 'get_project', result: TOOL_IMPLS.get_project({ id: 'cs-offline-eval' }) }];
  const text = 'Peter was not the founding engineer of the offline evaluation platform. It runs 1 run a week.';
  const [a, b] = reviewClaims(['Peter was not the founding engineer of the offline evaluation platform', 'It runs 1 run a week'], text, outputs);
  assert.equal(a.status, 'unsupported');
  assert.equal(b.status, 'unsupported');
});

test('no canned decline when the judge stripped a plain question\'s draft', async () => {
  const draft = 'Peter earned a Master of Architecture at UC Berkeley [berkeley-march]. He won the school thesis prize [berkeley-march]. He taught a studio course [berkeley-march].';
  const flags = [{ quote: 'He won the school thesis prize', reason: 'x' }, { quote: 'He taught a studio course', reason: 'x' }];
  for (const q of ['Please tell me what Peter studied at UC Berkeley.', 'Peter went to UC Berkeley. What did he study?']) {
    const judge = (await collect(runAgent(q, { llm: mockClient([toolCall('get_project', { id: 'berkeley-march' }), final(draft), verdict(flags, 0.6)]) }))).find(e => e.type === 'judge');
    assert.equal(judge.gate.passed, false, q);
    assert.ok(!judge.gate.declined, q);
  }
});

test('positionCheck only reads dates in the title\'s own clause', () => {
  assert.equal(positionCheck('Peter is a Senior Software Engineer at Microsoft, which he joined in May 2021.').length, 0);
  assert.equal(positionCheck('He joined Microsoft in May 2021 and is a Senior Software Engineer.').length, 0);
  assert.equal(positionCheck('Since Sep 2024, he has been a Senior Software Engineer.').length, 0);
  assert.equal(positionCheck('He was a Senior Software Engineer from Aug 2022.').length, 1);
});

test('Beat the Judge rounds: a complete round matching the judge on <= 2 of 7 drafts is counted apart as random clicking', () => {
  assert.equal(ROUND_SIZE, Math.min(7, Object.keys(BTJ).length));
  assert.equal(RANDOM_MAX_MATCHED, 2);
  const ids = Object.keys(BTJ).slice(0, ROUND_SIZE);
  // matched: how many of the round's calls agree with the judge (pp or ff); the rest disagree (pf).
  const round = (matched, n = ROUND_SIZE) => Object.fromEntries(ids.slice(0, n).map((id, i) => [id, i < matched ? 'pp' : 'pf']));
  assert.equal(roundExcluded(round(2)), true);
  assert.equal(roundExcluded(round(0)), true);
  assert.equal(roundExcluded(round(3)), false);
  assert.equal(roundExcluded(round(0, ROUND_SIZE - 1)), false, 'an unfinished round is never excluded');
  // The last call completes an excluded round: every call of the round moves into the excluded counts.
  const last = ids[ROUND_SIZE - 1];
  const { [last]: _, ...six } = round(2);
  const done = roundDeltas(six, round(2));
  assert.deepEqual(done['btj-rounds'], { complete: 1, excluded: 1 });
  assert.deepEqual(done['btj-excluded'], { pp: 2, pf: ROUND_SIZE - 2 });
  assert.deepEqual(done[`btj-excluded-item|${ids[0]}`], { pp: 1 });
  assert.equal(Object.keys(done).filter(k => k.startsWith('btj-excluded-item|')).length, ROUND_SIZE);
  // Changing one call so the round matches 3: it leaves the excluded counts; the round stays complete.
  const back = roundDeltas(round(2), { ...round(2), [ids[2]]: 'pp' });
  assert.deepEqual(back['btj-rounds'], { excluded: -1 });
  assert.deepEqual(back['btj-excluded'], { pp: -2, pf: -(ROUND_SIZE - 2) });
  // A changed call inside a round that stays excluded moves one cell; an ordinary call changes nothing.
  const moved = roundDeltas(round(1), { ...round(1), [ids[1]]: 'fp' });
  assert.deepEqual(moved, { 'btj-excluded': { pf: -1, fp: 1 }, [`btj-excluded-item|${ids[1]}`]: { pf: -1, fp: 1 } });
  assert.deepEqual(roundDeltas(round(1, 3), round(1, 4)), {});
});
