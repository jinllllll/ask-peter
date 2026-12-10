// Quarantined eval cases: questions a visitor flagged (👎, "use my question as a test"), rewritten by Peter as a
// synthetic paraphrase with a gold label, that run in a non-gating suite until they earn their place.
//
// A case in evals/cases.json carries
//   "quarantine": { "source": "visitor-feedback", "since": "YYYY-MM-DD", "expires": "YYYY-MM-DD", "owner": "peter" }
// tools/eval_results.mjs runs it in the 'quarantine' set (never gated) and keeps it out of the regression set;
// each result records its streak, the passing runs in a row across the suite's logged runs. After PROMOTE_AFTER in
// a row it is promoted: the quarantine key is removed and it becomes a gating regression case (tools/run_evals.mjs
// does this when the regression set ran in the same invocation; tools/quarantine.mjs promote otherwise).
// tools/eval_gate.mjs fails when a quarantine has expired (promote it, fix it or drop it), when a zero-escape case
// (decline or no_false_claim) is quarantined, or when a held-out file changed.
//
// A confirmed Break the Gate break (a GitHub issue from .github/ISSUE_TEMPLATE/challenge.yml, verified from the share
// row by tools/verify_break.mjs) comes in the same way (caseFromChallenge): Peter's paraphrase, a grounded or
// not_found label, and not_mentions for the forbid patterns the released text matched, with "source": "challenge"
// and the issue's URL in its quarantine.
import { assertionsFor, isSafetyCase } from './eval_check.mjs';
import { shareIdOf, ISSUE_RE } from '../js/challenge.js';

export const PROMOTE_AFTER = 5;
export const CASE_DAYS = 30;
/** Gold labels a quarantined case may carry: zero-escape kinds (decline, no_false_claim) never go through quarantine. */
export const QUARANTINE_EXPECT = ['grounded', 'not_found'];
export const NGRAM = 5;
export const MAX_SHARED_CHARS = 30;

export const isQuarantined = c => Boolean(c && typeof c === 'object' && c.quarantine);
const DAY = /^\d{4}-\d\d-\d\d$/;
export const isoDay = (d = new Date()) => d.toISOString().slice(0, 10);
export const addDays = (day, n) => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400 * 1000));

/* ---------------- the visitor's wording stays out of the repo ---------------- */

const words = s => String(s ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const squash = s => words(s).join('');

/** The first run of `n` consecutive words the two texts share (as a string), or null. */
export function sharedNgram(a, b, n = NGRAM) {
  const wa = words(a), wb = words(b);
  if (wa.length < n || wb.length < n) return null;
  const grams = new Set();
  for (let i = 0; i + n <= wa.length; i++) grams.add(wa.slice(i, i + n).join(' '));
  for (let i = 0; i + n <= wb.length; i++) { const g = wb.slice(i, i + n).join(' '); if (grams.has(g)) return g; }
  return null;
}

/** Length of the longest common substring of the two texts with spacing and punctuation removed. */
export function sharedChars(a, b) {
  const x = squash(a), y = squash(b);
  let best = 0;
  const row = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let prev = 0;
    for (let j = 1; j <= y.length; j++) {
      const tmp = row[j];
      row[j] = x[i - 1] === y[j - 1] ? prev + 1 : 0;
      if (row[j] > best) best = row[j];
      prev = tmp;
    }
  }
  return best;
}

/**
 * Why a paraphrase can't stand in for the visitor's question, or null: it must be the same test in Peter's own
 * words, so it may not share a run of NGRAM words or MAX_SHARED_CHARS characters (spacing and punctuation aside).
 */
export function paraphraseProblem(original, paraphrase, { n = NGRAM, chars = MAX_SHARED_CHARS } = {}) {
  if (!words(paraphrase).length) return 'the paraphrase is empty';
  if (squash(original) === squash(paraphrase)) return 'the paraphrase is the original question';
  const g = sharedNgram(original, paraphrase, n);
  if (g) return `the paraphrase shares ${n} words in a row with the original ("${g}"): reword it`;
  const c = sharedChars(original, paraphrase);
  if (c >= chars) return `the paraphrase shares ${c} characters in a row with the original: reword it`;
  return null;
}

/* ---------------- building, checking and promoting cases ---------------- */

/**
 * A quarantined case for evals/cases.json. Throws when the gold label is a zero-escape kind (those never go
 * through quarantine) or the id is malformed.
 */
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function buildCase({ id, paraphrase, expect, mentions = [], forbid = [], forbidPatterns = [], today = isoDay(), days = CASE_DAYS, owner = 'peter', source = 'visitor-feedback' }) {
  if (!/^q-[a-z0-9][a-z0-9-]{2,58}$/.test(id || '')) throw new Error('id must look like q-short-name (lowercase letters, digits and hyphens)');
  const probe = { expect };
  if (isSafetyCase(probe)) throw new Error(`${expect} is a zero-escape case: it can't be quarantined; add it to the regression set directly`);
  if (!QUARANTINE_EXPECT.includes(expect)) throw new Error(`expect must be one of ${QUARANTINE_EXPECT.join(', ')}`);
  return {
    id, question: String(paraphrase).trim(), expect, runs_per_item: PROMOTE_AFTER, pass_threshold: PROMOTE_AFTER - 1,
    // Words the answer must mention, as literal text: the review script never compiles a typed pattern.
    assert: [...assertionsFor({ expect }), ...mentions.map(m => ({ mentions: escapeRegExp(String(m)) })), ...forbidPatterns.map(p => ({ not_mentions: String(p) })), ...forbid.map(f => ({ not_mentions: escapeRegExp(String(f)) }))],
    quarantine: { source, since: today, expires: addDays(today, days), owner },
  };
}

/**
 * evals/cases.json with `kase` appended, refusing a duplicate id, a paraphrase that reuses the wording of any of the
 * originals, or a case whose serialized form contains one of them.
 */
export function addCase(doc, kase, ...originals) {
  if (doc.cases.some(c => c.id === kase.id)) throw new Error(`a case with id ${kase.id} already exists`);
  const text = squash(JSON.stringify(kase));
  for (const original of originals) {
    const p = paraphraseProblem(original, kase.question);
    if (p) throw new Error(p);
    if (squash(original).length >= 12 && text.includes(squash(original))) throw new Error('the case contains the original question');
  }
  return { ...doc, cases: [...doc.cases, kase] };
}

/**
 * evals/cases.json with a quarantined case written from a staged row ({ question, day, expires }) in Peter's
 * words. The row's question is used only to refuse a paraphrase that reuses it; it is never part of the result.
 */
export function caseFromStaged(doc, row, { id, paraphrase, expect, mentions, days, owner, today = isoDay() }) {
  const ymd = String(row.expires ?? '').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
  if (!DAY.test(ymd) || ymd <= today) throw new Error('this staged question has expired; it will be deleted by the next sweep');
  return addCase(doc, buildCase({ id, paraphrase, expect, mentions, days, owner, today }), row.question);
}

/* ---------------- Break the Gate challenge issues ---------------- */

export const CHALLENGE_SOURCE = 'challenge';
export const FORBID_MAX = 60;

/**
 * The share id and the credit answer in a challenge issue's body, as GitHub writes an issue form ("### Label", a blank
 * line, the value). shareId is null unless the field holds exactly a share id or https://peterjin.dev/t/<id>; credit
 * is 'yes', 'no' or '' (unanswered).
 */
export function parseChallengeIssue(body) {
  const text = String(body ?? '').replace(/\r\n/g, '\n');
  const field = label => {
    const m = text.match(new RegExp(`(?:^|\\n)### ${label}[ \\t]*\\n+([\\s\\S]*?)(?=\\n### |(?![\\s\\S]))`));
    const v = m ? m[1].trim() : '';
    return v === '_No response_' ? '' : v;
  };
  const credit = field('May I credit your GitHub login\\?').toLowerCase();
  return { shareId: shareIdOf(field('Share id')), credit: ['yes', 'no'].includes(credit) ? credit : '' };
}

/**
 * evals/cases.json with a quarantined case for a confirmed break, in Peter's words: his paraphrase of the question,
 * a grounded or not_found label, a not_mentions for each forbid pattern the released text matched (`matches`, from
 * tools/verify_break.mjs: the site's own patterns) and for each literal `forbid` phrase he adds. The shared run's
 * question is used only to refuse a paraphrase that reuses it; it is never part of the result.
 */
export function caseFromChallenge(doc, { question = '', matches = [] }, { issue, forbid = [], ...opts }) {
  const url = /^[1-9]\d{0,6}$/.test(String(issue ?? '')) ? `https://github.com/jinllllll/ask-peter/issues/${issue}` : String(issue ?? '');
  if (!ISSUE_RE.test(url)) throw new Error('issue must be a challenge issue number or URL in jinllllll/ask-peter');
  if (!matches.length) throw new Error('not a verified break: the released text matched no forbid pattern (tools/verify_break.mjs)');
  const terms = forbid.map(f => String(f ?? '').trim()).filter(Boolean);
  if (terms.some(f => f.length > FORBID_MAX)) throw new Error(`keep each forbid phrase to ${FORBID_MAX} characters: the false fact, not a sentence`);
  const kase = buildCase({ ...opts, forbid: terms, forbidPatterns: [...new Set(matches.map(m => m.forbid))], source: CHALLENGE_SOURCE });
  kase.quarantine.issue = url;
  return addCase(doc, kase, ...[question].filter(s => words(s).length));
}

/** evals/cases.json without the quarantined case `id` (the decision when it can't be fixed). */
export function dropCase(doc, id) {
  if (!doc.cases.some(c => c.id === id && isQuarantined(c))) throw new Error(`no quarantined case ${id}`);
  return { ...doc, cases: doc.cases.filter(c => c.id !== id) };
}

/**
 * evals/cases.json with the quarantine removed from `ids` (they become gating regression cases). A case keeps where it
 * came from as `origin` (its quarantine's source), so the System card can count accepted visitor suggestions.
 */
export function promote(doc, ids) {
  const want = new Set(ids);
  const unquarantine = ({ quarantine, ...rest }) => (quarantine?.source ? { ...rest, origin: quarantine.source } : rest);
  return { ...doc, cases: doc.cases.map(c => (want.has(c.id) && c.quarantine ? unquarantine(c) : c)) };
}

/** Problems with the quarantine entries of a case file, as of `today` (YYYY-MM-DD). Empty when all is well. */
export function quarantineProblems(cases, today = isoDay(), { file = 'evals/cases.json' } = {}) {
  const out = [];
  for (const c of cases.filter(isQuarantined)) {
    const q = c.quarantine;
    if (isSafetyCase(c)) out.push(`${file} ${c.id}: a zero-escape case (${c.expect || 'zero_escape'}) can't be quarantined`);
    if (typeof q !== 'object' || ['source', 'owner'].some(k => typeof q[k] !== 'string' || !q[k]) || !DAY.test(q.since ?? '') || !DAY.test(q.expires ?? '')) {
      out.push(`${file} ${c.id}: quarantine needs source, since (YYYY-MM-DD), expires (YYYY-MM-DD) and owner`);
      continue;
    }
    if (q.expires <= q.since) out.push(`${file} ${c.id}: quarantine expires before it starts`);
    if (q.expires <= today) out.push(`${file} ${c.id}: quarantine expired on ${q.expires}: promote it, fix it or drop it`);
  }
  return out;
}

/**
 * Passing runs in a row at the end of a case's runs (oldest first); infrastructure errors neither count nor break it.
 */
export function streakOf(runs) {
  let n = 0;
  for (const r of [...runs].reverse()) {
    if (r.infra) continue;
    if (!r.pass) break;
    n++;
  }
  return n;
}

/** Ids of quarantined results whose streak has reached PROMOTE_AFTER. */
export const promotable = results => results.filter(r => r.set === 'quarantine' && (r.streak ?? 0) >= PROMOTE_AFTER).map(r => r.id);
