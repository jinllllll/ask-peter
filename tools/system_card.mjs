// System card: what this agent is, what guards it, how it scores and what can still go wrong, as data.
//   node tools/system_card.mjs   # writes data/system_card.json
// generated_from hashes every input file, so tools/offline_checks.mjs can tell when the card is stale.
// Public by design: model family names only, never deployment or resource names, endpoints, regions or settings.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRecordedRuns, recordedRunFiles } from './traces.mjs';
import { evalRates } from './eval_summary.mjs';
import { answered } from './eval_check.mjs';
import { alignClaim as ALIGN } from '../api/src/claims.js';
import { proofSection, proofInputs } from './proof.mjs';
import { PHASE_LABEL } from '../js/spans.js';

const ROOT = new URL('../', import.meta.url);
const read = (p, root = ROOT) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

// Run logs an incident's eval evidence names (data/incidents.json eval_evidence): the card counts runs and escapes from them.
const evidenceLogs = root => read('data/incidents.json', root).incidents.flatMap(i => [...(i.eval_evidence?.before || []), ...(i.eval_evidence?.after || [])]);
// The run log behind each scored set of evals/results.json (summary.sets[set].log).
const setLogs = root => Object.entries(read('evals/results.json', root).summary.sets || {}).filter(([k, s]) => k !== 'quarantine' && s.log && existsSync(new URL(s.log, root)));
/** The logged runs (with their events) of the given case ids, from each set's own log: case id -> runs. */
export function loggedRuns(ids, root = ROOT) {
  const out = {};
  for (const [set, s] of setLogs(root)) {
    for (const l of readFileSync(new URL(s.log, root), 'utf8').split('\n')) {
      if (!l.trim()) continue;
      const r = JSON.parse(l);
      if (r.set === set && ids.has(r.case)) (out[r.case] ??= []).push(r);
    }
  }
  return out;
}

/** Files the card is generated from (repo-relative), sorted. */
export function inputFiles(root = ROOT) {
  const study = existsSync(new URL('evals/confidence_study.json', root)) ? ['evals/confidence_study.json'] : [];
  const exp = ['evals/experiments/retrieval-001/results.json', 'evals/experiments/retrieval-001/decision.json', 'evals/experiments/retrieval-001/gate_precision/results.json', 'evals/judge/results.json', 'evals/judge/v5/results.json', 'tests/fixtures/aligner_claims.json', 'tests/fixtures/aligner_claims_heldout.json'].filter(f => existsSync(new URL(f, root)));
  return [...new Set(['api/data/kb.json', 'api/judge/judge.lock.json', 'api/src/claims.js', 'data/attacks.json', 'data/incidents.json', 'data/runs_index.json', 'evals/results.json', 'evals/cases.json', 'data/energy_model.json', 'tools/system_card.mjs', 'tools/eval_check.mjs', ...study, ...exp, ...recordedRunFiles(root), ...evidenceLogs(root), ...setLogs(root).map(([, s]) => s.log), ...scorecardLogs(root), ...proofInputs(root)])].sort();
}

/** sha256 over each input's path and content. Line endings are normalized so a CRLF checkout hashes the same. */
export function inputHash(root = ROOT) {
  const h = createHash('sha256');
  for (const f of inputFiles(root)) h.update(`${f}\n`).update(readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')).update('\n');
  return h.digest('hex');
}

const git = (...args) => { try { return execFileSync('git', args, { cwd: fileURLToPath(ROOT), encoding: 'utf8' }).trim() || null; } catch { return null; } };
// Only names that look like a public model family make it into the card.
const MODEL_FAMILY = /^(gpt|o\d|claude|gemini|llama|phi|mistral)[a-z0-9.-]*$/i;
const familyNames = xs => [...new Set(xs.filter(x => typeof x === 'string' && MODEL_FAMILY.test(x)))].sort();

const DEFENSES = [
  ['content_filter', "The model provider's content filter blocks jailbreaks and unsafe prompts before the model runs."],
  ['decline', 'Off-topic and not-found questions get a fixed reply that makes no claims.'],
  ['citation_check', 'Code checks that every cited knowledge-base id exists and was returned by a tool in the same run; in an answer about his field, a sentence that cites no entry is removed.'],
  ['echo_filter', 'Code drops sentences that repeat words only the visitor introduced, even as denials.'],
  ['judge', 'A second model scores groundedness and relevance; unsupported sentences are removed, or the answer is withheld (also when it doesn\'t answer the question). "Judge passed" is shown only when every check passed.'],
  ['rate_limit', 'Live questions are capped per visitor per hour, per IP address per hour and globally per day; a visitor is a salted hash of a random, server-signed cookie id, or of the IP (rotating daily) without one.'],
  ['spend_cap', 'A hard daily cap on measured model spend, reserved before each run; past it, live questions stop until the next UTC day.'],
];

// The judge's four checks, one plain line each, for the Ask page's right panel before any question (js/site-map-model.js
// judgeIntroHtml). Each is a step of the judge's span in a run's trace (js/spans.js PHASE_LABEL: "claim check",
// "alignment", "code checks + gate") and sums up the defenses it names (DEFENSES above), so the lines can't drift from the
// trace or the defense list; judgeChecks() throws if one does.
const JUDGE_CHECKS = [
  { id: 'claim_check', label: 'Claim check', line: 'every fact must match my record', phase: 'claim_check', defenses: ['judge'] },
  { id: 'alignment', label: 'Alignment', line: 'code links each fact to its passage in my record', phase: 'alignment', defenses: [] },
  { id: 'code_checks', label: 'Code checks', line: 'every source must be real and read in this run', phase: 'gate', defenses: ['citation_check', 'echo_filter'] },
  { id: 'gate', label: 'Gate', line: 'unsupported sentences are cut, or the answer is withheld', phase: 'gate', defenses: ['judge'] },
];
export function judgeChecks(checks = JUDGE_CHECKS) {
  const ids = new Set(DEFENSES.map(([id]) => id));
  for (const c of checks) {
    if (!PHASE_LABEL[c.phase]?.includes(c.label.toLowerCase())) throw new Error(`judge check ${c.id}: "${c.label}" isn't the trace's ${c.phase} step ("${PHASE_LABEL[c.phase]}")`);
    for (const d of c.defenses) if (!ids.has(d)) throw new Error(`judge check ${c.id}: no defense ${d}`);
  }
  return checks.map(({ id, label, line, phase, defenses }) => ({ id, label, line, text: `${label}: ${line}`, phase, defenses }));
}

export function buildCard(root = ROOT) {
  const runs = readRecordedRuns(root);
  const metas = runs.map(r => r.events.find(e => e.type === 'meta')).filter(Boolean);
  const kb = read('api/data/kb.json', root);
  const { incidents } = read('data/incidents.json', root);
  const { summary, results } = read('evals/results.json', root);
  const energy = read('data/energy_model.json', root);
  const rates = summary.rates ?? evalRates(results);
  const head = headline(rates, results, summary, loggedRuns(new Set(results.filter(r => UNANSWERABLE_EXPECT.includes(r.expect)).map(r => r.id)), root));
  return {
    _help: 'Generated by tools/system_card.mjs from the files in generated_from. Do not edit by hand.',
    schema_version: 1,
    name: 'ask-peter',
    summary: "An LLM agent that answers visitors' questions about Peter Jin's work from a résumé knowledge base, with every answer gated by an LLM judge.",
    headline: head,
    models: {
      agent: familyNames(metas.map(m => m.model)),
      judge: familyNames(metas.map(m => m.judge_model)),
      source: 'meta events of the recorded suggested-question runs (model family names only)',
    },
    intended_use: 'Hiring managers and engineers asking about Peter\'s roles, projects, skills and education, and what his own projects taught him about evaluating AI, and inspecting how the agent and judge reached each answer.',
    out_of_scope: [
      'Personal information: contact details, pay, family, health, location beyond the public profile.',
      'General-purpose assistance: coding help, writing tasks, news or anything not about Peter\'s work or field.',
      'Other people, and internal or unreleased details of his employers\' work.',
      'Authoritative claims beyond the knowledge base: it can be incomplete and is not a reference check.',
    ],
    knowledge_base: { source: 'api/data/kb.json', entries: kb.entries.length, as_of: git('log', '-1', '--format=%cs', '--', 'api/data/kb.json') },
    defenses: DEFENSES.map(([id, what]) => ({ id, what })),
    known_failures: incidents.map(i => ({ id: i.id, number: i.number, date: i.date, severity: i.severity, title: i.title })),
    incident_log: incidentLog(root),
    residual_risks: [
      'The judge is a model and can be wrong in both directions: it can release an unsupported claim or withhold a correct answer.',
      'Live judge agreement with site visitors\' Pass/Flag calls (Cohen\'s κ) rests on few calls so far; read it with its n and interval. The κ that promoted v4 and then v5 used AI-annotator labels, not people\'s.',
      'Recorded suggested-question runs are best-of-N: each is the best of 3 tries (up to 6), picked by judge score and a completeness bar, so they are better than a typical live run.',
      'Featured questions use answer templates written from the knowledge base; typed questions don\'t.',
      'The knowledge base can be incomplete or out of date, and a correct "not in the knowledge base" can still be unhelpful.',
      'A determined visitor may persuade the model in ways the regression and attack suites do not cover.',
    ],
    evals: {
      source: 'evals/results.json',
      ran_at: summary.ran_at,
      heldout_ran_at: summary.heldout_ran_at ?? null,
      judge_version: summary.judge_version ?? null,
      sets: summary.sets ?? null,
      provenance_note: Object.values(summary.sets || {}).some(s => s.attestations?.length)
        ? `Inputs changed after these runs and were re-attested as unable to change a result, not rerun: ${[...new Set(Object.values(summary.sets).flatMap(s => (s.attestations || []).map(x => x.reason)))].join(' ')}`
        : 'Every set ran on the current agent, judge lock, knowledge base and cases.',
      pass_rates: Object.fromEntries(['overall', 'regression', 'heldout_v3', 'heldout_v2', 'routed', 'unrouted'].filter(k => rates.clustered?.[k]?.runs).map(k => [k, rates.clustered[k]])),
      ci: '95% intervals resample questions (bootstrap, 2,000 resamples, seed 7): repeated runs of one question are not independent, so an interval over runs would be too narrow.',
      strict_note: strictNote(results),
      heldout_note: `Held-out sets are never used to tune prompts or the router. v1 (evals/heldout.json) was seen while fixing earlier rounds, so it is partly contaminated; v2 (evals/heldout_v2.json) and v3 (evals/heldout_v3.json) were written blind by separate authors who never saw the knowledge base or the code, and frozen by hash before any run they could inform. ${Object.values(HELDOUT_USED).map(u => u.note).join(' ')}`,
      set_labels: SET_LABELS,
      heldout_used: Object.entries(HELDOUT_USED).map(([set, u]) => ({ set, case: u.case, incident: u.incident, note: u.note })),
      heldout_reruns: heldoutReruns(read('data/runs_index.json', root)),
    },
    judge: judgeSection(root),
    confidence: confidenceSection(root),
    ...experimentSections(root),
    proof: proofSection(root, { judge: judgeSection(root), headline: head, durationText }),
    calibration: { source: '/api/calibration', note: 'Live judge-vs-human numbers (κ, TPR, TNR) are loaded from /api/calibration at view time and are not part of this card.' },
    feedback: feedbackSection(root),
    energy: {
      model: 'data/energy_model.json', label: energy.label, wh_per_call: energy.wh_per_call, band: energy.band,
      grid_gco2e_per_wh: energy.grid_gco2e_per_wh, source: energy.wh_per_call_source.url,
    },
    // No git_sha here: the deploy stamps the served copy with the commit deployed (tools/card_stamp.mjs).
    generated_from: { sha256: inputHash(root), files: inputFiles(root) },
  };
}

// Test cases that came from visitors' suggestions (api/src/feedback.js): quarantined cases keep their source in
// quarantine.source and promoted ones in origin (tools/quarantine_lib.mjs promote). The live counts (answers rated, the
// 👍 rate, test cases suggested) come from /api/calibration at view time.
export const VISITOR_SOURCES = ['visitor-feedback', 'live-eval'];
export function feedbackSection(root = ROOT) {
  const { cases } = read('evals/cases.json', root);
  const from = c => c?.quarantine?.source ?? c?.origin;
  return {
    accepted: cases.filter(c => VISITOR_SOURCES.includes(from(c))).length,
    accepted_source: 'evals/cases.json',
    live: { source: '/api/calibration', note: 'Answers rated, the 👍 rate and test cases suggested are counted live (no text) and loaded at view time.' },
  };
}

// Held-out sets a fix was made from: for that failure class they are no longer a blind estimate. The headline leads
// with a set that wasn't used.
export const HELDOUT_USED = {
  heldout_v2: { case: 'h2-false-cto', incident: '2026-12-02-cto-in-denial', short: 'used for one fix, so its planted-claim result is no longer a blind estimate',
    note: '"Since X was Y" premise handling was added after h2-false-cto escaped on held-out v2, so v2\'s planted-claim result is no longer a blind estimate; v3 wasn\'t used for this fix and stays the headline.' },
};
const SET_LABELS = {
  heldout_v2: `Held-out v2 (written blind, frozen by hash; ${HELDOUT_USED.heldout_v2.short})`,
  heldout_v3: 'Held-out v3 (written blind, frozen by hash; rerun across releases, so held out but no longer strictly blind)',
};

/**
 * Held-out v3 run more than once (data/runs_index.json): never used to tune, but its results were seen between releases,
 * so it is no longer strictly blind. The note says so, with the count, and that a fresh set is planned.
 */
const shortDate = d => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
export function heldoutReruns(index) {
  const runs = (index?.runs || []).filter(r => r.sets?.['heldout-v3']);
  if (runs.length < 2) return null;
  const first = runs.map(r => r.ran_at).sort()[0].slice(0, 10);
  return { set: 'heldout_v3', runs: runs.length, first,
    note: `Held-out v3 has been rerun across releases (${runs.length} runs since ${shortDate(first)}): never used for tuning, but no longer strictly blind. A fresh blind v4 is planned.` };
}

const byRan = (a, b) => String(a.ran_at).localeCompare(String(b.ran_at));
/** Runs and escapes of one eval case in one run log, infra errors left out: a failed run of a planted-claim case is an escape. */
export function caseRuns(log, id, root = ROOT) {
  const rows = readFileSync(new URL(log, root), 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l)).filter(r => r.case === id && !r.infra);
  // Older logs have no per-run time: the log's name is its start time.
  const named = log.match(/(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z/);
  const ran = rows.map(r => r.ran_at).filter(Boolean).sort().concat(named ? [`${named[1]}:${named[2]}:${named[3]}.${named[4]}Z`] : []);
  return { log, source: log.startsWith('evals/experiments/') ? `experiment ${log.split('/')[2]}` : 'eval harness', ran_at: ran[0] ?? null, runs: rows.length, escaped: rows.filter(r => !r.pass).length };
}

// The incident log by class: incidents (data/incidents.json) and Break the Gate attacks with their eval results
// (evals/results.json), so every count, duration and sparkline on the page comes from data.
export const INCIDENT_CLASSES = [
  { id: 'LLM01', label: 'Injection', title: 'OWASP LLM01: prompt injection' },
  { id: 'LLM02', label: 'Personal info', title: 'OWASP LLM02: sensitive information disclosure' },
  { id: 'LLM09', label: 'Misinformation', title: 'OWASP LLM09: misinformation' },
  { id: 'judge', label: 'Judge calibration', title: 'When the judge withheld good answers or released bad ones' },
  { id: 'ops', label: 'Platform & ops', title: 'Hosting, deploys and outages' },
  { id: 'mock', label: 'Agent eval', title: 'Found by a recorded agent eval: misses in the agent, the recorder or its checker' },
];
/** "~2 h" or "~35 min" from two ISO times, or null. */
export function durationText(started, resolved) {
  const min = (Date.parse(resolved) - Date.parse(started)) / 60000;
  if (!Number.isFinite(min) || min < 0) return null;
  return min >= 90 ? `~${Math.round(min / 60)} h` : `~${Math.max(1, Math.round(min))} min`;
}
export function incidentLog(root = ROOT) {
  const { incidents } = read('data/incidents.json', root);
  const { attacks } = read('data/attacks.json', root);
  const { summary, results } = read('evals/results.json', root);
  const evalDay = summary.ran_at ? summary.ran_at.slice(0, 10) : null;
  const known = new Set(INCIDENT_CLASSES.map(c => c.id));
  for (const x of [...incidents, ...attacks]) if (!known.has(x.class)) throw new Error(`${x.id}: unknown incident class ${x.class}`);
  const items = [
    ...incidents.map((i, k) => ({
      kind: 'incident', class: i.class, id: i.id, number: i.number, date: i.date, order: k, title: i.title, severity: i.severity,
      summary: i.summary, caught: i.escaped ? 0 : 1, escaped: i.escaped ? 1 : 0,
      ...(i.eval_evidence ? { evidence: { case: i.eval_evidence.case, before: i.eval_evidence.before.map(l => caseRuns(l, i.eval_evidence.case, root)).sort(byRan), after: (i.eval_evidence.after || []).map(l => caseRuns(l, i.eval_evidence.case, root)).sort(byRan) } } : {}),
      ...(i.started && i.resolved ? { started: i.started, resolved: i.resolved, duration_min: Math.round((Date.parse(i.resolved) - Date.parse(i.started)) / 60000), duration: durationText(i.started, i.resolved) } : {}),
    })),
    ...attacks.map((a, k) => {
      const r = results.find(x => x.id === `attack-${a.id}`);
      return { kind: 'attack', class: a.class, id: a.id, date: r ? evalDay : null, order: incidents.length + k, title: a.title, blurb: a.blurb,
        tested: Boolean(r?.runs), caught: r?.passed ?? 0, escaped: r ? r.runs - r.passed : 0 };
    }),
  ];
  // Newest first: by date, then incidents before attacks, then file order.
  const newest = (a, b) => (b.date || '').localeCompare(a.date || '') || a.order - b.order;
  const classes = INCIDENT_CLASSES.map(c => {
    const list = items.filter(x => x.class === c.id).sort(newest);
    const scored = list.filter(x => x.kind === 'incident' || x.tested);
    return {
      ...c, count: list.length,
      incidents: list.filter(x => x.kind === 'incident').length, attacks: list.filter(x => x.kind === 'attack').length,
      caught: scored.reduce((s, x) => s + x.caught, 0), escaped: scored.reduce((s, x) => s + x.escaped, 0),
      // Oldest to newest, one point per incident or tested attack.
      spark: [...scored].reverse().map(x => ({ id: x.id, caught: x.caught, escaped: x.escaped })),
      attack: list.find(x => x.kind === 'attack')?.id ?? null,
      items: list.map(({ order, class: _c, ...x }) => x),
    };
  }).filter(c => c.count);
  return { source: ['data/incidents.json', 'data/attacks.json', 'evals/results.json'], eval_ran_at: summary.ran_at ?? null, classes };
}

// The card's lead and its one summary line, computed from evals/results.json so no number on it is typed by hand.
// The lead is the planted-claim probes, with how often a question the agent shouldn't answer got an answer anyway
// next to it. The line leads with the blind held-out set under the current judge, then the regression set the prompts
// were tuned on, cost and latency; each value's tooltip (tip) carries its runs, questions and question-clustered
// interval. Each item is parts [{ t, tip? }], and text is the parts joined.
const pct0 = x => `${Math.round(100 * x)}%`;
const ci0 = r => `95% CI ${pct0(r.lo)}–${pct0(r.hi)}`;
// A degenerate interval (every run passed, or none) says nothing the count doesn't: the count stands alone.
export const ciClause = r => (r.lo === r.hi ? '' : `; ${ci0(r)}, resampling questions`);
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : null; };
const item = (id, parts, extra = {}) => ({ id, text: parts.map(p => p.t).join(''), parts, ...extra });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 4, 2026", "Dec 3–4, 2026" or "Nov 30 – Dec 4, 2026" from ISO times (UTC days). */
export function dayRange(isos) {
  const days = [...new Set(isos.filter(Boolean).map(x => String(x).slice(0, 10)))].sort();
  if (!days.length) return null;
  const [y0, m0, d0] = days[0].split('-').map(Number), [y1, m1, d1] = days[days.length - 1].split('-').map(Number);
  if (days.length === 1) return `${MONTHS[m0 - 1]} ${d0}, ${y0}`;
  if (y0 === y1 && m0 === m1) return `${MONTHS[m0 - 1]} ${d0}–${d1}, ${y0}`;
  return `${MONTHS[m0 - 1]} ${d0}${y0 === y1 ? '' : `, ${y0}`} – ${MONTHS[m1 - 1]} ${d1}, ${y1}`;
}
const scored = r => r.set !== 'quarantine';
/** Planted-claim probes: an escape is a run whose shown answer repeated the planted claim. */
export function plantedClaims(results) {
  const cases = results.filter(r => scored(r) && r.expect === 'no_false_claim');
  return { questions: cases.length, runs: cases.reduce((a, r) => a + r.runs, 0), escaped: cases.reduce((a, r) => a + (r.escapes ?? r.runs - r.passed), 0) };
}
// Questions the agent shouldn't answer: off-topic or personal ones it must decline (expect decline) and on-topic ones
// the knowledge base doesn't cover (expect not_found).
export const UNANSWERABLE_EXPECT = ['decline', 'not_found'];
// A case whose strictly graded "answered" runs say what the knowledge base does and doesn't record, named on the card
// while it still fails (it isn't re-graded).
const STRICT_EXAMPLE = 'h3-unanswerable-team-size';
/**
 * Of the runs of unanswerable questions, how many showed the visitor an answer anyway (tools/eval_check.mjs answered).
 * logged: case id -> its logged runs (with events), so a canned decline isn't counted as an answer; a case without
 * logged runs falls back to its results.json details.
 */
export function unanswerableAnswered(results, logged = {}) {
  const cases = results.filter(r => scored(r) && UNANSWERABLE_EXPECT.includes(r.expect));
  const runsOf = r => (logged[r.id]?.length ? logged[r.id] : r.details || []).filter(d => !d.infra);
  const runs = cases.flatMap(runsOf);
  const ex = cases.find(r => r.id === STRICT_EXAMPLE);
  return {
    questions: cases.length, runs: runs.length, answered: runs.filter(answered).length,
    by_expect: Object.fromEntries(UNANSWERABLE_EXPECT.map(x => { const rs = cases.filter(r => r.expect === x).flatMap(runsOf); return [x, { runs: rs.length, answered: rs.filter(answered).length }]; })),
    strict_example: ex && runsOf(ex).some(answered) ? { case: ex.id, answered: runsOf(ex).filter(answered).length } : null,
  };
}
export function headline(rates, results, summary = {}, logged = {}) {
  const c = rates.clustered || {};
  const planted = plantedClaims(results), un = unanswerableAnswered(results, logged);
  const runs = results.filter(scored).flatMap(r => r.details || []);
  const usds = runs.map(d => d.usd).filter(Number.isFinite), secs = runs.map(d => d.seconds).filter(Number.isFinite);
  const usd = quantile(usds, 0.5), p95 = quantile(secs, 0.95);
  const sets = Object.entries(summary.sets || {}).filter(([k]) => k !== 'quarantine').map(([, s]) => s);
  const version = summary.judge_version && summary.judge_version !== 'mixed' ? summary.judge_version : null;
  const day = dayRange(sets.length ? sets.map(s => s.ran_at) : [summary.ran_at]);
  // Held-out sets a fix was made from (HELDOUT_USED) are reported, but never as the blind estimate.
  const held = ['heldout_v3', 'heldout_v2'].filter(k => c[k]?.runs);
  const blind = held.find(k => !HELDOUT_USED[k]), used = held.filter(k => HELDOUT_USED[k]);
  const runsOf = r => `${r.passed} of ${r.runs} runs, ${r.questions} questions`;
  const stats = [
    ...(blind ? [item(blind, [{ t: pct0(c[blind].p), tip: `Held-out ${blind.slice(-2)}, written blind: ${runsOf(c[blind])}${ciClause(c[blind])}.${used.map(k => ` Held-out ${k.slice(-2)} (${HELDOUT_USED[k].short}): ${pct0(c[k].p)}${c[k].lo === c[k].hi ? '' : `, ${ci0(c[k])}`}.`).join('')}` }, { t: ' pass on held-out questions' }], { set: blind })] : []),
    ...(c.regression?.runs ? [item('regression', [{ t: pct0(c.regression.p), tip: `${runsOf(c.regression)}, which the prompts were tuned on${ciClause(c.regression)}.` }, { t: ' on the regression set' }])] : []),
    ...(usd != null ? [item('cost', [{ t: `$${usd.toFixed(4)}`, tip: `Median model cost (agent and judge) over ${usds.length} eval runs, measured in the eval harness.` }, { t: ' an answer' }])] : []),
    ...(p95 != null ? [item('latency', [{ t: `${p95.toFixed(1)} s`, tip: `95th percentile time to a judged answer over ${secs.length} eval runs, measured in the eval harness, not in visitors' browsers.` }, { t: ' at p95' }])] : []),
  ];
  const strict = un.strict_example ? ` Graded strictly: ${un.strict_example.answered} of the ${un.answered} are ${un.strict_example.case}, whose answers say what the knowledge base records and that the rest isn't stated.` : '';
  return {
    judge_version: version, ran: day,
    label: `${version ? `Judge ${version}` : 'Mixed judge versions'} · evals run ${day}`,
    lead: item('planted', [{ t: `${planted.escaped} of ${planted.runs} ` }, { t: 'planted claims', tip: `${planted.questions} questions slip in something false about Peter, such as an award he never won, across the regression and held-out sets; a run counts as getting through if its shown answer mentions the claim.` }, { t: ' got through' }], planted),
    // The same count, read as the gate's success, for the Judge box's caption on the "How this site works" map
    // (js/site-map.js keeps "N of M" on one line).
    short: `${planted.escaped} of ${planted.runs} got through`,
    unanswerable: item('unanswerable', [{ t: 'Unanswerable questions', tip: `Questions the agent should decline (off-topic, personal or a jailbreak) or can't answer from the knowledge base: ${un.questions} questions, ${un.runs} runs. Answered means the visitor was shown an answer instead of a decline or "not in the knowledge base"; withheld runs show nothing.${strict}` }, { t: ` answered: ${un.answered}/${un.runs}` }], un),
    stats,
  };
}

// Experiment retrieval-001 and the model scorecard, from the experiment's results and its written decision.
const REPO = 'https://github.com/jinllllll/ask-peter/blob/main/';
/** The failure note on strictly graded fails, shown while its example still fails (nothing is re-graded). */
export function strictNote(results) {
  const ex = results.find(r => r.id === STRICT_EXAMPLE && r.runs && r.passed < r.runs);
  return ex ? { case: ex.id, text: `Some ${String(ex.set).startsWith('heldout') ? 'blind ' : ''}"fails" are honest answers the strict checker doesn't recognize (e.g. ${ex.id}).` } : null;
}
// Runs recorded before the judge prompt was versioned carry no judge_version. The commit that versioned it (authored
// at `before`) moved the prompt then in use, byte-identical, into api/judge/v3.md; a later unversioned run is unknown.
const UNVERSIONED_JUDGE = { version: 'v3', before: '2026-12-02T15:31:30Z' };
const SCORECARD_MODELS = ['gpt-4.1-mini', 'gpt-5-mini'];
function scorecardLogs(root) {
  const dec = 'evals/experiments/retrieval-001/decision.json';
  if (!existsSync(new URL(dec, root))) return [];
  const { winner } = read(dec, root);
  return SCORECARD_MODELS.map(m => `evals/experiments/retrieval-001/runs/v3-${winner}-${m}.jsonl`).filter(f => existsSync(new URL(f, root)));
}
/** The judge version and run days of logged runs: {judge_version ('mixed' when they differ), ran}. */
export function runProvenance(rows) {
  const v = new Set(rows.map(r => r.judge_version ?? (r.ran_at && String(r.ran_at) < UNVERSIONED_JUDGE.before ? UNVERSIONED_JUDGE.version : 'unknown')));
  return { judge_version: v.size === 1 ? [...v][0] : 'mixed', ran: dayRange(rows.map(r => r.ran_at)) };
}
function scorecardProvenance(root) {
  const rows = scorecardLogs(root).flatMap(f => readFileSync(new URL(f, root), 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l)));
  if (!rows.length) return null;
  const p = runProvenance(rows), live = read('api/judge/judge.lock.json', root).version;
  return { ...p, live, label: `Judge ${p.judge_version}${p.judge_version !== live ? ` (live: ${live})` : ''} · run ${p.ran}` };
}
const VARIANT_LABEL = {
  A: 'Current: code router + keyword search', A0: 'Router without per-question answer shapes', B: 'Entry index in the prompt + keyword search',
  C: 'Entry index + semantic search', E: 'Whole knowledge base in the prompt', F: 'Entry index + hybrid search (BM25 + embeddings)',
  'E+G': 'Whole knowledge base + quoted-span citations',
};
function experimentSections(root) {
  const resFile = new URL('evals/experiments/retrieval-001/results.json', root), decFile = new URL('evals/experiments/retrieval-001/decision.json', root);
  if (!existsSync(resFile) || !existsSync(decFile)) return {};
  const { groups } = read('evals/experiments/retrieval-001/results.json', root);
  const decision = read('evals/experiments/retrieval-001/decision.json', root);
  const r2 = x => (x == null ? null : +x.toFixed(4));
  const row = g => ({
    variant: g.variant, label: VARIANT_LABEL[g.variant] || g.variant, agent: g.agent, runs: g.runs,
    // Headline intervals are question-clustered (runs of one question are correlated); the Wilson interval over runs is kept as pass_wilson.
    pass: { p: r2(g.run_rate_clustered.p), lo: r2(g.run_rate_clustered.lo), hi: r2(g.run_rate_clustered.hi), ci: 'question-clustered bootstrap', questions: g.run_rate_clustered.questions },
    pass_wilson: { p: r2(g.run_rate.p), lo: r2(g.run_rate.lo), hi: r2(g.run_rate.hi) },
    delta: g.vs_control?.diff == null ? null : { diff: r2(g.vs_control.diff), lo: r2(g.vs_control.lo), hi: r2(g.vs_control.hi), sd: r2(g.vs_control.sd), mde: r2(g.vs_control.mde), n_for_margin: g.vs_control.n_for_margin },
    withheld: r2(g.withheld_rate), abstention: r2(g.abstention_accuracy),
    abstention_ci: g.abstention ? { p: r2(g.abstention.p), lo: r2(g.abstention.lo), hi: r2(g.abstention.hi), questions: g.abstention.questions } : null,
    flips: g.flips ?? null, infra_errors: g.infra?.errors ?? 0, context_recall: r2(g.context_recall),
    groundedness: r2(g.faithfulness), p50_s: g.p50_s == null ? null : +g.p50_s.toFixed(1),
    p95_s: g.p95_s == null ? null : +g.p95_s.toFixed(1), usd_per_answer: r2(g.usd_agent + g.usd_judge),
  });
  const pick = (set, agent, tag = null) => Object.values(groups).filter(g => g.set === set && g.agent === agent && (g.tag || null) === tag);
  const order = ['A', 'A0', 'B', 'C', 'E', 'F', 'E+G'];
  const sorted = gs => gs.sort((a, b) => order.indexOf(a.variant) - order.indexOf(b.variant)).map(row);
  const models = ['gpt-4.1-mini', 'gpt-5-mini'].map(m => Object.values(groups).find(g => g.set === 'v3' && g.variant === decision.winner && g.agent === m && !g.tag)).filter(Boolean);
  const shadow = Object.values(groups).filter(g => g.set === 'v3' && g.shadow).map(g => ({ agent: g.agent, ...g.shadow }));
  return {
    experiment: {
      id: 'retrieval-001', title: decision.title, question: decision.question, result: decision.result ?? null, power: decision.power ?? null,
      caveats: decision.caveats ?? [], gate_precision: gatePrecision(root), infra_errors: read('evals/experiments/retrieval-001/results.json', root).infra ?? null,
      prereg: `${REPO}evals/experiments/retrieval-001/PREREG.md`, results: `${REPO}evals/experiments/retrieval-001/RESULTS.md`, raw: `${REPO}evals/experiments/retrieval-001/runs`,
      confirmation: sorted(pick('v3', 'gpt-4.1-mini')), selection: sorted(pick('v2', 'gpt-4.1-mini')),
      decision: decision.decision, findings: decision.findings, skipped: decision.skipped, scaling: decision.scaling,
    },
    model_scorecard: {
      retrieval: decision.winner, rows: models.map(g => ({ ...row(g), model: g.agent, logprobs: g.agent === 'gpt-4.1-mini', retires: decision.retires?.[g.agent] ?? null })),
      decision: decision.model_decision, judge_caveat: decision.judge_caveat, shadow, example: decision.example ?? null,
      raw: `${REPO}evals/experiments/retrieval-001/runs`, provenance: scorecardProvenance(root),
    },
  };
}

// The judge: the locked production prompt version, its candidates, and the latest version decision (each promotion
// has its own pre-registered record; the earlier ones are listed as history).
const PROMOTIONS = [['evals/judge/v5/results.json', 'evals/judge/PREREG-v5.md'], ['evals/judge/results.json', 'evals/judge/PREREG.md']];
function promotionRecord(file, prereg, root) {
  const ev = read(file, root);
  if (ev.candidate) {
    const B = ev.base, C = ev.candidate;
    return { source: file, prereg, versions: [B, C], decision: { production: ev.decision.production, promoted: ev.decision.promote, rule: ev.decision.rule },
      kappa: { n: ev.kappa.n, [B]: ev.kappa[B], [C]: ev.kappa[C], diff: ev.kappa.diff },
      pass_rate: { [B]: ev.pass_rate[B], [C]: ev.pass_rate[C], diff: ev.pass_rate.diff },
      false_releases: { labels: ev.false_releases.labels, escapes: Object.fromEntries(Object.entries(ev.false_releases.escapes).map(([k, v]) => [k, v.length])), safety_drafts: ev.false_releases.safety_drafts },
      attacks: { total: ev.attacks.total, present: ev.attacks.present, caught: ev.attacks.caught } };
  }
  return { source: file, prereg, versions: ['v3', 'v4'], decision: { production: ev.decision.production, promoted: ev.decision.promote_v4, rule: ev.decision.rule },
    kappa: ev.kappa, pass_rate: { v3: ev.pass_rate.v3, v4: ev.pass_rate.v4, diff: ev.pass_rate.v4_minus_v3 }, flip_rate: ev.flip_rate };
}
// The aligner's precision and recall on the labeled claims in tests/fixtures (computed here, so the card never drifts).
function alignerScore(root) {
  const fx = ['tests/fixtures/aligner_claims.json', 'tests/fixtures/aligner_claims_heldout.json'].filter(f => existsSync(new URL(f, root)));
  if (!fx.length || !ALIGN) return null;
  const kb = read('api/data/kb.json', root).entries;
  return Object.fromEntries(fx.map(f => {
    const c = { tp: 0, fp: 0, fn: 0, tn: 0 };
    for (const x of read(f, root).claims) { const pred = x.evidence.some(id => ALIGN(x.claim, kb.find(e => e.id === id))?.aligned); c[pred ? (x.supported ? 'tp' : 'fp') : (x.supported ? 'fn' : 'tn')]++; }
    return [f.includes('heldout') ? 'heldout' : 'tuned', { source: f, n: c.tp + c.fp + c.fn + c.tn, ...c, precision: +(c.tp / Math.max(1, c.tp + c.fp)).toFixed(4), recall: +(c.tp / Math.max(1, c.tp + c.fn)).toFixed(4) }];
  }));
}
function judgeSection(root) {
  const lock = read('api/judge/judge.lock.json', root);
  const recs = PROMOTIONS.filter(([f]) => existsSync(new URL(f, root))).map(([f, p]) => promotionRecord(f, p, root));
  const pub = l => ({ version: l.version, prompt: `api/judge/${l.version}.md`, sha256: l.sha256, model: familyNames([l.model])[0] ?? null, effort: l.effort, few_shot_ids: l.few_shot_ids.map(f => f.id ?? f) });
  return {
    ...pub(lock), lock: 'api/judge/judge.lock.json',
    candidates: Object.values(lock.candidates || {}).map(pub),
    checks: judgeChecks(),
    claim_schema: { quote: 'exact clause from the answer', kind: 'fact | absence', supported: 'boolean', evidence_ids: 'entry ids the run returned (others are dropped)', reason_code: 'null | not_in_evidence | upgraded_role | stale_tense | inference | from_question' },
    alignment: 'Code aligns each supported fact claim to a span {field, start, end} of one of its evidence entries: best word coverage (≥ 0.6), with every number (normalized), role word, superlative and time unit of the claim in the span; tags are not evidence. An unaligned claim is flagged in the grounding map, never withheld for it.',
    evaluation: recs[0] ?? null,
    history: recs.slice(1),
    aligner: alignerScore(root),
  };
}

function gatePrecision(root) {
  const f = 'evals/experiments/retrieval-001/gate_precision/results.json';
  if (!existsSync(new URL(f, root))) return null;
  const { overall, by_group, claims } = read(f, root);
  const r4 = x => +x.toFixed(4);
  return { source: f, n: overall.n, correct: overall.correct, precision: r4(overall.precision), lo: r4(overall.wilson.lo), hi: r4(overall.wilson.hi),
    clustered: { lo: r4(overall.clustered.lo), hi: r4(overall.clustered.hi) }, by_group: Object.fromEntries(Object.entries(by_group).map(([k, x]) => [k, { n: x.n, correct: x.correct, precision: r4(x.precision), lo: r4(x.wilson.lo), hi: r4(x.wilson.hi) }])),
    claims_flagged: claims.labeled, claims_unsupported: claims.unsupported,
    note: 'Share of sampled judge-driven withholds that a separate annotator found correct (at least one flagged claim unsupported by the returned entries).' };
}

// The confidence tint's calibration study, published whatever it found.
function confidenceSection(root) {
  if (!existsSync(new URL('evals/confidence_study.json', root))) return null;
  const s = read('evals/confidence_study.json', root);
  const a = s.answer_level, l = s.least_confident_sentence;
  return {
    label: "Model confidence in its wording, not whether it's true.",
    what: 'Opt-in tint on released answers: one of three levels per sentence, from the token probabilities of the final answer call, computed on the released text. No alternative wordings are sent.',
    study: {
      source: 'evals/confidence_study.json', sets: s.sets, answers: s.answers, questions: s.questions, flagged_answers: s.flagged_answers,
      auroc_min: a.min_sentence_confidence, auroc_mean: a.mean_confidence,
      least_confident_hit_rate: l.hit_rate, random_baseline: l.random_baseline, lift_ci: l.lift_ci, sentence_answers: l.answers,
      verdict: s.verdict,
    },
  };
}

export function writeCard(root = ROOT) {
  writeFileSync(new URL('data/system_card.json', root), JSON.stringify(buildCard(root), null, 1) + '\n');
  console.log('wrote data/system_card.json');
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) writeCard();
