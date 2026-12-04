import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paired, metrics, clusteredRate, clusterBootstrap, mde, dedupe, flips, buildResults } from '../tools/experiment_report.mjs';

// A toy experiment small enough to work out by hand: two questions, three runs each.
const run = (q, pass, extra = {}) => ({ case: q, pass, expect: 'grounded', released: pass, withheld: !pass, declined: false, cited: [], opened: [], returned: [], claims: [], scores: [], seconds: 1, llm_calls: 1, tool_calls: 1, usd_agent: 0, usd_judge: 0, ...extra });
const runs = (q, outcomes, extra) => outcomes.map((p, i) => run(q, p, { run: i + 1, ...extra }));

test('paired: mean per-question difference, bootstrap over questions, and the minimum detectable effect', () => {
  const control = [...runs('q1', [true, true, false]), ...runs('q2', [false, false, false])];
  const same = [...runs('q1', [true, true, true]), ...runs('q2', [true, false, false])];
  const p = paired(same, control);
  // Each question gains 1/3: every resample has the same mean, and the SD is 0.
  assert.equal(p.questions, 2);
  assert.ok(Math.abs(p.diff - 1 / 3) < 1e-12 && Math.abs(p.lo - 1 / 3) < 1e-12 && Math.abs(p.hi - 1 / 3) < 1e-12);
  assert.ok(p.sd < 1e-12);
  const spread = paired([...runs('q1', [true, true, true]), ...runs('q2', [false, false, false])], [...runs('q1', [false, false, false]), ...runs('q2', [false, false, false])]);
  // Differences {1, 0}: mean 0.5, SD √0.5; resampled means are 0, 0.5 or 1, so the 95% interval is [0, 1].
  assert.deepEqual([spread.diff, spread.lo, spread.hi], [0.5, 0, 1]);
  assert.ok(Math.abs(spread.sd - Math.SQRT1_2) < 1e-12);
  assert.equal(paired(runs('q1', [true]), runs('q1', [false])), null, 'one question is not a comparison');
});

test('mde: (z.975 + z.80) · SD / √n, and the questions needed for a 5-point margin', () => {
  const m = mde(0.25, 49);
  assert.ok(Math.abs(m.mde - (1.959964 + 0.841621) * 0.25 / 7) < 1e-12);
  assert.equal(m.n_for_margin, 197);   // (2.801585 · 0.25 / 0.05)² = 196.2
  assert.deepEqual(mde(null, 10), { mde: null, n_for_margin: null });
});

test('clusteredRate resamples questions, not runs', () => {
  const r = clusteredRate([...runs('q1', [true, true, true]), ...runs('q2', [false, false, false])]);
  assert.deepEqual(r, { questions: 2, runs: 6, passed: 3, p: 0.5, lo: 0, hi: 1 });
  const all = clusteredRate(runs('q1', [true, true]));
  assert.deepEqual([all.p, all.lo, all.hi], [1, 1, 1]);
  // Seeded: the same input gives the same interval.
  const xs = [[1, 0, 1], [0, 0, 1], [1, 1, 1], [0, 0, 0]];
  const stat = cs => cs.flat().reduce((a, b) => a + b, 0) / cs.flat().length;
  assert.deepEqual(clusterBootstrap(xs, stat), clusterBootstrap(xs, stat));
});

test('metrics on a toy group: rates, items at 2 of 3, abstention, recall and flips', () => {
  const gold = { answerable: true, gold: ['a', 'b'] };
  const rs = [
    ...runs('q1', [true, true, false], { gold, cited: ['a'] }),   // item passes (2 of 3); recall 1/2 on released runs
    ...runs('q2', [false, false, false], { gold }),               // withheld three times
    ...runs('q3', [true, false, true], { expect: 'decline' }),   // abstention: 2 of 3
  ];
  const m = metrics(rs);
  assert.equal(m.runs, 9);
  assert.equal(m.passed, 4);
  assert.equal(m.items, 3);
  assert.equal(m.items_passed, 2);
  assert.equal(m.withheld_rate, 5 / 9);
  assert.equal(m.abstention_accuracy, 2 / 3);
  assert.deepEqual([m.abstention.questions, m.abstention.runs, m.abstention.passed], [1, 3, 2]);
  assert.equal(m.context_recall, 0.5);
  assert.deepEqual(m.flips, { questions: 3, mixed: 2 });
  assert.deepEqual([m.run_rate_clustered.questions, m.run_rate_clustered.p], [3, 4 / 9]);
});

test('infrastructure errors are excluded, rerun and counted, never scored as failures', () => {
  const err = run('q1', false, { run: 2, why: 'error: 429 rate limited' });
  const rows = [run('q1', true, { run: 1 }), err, run('q1', true, { run: 2 }), run('q2', false, { run: 1, why: 'error:  Request timed out.' })];
  const d = dedupe(rows);
  assert.equal(d.rows.length, 2);
  assert.deepEqual(d.infra, { errors: 2, rerun: 1, excluded: ['q2#1'] });
  assert.deepEqual(flips(d.rows), { questions: 1, mixed: 0 });
});

test('buildResults is deterministic', () => {
  const rows = [...runs('q1', [true, false, true]), ...runs('q2', [true, true, true])].map(r => ({ ...r, set: 'v3', variant: 'A', agent: 'gpt-4.1-mini', file: 'x.jsonl' }));
  const alt = rows.map(r => ({ ...r, variant: 'B', pass: !r.pass }));
  assert.equal(JSON.stringify(buildResults([...rows, ...alt])), JSON.stringify(buildResults([...rows, ...alt])));
  const g = buildResults([...rows, ...alt]).groups['v3|B|gpt-4.1-mini|'];
  assert.equal(g.vs_control.control, 'A');
  assert.ok(g.vs_control.diff < 0);
});

test('RESULTS.md and decision.json are generated from results.json: every templated number matches', async () => {
  const { build, render } = await import('../tools/experiment_docs.mjs');
  const { readFileSync } = await import('node:fs');
  const dir = new URL('../evals/experiments/retrieval-001/', import.meta.url);
  const norm = s => s.replace(/\r\n/g, '\n');
  const { md, dec } = build();
  assert.equal(norm(readFileSync(new URL('RESULTS.md', dir), 'utf8')), md, 'RESULTS.md is stale: node tools/experiment_docs.mjs');
  assert.equal(norm(readFileSync(new URL('decision.json', dir), 'utf8')), dec, 'decision.json is stale: node tools/experiment_docs.mjs');
  const results = { groups: { 'v3|A|gpt-4.1-mini|': { run_rate_clustered: { p: 0.82, lo: 0.72, hi: 0.91 }, vs_control: { diff: -0.031, lo: -0.101, hi: 0.039 } } } };
  assert.equal(render('A {{v3/A:run_rate_clustered.p:pct}} [{{v3/A:run_rate_clustered:ci}}] {{v3/A:vs_control:cipts}}', { results }), 'A 82% [72\u201391%] [\u221210.1, +3.9]');
  assert.throws(() => render('A passed 82% of runs', { results }), /literal percentage/);
  assert.throws(() => render('{{v3/B:run_rate.p:pct}}', { results }), /unknown source/);
  assert.throws(() => render('{{v3/A:nope:pct}}', { results }), /no value/);
});
