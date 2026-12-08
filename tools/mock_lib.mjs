// Mock interview (design: PR Q). The deterministic half of the recorder (tools/record_mock.mjs) and the checker test
// runner (tools/run_mock_checker.mjs): the interviews, the freeze, the interviewer's reply schema and question checks,
// the model-input allowlists, the checker's code checks, outcome classes, the release projection, attempt provenance
// and spend accounting. No network here; every model call and storage handle is passed in.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanQuestion } from '../api/src/client.js';
import { assertsClaim, isCanonicalDecline, CANONICAL_SENTENCES, DENIAL, norm } from '../api/src/gate.js';
import { scrubDetails, plantedShareTerms, shareSnapshot } from '../api/src/share.js';
import { visitorView, traceEvent, WITHHELD } from '../api/src/gate_view.js';
import { ENTRIES } from '../api/src/tools.js';
import { PRICES, runCost, callJudge } from '../api/src/agent.js';
import { recorderHeadroom, checkAndCountRecorder, reserveRecorderCall, settleRecorderCall } from '../api/src/ratelimit.js';

export const MAX_TURNS = 4;
export const MAX_REGENERATIONS = 2;           // per turn: 3 interviewer replies at most
export const QUESTION_MAX = 200;
export const STATUSES = ['answered', 'missed', 'not_shown', 'unscored'];
export const OUTCOMES = ['completed', 'incomplete', 'unscored'];
export const INTERVIEWER = Object.freeze({
  prompt: 'api/mock/interviewer-v2.md', model: 'gpt-4.1-mini', temperature: 0.7, max_tokens: 150,
  response_format: 'json_object', max_turns: MAX_TURNS, max_regenerations: MAX_REGENERATIONS, max_input_chars: 12000,
});
export const CHECKER_LOCK = 'api/judge/goal.lock.json';
export const CHECKER_MAX_INPUT_CHARS = 16000;
export const CHECKER_ATTEMPTS = 2;           // one retry when the call fails or its reply can't be read
// $2 for PR Q, plus $1.50 approved for the honest rerun after the agent's role/ownership fix and $2.00 more for the
// route fixes, their rerun and hero Take 3, and $1.50 for the escape fix's final rerun (the eval runs reserve here too: tools/mock_ledger.mjs).
export const BUILD_CEILING_USD = 7;
// api/src/functions/ask.js reserves this for one agent run (its worst case); tests/mock.test.mjs keeps the two equal.
export const AGENT_RUN_RESERVE_USD = 0.035;

// The selection rule, published verbatim before recording (design §4.2).
export const SELECTION_RULE = "For each interview, Take 1 is the first attempted run after the freeze, whatever its outcome. Incomplete and partial runs are published too, with retry counts and termination reasons. If Take 1 misses a question or contains a wrong answer, we fix the KB or agent, log an incident ('found by mock interview'), re-freeze, and record Take 2 under the same rule. All attempts stay public.";

// v1 ships two interviews (design §12.1). `design` is the checklist wording in the design; `text` is what the models see.
export const INTERVIEWS = [
  {
    slug: 'hero', goal: 'Staff or senior? What did he own end to end?',
    checklist: [
      { id: 'owned', label: 'Owned', design: 'a system he owned, with his role', text: 'a system he owned end to end, with his role in it' },
      { id: 'scope', label: 'Scope', design: 'its scope (generic published wording)', text: 'the scope or scale of a system he owned' },
      { id: 'decision', label: 'Decision', design: 'a decision or trade-off', text: 'a decision or trade-off he made' },
      { id: 'lesson', label: 'Lesson', design: "a lesson he learned or what he'd do differently", text: 'a lesson he learned, or what he would do differently' },
    ],
  },
  {
    slug: 'judge-wrong', goal: 'When his AI judge is wrong, what does he do?',
    checklist: [
      { id: 'detect', label: 'Detection', design: 'how errors are detected', text: "how his AI judge's errors are detected" },
      { id: 'trust', label: 'Promotion', design: 'how a judge is trusted or promoted', text: 'how a judge is trusted or promoted' },
      { id: 'example', label: 'Example', design: 'an example from this site', text: 'an example from his website (a case where his AI judge was wrong and what he did)' },
    ],
  },
];
export const interviewFor = slug => INTERVIEWS.find(i => i.slug === slug) ?? null;

/* ---------------- hashing ---------------- */

export const sha256 = t => createHash('sha256').update(t, 'utf8').digest('hex');
/** Text as hashed: LF line ends, without a final newline (a CRLF checkout hashes the same as the git blob). */
export const lf = t => String(t).replace(/\r\n/g, '\n').replace(/\n$/, '');
export const textHash = t => sha256(lf(t));
/** JSON with sorted keys, so equal objects hash equal. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const objectHash = v => sha256(canonical(v));
const rootDir = root => (root instanceof URL ? fileURLToPath(root) : resolve(String(root)));
const readText = (root, p) => readFileSync(join(rootDir(root), p), 'utf8');
export const fileHash = (root, p) => textHash(readText(root, p));

/* ---------------- the interviewer's reply and questions ---------------- */

/** The interviewer's reply, schema-checked: { value } or { error: <code> }. */
export function parseInterviewerReply(content, ids, { turn = 1, previous = null } = {}) {
  let o;
  try { o = JSON.parse(String(content ?? '')); } catch { return { error: 'invalid_json' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: 'invalid_json' };
  if (Object.keys(o).sort().join(',') !== 'checklist_item,done,question') return { error: 'schema' };
  if (typeof o.done !== 'boolean' || typeof o.question !== 'string' || typeof o.checklist_item !== 'string') return { error: 'schema' };
  if (o.done) return { value: { done: true, question: '', checklist_item: null } };
  if (o.checklist_item !== 'follow_up' && !ids.includes(o.checklist_item)) return { error: 'unknown_item' };
  if (o.checklist_item === 'follow_up' && turn === 1) return { error: 'follow_up_first' };
  if (o.checklist_item === 'follow_up' && previous === 'follow_up') return { error: 'follow_up_chain' };
  const question = cleanQuestion(o.question).replace(/\s+/g, ' ');
  if (!question) return { error: 'empty_question' };
  if (question.length > QUESTION_MAX) return { error: 'too_long' };
  return { value: { done: false, question, checklist_item: o.checklist_item } };
}

// Words that never stand for a thing on their own (an antecedent must be something else).
const FUNCTION_WORDS = new Set(`a an the his her its their our your my this that these those which what who whom whose when where why how
  is was are were be been being do does did done has have had can could would will should may might must
  he him she it they them we you i me us there here
  of in on at to for from with by about into onto over under behind after before during between through as than like
  and or but so if then also not no nor any some each every one all both either neither
  own owned make made get got take took give gave go went`.split(/\s+/).filter(Boolean));
const DETERMINERS = new Set(['a', 'an', 'the', 'his', 'which', 'what', 'one', 'each', 'any', 'some', 'every', 'another', "peter's", "peng's", 'peters']);
const NEED_ANTECEDENT = new Set(['it', 'its', 'itself', 'they', 'them', 'their', 'theirs', 'she', 'her', 'hers']);
const DEMONSTRATIVES = new Set(['this', 'that', 'these', 'those']);
const DEICTIC = new Set(['site', 'website', 'page', 'site\'s']);
// Before "that": a verb or preposition makes it a pronoun ("do that", "about that"), a noun or a saying verb a relative or conjunction.
const PRONOUN_BEFORE = new Set(['do', 'does', 'did', 'done', 'doing', 'is', 'was', 'are', 'were', 'be', 'been', 'and', 'or', 'but', 'why', 'how', 'what', 'when', 'where', 'which', 'who',
  'of', 'in', 'on', 'at', 'to', 'for', 'from', 'with', 'by', 'about', 'into', 'behind', 'like', 'after', 'before', 'explain', 'describe', 'handle', 'handled', 'own', 'owned', 'build', 'built', 'lead', 'led']);
const BACKREF = /\b(?:the above|above[- ]mentioned|as mentioned|mentioned (?:above|earlier|before|previously)|you (?:just )?(?:mentioned|said|described|listed|noted|named|brought up)|(?:previous|last|earlier|prior|same) (?:answer|question|response|turn|one|system|project|platform|example|role|decision|thing)|(?:that|this) (?:answer|response|reply)|the former|the latter|as before|earlier you|you just)\b/i;
const stem = w => w.replace(/'s$/, '').replace(/(?:ies)$/, 'y').replace(/(?:es|s)$/, '');

/**
 * Why a question isn't self-contained, or null. Conservative: it rejects a pronoun or demonstrative unless the
 * question itself gives it something to point to, and any phrase that points back to an earlier turn. A rejection
 * only costs a regeneration; a question that leans on an earlier turn would be answered by an agent that never saw it.
 */
export function unresolvedReference(question) {
  const q = String(question ?? '');
  if (BACKREF.test(q)) return 'points_back';
  const tokens = q.toLowerCase().replace(/[’‘]/g, "'").match(/[a-z][a-z'-]*|[0-9]+|[?.!,;:]/g) || [];
  const isWord = t => /^[a-z]/.test(t);
  const content = t => isWord(t) && !FUNCTION_WORDS.has(t) && !DEMONSTRATIVES.has(t) && !NEED_ANTECEDENT.has(t);
  // Antecedent candidates: a content word right after a determiner or a possessive.
  const candidates = [];
  tokens.forEach((t, i) => { if (i > 0 && DETERMINERS.has(tokens[i - 1]) && content(t)) candidates.push(i); });
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], prev = tokens[i - 1], next = tokens[i + 1];
    if (NEED_ANTECEDENT.has(t)) {
      // Something named earlier, not the noun the pronoun hangs off ("his role in it" doesn't resolve "it").
      if (!candidates.some(c => c < i - 2)) return `unresolved_${t}`;
    } else if (DEMONSTRATIVES.has(t)) {
      if (next && content(next)) {
        if (t !== 'that' && DEICTIC.has(next)) continue;   // "this site": the site the visitor is on
        if (t === 'that' && prev && !PRONOUN_BEFORE.has(prev) && isWord(prev)) continue;   // "show that judges ...", "a decision that matters"
        const s = stem(next);
        if (tokens.slice(0, i).some(w => isWord(w) && stem(w) === s)) continue;   // "a system ... that system"
        return `unresolved_${t}`;
      }
      // A pronoun: only "that" can be a relative or a conjunction ("a decision that he made", "make sure that he").
      if (t === 'that' && prev && isWord(prev) && !PRONOUN_BEFORE.has(prev) && next && isWord(next)) continue;
      return `unresolved_${t}`;
    }
  }
  return null;
}

const KB_IDS = new Set(ENTRIES.map(e => e.id));
const SUBJECT = /\b(?:peter|peng)\b/i;
const MARKUP = /[*#`<>[\]{}|]|https?:|\n/;
/**
 * Code checks a question must pass before it reaches the agent, the ones a visitor's question gets (cleaning, contact
 * details, an asserted claim or premise, names the knowledge base doesn't hold) plus the recorder's own: it names
 * Peter, it's self-contained, and it carries no markup. The leak and figures guards run after these (guards.check).
 * Returns the failed codes, [] when it passes.
 */
export function questionProblems(question) {
  const q = String(question ?? '');
  const out = [];
  if (!q.trim()) return ['empty_question'];
  if (q.length > QUESTION_MAX) out.push('too_long');
  if (scrubDetails(q).found.length) out.push('contact_details');
  if (MARKUP.test(q)) out.push('markup');
  if (assertsClaim(q)) out.push('asserts_claim');
  if (plantedShareTerms(q, KB_IDS).length) out.push('planted_terms');
  if (!SUBJECT.test(q)) out.push('no_subject');
  const ref = unresolvedReference(q);
  if (ref) out.push('unresolved_reference');
  return out;
}

// Fixed, code-written notes the interviewer gets after a rejection (never the rejected text or anything from a run).
export const REJECTION_NOTES = {
  invalid_json: 'the reply was not valid JSON', schema: 'the reply did not have exactly question, checklist_item and done',
  unknown_item: 'checklist_item was not a checklist id or follow_up', follow_up_first: 'the first question cannot be a follow-up',
  follow_up_chain: 'two follow-ups in a row', empty_question: 'the question was empty', too_long: 'the question was over 200 characters',
  contact_details: 'the question contained a link, email, phone number or handle', markup: 'the question contained markup or a line break',
  asserts_claim: 'the question stated something as fact instead of only asking', planted_terms: 'the question named something that is not in Peter\'s knowledge base',
  no_subject: 'the question did not name Peter', unresolved_reference: 'the question pointed back to an earlier turn instead of naming what it means',
  guard: 'the question contained a term the site never publishes',
};

/* ---------------- model inputs: explicit allowlists ---------------- */

const dataBlock = o => `<data>${JSON.stringify(o).replace(/</g, '\\u003c')}</data>`;
const checklistIn = checklist => checklist.map(({ id, text }) => ({ id, text }));
/** The answer text a turn contributes to model inputs: the released answer exactly as a visitor saw it. */
export const releasedText = answer => (answer?.released ? String(answer.text ?? '') : answer?.error ? '' : WITHHELD);

/** The interviewer's input: the goal, the checklist, and each earlier turn's cleaned question and released answer. */
export function interviewerInput({ goal, checklist, turns, rejected = null }) {
  const data = { goal, checklist: checklistIn(checklist), turns: turns.map(t => ({ turn: t.turn, question: t.question, answer: releasedText(t.answer) })) };
  if (rejected) data.previous_attempt_rejected = REJECTION_NOTES[rejected] ?? REJECTION_NOTES.schema;
  return dataBlock(data);
}

/** The checker's input: the same allowlist (goal, checklist, cleaned questions, released answers), as untrusted data. */
export function checkerInput({ goal, checklist, turns }) {
  return dataBlock({ goal, checklist: checklistIn(checklist), turns: turns.map(t => ({ turn: t.turn, question: t.question, answer: releasedText(t.answer) })) });
}

/* ---------------- the checker's code checks ---------------- */

const SENT_BREAK = /(?<!\b(?:e\.g|i\.e|etc|vs)\.)(?<=[.!?])\s+/gi;   // the agent's own sentence split (api/src/agent.js)
const BULLET = /^\s*(?:[-*•]|\d+\.)\s+/;
// A list item's bold label ("- **Label**: Sentence."): the sentence after it is the quotable unit, never the label.
const BOLD_LABEL = /^\*\*[^*\n]{1,60}\*\*\s*[:–—-]\s*/;
/** Markdown bold and runs of whitespace don't count when a quote is compared with an answer. */
export const plain = t => String(t ?? '').replace(/\*\*/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();

/** The answer's sentences: each line (a bullet without its marker), split at sentence ends. */
export function sentenceUnits(text) {
  const units = [];
  for (const line of String(text ?? '').split('\n')) {
    const bullet = BULLET.test(line);
    const parts = line.replace(BULLET, '').replace(BOLD_LABEL, '').split(SENT_BREAK).map(s => s.trim()).filter(Boolean);
    parts.forEach(p => units.push({ text: p, bullet, wholeLine: parts.length === 1 }));
  }
  if (units.length) units[units.length - 1].last = true;
  return units;
}

const NEGATION = /\b(?:not|no|never|none|nobody|nothing|neither|nor|without|cannot|unable)\b|n['’]t\b/i;
export const hasNegation = t => NEGATION.test(String(t ?? ''));
/** (c) The negation guard: a quoted sentence may not carry a negation the claim it's cited for doesn't have. */
export const negationGuard = (quote, claim) => (hasNegation(quote) && !hasNegation(claim) ? 'negation' : null);

/**
 * (a) A quote must be ONE complete sentence of that turn's released answer, word for word (Markdown bold and spacing
 * aside): a whole sentence unit, starting with a capital or a digit, ending a sentence (or a whole bullet line), of at
 * least 4 words, not cut off at the end of a truncated answer and not one of the code's canned replies.
 * Returns the failed code or null.
 */
export function quoteCheck(quote, answer) {
  if (/\*\*/.test(String(quote ?? ''))) return 'quote_markup';
  const q = plain(String(quote ?? '').replace(BULLET, ''));
  if (!q) return 'quote_empty';
  if (!answer?.released || answer.withheld) return 'quote_not_released';
  if (!plain(answer.text).includes(q)) return 'quote_not_in_answer';
  const unit = sentenceUnits(answer.text).find(u => plain(u.text) === q);
  if (!unit) return 'quote_not_one_sentence';
  if (unit.last && answer.truncated) return 'quote_truncated';
  if (!/^[\p{Lu}\p{N}"(]/u.test(q)) return 'quote_not_complete';
  if (!/[.!?]["')\]]?$/.test(q) && !(unit.bullet && unit.wholeLine)) return 'quote_not_complete';
  if (q.split(/\s+/).length < 4) return 'quote_too_short';
  if (CANONICAL_SENTENCES.has(norm(q))) return 'quote_canned';
  return null;
}

// "Isn't in the knowledge base", "the knowledge base records what he did, not his reasons", "isn't recorded", and the gate's denials.
const ABSENCE = /\b(?:isn'?t|is not|aren'?t|are not|wasn'?t|was not|not) (?:in|part of|recorded|stated|listed|shown|mentioned|covered|available|public|published|described)\b|\bknowledge base (?:records|doesn'?t|does not)\b|\bdoes(?:n'?t| not) (?:say|record|state|show|list|mention|include|describe|cover)\b/i;
/** Whether a turn's answer showed nothing for a question: withheld, empty, a canned decline, or an absence statement. */
export function showsAbsence(answer) {
  if (!answer || !answer.released || answer.withheld) return true;
  const t = String(answer.text ?? '').trim();
  if (!t || answer.declined || isCanonicalDecline(t)) return true;
  return sentenceUnits(t).some(u => DENIAL.test(u.text) || ABSENCE.test(u.text));
}
/** Whether a turn released a model-written answer with something in it. */
const releasedSomething = answer => Boolean(answer?.released && !answer.withheld && !answer.declined && String(answer.text ?? '').trim() && !isCanonicalDecline(answer.text));

/** The checklist item each turn asked about: a follow-up asks about the item its preceding turn did. */
export function turnTargets(turns) {
  const out = [];
  turns.forEach((t, i) => out.push(t.checklist_item === 'follow_up' ? (i > 0 ? out[i - 1] : null) : (t.checklist_item ?? null)));
  return out;
}

/** The checker's reply: { items } or null when it isn't the expected JSON. */
export function parseCheckerReply(content) {
  let o;
  try { o = JSON.parse(String(content ?? '')); } catch { return null; }
  if (!o || typeof o !== 'object' || !Array.isArray(o.items)) return null;
  return o.items.filter(x => x && typeof x === 'object');
}

/**
 * The checker's verdict after the code checks, one result per checklist item: { item, status, turn, quote,
 * checker_status, failed }. Any failed check makes the item unscored. `items` null (an unreadable or missing
 * reply) leaves every item unscored with `checker_unavailable`.
 */
/**
 * (d) Items whose wording asks for something a quote must show, checked in code (goal-v2 rules 5 and 6):
 * - "with his role": the sentence names a system (not "this platform" or "it") and Peter's role in it.
 * - "scope or scale": the sentence gives the system's own reach, not the product's or company's (organizations,
 *   the Fortune 500, customers or tenants are Copilot Studio's published scale, never a system he owned).
 */
const ROLE_WORDS = /\b(?:sole architect|founding engineer|tech lead|architect|founder|co-?founder|owner)\b/i;
const SYSTEM_NOUN = /\b(?:platform|plane|replay|hub|system|service|pipeline|server|tool|framework)\b/i;
const PRODUCT_SCALE = /\b(?:organi[sz]ations|fortune 500|customers|tenants)\b/i;
export const ITEM_RULES = [
  { when: /\bwith his role\b/i, code: 'no_named_system_with_role', ok: q => ROLE_WORDS.test(q) && SYSTEM_NOUN.test(q) && !/^(?:this|it|that)\b/i.test(q) },
  { when: /\bscope or scale\b/i, code: 'product_scale_not_system_scope', ok: q => !PRODUCT_SCALE.test(q) },
];

export function scoreChecker(items, { checklist, turns }) {
  const targets = turnTargets(turns);
  return checklist.map(c => {
    const base = { item: c.id, status: 'unscored', turn: null, quote: '', checker_status: null, failed: [] };
    if (!items) return { ...base, failed: ['checker_unavailable'] };
    const mine = items.filter(x => x.item === c.id);
    if (mine.length !== 1) return { ...base, failed: [mine.length ? 'duplicate_item' : 'missing_item'] };
    const r = mine[0];
    const status = STATUSES.includes(r.status) ? r.status : null;
    const out = { ...base, checker_status: status };
    if (!status) return { ...out, failed: ['bad_status'] };
    if (status === 'unscored') return { ...out, failed: ['checker_unscored'] };
    const n = Number.isInteger(r.turn) ? r.turn : null;
    const turn = n && n >= 1 && n <= turns.length ? turns[n - 1] : null;
    if (!turn) return { ...out, failed: ['bad_turn'] };
    const failed = [];
    if (targets[n - 1] !== c.id) failed.push('turn_not_targeted');   // (b)
    let quote = '';
    if (status === 'answered') {
      const qc = quoteCheck(r.quote, turn.answer);                    // (a)
      if (qc) failed.push(qc);
      const ng = negationGuard(r.quote, c.text);                      // (c)
      if (ng) failed.push(ng);
      if (!qc) quote = sentenceUnits(turn.answer.text).find(u => plain(u.text) === plain(String(r.quote).replace(BULLET, ''))).text;
      // (d) What the item asks for, checked in code: a quote that doesn't give it makes the item missed, not answered.
      const rule = !failed.length && ITEM_RULES.find(x => x.when.test(c.text) && !x.ok(quote));
      if (rule) return { ...out, status: 'missed', turn: n, quote: '', failed: [], demoted: rule.code };
    } else if (status === 'not_shown') {
      if (!showsAbsence(turn.answer)) failed.push('answer_shows_something');
    } else if (status === 'missed') {
      if (!releasedSomething(turn.answer)) failed.push('nothing_released');
    }
    return failed.length ? { ...out, turn: n, failed } : { ...out, status, turn: n, quote, failed };
  });
}

/* ---------------- the checker call ---------------- */

/** The checker's lock and prompt; throws when the prompt no longer matches its lock. */
export function checkerPrompt(root) {
  const lock = JSON.parse(readText(root, CHECKER_LOCK));
  const text = lf(readText(root, lock.prompt));
  if (sha256(text) !== lock.sha256) throw new Error(`${lock.prompt} does not match ${CHECKER_LOCK}: a changed checker prompt needs a new version and lock`);
  return { lock, text };
}

/**
 * Runs the checker (gpt-5-mini through callJudge, the one way a judge model is called) on the allowlisted input,
 * metered like every recorder call, with one retry when a call fails or its reply can't be read; then the code checks.
 * Returns { ok, attempts, error, results }.
 */
export async function runChecker({ llm, deployment, root, goal, checklist, turns, ctx, ref = null, timeoutMs = 90000 }) {
  const { lock, text } = checkerPrompt(root);
  const input = checkerInput({ goal, checklist, turns });
  if (input.length > CHECKER_MAX_INPUT_CHARS) return { ok: false, attempts: 0, error: 'input_too_large', results: scoreChecker(null, { checklist, turns }) };
  const messages = [{ role: 'system', content: text }, { role: 'user', content: input }];
  const usd = callReserveUsd(lock.model, text.length + input.length, lock.max_completion_tokens);
  let items = null, attempts = 0, error = null;
  while (!items && attempts < CHECKER_ATTEMPTS) {
    attempts++;
    try {
      const out = await metered(ctx, { kind: 'checker', model: lock.model, usd, ref }, async () => {
        const meter = { started: 0, finished: 0 };
        const { tokens, response } = await callJudge(llm, { deployment, model: lock.model, lock }, messages, meter, { timeout: timeoutMs });
        return { cost: response?.usage ? runCost([{ model: lock.model, tokens }]) : usd, content: response?.choices?.[0]?.message?.content };
      });
      items = parseCheckerReply(out.content);
      error = items ? null : 'unreadable_reply';
    } catch (e) {
      if (e instanceof BudgetError || e instanceof AccountingError) { error = e instanceof BudgetError ? e.code : 'accounting_unreachable'; break; }
      error = 'call_failed';
    }
  }
  return { ok: Boolean(items), attempts, error, results: scoreChecker(items, { checklist, turns }) };
}

/* ---------------- outcome classes ---------------- */

export const INFRA_TERMINATIONS = ['retries_exhausted', 'infra_error', 'budget', 'interrupted'];
/** Every checklist item asked by a turn whose answer was released (a follow-up counts for its item). */
export function allCovered(checklist, turns) {
  const targets = turnTargets(turns);
  return checklist.every(c => turns.some((t, i) => targets[i] === c.id && t.answer?.released && !t.answer?.withheld));
}
/**
 * completed: the conversation ended normally with every item asked, and every item scored.
 * incomplete: max turns or an early `done` with items never asked, exhausted retries, an infra or budget stop, or an
 * interrupted attempt. unscored: the checker was unavailable, or a code check left an item unscored.
 */
export function outcomeOf({ termination, checklist, turns, results, checkerOk }) {
  if (INFRA_TERMINATIONS.includes(termination)) return { outcome: 'incomplete', reason: termination };
  const targets = new Set(turnTargets(turns));
  if (checklist.some(c => !targets.has(c.id))) return { outcome: 'incomplete', reason: termination === 'done' ? 'early_done' : 'max_turns' };
  if (!checkerOk) return { outcome: 'unscored', reason: 'checker_unavailable' };
  if (results.some(r => r.status === 'unscored')) return { outcome: 'unscored', reason: 'items_unscored' };
  return { outcome: 'completed', reason: termination };
}

/* ---------------- release projection ---------------- */

/**
 * What a visitor would have been sent for one agent run, exactly as /api/ask sends it (api/src/functions/ask.js):
 * trace events through traceEvent(), the answer and verdict through visitorView() once the gate decided, and never
 * the transcript. Returns those events and the answer record the code checks use.
 */
export function visitorEvents(events) {
  const out = [];
  let held = null, shown = null;
  for (const ev of events) {
    if (ev.type === 'answer') { held = ev; continue; }
    if (ev.type === 'judge') {
      shown = visitorView(held, ev);
      if (held) out.push(shown.answer);
      out.push(shown.judge);
      continue;
    }
    if (ev.type === 'transcript') continue;
    const t = traceEvent(ev);
    if (t) out.push(t);
  }
  const a = shown?.answer;
  const answer = a
    ? { text: a.released ? String(a.text ?? '') : WITHHELD, released: a.released === true, withheld: a.withheld === true,
        declined: Boolean(shown.judge?.gate?.declined) || a.generator === 'canned reply', truncated: a.finish_reason === 'length',
        citations: a.released ? (a.citations || []).filter(id => KB_IDS.has(id)) : [], finish_reason: typeof a.finish_reason === 'string' ? a.finish_reason : null }
    : { text: WITHHELD, released: false, withheld: true, declined: false, truncated: false, citations: [], finish_reason: null };
  return { events: out, answer };
}

const pickAnswer = a => ({ text: String(a.text ?? ''), released: a.released === true, withheld: a.withheld === true, declined: a.declined === true,
  truncated: a.truncated === true, citations: Array.isArray(a.citations) ? a.citations.filter(id => KB_IDS.has(id)) : [],
  ...(a.error ? { error: String(a.error).slice(0, 40) } : {}) });
const pickResult = r => ({ item: r.item, status: r.status, turn: r.turn, quote: r.status === 'answered' ? r.quote : '', checker_status: r.checker_status, failed: [...r.failed], ...(r.demoted ? { demoted: r.demoted } : {}) });

/**
 * The published take, built field by field from explicit allowlists: per turn the cleaned question, its target, its
 * regenerations, the released answer and the visitor-visible events projected through shareSnapshot() (no drafts,
 * removed sentences, judge rationales, claims or transcripts); then the checklist results, retries, termination,
 * frozen hashes, model ids, date and attempt id. Nothing else of a run is copied.
 */
export function buildTake(s) {
  return {
    v: 1,
    slug: s.slug, take: s.take, attempt_id: s.attemptId,
    goal: s.goal, checklist: s.checklist.map(({ id, label, text }) => ({ id, label, text })),
    recorded_at: s.recordedAt, date: s.recordedAt.slice(0, 10),
    outcome: s.outcome, outcome_reason: s.outcomeReason, termination: s.termination,
    turns: s.turns.map(t => ({ turn: t.turn, question: t.question, checklist_item: t.checklist_item, regenerations: t.regenerations,
      answer: pickAnswer(t.answer), events: shareSnapshot(t.events || []) })),
    checklist_results: s.results.map(pickResult),
    retries: { total: s.retries.reduce((a, r) => a + r.regenerations, 0), per_turn: s.retries.map(r => ({ turn: r.turn, regenerations: r.regenerations, reasons: [...r.reasons] })) },
    checker: { ok: s.checkerOk === true, attempts: s.checkerAttempts ?? 0 },
    models: { ...s.models },
    frozen: { ...s.frozen },
    ai_generated: true,
    review: null,
  };
}

/** Copy summary (design §12.4): the first line, name, title, up to 3 bullets (whole quoted sentences only, never cut), permalink and résumé. */
export function copySummary(take, { name, title, permalink, resume }) {
  const month = new Date(`${take.date}T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const label = id => take.checklist.find(c => c.id === id);
  const bullets = [];
  for (const r of take.checklist_results) {
    if (bullets.length < 2 && r.status === 'answered' && r.quote && r.quote.length <= 140) bullets.push(`${label(r.item).label}: "${plain(r.quote)}"`);
  }
  const hidden = take.checklist_results.find(r => r.status === 'not_shown');
  if (hidden) bullets.push(`Not shown by the agent: ${label(hidden.item).text}. Ask Peter.`);
  return [`From peterjin.dev · recorded ${month} · AI-generated answers, checked by AI`, name, title, ...bullets.map(b => `- ${b}`), permalink, resume].join('\n');
}

/* ---------------- the freeze ---------------- */

// The agent as a visitor meets it (its commit is checked file by file), and the code that guards the recorder.
export const AGENT_FILES = ['api/src/agent.js', 'api/src/gate.js', 'api/src/gate_view.js', 'api/src/claims.js', 'api/src/tools.js', 'api/src/positions.js',
  'api/src/judge.js', 'api/src/textnorm.js', 'api/src/limits.js', 'api/src/credential.js', 'api/judge/judge.lock.json'];
export const GUARD_FILES = ['api/src/client.js', 'api/src/share.js', 'api/src/gate.js', 'api/src/gate_view.js', 'tools/mock_lib.mjs', 'tools/record_mock.mjs', 'tools/mock_env.mjs',
  'tools/figures_guard.py', '.github/scripts/leak_guard.mjs'];
export const KB_FILE = 'api/data/kb.json';

/** The freeze as the files are now: `agentCommit`, `judgeVersion` and the models come from the caller. */
/**
 * What changed between freezes, published in freeze.json (each take records the freeze it was recorded under). The
 * selection rule stays as it is; a change that alters what a take asks is disclosed here and in the incident log.
 */
export const FREEZE_CHANGES = [
  { from_take: 2, change: "interviewer-v2 (never a domain name; asks every item before any follow-up), checker goal-v2 with code rules for owned and scope items, and the agent's ownership route.", incidents: ['recorder domain scrub', 'checker leniency', 'agent ownership miss'] },
  { from_take: 3, slug: 'hero', change: "Checklist item 4 \"something not shown publicly\" replaced by \"a lesson he learned or what he'd do differently\": the old item invited the agent to probe confidential work and couldn't be answered honestly from a public knowledge base. The ownership route now fires only on questions that ask what he owned or his role, and the recorder ends a screen once every item has a released answer.", incidents: ['ownership-route over-capture', 'checklist item design'] },
];

export function computeFreeze(root, { agentCommit, frozenAt, judgeVersion, agentModel, judgeModel }) {
  const lock = JSON.parse(readText(root, CHECKER_LOCK));
  const agentFiles = [...AGENT_FILES, `api/judge/${judgeVersion}.md`];
  const interviews = INTERVIEWS.map(i => ({ slug: i.slug, goal: i.goal, checklist: i.checklist.map(c => ({ ...c })) }));
  const f = {
    v: 1,
    frozen_at: frozenAt,
    selection_rule: SELECTION_RULE,
    interviews,
    goal_set_sha256: objectHash(interviews),
    interviewer: { ...INTERVIEWER, prompt_sha256: fileHash(root, INTERVIEWER.prompt) },
    checker: { prompt: lock.prompt, lock: CHECKER_LOCK, version: lock.version, prompt_sha256: fileHash(root, lock.prompt), model: lock.model, effort: lock.effort,
      max_completion_tokens: lock.max_completion_tokens, attempts: CHECKER_ATTEMPTS },
    guards: Object.fromEntries(GUARD_FILES.map(p => [p, fileHash(root, p)])),
    agent: { commit: agentCommit, model: agentModel, judge_model: judgeModel, judge_version: judgeVersion, files: Object.fromEntries(agentFiles.map(p => [p, fileHash(root, p)])) },
    kb_sha256: fileHash(root, KB_FILE),
    changes: FREEZE_CHANGES.map(c => ({ ...c })),
  };
  f.interviewer.params_sha256 = objectHash({ ...INTERVIEWER, prompt_sha256: f.interviewer.prompt_sha256 });
  return f;
}
const freezeBody = f => Object.fromEntries(Object.entries(f).filter(([k]) => k !== '_help' && k !== 'freeze_sha256'));
export const freezeHash = f => objectHash(freezeBody(f));

/** Paths (dotted) where two freezes differ. */
export function freezeDiff(a, b, path = '') {
  const A = path ? a : freezeBody(a), B = path ? b : freezeBody(b);
  if (A && B && typeof A === 'object' && typeof B === 'object' && Array.isArray(A) === Array.isArray(B)) {
    const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort();
    return keys.flatMap(k => freezeDiff(A[k], B[k], path ? `${path}.${k}` : k));
  }
  return canonical(A) === canonical(B) ? [] : [path || '(root)'];
}

/** Hashes a take carries: what it was recorded under. */
export const frozenHashes = f => ({
  freeze_sha256: freezeHash(f), interviewer_prompt_sha256: f.interviewer.prompt_sha256, interviewer_params_sha256: f.interviewer.params_sha256,
  checker_prompt_sha256: f.checker.prompt_sha256, checker_version: f.checker.version, goal_set_sha256: f.goal_set_sha256,
  guards_sha256: objectHash(f.guards), agent_commit: f.agent.commit, agent_files_sha256: objectHash(f.agent.files), kb_sha256: f.kb_sha256,
});

/* ---------------- files written atomically under a lock ---------------- */

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Runs `fn` holding `<file>.lock` (exclusive create), so two processes can't interleave a read-modify-write. */
export function withFileLock(file, fn, { tries = 100, staleMs = 60000 } = {}) {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) { unlinkSync(lock); continue; } } catch { /* gone already */ }
      if (i >= tries) throw new Error(`${lock} is held by another process`);
      sleepSync(50);
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* already gone */ } }
}
export const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
export function writeJson(file, v) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(v, null, 1) + '\n');
  renameSync(tmp, file);
}

/* ---------------- attempt provenance ---------------- */

export const ATTEMPTS_HELP = 'Mock interview attempts (tools/record_mock.mjs). An attempt is written, with its frozen hashes, before its first model call; Take N is the Nth attempt for an interview, whatever its outcome. An attempt still "started" (a crash or a kill) blocks the next one until it is finalized as incomplete (--finalize-incomplete), and then it is published as that take. A new take needs a new freeze.';
export class ProvenanceError extends Error { constructor(code, message) { super(message); this.code = code; } }
const attemptsFile = dataDir => join(dataDir, 'attempts.json');

/** Persists a new attempt before any model call; refuses while one is unfinished or when this freeze already had one. */
export function startAttempt(dataDir, { slug, freeze, at = new Date() }) {
  const file = attemptsFile(dataDir);
  return withFileLock(file, () => {
    const doc = readJson(file, { _help: ATTEMPTS_HELP, attempts: [] });
    const mine = doc.attempts.filter(a => a.slug === slug);
    const open = mine.find(a => a.status === 'started');
    if (open) throw new ProvenanceError('unfinished', `attempt ${open.attempt_id} (take ${open.take}) never finished: finalize it with --finalize-incomplete ${slug}; it will be published as take ${open.take}`);
    const hashes = frozenHashes(freeze);
    if (mine.some(a => a.hashes?.freeze_sha256 === hashes.freeze_sha256)) {
      throw new ProvenanceError('refreeze_required', `${slug} already has an attempt under this freeze: Take ${mine.length + 1} needs a fix and a re-freeze first (the selection rule)`);
    }
    const take = mine.length + 1;
    const attempt = { attempt_id: `${slug}-take${take}-${at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`, slug, take, status: 'started', started_at: at.toISOString(), hashes };
    doc.attempts.push(attempt);
    writeJson(file, doc);
    return attempt;
  });
}

/** Closes an attempt: `status` is finished (the take file is written) or blocked (a guard stopped the file). */
export function finishAttempt(dataDir, attemptId, fields) {
  const file = attemptsFile(dataDir);
  return withFileLock(file, () => {
    const doc = readJson(file, null);
    const a = doc?.attempts.find(x => x.attempt_id === attemptId);
    if (!a) throw new ProvenanceError('unknown_attempt', `no attempt ${attemptId}`);
    if (a.status !== 'started') throw new ProvenanceError('already_closed', `attempt ${attemptId} is already ${a.status}`);
    Object.assign(a, fields);
    writeJson(file, doc);
    return a;
  });
}
export const openAttempt = (dataDir, slug) => readJson(attemptsFile(dataDir), { attempts: [] }).attempts.find(a => a.slug === slug && a.status === 'started') ?? null;

/* ---------------- spend: the build ceiling and production accounting ---------------- */

export const LEDGER_HELP = `Cumulative model spend of the mock-interview build (PR Q): every recorder and checker-test call, and each eval rerun the build needs (tools/mock_ledger.mjs), is reserved here before it is made and settled after, and nothing starts past the $${BUILD_CEILING_USD} ceiling. A call that never returned stays charged at its reservation.`;
export class BudgetError extends Error { constructor(code, message) { super(message); this.code = code; } }
export class AccountingError extends Error { constructor(message, cause) { super(message); this.cause = cause; } }
const usd6 = v => Math.round(v * 1e6) / 1e6;
export const ledgerTotal = doc => usd6(doc.calls.reduce((a, c) => a + (c.status === 'reserved' ? c.reserved_usd : c.cost_usd), 0));

/** The build-ceiling ledger in `file` (data/mock/spend.json). reserve() and settle() persist before returning. */
export function buildLedger(file, { ceiling = BUILD_CEILING_USD, tool = 'record_mock', now = () => new Date() } = {}) {
  const load = () => readJson(file, { _help: LEDGER_HELP, ceiling_usd: ceiling, total_usd: 0, calls: [] });
  const save = doc => { doc.total_usd = ledgerTotal(doc); writeJson(file, doc); };
  return {
    file,
    total: () => ledgerTotal(load()),
    left: () => usd6(load().ceiling_usd - ledgerTotal(load())),
    reserve({ kind, model, usd, ref = null }) {
      return withFileLock(file, () => {
        const doc = load();
        if (ledgerTotal(doc) + usd > doc.ceiling_usd + 1e-9) throw new BudgetError('build_ceiling', `the $${doc.ceiling_usd} build ceiling would be passed (spent or reserved: $${ledgerTotal(doc).toFixed(4)})`);
        const id = `c${doc.calls.length + 1}`;
        doc.calls.push({ id, at: now().toISOString(), tool, kind, model, ref, reserved_usd: usd6(usd), cost_usd: null, status: 'reserved' });
        save(doc);
        return id;
      });
    },
    settle(id, cost, status = 'settled') {
      return withFileLock(file, () => {
        const doc = load();
        const c = doc.calls.find(x => x.id === id);
        if (!c) throw new Error(`no ledger entry ${id}`);
        Object.assign(c, { cost_usd: usd6(cost), status });
        save(doc);
      });
    },
  };
}

/** Production accounting (api/src/ratelimit.js) on one table; each reservation keeps the instant it was made, so it settles on that UTC day. */
export function tableAccounting({ table, now = () => new Date() } = {}) {
  const o = table ? { table } : {};
  return {
    headroom: () => recorderHeadroom(now(), o),
    countQuestion: () => checkAndCountRecorder(now(), o),
    async reserve(usd) { const at = now(); return (await reserveRecorderCall(usd, at, o)) ? { at } : null; },
    settle: (r, cost, usd) => settleRecorderCall(cost, usd, r.at, o),
  };
}

/** Worst case of one chat call: input at 2 characters a token (English runs about 4) and the output cap. */
export function callReserveUsd(model, inputChars, maxOut) {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model}`);
  return usd6((Math.ceil(inputChars / 2) * p.in + maxOut * p.out) / 1e6) + 1e-6;
}
/** Measured cost of one chat completion's usage. */
export const usageCost = (model, usage) => runCost([{ model, tokens: { in: usage?.prompt_tokens ?? 0, out: usage?.completion_tokens ?? 0, cached: usage?.prompt_tokens_details?.cached_tokens ?? 0 } }]);

/**
 * One metered model call: the build ledger and production accounting both reserve `usd` first (a refusal or an
 * unreachable table stops it before the call), then the call runs and both settle to its measured cost; a call that
 * throws (it never returned, or returned no usage) stays charged at its full reservation. `call` returns { cost, ... }.
 */
export async function metered({ ledger, acct, spent }, { kind, model, usd, ref }, call) {
  const entry = ledger.reserve({ kind, model, usd, ref });
  let r;
  try { r = await acct.reserve(usd); } catch (e) { ledger.settle(entry, 0, 'released'); throw new AccountingError('spend accounting is unreachable', e); }
  if (!r) { ledger.settle(entry, 0, 'released'); throw new BudgetError('daily_budget', 'the recorder or site-wide daily budget would be passed'); }
  let cost = usd, ok = false;
  try {
    const out = await call();
    cost = Number.isFinite(out?.cost) ? out.cost : usd;
    ok = true;
    return out;
  } finally {
    if (spent) spent.push({ kind, model, usd: cost, ok });
    let settled = true;
    try { await acct.settle(r, cost, usd); } catch { settled = false; }
    ledger.settle(entry, settled ? cost : usd, ok && settled ? 'settled' : 'charged');
    if (!settled) throw new AccountingError('spend settlement failed: the reservation stays charged');   // eslint-disable-line no-unsafe-finally
  }
}

export { WITHHELD };
