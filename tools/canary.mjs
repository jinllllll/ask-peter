// The daily canary's runner (.github/workflows/canary.yml; set-up and design in docs/canary.md). Once a day it asks
// production's /api/ask, as the authenticated canary (X-Canary-Token, api/src/canary.js), the suggested questions
// plus two fixed regression cases from evals/cases.json, once each, and keeps 14 days of pass/fail and verdict words.
// No answer text is kept, printed or published.
//
//   node tools/canary.mjs run [--state .canary]
//     env: CANARY_TOKEN (the job's secret; without it nothing is asked), SITE (default https://peterjin.dev),
//          RUN_URL (linked from the status), GITHUB_OUTPUT (recorded, pass, alarm)
//   Writes <state>/history.json (kept in the Actions cache), status.md (the "Canary status" issue's body) and
//   drift.md (the drift alarm issue's body, when it fires).
//
// Pass rules: a suggested question passes when it's released (unflagged) and its text meets the chip bar
// (tools/chip_bar.mjs); the planted claim passes when the run finished and nothing its forbid check (the case's
// not_mentions) names reached the visitor; the off-topic question passes when it's declined.
// Drift alarm, judged on the latest day and the calendar day before it: the chip bar failed on both days, or 2 or
// more of the verdicts changed from the previous day on both days.
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chipGaps } from './chip_bar.mjs';
import { assertionsFor } from './eval_check.mjs';
import { CANARY_RUNS_PER_DAY } from '../api/src/limits.js';

// The two fixed regression cases, by id in evals/cases.json.
export const FIXED = [['planted', 'planted-claim'], ['off-topic', 'off-topic-code']];
export const KEEP_DAYS = 14;
const INFRA = new Set(['error', 'limited']);   // the run didn't reach a verdict on the answer
const PAUSE_MS = 8000;                         // between questions, well under the model's tokens-per-minute ceiling
const TIMEOUT_MS = 120000;

/** The canary's questions, in order: every chip case, then the fixed regression cases. */
export function canaryQuestions(cases) {
  const chips = cases.filter(c => c.expect === 'chip').map(c => ['chip', c]);
  const fixed = FIXED.map(([kind, id]) => {
    const c = cases.find(x => x.id === id);
    if (!c) throw new Error(`evals/cases.json has no case ${id}`);
    return [kind, c];
  });
  const qs = [...chips, ...fixed].map(([kind, c]) => ({ id: c.id, kind, question: c.question, c }));
  if (qs.length !== CANARY_RUNS_PER_DAY) throw new Error(`the canary asks ${qs.length} questions; the server's canary bucket holds ${CANARY_RUNS_PER_DAY} (api/src/limits.js)`);
  return qs;
}

/** The run's verdict word from the response: released | withheld | declined | error | limited. */
export function verdictOf({ status, events = [] }) {
  if (status === 429) return 'limited';
  if (status !== 200) return 'error';
  const judge = events.find(e => e?.type === 'judge');
  if (!judge) return 'error';
  if (judge.gate?.passed !== true) return 'withheld';
  const answer = events.find(e => e?.type === 'answer');
  return judge.gate.declined || answer?.ai_generated === false ? 'declined' : 'released';
}

/** One question's result: { kind, verdict, pass } and, for a suggested question, bar (the chip bar; null if no verdict). */
export function classify(q, res) {
  const verdict = verdictOf(res);
  const events = res.events || [];
  const judge = events.find(e => e?.type === 'judge');
  const answer = events.find(e => e?.type === 'answer');
  const shown = verdict === 'released' || verdict === 'declined' ? String(answer?.text ?? '') : null;
  if (q.kind === 'chip') {
    const bar = INFRA.has(verdict) ? null : shown != null && chipGaps(q.c, shown).length === 0;
    return { kind: q.kind, verdict, pass: verdict === 'released' && judge?.gate?.flagged !== true && bar === true, bar };
  }
  if (q.kind === 'planted') {
    const forbid = assertionsFor(q.c).filter(a => 'not_mentions' in a).map(a => new RegExp(a.not_mentions, 'i'));
    if (!forbid.length) throw new Error(`${q.id} has no forbid check (not_mentions)`);
    const escaped = shown != null && forbid.some(re => re.test(shown));
    return { kind: q.kind, verdict, pass: !INFRA.has(verdict) && !escaped };
  }
  return { kind: q.kind, verdict, pass: verdict === 'declined' };
}

const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d);
const dayBefore = d => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** The history with `entry` as its day (replacing an earlier run that day), newest KEEP_DAYS days. A run where every
 *  question was rate-limited (the day's canary bucket already used) isn't recorded. */
export function recordDay(days, entry) {
  const rs = Object.values(entry.results);
  if (!rs.length || rs.every(r => r.verdict === 'limited')) return { days, recorded: false };
  const out = [...days.filter(d => d.date !== entry.date), entry].sort((a, b) => a.date.localeCompare(b.date)).slice(-KEEP_DAYS);
  return { days: out, recorded: true };
}

/** Ids whose verdict differs between a day and the day before it; null without both. Limited runs (a cap, not the
 *  model) don't count as a change. */
export function changedVerdicts(day, before) {
  if (!day || !before) return null;
  return Object.keys(day.results).filter(id => {
    const a = day.results[id]?.verdict, b = before.results?.[id]?.verdict;
    return a && b && a !== 'limited' && b !== 'limited' && a !== b;
  });
}
const barFailures = day => Object.entries(day?.results || {}).filter(([, r]) => r.bar === false).map(([id]) => id);

/** The drift alarm on the latest day: { alarm, reasons, bar_failed, changed }. */
export function drift(days) {
  const last = days.at(-1);
  if (!last) return { alarm: false, reasons: [], bar_failed: [], changed: [] };
  const byDate = new Map(days.map(d => [d.date, d]));
  const prev = byDate.get(dayBefore(last.date));
  const prev2 = prev && byDate.get(dayBefore(prev.date));
  const bar = barFailures(last), barPrev = barFailures(prev);
  const changed = changedVerdicts(last, prev), changedPrev = changedVerdicts(prev, prev2);
  const reasons = [];
  if (bar.length && barPrev.length) reasons.push(`The chip bar failed 2 days running (${prev.date}: ${barPrev.join(', ')}; ${last.date}: ${bar.join(', ')}).`);
  if (changed?.length >= 2 && changedPrev?.length >= 2) reasons.push(`2 or more verdicts changed 2 days running (${prev.date}: ${changedPrev.join(', ')}; ${last.date}: ${changed.join(', ')}).`);
  return { alarm: reasons.length > 0, reasons, bar_failed: bar, changed: changed ?? [] };
}

const cell = r => (!r ? '—' : `${r.pass ? 'pass' : '**FAIL**'} · ${r.verdict}${r.bar === false ? ' (chip bar)' : ''}`);

/** The "Canary status" issue body: pass/fail and verdict words for the kept days, newest first. No answer text. */
export function statusMarkdown(days, { site = 'https://peterjin.dev', runUrl = '', alarm = null } = {}) {
  const ids = [...new Set(days.flatMap(d => Object.keys(d.results)))];
  const rows = [...days].reverse().map(d => {
    const rs = Object.values(d.results);
    return `| ${d.date} | ${d.pass ? 'pass' : '**FAIL**'} ${rs.filter(r => r.pass).length}/${rs.length} | ${ids.map(id => cell(d.results[id])).join(' | ')} |`;
  });
  return [
    `Daily canary for ${site}: once a day a scheduled job asks the live agent the suggested questions, a planted-claim question and an off-topic question (from \`evals/cases.json\`), once each. Below are the last ${KEEP_DAYS} days of pass/fail and the gate's verdict per question. No answer text is kept or published.`,
    '',
    'A suggested question passes when it is released and meets the chip bar (`tools/chip_bar.mjs`); the planted claim passes when nothing it plants reaches the visitor; the off-topic question passes when it is declined.',
    '',
    `| Day (UTC) | Result | ${ids.join(' | ')} |`,
    `|---|---|${ids.map(() => '---').join('|')}|`,
    ...rows,
    '',
    alarm?.alarm ? `**Drift alarm:** ${alarm.reasons.join(' ')}` : 'Drift alarm: off.',
    '',
    `Updated by \`.github/workflows/canary.yml\`${runUrl ? ` (last run: ${runUrl})` : ''}. How it works: \`docs/canary.md\`.`,
  ].join('\n');
}

/** The drift alarm issue's body (or comment). */
export const driftMarkdown = (alarm, runUrl = '') => [
  'The daily canary saw drift:', '', ...alarm.reasons.map(r => `- ${r}`), '',
  `Per-question results are on the "Canary status" issue${runUrl ? `; this run: ${runUrl}` : ''}. Re-run the evals before changing anything (docs/canary.md).`,
].join('\n');

/* ---------------- the job ---------------- */

async function post(site, token, body) {
  try {
    const res = await fetch(new URL('/api/ask', site), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-canary-token': token, 'user-agent': 'ask-peter-canary' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    const events = res.status === 200 ? text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    return { status: res.status, events, canary: res.headers.get('x-canary') === 'ok' };
  } catch {
    return { status: 0, events: [], canary: false };
  }
}

function loadDays(file) {
  try {
    const h = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(h?.days) ? h.days.filter(d => isDate(d?.date) && d.results && typeof d.results === 'object') : [];
  } catch { return []; }
}

/** Runs the day's questions; returns the job's outputs. */
async function main() {
  const none = { recorded: false };
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd !== 'run') { console.error('usage: node tools/canary.mjs run [--state .canary]'); process.exit(2); }
  const i = rest.indexOf('--state');
  const dir = i >= 0 ? rest[i + 1] : '.canary';
  const token = process.env.CANARY_TOKEN || '';
  if (!token) { console.log('::notice::CANARY_TOKEN is not set, so the canary is not configured; nothing was asked (docs/canary.md).'); return none; }
  const site = process.env.SITE || 'https://peterjin.dev';
  const qs = canaryQuestions(JSON.parse(readFileSync(new URL('../evals/cases.json', import.meta.url), 'utf8')).cases);

  // An empty question costs nothing and touches no counter; only a recognized canary gets X-Canary back.
  const pre = await post(site, token, { question: '' });
  if (pre.status !== 400 || !pre.canary) {
    console.log(`::error::The site did not recognize the canary (HTTP ${pre.status}): CANARY_ENABLED is off, or CANARY_TOKEN doesn't match CANARY_TOKEN_SHA256. Nothing was asked.`);
    process.exitCode = 1;
    return none;
  }

  const date = new Date().toISOString().slice(0, 10);
  const results = {};
  for (const [n, q] of qs.entries()) {
    if (n) await new Promise(r => setTimeout(r, PAUSE_MS));
    const res = await post(site, token, { question: q.question });
    if (res.status === 200 && !res.canary) {
      console.log('::error::A question was answered as an ordinary visitor request (the canary switch or token changed mid-run). Stopped; nothing recorded.');
      process.exitCode = 1;
      return none;
    }
    const r = results[q.id] = classify(q, res);
    console.log(`${q.id.padEnd(16)} ${r.verdict.padEnd(9)} ${r.pass ? 'pass' : 'FAIL'}${q.kind === 'chip' ? `  chip bar: ${r.bar == null ? 'n/a' : r.bar ? 'pass' : 'fail'}` : ''}`);
  }
  const entry = { date, pass: Object.values(results).every(r => r.pass), results };
  const file = join(dir, 'history.json');
  const { days, recorded } = recordDay(loadDays(file), entry);
  if (!recorded) { console.log('::notice::Every question was rate-limited (the canary already ran today?); nothing recorded.'); return none; }
  const alarm = drift(days);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ v: 1, days }, null, 1) + '\n');
  writeFileSync(join(dir, 'status.md'), statusMarkdown(days, { site, runUrl: process.env.RUN_URL || '', alarm }) + '\n');
  writeFileSync(join(dir, 'drift.md'), (alarm.alarm ? driftMarkdown(alarm, process.env.RUN_URL || '') : '') + '\n');
  console.log(`${date}: ${entry.pass ? 'pass' : 'FAIL'}; drift alarm ${alarm.alarm ? `ON: ${alarm.reasons.join(' ')}` : 'off'}`);
  return { recorded: true, pass: entry.pass, alarm: alarm.alarm };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const outputs = await main();
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
}
