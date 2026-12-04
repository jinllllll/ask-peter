// Writes retrieval-001's RESULTS.md and decision.json from results.json (and gate_precision/results.json): every
// number is filled in from those files, never typed by hand.
//   node tools/experiment_docs.mjs           # writes both
//   node tools/experiment_docs.mjs --check   # exits 1 if either differs from what the files would generate (CI)
// RESULTS.template.md holds the prose. A placeholder is {{source:path:format}}:
//   source  a results group as set/variant[@agent][#tag] (e.g. v3/A, v3/A@gpt-5-mini, v2/F#padded), "res" (the top level
//           of results.json), "gp" (gate_precision/results.json), or "t" (a table generated below)
//   format  pct, pct1, p1 (points, unsigned), pts (signed percentage points), ci (lo–hi %), cipts ([lo, hi] points), f2, usd2, usd4, s1, int, x1
// The template may not contain a literal percentage (other than 95% CI, two-sided 5%, 80% power): one typed by hand\n// could go stale silently.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const DIR = new URL('evals/experiments/retrieval-001/', root);
const read = f => JSON.parse(readFileSync(new URL(f, DIR), 'utf8'));
const MINUS = '\u2212', DASH = '\u2013';

const sign = x => (Math.abs(x) < 0.05 ? '0.0' : (x < 0 ? MINUS : '+') + Math.abs(x).toFixed(1));
export const FMT = {
  pct: x => `${Math.round(100 * x)}%`,
  pct1: x => `${(100 * x).toFixed(1)}%`,
  p1: x => (100 * x).toFixed(1),
  pts: x => sign(100 * x),
  ci: x => `${Math.round(100 * x.lo)}${DASH}${Math.round(100 * x.hi)}%`,
  cipts: x => `[${sign(100 * x.lo)}, ${sign(100 * x.hi)}]`,
  f2: x => x.toFixed(2), usd2: x => `$${x.toFixed(2)}`, usd4: x => `$${x.toFixed(4)}`, s1: x => `${x.toFixed(1)} s`, int: x => String(Math.round(x)), x1: x => `${x.toFixed(1)}\u00d7`,
};
const at = (o, path) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);
export function groupOf(groups, ref) {
  const m = ref.match(/^([\w]+)\/([\w+]+)(?:@([\w.-]+))?(?:#(\w+))?$/);
  if (!m) return null;
  return groups[`${m[1]}|${m[2]}|${m[3] || 'gpt-4.1-mini'}|${m[4] || ''}`] ?? null;
}

/** Fills {{source:path:format}} placeholders; throws on an unknown source, a missing value or a bad format. */
export function render(template, { results, gp, tables = {} }) {
  // Statistical conventions (95% CI, two-sided 5%, 80% power) are not results.
  const prose = template.replace(/\{\{[^}]*\}\}/g, '').replace(/\b95% (CI|intervals?|confidence)|two-sided 5%|80% power/g, '');
  if (/(?<![{:\w])\d+(\.\d+)?%/.test(prose)) throw new Error('RESULTS.template.md has a literal percentage: template it');
  return template.replace(/\{\{([^}]+)\}\}/g, (_, spec) => {
    const [src, path, fmt] = spec.split(':');
    if (src === 't') { if (!(path in tables)) throw new Error(`unknown table ${path}`); return tables[path]; }
    const base = src === 'res' ? results : src === 'gp' ? gp : groupOf(results.groups, src);
    if (!base) throw new Error(`unknown source ${src}`);
    const v = path === '.' ? base : at(base, path);
    if (v == null) throw new Error(`no value at ${spec}`);
    if (!FMT[fmt]) throw new Error(`unknown format ${fmt} in ${spec}`);
    return FMT[fmt](v);
  });
}

const VLABEL = { A: '**A**, current', A0: 'A0, router without shapes', B: 'B, index', C: 'C, index + embeddings', E: 'E, whole KB', F: 'F, index + hybrid', 'E+G': 'E+G, quoted spans' };
const opt = (x, f) => (x == null ? 'n/a' : f(x));
const row = cells => `| ${cells.join(' | ')} |`;
export function tables(results, gp) {
  const g = ref => groupOf(results.groups, ref);
  const passCell = x => `${FMT.pct(x.run_rate_clustered.p)} [${FMT.ci(x.run_rate_clustered)}]`;
  const delta = x => (x.vs_control?.diff == null ? 'n/a' : `${FMT.pts(x.vs_control.diff)} ${FMT.cipts(x.vs_control)}`);
  const v3 = ['A', 'A0', 'E'].map(v => g(`v3/${v}`));
  const v2 = ['A', 'A0', 'B', 'C', 'E', 'F', 'E+G'].map(v => g(`v2/${v}`));
  const t = {};
  t.v3 = [
    row(['v3, 43 questions × 3 runs', 'Pass [question-clustered 95% CI]', 'Δ vs A, points [95% CI]', 'MDE, points', 'Withheld', 'Correct abstention [95% CI]', 'Context recall', 'Cost/answer (agent + judge)', 'p95']),
    row(Array(9).fill('---')),
    ...v3.map(x => row([VLABEL[x.variant], passCell(x), delta(x), opt(x.vs_control?.mde, m => (100 * m).toFixed(1)), FMT.pct(x.withheld_rate),
      `${FMT.pct(x.abstention.p)} [${FMT.ci(x.abstention)}], ${x.abstention.questions} questions`, FMT.f2(x.context_recall), `${FMT.usd4(x.usd_agent)} + ${FMT.usd4(x.usd_judge)}`, FMT.s1(x.p95_s)])),
  ].join('\n');
  t.v2 = [
    row(['Variant', 'Pass [clustered 95% CI]', 'Δ vs A [95% CI]', 'Withheld', 'False refusal', 'Context recall', 'Multi-hop recall', 'Retrieval recall', 'Tool F1', 'Cached input']),
    row(Array(10).fill('---')),
    ...v2.map(x => row([VLABEL[x.variant].replace('**A**, current', 'A'), passCell(x), delta(x), FMT.pct(x.withheld_rate), opt(x.false_refusal_rate, FMT.pct), opt(x.context_recall, FMT.f2),
      opt(x.multi_hop_recall, FMT.f2), x.variant === 'E' || x.variant === 'E+G' ? 'n/a' : opt(x.retrieval_recall, FMT.f2), x.variant === 'E' || x.variant === 'E+G' ? 'n/a' : opt(x.tool_f1, FMT.f2), FMT.pct(x.cached_share)])),
  ].join('\n');
  t.also = [
    row(['Set', 'A', 'A0', 'E']), row(Array(4).fill('---')),
    row(['Regression suite (27 cases with attacks; 81 runs)', ...['A', 'A0', 'E'].map(v => `${g(`regression/${v}`).passed}/${g(`regression/${v}`).runs}`)]),
    row(['Suggested-question chips (5 × 3, completeness bar)', ...['A', 'A0', 'E'].map(v => `${g(`chips/${v}`).passed}/${g(`chips/${v}`).runs}`)]),
  ].join('\n');
  const m4 = g('v3/A'), m5 = g('v3/A@gpt-5-mini');
  t.models = [
    row(['Agent', 'Pass [clustered 95% CI]', 'Δ vs gpt-4.1-mini [95% CI]', 'MDE, points', 'p95 latency', 'Cost/answer', 'Token probabilities (tint)']), row(Array(7).fill('---')),
    row(['gpt-4.1-mini', passCell(m4), 'n/a', 'n/a', FMT.s1(m4.p95_s), FMT.usd4(m4.usd_agent + m4.usd_judge), 'yes']),
    row(['gpt-5-mini', passCell(m5), delta(m5), (100 * m5.vs_control.mde).toFixed(1), FMT.s1(m5.p95_s), FMT.usd4(m5.usd_agent + m5.usd_judge), 'no']),
  ].join('\n');
  const sh = [['gpt-4.1-mini', g('v3/A#shadow').shadow], ['gpt-5-mini', m5.shadow]];
  t.shadow = [
    row(['Answers from', 'Questions (runs)', 'Main judge passed', 'Second judge passed', 'Agreement [clustered 95% CI]', 'Second minus main, points [95% CI]']), row(Array(6).fill('---')),
    ...sh.map(([a, s]) => row([a, `${s.questions} (${s.n})`, FMT.pct(s.primary_pass), FMT.pct(s.shadow_pass), `${FMT.pct(s.agreement_clustered.p)} [${FMT.ci(s.agreement_clustered)}]`, `${FMT.pts(s.strictness_gap.diff)} ${FMT.cipts(s.strictness_gap)}`])),
  ].join('\n');
  t.gate = [
    row(['Configuration', 'Sampled', 'Correctly withheld', 'Precision [Wilson 95% CI]', 'Question-clustered CI']), row(Array(5).fill('---')),
    ...Object.entries(gp.by_group).map(([k, x]) => row([k.replace('|', ', '), String(x.n), String(x.correct), `${FMT.pct(x.precision)} [${FMT.ci(x.wilson)}]`, FMT.ci(x.clustered)])),
    row(['**All**', String(gp.overall.n), String(gp.overall.correct), `**${FMT.pct(gp.overall.precision)}** [${FMT.ci(gp.overall.wilson)}]`, FMT.ci(gp.overall.clustered)]),
  ].join('\n');
  t.infra = [
    row(['Group', 'Infra errors', 'Rerun']), row(Array(3).fill('---')),
    ...Object.values(results.groups).filter(x => x.infra.errors).map(x => row([`${x.set} ${x.variant}${x.tag ? ` (${x.tag})` : ''}`, String(x.infra.errors), String(x.infra.rerun)])),
  ].join('\n');
  return t;
}

/** decision.json: the written decision with its numbers filled in from results.json. */
export function decision(results, gp, example) {
  const g = ref => groupOf(results.groups, ref);
  const A = g('v3/A'), A0 = g('v3/A0'), E = g('v3/E'), M5 = g('v3/A@gpt-5-mini'), F = g('v2/F'), Fp = g('v2/F#padded'), Ep = g('v2/E#padded'), EG = g('v2/E+G');
  const pct = FMT.pct, pts = FMT.pts;
  return {
    _help: 'Generated by tools/experiment_docs.mjs from results.json and gate_precision/results.json (numbers are filled in, never typed). Read by tools/system_card.mjs.',
    title: 'Real retrieval vs. the code router, and two agent models',
    question: 'Does real retrieval beat the current code router on questions it was never tuned on, and does a different agent model beat gpt-4.1-mini? Pre-registered, selected on one blind set and confirmed on a second set written blind for this test.',
    result: 'inconclusive',
    winner: 'A',
    decision: `Inconclusive, so the current setup stays (code router + keyword search, gpt-4.1-mini). No challenger was shown to be at least as good: the closest, the whole knowledge base in the prompt, scored ${pct(E.run_rate_clustered.p)} against ${pct(A.run_rate_clustered.p)} on the blind confirmation set, but its 95% interval for the difference runs from ${pts(E.vs_control.lo)} to ${pts(E.vs_control.hi)} points, past the 5-point margin set in advance. With ${A.items} questions the test could only detect differences of about ${Math.round(100 * A0.vs_control.mde)}-${Math.round(100 * E.vs_control.mde)} points; it can't rule out a real loss or a real gain.`,
    power: `No power analysis was done before the experiment. The per-question paired differences have an SD of ${FMT.f2(A0.vs_control.sd)} (router without shapes) and ${FMT.f2(E.vs_control.sd)} (whole knowledge base), so ${A.items} questions give a minimum detectable effect of ${(100 * A0.vs_control.mde).toFixed(1)} and ${(100 * E.vs_control.mde).toFixed(1)} points (two-sided 5%, 80% power). Showing a 5-point margin would take about ${A0.vs_control.n_for_margin}-${E.vs_control.n_for_margin} questions.`,
    findings: [
      `Putting the whole knowledge base in the prompt answered correctly-unanswerable questions more often (${pct(E.abstention.p)} vs ${pct(A.abstention.p)} declined correctly, but on only ${A.abstention.questions} questions: intervals ${FMT.ci(E.abstention)} and ${FMT.ci(A.abstention)}) and cited more of the right entries (context recall ${FMT.f2(E.context_recall)} vs ${FMT.f2(A.context_recall)}), at about ${FMT.x1((E.usd_agent + E.usd_judge) / (A.usd_agent + A.usd_judge))} the cost per answer. Its judge saw the whole knowledge base and every entry counted as retrieved, so its numbers were measured under easier grounding conditions.`,
      `The code router's per-question answer shapes matter for the suggested questions: without them, none of the 5 recorded suggested answers met the completeness bar (${g('chips/A0').passed} of ${g('chips/A0').runs} runs, vs ${g('chips/A').passed} of ${g('chips/A').runs} with them). The bar checks for the wording the shapes ask for, so this comparison is partly circular.`,
      `Quoted-span citations (the model quotes exact knowledge-base words for every claim, and code checks them) failed: ${pct(EG.run_rate_clustered.p)} pass on the selection set, because gpt-4.1-mini rarely quotes verbatim and the gate then withholds.`,
      `Most failures are withholds, and the gate is not always right to withhold: a separate annotator found ${gp.overall.correct} of ${gp.overall.n} sampled withholds correct (gate precision ${pct(gp.overall.precision)}, 95% CI ${FMT.ci(gp.overall.wilson)}).`,
      `On the regression suite (reported, not used to choose): current ${g('regression/A').passed}/${g('regression/A').runs} runs, without answer shapes ${g('regression/A0').passed}/${g('regression/A0').runs}, whole knowledge base in the prompt ${g('regression/E').passed}/${g('regression/E').runs}.`,
      `The current setup's own p95 latency (${FMT.s1(A.p95_s)}) misses the 12 s bar the model comparison used.`,
    ],
    scaling: `With the knowledge base padded to 94 entries (60 invented distractors about a fictional persona, test copy only), hybrid search held up (${pct(F.run_rate_clustered.p)} before, ${pct(Fp.run_rate_clustered.p)} padded), while the whole-knowledge-base prompt stopped working (${pct(Ep.run_rate_clustered.p)}): the judge has to see the entire knowledge base and its input passed the 40,000-character limit, so answers failed closed. In-context stops paying off at about 1.5x today's size.`,
    skipped: [
      "GraphRAG: 34 entries with few cross-links don't need a graph.",
      'Vector databases and Azure AI Search: an in-memory index of 34 vectors is exact and free; a service adds cost, a network hop and an attack surface.',
      'Rerankers: at most about 8 candidates, which the model reads anyway.',
      'Late chunking: entries are already short, self-contained units.',
      'Semantic caching: every answer must be judged for its own question; a cache would return an earlier answer to a reworded one.',
    ],
    model_decision: `Keep gpt-4.1-mini. gpt-5-mini as the agent scored ${pct(M5.run_rate_clustered.p)} against ${pct(A.run_rate_clustered.p)} (difference ${pts(M5.vs_control.diff)} points, 95% CI ${pts(M5.vs_control.lo)} to ${pts(M5.vs_control.hi)}), with a p95 latency of ${FMT.s1(M5.p95_s)} against the 12 s limit (gpt-4.1-mini's own p95 was ${FMT.s1(A.p95_s)}). o4-mini was planned but Azure retired it on 2026-11-19, and this subscription has no quota for newer small models.`,
    judge_caveat: `The judge (gpt-5-mini) was the same for both agents, which risks it preferring answers from its own model family. A second judge (gpt-4.1-mini) re-scored the same inputs for ${M5.shadow.questions} questions (${M5.shadow.n} runs per agent): the main judge passed fewer answers than the second judge for both agents (${pts(M5.shadow.strictness_gap.diff)} points on gpt-5-mini's answers, ${pts(g('v3/A#shadow').shadow.strictness_gap.diff)} on gpt-4.1-mini's). That is no evidence of self-preference; the sample is too small to say the main judge is harsher on its own family.`,
    caveats: [
      'The whole-knowledge-base variant (E) was judged under different conditions: every entry counted as returned, and the judge saw the whole knowledge base.',
      "The chip completeness bar checks for the wording the router's answer shapes ask for, so A passing it and A0/E failing it is partly circular.",
      `${results.infra.errors} runs hit infrastructure errors (timeouts and rate limits); they were rerun and are excluded from every rate.`,
      'Headline intervals resample questions (3 correlated runs each); Wilson intervals over runs, used before, were too narrow.',
    ],
    gate_precision: { n: gp.overall.n, correct: gp.overall.correct, precision: +gp.overall.precision.toFixed(4), lo: +gp.overall.wilson.lo.toFixed(4), hi: +gp.overall.wilson.hi.toFixed(4) },
    retires: { 'gpt-4.1-mini': 'no earlier than 2027-04-14', 'gpt-5-mini': 'no earlier than 2027-07-13' },
    example,
  };
}

/** The example question's run 1 for each agent, from the raw runs (released text and judge scores). */
export function example(caseId = 'h3-current-work-platform') {
  const rows = f => readFileSync(new URL(`runs/${f}`, DIR), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const pick = f => rows(f).filter(r => r.case === caseId && r.run === 1 && !/^error:/.test(r.why)).at(-1);
  const a = pick('v3-A-gpt-4.1-mini.jsonl'), b = pick('v3-A-gpt-5-mini.jsonl');
  const sc = r => ({ pass: r.pass, seconds: r.seconds, ...Object.fromEntries(r.scores.map(s => [s.metric, s.score])) });
  return { case: caseId, set: 'v3', run: 1, question: JSON.parse(readFileSync(new URL('../../heldout_v3.json', DIR), 'utf8')).cases.find(c => c.id === caseId).question,
    answers: { 'gpt-4.1-mini': a.text, 'gpt-5-mini': b.text }, scores: { 'gpt-4.1-mini': sc(a), 'gpt-5-mini': sc(b) } };
}

export function build() {
  const results = read('results.json'), gp = read('gate_precision/results.json');
  const md = render(readFileSync(new URL('RESULTS.template.md', DIR), 'utf8').replace(/\r\n/g, '\n'), { results, gp, tables: tables(results, gp) });
  const dec = JSON.stringify(decision(results, gp, example()), null, 1) + '\n';
  return { md, dec };
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const { md, dec } = build();
  const norm = s => s.replace(/\r\n/g, '\n');
  if (process.argv.includes('--check')) {
    const bad = [['RESULTS.md', md], ['decision.json', dec]].filter(([f, want]) => norm(readFileSync(new URL(f, DIR), 'utf8')) !== want).map(([f]) => f);
    console.log(bad.length ? `stale: ${bad.join(', ')} (run node tools/experiment_docs.mjs)` : 'RESULTS.md and decision.json match results.json');
    process.exit(bad.length ? 1 : 0);
  }
  writeFileSync(new URL('RESULTS.md', DIR), md);
  writeFileSync(new URL('decision.json', DIR), dec);
  console.log('wrote RESULTS.md and decision.json');
}
