// Gap topics (api/src/gaps.js, tools/gap_topics.mjs) on synthetic text and an in-memory table: the fixed allowlist
// (and that job-description boilerplate counts nothing), which checks count, the row keys, the bounds, retention, the
// read-out schema, and that counting can't fail or stall a response. No network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryTable } from './mock_helpers.mjs';

process.env.RATE_SALT ??= 'test-salt-not-a-secret';
const G = await import('../api/src/gaps.js');
const R = await import('../api/src/ratelimit.js');
const T = await import('../tools/gap_topics.mjs');

const AT = new Date('2026-12-16T12:00:00Z');
const NOT_FOUND = "That isn't in Peter's knowledge base. Try asking about his roles, projects or side projects.";
const row = (requirement, status = 'Not evidenced', o = {}) => ({ n: 1, requirement, status, evidence: '', citations: [], ...o });
const fit = (rows, judge = { ok: true }) => ({ rows, judge });
const shownOf = (text, o = {}) => ({ answer: { text, withheld: false, ...o.answer }, judge: { gate: { passed: true, ...o.gate } } });

test('the allowlist: motivating skill terms match their topic; boilerplate and unrelated text match nothing', () => {
  const cases = {
    human_annotation: ['Experience designing human annotation guidelines', 'Built human-in-the-loop evaluation workflows', 'Managed data labeling vendors'],
    calibration: ['Calibrated LLM-as-a-judge scores against human ratings', 'Expected calibration error'],
    fairness: ['Fairness evaluation across demographic groups', 'Bias mitigation for generative models', 'Measured disparate impact'],
    safety_red_teaming: ['Red-teaming large language models', 'Responsible AI and safety evaluation'],
    multimodal: ['Evaluate multimodal models', 'Computer vision experience'],
    statistics: ['Statistical significance and confidence intervals', 'Experimental design for A/B tests'],
    analytics_sql: ['Proficiency with Pandas and NumPy', 'Strong SQL'],
    ml_training: ['Fine-tuning large models', 'PyTorch'],
    ml_research: ['Publications at NeurIPS or ICML', 'PhD in machine learning'],
    privacy: ['Differential privacy', 'Privacy-preserving machine learning'],
  };
  for (const [topic, texts] of Object.entries(cases)) for (const t of texts) assert.ok(G.topicsOf([t]).includes(topic), `${topic}: ${t} → ${G.topicsOf([t])}`);
  const boilerplate = [
    'We offer competitive pay, equity compensation, an employee stock purchase plan and comprehensive benefits.',
    'We are an equal opportunity employer and celebrate diversity, committed to an inclusive workplace free of bias and discrimination.',
    'Read our privacy policy and candidate privacy notice.', 'Reasonable accommodations are available.', 'Strong communication skills',
    'Team player who thrives in a fast-paced environment', '',
  ];
  for (const t of boilerplate) assert.deepEqual(G.topicsOf([t]), [], t);
  assert.deepEqual(G.topicsOf(['Pandas', 'pandas', 'SQL']), ['analytics_sql'], 'each topic at most once per check');
});

test('fit: only a fresh, judged, non-preset, well-formed check counts; filtered verdicts stay apart from missing evidence', () => {
  const good = fit([row('Proficiency with Pandas'), row('Calibration of judge scores', 'Partly evidenced'), row('Human annotation programs', 'Not evidenced', { downgraded: true, note: 'x' }), row('Python', 'Evidenced')]);
  assert.deepEqual(G.fitGapCounts(good), { kind: 'fit', topics: { fit_not_evidenced: ['analytics_sql'], fit_partly: ['calibration'], fit_filtered: ['human_annotation'] } });
  assert.equal(G.fitGapCounts(good, { cached: true }), null, 'a cache repeat');
  assert.equal(G.fitGapCounts(good, { preset: true }), null, 'a Break the Gate preset');
  for (const judge of [{ ok: false }, undefined, { ok: 'true' }]) assert.equal(G.fitGapCounts({ ...good, judge }), null, `judge ${JSON.stringify(judge)}`);
  for (const bad of [null, {}, fit([]), fit([row('SQL'), null]), fit([row('SQL'), row('', 'Not evidenced')]), fit([row('SQL', 'Maybe')]), fit([{ status: 'Not evidenced' }])]) {
    assert.equal(G.fitGapCounts(bad), null, `malformed: ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(G.gapRowKeys(G.fitGapCounts(good)), ['fit.checks', 'fit_not_evidenced.analytics_sql', 'fit_partly.calibration', 'fit_filtered.human_annotation']);
  assert.deepEqual(G.gapRowKeys(G.fitGapCounts(fit([row('Strong communication skills')]))), ['fit.checks'], 'a check with no allowlisted gap still counts as a check');
});

test('ask: only the exact canonical not-in-knowledge-base reply, released, from an ordinary live question', () => {
  const q = 'Has Peter used Pandas for human annotation analysis?';
  assert.deepEqual(G.askGapCounts(q, shownOf(NOT_FOUND)), { kind: 'ask', topics: { ask_not_in_kb: ['human_annotation', 'analytics_sql'] } });
  const notCounted = {
    'prefix with more text': shownOf(`${NOT_FOUND} But he did work on evaluation [cs-offline-eval].`),
    'prefix only': shownOf("That isn't in Peter's knowledge base."),
    'leading text': shownOf(`Sorry. ${NOT_FOUND}`),
    'off-topic decline': shownOf("I can only answer questions about Peter's work and background. Try asking about his roles, projects or side projects."),
    'false-premise decline': shownOf("I can't confirm that; it isn't in Peter's knowledge base."),
    'withheld': shownOf(NOT_FOUND, { answer: { withheld: true } }),
    'gate not passed': shownOf(NOT_FOUND, { gate: { passed: false } }),
    'an ordinary answer': shownOf('Peter built the offline evaluation platform [cs-offline-eval].'),
  };
  for (const [what, shown] of Object.entries(notCounted)) assert.equal(G.askGapCounts(q, shown), null, what);
  for (const o of [{ canary: true }, { mock: true }, { attack: true }]) assert.equal(G.askGapCounts(q, shownOf(NOT_FOUND), o), null, JSON.stringify(o));
  assert.equal(G.askGapCounts(q, null), null);
});

test('recording: off by default and writes nothing; on, one bounded row per key in today\'s partition; failures and stalls resolve false', async () => {
  delete process.env.GAP_TOPICS_ENABLED;
  const t = memoryTable();
  const counts = G.fitGapCounts(fit([row('Pandas'), row('Calibration')]));
  const count = (keys, at) => R.countGapTopics(keys, at, { table: t });
  assert.equal(await G.recordGapTopics(counts, AT, { count }), false);
  assert.equal(t.rows.size, 0, 'switched off: nothing written');
  const on = { count, enabled: () => true };
  assert.equal(await G.recordGapTopics(counts, AT, on), true);
  assert.equal(await G.recordGapTopics(counts, AT, on), true);
  assert.deepEqual([...t.rows.values()].map(r => [r.partitionKey, r.rowKey, r.count]).sort(), [
    ['gt-20261216', 'fit.checks', 2], ['gt-20261216', 'fit_not_evidenced.analytics_sql', 2], ['gt-20261216', 'fit_not_evidenced.calibration', 2]]);
  for (const r of t.rows.values()) assert.deepEqual(Object.keys(r).filter(k => !['partitionKey', 'rowKey', 'count', 'etag'].includes(k)), [], 'a row holds a count and nothing else');
  assert.equal(await G.recordGapTopics({ kind: 'fit', topics: { fit_not_evidenced: ['Not_A_Topic', '../x'], made_up: ['calibration'] } }, AT, on), true);
  assert.ok(![...t.rows.keys()].some(k => /Not_A_Topic|made_up|\.\.\//.test(k)), 'non-allowlisted topics and sources are never written');
  assert.equal(await G.recordGapTopics(null, AT, on), false);
  assert.equal(await G.recordGapTopics({ kind: 'other', topics: {} }, AT, on), false);
  assert.equal(await G.recordGapTopics(counts, AT, { count: async () => { throw new Error('table down'); }, enabled: () => true }), false, 'a failure resolves, never throws');
  const t0 = Date.now();
  assert.equal(await G.recordGapTopics(counts, AT, { count: () => new Promise(() => {}), enabled: () => true }), false, 'a stalled write is abandoned');
  assert.ok(Date.now() - t0 < G.WRITE_TIMEOUT_MS + 500);
  const many = memoryTable();
  await R.countGapTopics(Array.from({ length: 100 }, (_, i) => `fit_partly.k${i}`), AT, { table: many });
  assert.equal(many.rows.size, 60, 'at most 60 keys a check');
});

test('retention and read-out: old partitions are purged; the reader keeps only allowlisted keys, in schema gap-topics/v1', async () => {
  const t = memoryTable();
  const put = (day, rk, count) => t.rows.set(`gt-${day}|${rk}`, { partitionKey: `gt-${day}`, rowKey: rk, count });
  put('20260901', 'fit.checks', 3); put('20261215', 'fit.checks', 2); put('20261216', 'fit.checks', 1);
  put('20261216', 'fit_not_evidenced.calibration', 1); put('20261216', 'fit_partly.made_up', 9); put('20261216', 'secret.text', 5); put('20261216', 'ask.not_in_kb', -4);
  t.rows.set('g-20261216|spend', { partitionKey: 'g-20261216', rowKey: 'spend', microusd: 5 });
  // memoryTable honors only "PartitionKey eq": a range filter lists everything, so the code's own day checks are what count.
  const ranged = { ...t, async *listEntities(o) { const f = o?.queryOptions?.filter || ''; const ge = /PartitionKey ge '([^']*)'/.exec(f)?.[1], lt = /PartitionKey lt '([^']*)'/.exec(f)?.[1], le = /PartitionKey le '([^']*)'/.exec(f)?.[1];
    for (const r of [...t.rows.values()]) if ((!ge || r.partitionKey >= ge) && (!lt || r.partitionKey < lt) && (!le || r.partitionKey <= le)) yield { ...r }; } };
  assert.deepEqual(await R.purgeGapTopics('20261001', 500, { table: ranged }), { deleted: 1, done: true });
  assert.ok(t.rows.has('g-20261216|spend') && !t.rows.has('gt-20260901|fit.checks'), 'only old gap rows are purged');
  const days = await R.readGapTopics(15, AT, { table: ranged });
  assert.deepEqual(days.map(d => d.day), ['20261216', '20261215'], 'newest first');
  const r = T.report(days, { days: 15, to: AT, topics: Object.keys(G.GAP_TOPICS), sources: [...G.GAP_SOURCES], retentionDays: 90 });
  assert.equal(r.schema, 'gap-topics/v1');
  assert.deepEqual([r.from, r.to, r.days, r.retention_days], ['2026-12-02', '2026-12-16', 15, 90]);
  assert.deepEqual(r.totals.denominators, { fit_checks: 3, ask_not_in_kb: 0 }, 'an invalid (negative) count is dropped');
  assert.deepEqual(r.totals.sources, { fit_not_evidenced: { calibration: 1 }, fit_partly: {}, fit_filtered: {}, ask_not_in_kb: {} }, 'unknown keys dropped');
  assert.deepEqual(r.by_day.map(d => d.day), ['2026-12-16', '2026-12-15']);
  assert.ok(!JSON.stringify(r).includes('secret') && !JSON.stringify(r).includes('made_up'));
  assert.equal(G.GAP_RETENTION_DAYS, 90);
});
