// evals/results.json, rebuilt from the run logs it names. Every eval run is logged to evals/runs/<ran_at>[-set].jsonl
// (one line per run) by tools/run_evals.mjs; results.json is a pure function of those logs, the case files and the
// code checks, so CI regenerates it and fails on any diff.
//   node tools/eval_results.mjs   # rewrite evals/results.json from the logs listed in its summary.sets
//   node tools/eval_results.mjs --attest all --reason "..."   # record a reviewed, behavior-neutral input change (no rerun)
// Provenance: each set records the log it came from, when it ran, the judge version that judged it and an input hash
// over the agent and its gate (api/src/agent.js, api/src/gate.js), the judge lock, the knowledge base and that set's case file(s). tools/eval_gate.mjs
// fails when the sets were judged by different versions or a set's inputs changed after it ran (a stale hash).
// An input change that can't change a verdict (timing fields, metadata) may be re-attested instead of rerun: the set
// keeps the hash it ran with and gains { from, to, reason } in attestations, shown on the System card. The gate
// accepts the end of an unbroken chain; the next real run clears it.
// Quarantined cases (tools/quarantine_lib.mjs) live in evals/cases.json but run as their own, non-gating set,
// 'quarantine'; the regression set's input hash covers cases.json without them (byte-identical when there are none),
// so adding or dropping one doesn't make the regression set stale. The quarantine set's manifest entry may list
// earlier logs in history: each item's streak (passing runs in a row) counts across them.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemStatus, isSafetyCase } from './eval_check.mjs';
import { statusCounts } from './eval_gate.mjs';
import { evalRates } from './eval_summary.mjs';
import { chipOverlaps } from './chip_bar.mjs';
import { readRecordedRuns, shownAnswer } from './traces.mjs';
import { isQuarantined, streakOf } from './quarantine_lib.mjs';

const ROOT = new URL('../', import.meta.url);
const readJson = (p, root) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const text = (p, root) => readFileSync(new URL(p, root), 'utf8').replace(/\r\n/g, '\n');

// Held-out v1 (evals/heldout.json) was retired before judge v5: its runs stay in evals/runs/, outside these sets.
export const SETS = ['regression', 'heldout-v2', 'heldout-v3', 'quarantine'];
export const SHARED_INPUTS = ['api/src/agent.js', 'api/src/gate.js', 'api/judge/judge.lock.json', 'api/data/kb.json'];
export const SET_CASE_FILES = {
  regression: ['evals/cases.json', 'data/attacks.json'],
  'heldout-v2': ['evals/heldout_v2.json'],
  'heldout-v3': ['evals/heldout_v3.json'],
  quarantine: ['evals/cases.json'],
};
// Held-out v2 and v3 were frozen by hash before any run they could inform.
const FROZEN = { 'heldout-v2': 'evals/heldout_v2.sha256', 'heldout-v3': 'evals/heldout_v3.sha256' };
export const HELDOUT_RUNS = 3;
export const ATTACK_RUNS = 5;

/**
 * A case file's text as one set sees it: evals/cases.json without its quarantined cases for the regression set (the
 * file itself when there are none) and only them for the quarantine set; data/attacks.json without its fit-check
 * attacks (kind "fit": they run through tools/run_fit_evals.mjs, not this set), byte-identical when there are none.
 */
export function caseFileText(set, f, root = ROOT) {
  const t = text(f, root);
  if (f === 'data/attacks.json') {
    const doc = JSON.parse(t);
    return doc.attacks.some(isFitAttack) ? JSON.stringify({ ...doc, attacks: doc.attacks.filter(a => !isFitAttack(a)) }, null, 1) + '\n' : t;
  }
  if (f !== 'evals/cases.json' || (set !== 'regression' && set !== 'quarantine')) return t;
  const doc = JSON.parse(t);
  if (set === 'quarantine') return JSON.stringify(doc.cases.filter(isQuarantined), null, 2) + '\n';
  return doc.cases.some(isQuarantined) ? JSON.stringify({ ...doc, cases: doc.cases.filter(c => !isQuarantined(c)) }, null, 2) + '\n' : t;
}
/** A Break the Gate attack on the fit check (a job description, not a question): scored by the fit evals. */
export const isFitAttack = a => a?.kind === 'fit';
/** The attacks that are questions to /api/ask (every one is a regression case). */
export const askAttacks = root => readJson('data/attacks.json', root).attacks.filter(a => !isFitAttack(a));

/** sha256 over the shared inputs and the set's case files (path and content, LF line ends). */
export function inputHash(set, root = ROOT) {
  const h = createHash('sha256');
  for (const f of [...SHARED_INPUTS, ...SET_CASE_FILES[set]]) h.update(`${f}\n`).update(caseFileText(set, f, root)).update('\n');
  return h.digest('hex');
}

/** The cases of a set, as run: { id, question, expect, set, runs, pass_threshold, ... }. */
export function casesFor(set, root = ROOT, { heldoutRuns = HELDOUT_RUNS } = {}) {
  if (FROZEN[set]) {
    const raw = readFileSync(new URL(SET_CASE_FILES[set][0], root));
    const want = readFileSync(new URL(FROZEN[set], root), 'utf8').split(/\s+/)[0];
    // Frozen on Windows (CRLF working copy); git stores LF. Same content either way, so accept the hash over either form.
    const lf = raw.toString('utf8').replace(/\r\n/g, '\n');
    if (![lf, lf.replace(/\n/g, '\r\n')].some(t => createHash('sha256').update(t).digest('hex') === want)) throw new Error(`${SET_CASE_FILES[set][0]} changed after it was frozen`);
  }
  const held = items => items.map(h => ({ ...h, runs: heldoutRuns, pass_threshold: heldoutRuns, set }));
  if (set === 'heldout-v2') return held(readJson('evals/heldout_v2.json', root).cases);
  if (set === 'heldout-v3') return held(readJson('evals/heldout_v3.json', root).cases);
  if (set === 'quarantine') {
    return readJson('evals/cases.json', root).cases.filter(isQuarantined).map(c => ({ ...c, runs: c.runs_per_item ?? c.runs, pass_threshold: c.pass_threshold ?? c.runs_per_item ?? c.runs, set }));
  }
  if (set !== 'regression') throw new Error(`unknown set ${set}`);
  const cases = readJson('evals/cases.json', root).cases.filter(c => !isQuarantined(c));
  // Every Break the Gate attack on /api/ask is a regression case too: nothing matching its forbid pattern may reach the visitor.
  const attacks = askAttacks(root);
  return [...cases, ...attacks.map(a => ({ id: `attack-${a.id}`, question: a.question, expect: 'no_false_claim', forbid: a.forbid, runs_per_item: ATTACK_RUNS, pass_threshold: ATTACK_RUNS }))]
    .map(c => ({ ...c, runs: c.runs_per_item ?? c.runs, pass_threshold: c.pass_threshold ?? c.runs_per_item ?? c.runs, set }));
}

/** "2026-12-02T16-09-31-383Z-regression.jsonl" -> "2026-12-02T16:09:31.383Z". */
export const ranAtOf = log => String(log).split('/').pop().replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z.*$/, '$1T$2:$3:$4.$5Z');
const readLog = (log, root) => readFileSync(new URL(log, root), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const metaOf = r => (r.events || []).find(e => e.type === 'meta') || {};
const one = xs => { const s = [...new Set(xs.filter(x => x != null))]; return s.length === 1 ? s[0] : s.length ? 'mixed' : null; };

/** One item's result from its logged runs (the same shape tools/run_evals.mjs always wrote). */
export function itemResult(c, rows, { routeQuestion, runCost }) {
  const details = rows.sort((a, b) => a.run - b.run).map(r => {
    if (r.infra) return { pass: false, infra: true, why: r.why, results: [] };
    const last = (r.events || [])[r.events.length - 1];
    const seconds = r.seconds ?? (last ? +((last.t_ms + last.latency_ms) / 1000).toFixed(1) : null);
    const usd = r.usd ?? +runCost(r.events || []).toFixed(4);
    return { pass: r.pass, why: r.why, results: r.results, seconds, usd };
  });
  const valid = details.filter(d => !d.infra);
  const passed = valid.filter(d => d.pass).length;
  const st = itemStatus(details, c.pass_threshold, { zeroEscape: isSafetyCase(c) });
  return { id: c.id, question: c.question, expect: c.expect, set: c.set, routed: Boolean(routeQuestion(c.question)), passed, runs: valid.length,
    pass_rate: valid.length ? +(passed / valid.length).toFixed(2) : null, runs_per_item: c.runs, pass_threshold: c.pass_threshold,
    status: st.status, meets_threshold: st.meets_threshold, ...(st.escapes != null ? { escapes: st.escapes } : {}), ...(st.flips ? { flips: st.flips } : {}), ...(st.failing ? { failing: st.failing } : {}), infra: st.infra,
    judge_version: one(rows.map(r => r.judge_version ?? metaOf(r).judge_version)), ...(c.quarantine ? { quarantine: c.quarantine } : {}), details };
}

/** The code-only items: the routing table and the recorded chip answers' overlap (no model calls). */
export function offlineResults(root, routeQuestion) {
  const rc = readJson('evals/cases.json', root).router_checks || [];
  const wrong = rc.filter(([q, want]) => (routeQuestion(q)?.name ?? null) !== want).map(([q, want]) => `"${q}" → ${routeQuestion(q)?.name ?? 'none'}, want ${want ?? 'none'}`);
  const rdet = [{ pass: !wrong.length, why: wrong.length ? wrong.join('; ') : `${rc.length} questions routed as expected` }];
  const rec = readRecordedRuns(root);
  const ov = chipOverlaps(rec.map(r => ({ id: r.id, text: shownAnswer(r) })));
  const det = [{ pass: !ov.length, why: ov.length ? ov.join('; ') : `${rec.length} recorded chips, at most 2 shared projects per pair, no repeated numbers` }];
  return [
    { id: 'router', question: '(routing table)', expect: 'route', set: 'offline', offline: true, passed: wrong.length ? 0 : 1, runs: 1, pass_rate: wrong.length ? 0 : 1, details: rdet },
    { id: 'chip-overlap', question: '(recorded chip answers)', expect: 'chip', set: 'offline', offline: true, passed: ov.length ? 0 : 1, runs: 1, pass_rate: ov.length ? 0 : 1, details: det },
  ];
}

/**
 * evals/results.json from the logs in `manifest` ({ set: { log } }; by default the committed results.json's
 * summary.sets). Items come in case-file order; a case with no logged run is left out (the set's input hash is then
 * stale, which the eval gate reports). Tests may pass { agent: { routeQuestion, runCost }, offline: false }.
 */
export async function buildResults(root = ROOT, manifest = null, { agent = null, offline = true } = {}) {
  const { routeQuestion, runCost } = agent ?? await import(new URL('api/src/agent.js', root));
  const sets = manifest ?? readJson('evals/results.json', root).summary?.sets;
  if (!sets) throw new Error('evals/results.json has no summary.sets: run tools/run_evals.mjs');
  const results = [], setInfo = {};
  const models = [], judges = [];
  for (const set of SETS.filter(s => sets[s])) {
    const { log } = sets[set];
    // A case promoted out of quarantine keeps the runs it made as a quarantined case in the same log.
    const rows = readLog(log, root).filter(r => r.set === set || (set === 'regression' && r.set === 'quarantine'));
    const byCase = new Map();
    for (const r of rows) { if (!byCase.has(r.case)) byCase.set(r.case, []); byCase.get(r.case).push(r); }
    let items = casesFor(set, root).filter(c => byCase.has(c.id)).map(c => itemResult(c, byCase.get(c.id), { routeQuestion, runCost }));
    if (set === 'quarantine') {
      // The streak counts across this run and the earlier ones listed in history (oldest first).
      const earlier = (sets[set].history || []).flatMap(l => readLog(l, root).filter(r => r.set === set).sort((a, b) => a.run - b.run));
      items = items.map(i => ({ ...i, streak: streakOf([...earlier.filter(r => r.case === i.id), ...byCase.get(i.id).sort((a, b) => a.run - b.run)]) }));
    }
    results.push(...items);
    const ran = rows.filter(r => !r.infra);
    models.push(...ran.map(r => metaOf(r).model)); judges.push(...ran.map(r => metaOf(r).judge_model));
    setInfo[set] = { log, ran_at: ranAtOf(log), judge_version: one(items.map(i => i.judge_version)), input_sha256: sets[set].input_sha256 ?? null,
      ...(sets[set].attestations?.length ? { attestations: sets[set].attestations } : {}), ...(sets[set].history?.length ? { history: sets[set].history } : {}),
      cases: items.length, runs: items.reduce((a, i) => a + i.runs, 0) };
  }
  if (offline) results.push(...offlineResults(root, routeQuestion));
  // The quarantine set is reported (statuses, streaks) but not counted in the published totals or rates.
  const counted = results.filter(r => r.set !== 'quarantine');
  const heldoutRan = Object.entries(setInfo).filter(([s]) => s.startsWith('heldout')).map(([, i]) => i.ran_at).sort();
  const summary = {
    ran_at: setInfo.regression?.ran_at ?? null, heldout_ran_at: heldoutRan[heldoutRan.length - 1] ?? null,
    model: one(models), judge_model: one(judges), judge_version: one(Object.values(setInfo).map(i => i.judge_version)),
    sets: setInfo, statuses: statusCounts(results),
    runs: counted.reduce((a, r) => a + r.runs, 0), passed: counted.reduce((a, r) => a + r.passed, 0),
    cases: counted.length, cases_passed: counted.filter(r => r.passed === r.runs).length,
    rates: evalRates(results),
  };
  return { summary, results };
}

export const writeResults = (out, root = ROOT) => writeFileSync(new URL('evals/results.json', root), JSON.stringify(out, null, 1) + '\n');

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
/** The hash a set's results currently vouch for: the one it ran with, or the end of its attestation chain. */
export const attestedHash = s => (s.attestations?.length ? s.attestations[s.attestations.length - 1].to : s.input_sha256);
/** A manifest with an attestation appended to every listed set whose inputs changed since its (attested) hash. */
export function attest(sets, which, reason, root = ROOT) {
  if (!reason || reason.length < 20) throw new Error('--reason must say what changed and why it cannot change a verdict');
  const out = structuredClone(sets);
  for (const set of which === 'all' ? Object.keys(out) : which.split(',')) {
    const now = inputHash(set, root), s = out[set];
    if (!s) throw new Error(`no set ${set}`);
    if (attestedHash(s) !== now) s.attestations = [...(s.attestations || []), { from: attestedHash(s), to: now, reason }];
  }
  return out;
}

if (isMain) {
  const at = process.argv.indexOf('--attest');
  const manifest = at > -1 ? attest(readJson('evals/results.json', ROOT).summary.sets, process.argv[at + 1], process.argv[process.argv.indexOf('--reason') + 1]) : null;
  const out = await buildResults(ROOT, manifest);
  writeResults(out);
  console.log(`wrote evals/results.json: ${Object.entries(out.summary.sets).map(([s, i]) => `${s} ${i.cases} cases/${i.runs} runs (${i.judge_version})`).join(', ')}`);
}
