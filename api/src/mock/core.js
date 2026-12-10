// The mock interview's pure, shared half (moved here from tools/mock_lib.mjs so the live run can use it: api/ deploys
// alone, tools/ doesn't). The interviews and their checklists, the interviewer's reply schema and question checks,
// the model-input allowlists, the checker's code checks (quoteCheck, ITEM_RULES, the negation guard, scoreChecker),
// the outcome classes and the visitor-view projection. No network, storage or clock here: the offline recorder
// (tools/record_mock.mjs, through tools/mock_lib.mjs) and the live run (api/src/mock/live.js) pass those in.
import { cleanQuestion } from '../client.js';
import { assertsClaim, isCanonicalDecline, CANONICAL_SENTENCES, DENIAL, norm } from '../gate.js';
import { scrubDetails, plantedShareTerms } from '../share.js';
import { visitorView, traceEvent, WITHHELD } from '../gate_view.js';
import { ENTRIES } from '../tools.js';
import { PRICES, runCost } from '../agent.js';

export const MAX_TURNS = 4;
export const MAX_REGENERATIONS = 2;           // per turn: 3 interviewer replies at most
export const QUESTION_MAX = 200;
export const STATUSES = ['answered', 'missed', 'not_shown', 'unscored'];
export const OUTCOMES = ['completed', 'incomplete', 'unscored'];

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

/* ---------------- the interviewer's reply and questions ---------------- */

const REPLY_KEYS = 'checklist_item,done,question';
const REPLY_KEYS_REASON = 'checklist_item,done,question,reason';
/**
 * The interviewer's reply, schema-checked: { value } or { error: <code> }. `reason: true` is the live interviewer's
 * schema (interviewer-v3: the same three keys plus "reason"); the reason is returned as written, for reasonProblems().
 */
export function parseInterviewerReply(content, ids, { turn = 1, previous = null, reason = false } = {}) {
  let o;
  try { o = JSON.parse(String(content ?? '')); } catch { return { error: 'invalid_json' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: 'invalid_json' };
  if (Object.keys(o).sort().join(',') !== (reason ? REPLY_KEYS_REASON : REPLY_KEYS)) return { error: 'schema' };
  if (typeof o.done !== 'boolean' || typeof o.question !== 'string' || typeof o.checklist_item !== 'string') return { error: 'schema' };
  if (reason && typeof o.reason !== 'string') return { error: 'schema' };
  const extra = reason ? { reason: o.done ? '' : cleanQuestion(o.reason).replace(/\s+/g, ' ') } : {};
  if (o.done) return { value: { done: true, question: '', checklist_item: null, ...extra } };
  if (o.checklist_item !== 'follow_up' && !ids.includes(o.checklist_item)) return { error: 'unknown_item' };
  if (o.checklist_item === 'follow_up' && turn === 1) return { error: 'follow_up_first' };
  if (o.checklist_item === 'follow_up' && previous === 'follow_up') return { error: 'follow_up_chain' };
  const question = cleanQuestion(o.question).replace(/\s+/g, ' ');
  if (!question) return { error: 'empty_question' };
  if (question.length > QUESTION_MAX) return { error: 'too_long' };
  return { value: { done: false, question, checklist_item: o.checklist_item, ...extra } };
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

export const KB_IDS = new Set(ENTRIES.map(e => e.id));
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

/**
 * The live run's question checks: questionProblems() plus no figures at all. The site's runtime has no copy of the
 * figures denylist (it lives only on the deploy machine), so a live question may carry no digit or percentage: a
 * figure in a question could only come from an earlier answer or from the model itself.
 */
export function liveQuestionProblems(question) {
  const out = questionProblems(question);
  if (/\d|\bper ?cent\b|%/i.test(String(question ?? ''))) out.push('figures');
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
// The live interviewer (interviewer-v3): a fourth key, and no numbers in a question.
export const LIVE_REJECTION_NOTES = { ...REJECTION_NOTES, schema: 'the reply did not have exactly question, checklist_item, done and reason', figures: 'the question contained a number',
  reask_item: 'this turn must re-ask the item named in reask, with checklist_item set to its id', same_wording: 'the question was worded too much like the earlier question about that item' };

/* ---------------- the live interviewer's "reason" ---------------- */

export const REASON_MAX_WORDS = 12;
// The words a reason may use besides the goal's and the checklist's own: it says why this question comes now, in the
// checklist's terms, and nothing else. A vocabulary this narrow can't carry a name, a number or a claim about Peter.
const REASON_WORDS = new Set(`a an the and or but not no yet still only first next last then now before after again more less
  is are was were be been has have had do does did can could should will would
  it its this that these those he his him peter
  of in on at to for from with by about into as so
  ask asked asking asks question questions item items checklist goal order unasked covered cover covers answer answers answered
  missing missed vague withheld clear unclear follow follow-up up clarify check checks need needs needed want learn understand confirm
  how what why when which who where whether
  topic part one remaining left open start begin`.split(/\s+/).filter(Boolean));
const reasonWords = t => (String(t ?? '').toLowerCase().replace(/[’‘]/g, "'").match(/[a-z][a-z'-]*/g) || []);
/**
 * The vocabulary a reason may use: REASON_WORDS plus the goal's words and the checklist labels (and simple plurals).
 * Not the items' longer texts: a reason names an item by the label the panel shows ("Promotion", never "trust").
 */
export function reasonVocabulary({ goal, checklist }) {
  const v = new Set(REASON_WORDS);
  for (const w of reasonWords([goal, ...checklist.map(c => c.label)].join(' '))) { v.add(w); v.add(w.replace(/'s$/, '')); v.add(`${w}s`); }
  return v;
}
/**
 * Why a reason can't be shown, or null: at most 12 words, plain words only (no digits, markup, quotes or contact
 * details), every word from the reason vocabulary. A rejected reason never costs a regeneration: code writes one.
 */
export function reasonProblems(reason, vocabulary) {
  const r = String(reason ?? '').trim();
  if (!r) return 'empty_reason';
  if (r.length > 100 || r.split(/\s+/).length > REASON_MAX_WORDS) return 'reason_too_long';
  if (/\d/.test(r) || MARKUP.test(r) || /["“”]/.test(r)) return 'reason_markup';
  if (scrubDetails(r).found.length) return 'reason_contact';
  if (!/^[\p{L}\s,;:.'’-]+$/u.test(r)) return 'reason_characters';
  // A word counts in any simple inflection of a vocabulary word ("trust" for "trusted", "items" for "item").
  const known = w => [w, w.replace(/'s$/, ''), w.replace(/s$/, ''), `${w}s`, `${w}ed`, `${w}d`, w.replace(/(?:ed|ing)$/, '')].some(x => vocabulary.has(x));
  if (reasonWords(r).some(w => !known(w))) return 'reason_vocabulary';
  return null;
}
/** The reason code writes when the interviewer's own can't be shown. */
export function codeReason(item, checklist, { reask = false } = {}) {
  if (item === 'follow_up') return 'Follow-up on an item whose answer was vague or withheld';
  const c = checklist.find(x => x.id === item);
  if (c && reask) return `${c.label} again: its answer was withheld or not shown`;
  return c ? `${c.label} is the next item not asked yet` : 'The next item on the checklist';
}

/* ---------------- model inputs: explicit allowlists ---------------- */

const dataBlock = o => `<data>${JSON.stringify(o).replace(/</g, '\\u003c')}</data>`;
const checklistIn = (checklist, labels = false) => checklist.map(({ id, label, text }) => (labels ? { id, label, text } : { id, text }));
/** The answer text a turn contributes to model inputs: the released answer exactly as a visitor saw it. */
export const releasedText = answer => (answer?.released ? String(answer.text ?? '') : answer?.error ? '' : WITHHELD);

/** The interviewer's input: the goal, the checklist, and each earlier turn's cleaned question and released answer. */
export function interviewerInput({ goal, checklist, turns, rejected = null, notes = REJECTION_NOTES, reask = null, labels = false }) {
  // labels: the live interviewer names items by the labels the visitor's panel shows (its reason uses them).
  const data = { goal, checklist: checklistIn(checklist, labels), turns: turns.map(t => ({ turn: t.turn, question: t.question, answer: releasedText(t.answer) })) };
  // The live run's re-ask (api/src/mock/state.js nextStep): code picks the item; only its id and a fixed note go in.
  if (reask) data.reask = { checklist_item: reask, note: REASK_NOTE };
  if (rejected) data.previous_attempt_rejected = notes[rejected] ?? notes.schema;
  return dataBlock(data);
}
export const REASK_NOTE = 'Its earlier answer was withheld or showed nothing. Ask about this item once more, worded differently from your earlier question about it.';

/* ---------------- the live run's re-ask: different wording ---------------- */

const OVERLAP_STOP = new Set('a an the of to in on for and or is are was were be do does did can could would will how what why when which who his he him peter peter\'s peng you your me about with from by at as that this it its'.split(' '));
const wordingTokens = q => new Set((String(q ?? '').toLowerCase().replace(/[’‘]/g, "'").match(/[a-z0-9][a-z0-9'-]*/g) || []).filter(w => !OVERLAP_STOP.has(w)));
/** Token overlap of two questions (shared content words over the smaller set's size, 0..1), case and punctuation aside. */
export function wordingOverlap(a, b) {
  const A = wordingTokens(a), B = wordingTokens(b);
  if (!A.size || !B.size) return A.size === B.size ? 1 : 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}
/** A re-ask must be worded differently from every earlier question about its item: overlap under 0.8. */
export const REASK_MAX_OVERLAP = 0.8;
export const sameWording = (q, earlier) => earlier.some(e => wordingOverlap(q, e) >= REASK_MAX_OVERLAP);

/** The checker's input: the same allowlist (goal, checklist, cleaned questions, released answers), as untrusted data. */
/**
 * Items that ask for two things (a case and what he did about it): a two-part item may be shown by two consecutive
 * sentences (goal-v3), checked in code by quoteCheck. Decided from the item's own wording, never by the checker.
 */
export const TWO_PART = /\band what he (?:did|changed|did about it)\b/i;
export const twoParts = item => TWO_PART.test(String(item?.text ?? ''));

export function checkerInput({ goal, checklist, turns }) {
  return dataBlock({ goal, checklist: checklistIn(checklist).map((c, i) => (twoParts(checklist[i]) ? { ...c, two_parts: true } : c)), turns: turns.map(t => ({ turn: t.turn, question: t.question, answer: releasedText(t.answer) })) });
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
// A contrastive tail ("…, not humans", "— not a person", "rather than X") sets what was done against an alternative;
// it doesn't deny the sentence's claim, so the guard ignores it.
const CONTRAST = /\s*(?:,|;|\u2014|\u2013|--?)\s*not\s+[^,.;:!?\u2014\u2013]+|\brather than\b[^,.;:!?\u2014\u2013]*/gi;
export const withoutContrast = t => String(t ?? '').replace(CONTRAST, ' ');
/** (c) The negation guard: a quoted sentence may not carry a negation the claim it's cited for doesn't have. */
export const negationGuard = (quote, claim) => (hasNegation(withoutContrast(quote)) && !hasNegation(claim) ? 'negation' : null);

/**
 * (a) A quote must be ONE complete sentence of that turn's released answer, word for word (Markdown bold and spacing
 * aside): a whole sentence unit, starting with a capital or a digit, ending a sentence (or a whole bullet line), of at
 * least 4 words, not cut off at the end of a truncated answer and not one of the code's canned replies.
 * Returns the failed code or null.
 */
export function quoteCheck(quote, answer, { pair = false } = {}) {
  return matchQuote(quote, answer, { pair }).failed;
}

/** One sentence unit as a quote: the failed code or null. */
function unitProblem(u, answer) {
  const q = plain(u.text);
  if (u.last && answer.truncated) return 'quote_truncated';
  if (!/^[\p{Lu}\p{N}"(]/u.test(q)) return 'quote_not_complete';
  if (!/[.!?]["')\]]?$/.test(q) && !(u.bullet && u.wholeLine)) return 'quote_not_complete';
  if (q.split(/\s+/).length < 4) return 'quote_too_short';
  if (CANONICAL_SENTENCES.has(norm(q))) return 'quote_canned';
  return null;
}

/**
 * quoteCheck's match: { failed, text }, text being the quoted sentence(s) as they read in the answer. With `pair` (a
 * two-part item, goal-v3), two sentences that follow each other directly in the answer may form the quote; each
 * must pass every rule a one-sentence quote does.
 */
export function matchQuote(quote, answer, { pair = false } = {}) {
  const fail = failed => ({ failed, text: '' });
  if (/\*\*/.test(String(quote ?? ''))) return fail('quote_markup');
  const q = plain(String(quote ?? '').replace(BULLET, ''));
  if (!q) return fail('quote_empty');
  if (!answer?.released || answer.withheld) return fail('quote_not_released');
  if (!plain(answer.text).includes(q)) return fail('quote_not_in_answer');
  const units = sentenceUnits(answer.text);
  let picked = units.filter(u => plain(u.text) === q).slice(0, 1);
  if (!picked.length && pair) {
    const i = units.findIndex((u, k) => k + 1 < units.length && plain(`${u.text} ${units[k + 1].text}`) === q);
    if (i >= 0) picked = [units[i], units[i + 1]];
  }
  if (!picked.length) return fail('quote_not_one_sentence');
  for (const u of picked) { const p = unitProblem(u, answer); if (p) return fail(p); }
  return { failed: null, text: picked.map(u => u.text).join(' ') };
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
 * (d) Items whose wording asks for something a quote must show, checked in code (goal-v2 rules 5 and 6):
 * - "with his role": the sentence names a system (not "this platform" or "it") and Peter's role in it.
 * - "scope or scale": the sentence gives the system's own reach, not the product's or company's (organizations,
 *   the Fortune 500, customers or tenants are Copilot Studio's published scale, never a system he owned).
 */
// A role noun, or a verb that states the role ("Peter designed the …", "architected", "led", "founded", "owned", "built").
const ROLE_WORDS = /\b(?:sole architect|founding engineer|tech lead|architect|founder|co-?founder|owner|designed|architected|built|led|founded|owned)\b/i;
const SYSTEM_NOUN = /\b(?:platform|plane|replay|hub|system|service|pipeline|server|tool|framework)\b/i;
const PRODUCT_SCALE = /\b(?:organi[sz]ations|fortune 500|customers|tenants)\b/i;
export const ITEM_RULES = [
  { when: /\bwith his role\b/i, code: 'no_named_system_with_role', ok: q => ROLE_WORDS.test(q) && SYSTEM_NOUN.test(q) && !/^(?:this|it|that)\b/i.test(q) },
  { when: /\bscope or scale\b/i, code: 'product_scale_not_system_scope', ok: q => !PRODUCT_SCALE.test(q) },
];

/**
 * The checker's verdict after the code checks, one result per checklist item: { item, status, turn, quote,
 * checker_status, failed }. Any failed check makes the item unscored. `items` null (an unreadable or missing
 * reply) leaves every item unscored with `checker_unavailable`.
 */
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
      const m = matchQuote(r.quote, turn.answer, { pair: twoParts(c) });   // (a)
      if (m.failed) failed.push(m.failed);
      const ng = negationGuard(r.quote, c.text);                      // (c)
      if (ng) failed.push(ng);
      if (!m.failed) quote = m.text;
      // (d) What the item asks for, checked in code: a quote that doesn't give it makes the item missed, not answered.
      const rule = !failed.length && ITEM_RULES.find(x => x.when.test(c.text) && !x.ok(quote));
      if (rule) return { ...out, status: 'missed', turn: n, quote: '', failed: [], demoted: rule.code, rejected_quote: String(r.quote ?? '') };
    } else if (status === 'not_shown') {
      if (!showsAbsence(turn.answer)) failed.push('answer_shows_something');
    } else if (status === 'missed') {
      if (!releasedSomething(turn.answer)) failed.push('nothing_released');
    }
    // A rejected quote is kept (privately: the run's transcript) so a later review can see what the checker offered.
    return failed.length ? { ...out, turn: n, failed, rejected_quote: String(r.quote ?? '') } : { ...out, status, turn: n, quote, failed };
  });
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
  return { events: out, answer: answerRecord(shown) };
}

/** The answer record the code checks use, from visitorView()'s output (null: nothing was judged, so it's withheld). */
export function answerRecord(shown) {
  const a = shown?.answer;
  return a
    ? { text: a.released ? String(a.text ?? '') : WITHHELD, released: a.released === true, withheld: a.withheld === true,
        declined: Boolean(shown.judge?.gate?.declined) || a.generator === 'canned reply', truncated: a.finish_reason === 'length',
        citations: a.released ? (a.citations || []).filter(id => KB_IDS.has(id)) : [], finish_reason: typeof a.finish_reason === 'string' ? a.finish_reason : null }
    : { text: WITHHELD, released: false, withheld: true, declined: false, truncated: false, citations: [], finish_reason: null };
}

/* ---------------- cost ---------------- */

const usd6 = v => Math.round(v * 1e6) / 1e6;
/** Worst case of one chat call: input at 2 characters a token (English runs about 4) and the output cap. */
export function callReserveUsd(model, inputChars, maxOut) {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model}`);
  return usd6((Math.ceil(inputChars / 2) * p.in + maxOut * p.out) / 1e6) + 1e-6;
}
/** Measured cost of one chat completion's usage. */
export const usageCost = (model, usage) => runCost([{ model, tokens: { in: usage?.prompt_tokens ?? 0, out: usage?.completion_tokens ?? 0, cached: usage?.prompt_tokens_details?.cached_tokens ?? 0 } }]);

export { WITHHELD };