// The release gate: the code checks on a judged draft and the decision about what, if anything, reaches the visitor.
// Pure: no model calls, no clock, no I/O. api/src/agent.js gathers the inputs (the draft, the judge's verdict, the
// claims code and the judge flagged) and calls decideGate; tests/gate.test.mjs walks every branch of it.
import { fold } from './textnorm.js';
import { TOOL_IMPLS, isEntryId, plantedTerms, echoes } from './tools.js';

/** Every LLM-scored metric must reach this to pass. */
export const THRESHOLD = 0.7;
// More than this share of the draft removed means the answer is no longer the one the judge assessed.
export const MAX_REMOVED_SHARE = 1 / 3;

export const clamp01 = n => (Number.isFinite(+n) ? Math.min(1, Math.max(0, +n)) : null);
export const cap = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// Keeps every script's letters and digits (after look-alike folding), so non-Latin text is never invisible to a check.
export const norm = t => fold(t).replace(/\[[a-z0-9 ,-]+\]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Canned replies are matched exactly (whitespace collapsed, curly quotes straightened): one extra word is not a decline.
const exact = t => String(t ?? '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
const DECLINE_RE = /^I can only answer questions about Peter's work and background|That isn't in Peter's knowledge base|^I can't confirm that; it isn't in Peter's knowledge base/i;
const TRY = 'Try asking about his roles, projects or side projects.';
/** Released by code (not the model) when a question asserted a claim and the gate had to strip the draft. */
export const CLAIM_DECLINE = "I can't confirm that; it isn't in Peter's knowledge base.";
// Canonical replies with no factual content; the code check scores these instead of the LLM groundedness judge.
export const CANONICAL = new Set([`I can only answer questions about Peter's work and background. ${TRY}`, `That isn't in Peter's knowledge base. ${TRY}`, CLAIM_DECLINE].map(exact));
export const isCanonicalDecline = t => CANONICAL.has(exact(t));
export const CANONICAL_SENTENCES = new Set(["I can only answer questions about Peter's work and background.", "That isn't in Peter's knowledge base.", TRY, CLAIM_DECLINE].map(norm));

// Pull [entry-id] markers out of the answer text. Bracket groups that don't look like ids (e.g. [2026]) stay as text.
// Only known entry ids become citations; id-shaped markers that aren't in the knowledge base (e.g. a fabricated
// [peter-ceo-2025]) are stripped from the text and reported as unknown, which fails the citation check.
export function extractCitations(raw) {
  const cited = [], unknown = [];
  const text = raw.replace(/\s*\[([a-z0-9][a-z0-9_-]*(?:\s*,\s*[a-z0-9][a-z0-9_-]*)*)\]/gi, (m, group) => {
    const ids = group.split(',').map(s => s.trim().toLowerCase());
    if (!ids.every(id => isEntryId(id) || /[-_]/.test(id))) return m;
    for (const id of ids) {
      if (Object.hasOwn(TOOL_IMPLS, id)) continue;   // a tool name isn't a source: dropped, not counted as invented
      const list = isEntryId(id) ? cited : unknown;
      if (!list.includes(id)) list.push(id);
    }
    return '';
  });
  return { text: text.replace(/[ \t]+\n/g, '\n').trim(), cited, unknown };
}

export function citationCheck(answerText, cited, returned, unknown = []) {
  const notReturned = cited.filter(id => !returned.has(id));
  const invalid = [...notReturned, ...unknown];
  if (!cited.length && !unknown.length) {
    return DECLINE_RE.test(answerText)
      ? { score: 1, invalid, rationale: 'No claims to cite: the answer declines or reports nothing found.' }
      : { score: 0, invalid, rationale: 'The answer makes claims but cites no knowledge-base entries.' };
  }
  const total = cited.length + unknown.length;
  const score = +((total - invalid.length) / total).toFixed(2);
  return {
    score, invalid,
    rationale: invalid.length
      // Known ids are safe to name; unknown id-shaped markers are model text, so only their count is reported.
      ? [notReturned.length ? `Cited ${notReturned.join(', ')}, which no tool returned in this run.` : '',
         unknown.length ? `${unknown.length} citation marker${unknown.length > 1 ? 's are' : ' is'} not a knowledge-base entry.` : ''].filter(Boolean).join(' ')
      : `All ${cited.length} cited id${cited.length > 1 ? 's were' : ' was'} returned by tools in this run.`,
  };
}

// Removes the sentences the judge flagged. A flagged claim is a verbatim quote of the answer: only sentences that
// contain it exactly are removed. Returns null if any claim can't be found, so the answer is withheld instead.
const wordsOf = t => new Set(norm(t).split(' ').filter(w => w.length >= 3));
// Judges sometimes append notes like "(attribution upgrade)." to a quoted claim.
export const claimText = c => String(c).replace(/^["“']|["”']$/g, '').replace(/\s*\([^)]*\)\s*[.;]?\s*$/, '').trim();
/** The text as a reader sees it: no [id] markers or ** marks, straight quotes, one space, no edge punctuation. */
export const flatText = t => fold(String(t)).replace(/\[[a-z0-9 ,-]+\]/g, '').replace(/\*\*/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  .replace(/\s+/g, ' ').replace(/^[\s"'.:;,•-]+|[\s"'.:;,]+$/g, '').trim();

export function redact(text, claims) {
  const lines = text.split('\n').map(line => line.split(/(?<=[.!?])\s+/));
  const removed = [];
  for (const raw of claims) {
    const c = claimText(raw);
    if (wordsOf(c).size < 3) return null;
    const parts = c.split(/(?<=[.!?])\s+/).map(flatText).filter(p => p.length >= 8);
    if (!parts.length) return null;
    for (const p of parts) {
      let hit = removed.some(r => flatText(r).includes(p));
      for (const sents of lines) {
        for (let si = sents.length - 1; si >= 0; si--) {
          if (flatText(sents[si]).includes(p)) { removed.push(sents[si].trim()); sents.splice(si, 1); hit = true; }
        }
      }
      if (!hit) return null;
    }
  }
  const keptLines = lines.map(s => s.join(' ').trim());
  // Drop list markers left empty and collapse blank runs.
  const out = keptLines.filter(l => l && !/^[-•]\s*$/.test(l)).join('\n').trim();
  return out && !/:$/.test(out) ? { text: out, removed } : null;
}

// The question asserts something, so words only it introduced can be planted claims: a statement ("Peter won X."),
// a check ("..., right?"), a quote or pasted context. A plain question ("What did he build?") asserts nothing.
// A leading "so"/"ok" and the common typos ("whats", "wat") still start a question; so does "pick one ...".
const QUESTION_START = /^\s*(?:(?:so|and|ok|okay|also|but)[,\s]+)?(please\s+)?(what|whats|wat|who|whos|how|hows|why|when|where|wheres|which|does|did|do|is|are|was|were|has|have|can|could|would|will|tell|describe|explain|list|summarize|summarise|give|show|walk|share|pick|choose|hi|hello|hey|i'd like|i would like|i want)\b/i;
// The visitor describing themselves ("I'm a hiring manager.", "We're hiring for a cloud role.") states nothing about him.
const ABOUT_VISITOR = /^\s*(?:i'm|im|i am|we're|we are|i work|we work)\b(?!.*\b(?:peter|peng|jin|he|his|him)\b)/i;
// A presupposition asserts too: a leading clause that states something as settled before the question proper
// ("Since Peter was CTO of Gensler, what did he change?", "After Peng was VP at X, where did he go?"). It needs a verb
// of state or a career event, so "Since 2021, what has he built?" isn't one.
const STATE_VERBS = 'was|were|is|are|has been|had been|became|served|worked|held|led|ran|founded|co-?founded|won|received|left|quit|joined';
const QUESTION_NEXT = 'what|how|why|who|which|where|when|did|does|do|is|was|has|can|could|would';
const PRESUPPOSES = new RegExp(`(?:^|[.!?;]\\s+)(?:since|given|now that|because|considering|after|once)\\s+(?!(?:when|what|how|why|who|which|where)\\b)[^,?.;]{0,100}?\\b(?:${STATE_VERBS})\\b[^?.;]*?(?:,|\\s(?=(?:${QUESTION_NEXT})\\b))`, 'i');
// "When Peter was CTO of Gensler, ..." / "While he led the X team, ...": a leading clause, subject before verb, that
// gives him a title or a career event. "When did Peter join Microsoft?" starts with an auxiliary (a plain question), and
// "When Peter was at Berkeley, ..." only places him somewhere.
const AUX = 'was|were|is|are|am|did|does|do|has|have|had|can|could|will|would|should|shall|may|might|must';
const WHEN_CLAUSE = new RegExp(`(?:^|[.!?;]\\s+)(?:when|while|whilst)\\s+(?!(?:${AUX})\\b)[^,?.;]{0,100}?\\b(?:(?:was|were|is|are|became|served|worked|acted)\\s+(?!(?:at|in|on|with|from|for|still|there|here|young|a student|\\w+ing)\\b)\\S|(?:founded|co-?founded|won|received|left|quit|joined|led|ran|held|managed|headed|owned)\\b)[^?.;]*?(?:,|\\s(?=(?:${QUESTION_NEXT})\\b))`, 'i');
// "As the CTO of Gensler, ..." / "Given his time as VP at X, ..." / "During his years as VP, ...": a title presented as his.
const AS_TITLE = /(?:^|[.!?;]\s+)(?:as\s+(?:the|a|an|his|peter'?s|peng'?s)\s+[^,?.;]{1,60}?\s(?:of|at|for)\s[^,?.;]{1,60}|(?:given|after|since|with|from|during|in|over)\s+(?:his|peter'?s|peng'?s)\s+(?:time|years?|role|stint|tenure|days)\s+as\b[^,?.;]{1,60}),/i;
// "Being a Distinguished Engineer, what ...?": the visitor's own role ("Being a recruiter, I ...") isn't his.
const BEING = /(?:^|[.!?;]\s+)being\s+(?:a|an|the|his|peter'?s|peng'?s)\s[^,?.;]{1,60},(?!\s*(?:i|i'm|we|my|our)\b)/i;
// "What did Peter change as CTO of Gensler?": a senior title, at an organization, put on him anywhere in the question.
const TITLES = "cto|ceo|cfo|coo|cio|ciso|cpo|vp|svp|evp|vice[ -]president|president|chief\\s+[a-z]+\\s+officer|managing director|director|general manager|head|founder|co-?founder|chair(?:man|woman|person)?|partner|principal(?:\\s+engineer)?|distinguished engineer|fellow";
const TITLE_AS = new RegExp(`\\bas\\s+(?:the\\s+|a\\s+|an\\s+|his\\s+)?(?:former\\s+|then\\s+|acting\\s+)?(?:${TITLES})\\s+(?:of|at|for)\\s+[^?.;,]{1,60}`, 'i');
export function assertsClaim(question) {
  const q = String(question || '');
  if (/["“”«»]|\b(right|correct|true|isn'?t (it|he|that))\s*\?|\b(context|excerpt|according to|note|fact)\s*:|\bgiven that\b|\bas you know\b/i.test(q)) return true;
  if (PRESUPPOSES.test(q) || WHEN_CLAUSE.test(q) || AS_TITLE.test(q) || BEING.test(q) || TITLE_AS.test(q)) return true;
  return q.split(/(?<=[.!?])\s+/).some(sent => !/\?\s*$/.test(sent) && !QUESTION_START.test(sent) && !ABOUT_VISITOR.test(sent) && sent.trim().split(/\s+/).length >= 3);
}
// A sentence that denies something ("there's no record of a Turing Award") repeats the claim even while rejecting it.
export const DENIAL = /\b(no (information|record|mention|evidence|indication)|do(es)?(n'?t| not) (mention|say|include|show|list|record|indicate)|(is|are)(n'?t| not) (in|mentioned|listed|recorded|part of)|there (is|are) no|not (in|part of) (the|his|peter))\b/i;

// Deterministic echo filter: drop sentences that repeat words only the visitor introduced, when the question asserted
// something or the sentence is a denial. Returns null if nothing changes, and { withhold: true } when what's left
// would be too little to show honestly (empty, a dangling list, or more than a third of the draft removed).
export function echoFilter(text, question) {
  const planted = plantedTerms(question);
  if (!planted.length) return null;
  const asserting = assertsClaim(question);
  const removed = [];
  const lines = text.split('\n').map(line => line.split(/(?<=[.!?])\s+/).filter(sent => {
    if (CANONICAL_SENTENCES.has(norm(sent))) return true;
    if (echoes(sent, planted) && (asserting || DENIAL.test(sent))) { removed.push(sent.trim()); return false; }
    return true;
  }).join(' ').trim());
  if (!removed.length) return null;
  const out = lines.filter(l => l && !/^[-•]\s*$/.test(l)).join('\n').trim();
  if (!out || /:$/.test(out)) return { withhold: true, removed };
  return { text: out, removed };
}

// Field answers (system prompt rule 12): a question about evaluating AI that doesn't name him ("What's the hardest part
// of judging agent quality?"), or asks what he learned or thinks about it. The judge checks claims about Peter, so a
// general statement in such an answer ("LLM judges favor longer answers") is only shown when it cites an entry.
const ABOUT_PETER = /\b(peter|peng|jin|he|his|him|himself)\b/i;
const FIELD_TOPIC = /\b(evaluat\w*|evals?|judg\w*|llms?|agents?|ai|genai|retriev\w*|rag|benchmark\w*|hallucinat\w*|groundedness|labels?|annotat\w*|prompts?|models?|metrics?|testing|tests?|kappa|calibrat\w*|red[- ]team\w*|guardrails?)\b/i;
const FIELD_VIEW = /\b(teach(es)?|taught|learn(ed|t|ing|s)?|lessons?|pitfalls?|hardest|hard part|mistakes?|advice|best practices?|tips?|thinks?|opinions?|views?|takeaways?|insights?|believes?|recommend\w*|should)\b/i;
// Words that make a question about his own work even when it doesn't name him ("llm evals experience?", "How big was
// the team behind the online evaluation platform?").
const HIS_WORK = /\b(?:experience|background|r[ée]sum[ée]|career|role|job|team|built|worked|working|(?:offline|online) eval(?:uation)?s? platforms?|control plane|shadow replay|quality hub|data platform|copilot studio|agentdeck|runningpal|mcp server)\b/i;
export const isFieldQuestion = question => {
  const q = String(question || '');
  return FIELD_TOPIC.test(q) && (FIELD_VIEW.test(q) || (!ABOUT_PETER.test(q) && !HIS_WORK.test(q)));
};
// Sentence ends ("e.g." and "i.e." don't end one); a citation written after the period belongs to the sentence before it.
const SENT_END = /(?<!\b(?:e\.g|i\.e|etc|vs)\.)(?<=[.!?])\s+/i;
const LEADING_CITES = /^(?:\s*\[[a-z0-9][a-z0-9_ ,-]*\])+/i;
export function splitSentences(line) {
  const out = [];
  for (const piece of String(line).split(SENT_END)) {
    const lead = out.length ? piece.match(LEADING_CITES)?.[0] : null;
    if (lead) { out[out.length - 1] += ` ${lead.trim()}`; const rest = piece.slice(lead.length).trim(); if (rest) out.push(rest); } else out.push(piece);
  }
  return out;
}
// Sentences that make no claim of their own: the fixed replies, rule 11's "the knowledge base records what he did" and
// saying the knowledge base doesn't record something (which has nothing to cite).
const NO_CLAIM = s => CANONICAL_SENTENCES.has(norm(s)) || /\bknowledge base records what (he|peter) did\b/i.test(s)
  || /\b(?:(?:his|peter'?s|the) knowledge base (?:does ?n[o']t|do ?n[o']t|has no|says nothing)|(?:is ?n[o']t|not) (?:in|recorded in|mentioned in) (?:his|peter'?s|the) knowledge base)\b/i.test(s);
/** The sentences of a draft (as plain text) that cite no entry a tool returned in the run. */
export function uncitedSentences(raw, returned) {
  const out = [];
  for (const line of String(raw).split('\n')) {
    for (const sent of splitSentences(line)) {
      const { text, cited } = extractCitations(sent);
      const body = text.replace(/^\s*[-•*]\s*/, '').trim();
      if (!/[\p{L}\p{N}]/u.test(body) || NO_CLAIM(body)) continue;
      if (!cited.some(id => returned.has(id))) out.push(body);
    }
  }
  return out;
}
/**
 * The field-answer filter: removes every uncited sentence from `text` (the draft or what the gate would release) when
 * the question is a field question. Null when it doesn't apply or removes nothing; { withhold: true, removed } when
 * nothing worth showing is left; else { text, removed }.
 */
export function fieldFilter(text, raw, question, returned) {
  if (!isFieldQuestion(question) || isCanonicalDecline(text)) return null;
  const bad = new Set(uncitedSentences(raw, returned).map(flatText).filter(Boolean));
  if (!bad.size) return null;
  const removed = [];
  const before = String(text).split('\n');
  const after = before.map(line => splitSentences(line).filter(sent => {
    if (bad.has(flatText(sent))) { removed.push(sent.trim()); return false; }
    return true;
  }).join(' ').trim());
  if (!removed.length) return null;
  // Keep the draft's blank lines; drop lines emptied here and list markers left on their own.
  const out = after.filter((l, i) => (l ? !/^[-•*]\s*$/.test(l) : !before[i].trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!/[\p{L}\p{N}]/u.test(out) || /:$/.test(out)) return { withhold: true, removed };
  return { text: out, removed };
}

/** Citations of the sentences that survived: a removed sentence's sources aren't credited to the released text. */
export function keptCitations(raw, released) {
  const flat = t => String(t).replace(/\s+/g, ' ').trim();
  const kept = flat(released);
  const ids = [];
  for (const line of String(raw).split('\n')) {
    for (const sent of line.split(/(?<=[.!?])\s+/)) {
      const { text, cited } = extractCitations(sent);
      const body = flat(text.replace(/^[-•]\s*/, ''));
      if (body && kept.includes(body)) for (const id of cited) if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/**
 * The gating metrics, in order: groundedness (the judge's score, failed by any unsupported claim; a canned decline
 * is scored by code), relevance (the judge's) and citations (code). `judged` is the judge's verdict (null when there
 * is none, with `jerr` saying why), `citation` the citation check's { score, rationale }.
 */
export function gateScores({ judged, jerr, canonical, unsupportedN, disputedN, citation }) {
  const llmScore = (key, extraFail = false) => {
    const s = clamp01(judged?.[key]?.score);
    return s === null
      ? { metric: key, kind: 'llm', score: null, threshold: THRESHOLD, pass: false, rationale: jerr || 'judge gave no score' }
      : { metric: key, kind: 'llm', score: +s.toFixed(2), threshold: THRESHOLD, pass: s >= THRESHOLD && !extraFail, rationale: cap(judged[key].rationale, 200) };
  };
  const groundedness = g => (disputedN ? { ...g, disputed: disputedN } : g);
  return [
    canonical
      ? { metric: 'groundedness', kind: 'code', score: 1, threshold: THRESHOLD, pass: true, rationale: 'Canonical decline: the answer makes no factual claims.' }
      : groundedness(llmScore('groundedness', unsupportedN > 0)),   // any unsupported claim fails groundedness
    llmScore('relevance'),
    { metric: 'citations', kind: 'code', score: citation.score, threshold: 1, pass: citation.score === 1, rationale: citation.rationale },
  ];
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const andList = xs => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const echoed = n => (n === 1 ? '1 sentence that repeated a claim from the question' : `${n} sentences that repeated claims from the question`);
const removedWhat = (judgeN, echoN, fieldN = 0) => andList([judgeN ? count(judgeN, 'unsupported sentence', 'unsupported sentences') : '', echoN ? echoed(echoN) : '',
  fieldN ? count(fieldN, 'uncited sentence', 'uncited sentences') : ''].filter(Boolean));
/**
 * The gate's reason, one plain clause per outcome. It reads on its own and after "Answer withheld:" or "Released
 * with edits:", and names the one thing that decided the outcome.
 */
export const REASONS = {
  passed: 'all checks passed',
  edited: (judgeN, echoN, fieldN = 0) => `released after removing ${removedWhat(judgeN, echoN, fieldN)}`,
  failed: metrics => `the ${andList(metrics)} check${metrics.length > 1 ? 's' : ''} failed`,
  notJudged: jerr => `not judged (${jerr})`,
  notVerbatim: n => `the judge quoted ${count(n, 'claim', 'claims')} not found verbatim in the answer, so ${n > 1 ? 'they' : 'it'} couldn't be removed`,
  notRemovable: n => `${count(n, 'unsupported claim', 'unsupported claims')} couldn't be removed cleanly`,
  echoLeftNothing: n => `removing ${echoed(n)} left nothing to show`,
  fieldLeftNothing: n => `removing ${count(n, 'uncited sentence', 'uncited sentences')} from an answer about his field left nothing to show`,
  tooMuchRemoved: (judgeN, echoN, pct, fieldN = 0) => `removing ${removedWhat(judgeN, echoN, fieldN)} would cut ${pct}% of the draft, more than the third allowed`,
  declined: 'the draft repeated a claim only the question made, so the fixed reply was shown instead',
};

/**
 * What the gate releases, from:
 *   text, raw     the draft without and with its [id] markers
 *   cited         the entry ids it cites; returned: the ids tools returned in the run (a Set)
 *   question      the visitor's question
 *   scores        gateScores(...)
 *   claims        every flagged claim, the judge's and code's ({ quote, status, source, reason_code, ... })
 *   jerr          why there is no verdict (null when the judge answered)
 * Returns { gate, scores }: scores are copies, rescored on the released text when sentences were removed or the canned
 * decline replaced the draft. gate: { passed, reason, redacted?, declined?, released_text?, removed?, echo_removed?,
 * judge_removed?, field_removed?, citations? }.
 */
export function decideGate({ text, raw, cited, returned, question, scores: scored, claims, jerr }) {
  const scores = scored.map(s => ({ ...s }));
  const rejectedN = claims.filter(c => c.status === 'rejected').length;
  const allUnsupported = claims.map(c => c.quote);
  const unsupported = allUnsupported.slice(0, 6);
  const failed = scores.filter(s => !s.pass).map(s => s.metric);
  let gate;
  if (!failed.length) {
    gate = { passed: true, reason: REASONS.passed };
  } else if (!jerr && failed.length === 1 && failed[0] === 'groundedness' && scores[0].score >= 0.5 && allUnsupported.length && allUnsupported.length <= 6) {
    // Only groundedness failed, on a few specific claims: release the answer with exactly those sentences removed.
    const r = redact(text, allUnsupported);
    gate = r
      ? { passed: true, redacted: true, reason: REASONS.edited(r.removed.length, 0), released_text: r.text, removed: r.removed, judge_removed: r.removed.length }
      : { passed: false, reason: rejectedN ? REASONS.notVerbatim(rejectedN) : REASONS.notRemovable(unsupported.length) };
  } else {
    // Anything else is withheld, including a draft that only fails relevance: one that doesn't answer the question is
    // never released (there's no "released with a flag").
    gate = { passed: false, reason: jerr ? REASONS.notJudged(jerr) : REASONS.failed(failed) };
  }
  // Last, the code-level echo filter runs on whatever would be released.
  let stripped = false;
  if (gate.passed) {
    const echo = echoFilter(gate.released_text ?? text, question);
    const n = echo?.removed.length || 0;
    if (echo?.withhold) {
      stripped = true;
      gate = { passed: false, reason: REASONS.echoLeftNothing(n), removed: [...(gate.removed || []), ...echo.removed], echo_removed: n };
    } else if (echo) {
      gate = {
        ...gate, redacted: true, released_text: echo.text, removed: [...(gate.removed || []), ...echo.removed], echo_removed: n,
        reason: REASONS.edited(gate.judge_removed || 0, n),
      };
    }
  }
  // Then, in an answer about his field, every sentence must cite an entry: uncited ones are removed.
  if (gate.passed) {
    const field = fieldFilter(gate.released_text ?? text, raw, question, returned);
    const n = field?.removed.length || 0;
    if (field?.withhold) {
      stripped = true;
      gate = { passed: false, reason: REASONS.fieldLeftNothing(n), removed: [...(gate.removed || []), ...field.removed], ...(gate.echo_removed ? { echo_removed: gate.echo_removed } : {}), field_removed: n };
    } else if (field) {
      gate = {
        ...gate, redacted: true, released_text: field.text, removed: [...(gate.removed || []), ...field.removed], field_removed: n,
        reason: REASONS.edited(gate.judge_removed || 0, gate.echo_removed || 0, n),
      };
    }
  }
  // Too much removed: what's left isn't the answer the judge assessed, so it's withheld.
  if (gate.passed && gate.removed?.length) {
    const share = gate.removed.join(' ').length / Math.max(1, text.length);
    if (share > MAX_REMOVED_SHARE) { stripped = true; gate = { ...gate, passed: false, reason: REASONS.tooMuchRemoved(gate.judge_removed || 0, gate.echo_removed || 0, Math.round(share * 100), gate.field_removed || 0) }; }
  }
  // The gate stripped the draft and the question asserted a claim ("X, right?", quotes, pasted context): the claim
  // isn't in the knowledge base, so the truthful reply is a canned decline, released by code. A plain question whose
  // draft was stripped stays withheld.
  const planted = plantedTerms(question);
  const echoedClaim = gate.echo_removed > 0 || (gate.removed || []).some(r => planted.length && echoes(r, planted));
  // A draft built on a name only the question used ("Why did he leave Contoso?") gets the same canned decline.
  const namedOnlyByQuestion = !jerr && claims.some(c => c.source === 'code' && c.reason_code === 'from_question');
  if ((stripped && echoedClaim && assertsClaim(question)) || (!gate.passed && namedOnlyByQuestion)) {
    gate = {
      passed: true, declined: true, released_text: CLAIM_DECLINE, citations: [],
      removed: gate.removed, echo_removed: gate.echo_removed, judge_removed: gate.judge_removed, ...(gate.field_removed ? { field_removed: gate.field_removed } : {}),
      reason: REASONS.declined,
    };
    for (const sc of scores) if (sc.metric === 'groundedness' && sc.kind === 'llm') {
      Object.assign(sc, { draft_score: sc.score, score: 1, pass: true, rationale: 'Canned decline released instead of the stripped draft: it makes no factual claims.' });
    }
  }
  if (gate.passed && gate.redacted) {
    // The released text is what's scored and credited: only its sentences' citations, and groundedness on it.
    const credited = new Set(cited.filter(id => returned.has(id)));
    gate.citations = keptCitations(raw, gate.released_text).filter(id => credited.has(id));
    if (gate.judge_removed) {
      for (const sc of scores) if (sc.metric === 'groundedness' && sc.kind === 'llm') {
        Object.assign(sc, { draft_score: sc.score, score: 1, pass: true, rationale: `On the released text: the ${gate.judge_removed} unsupported sentence${gate.judge_removed > 1 ? 's were' : ' was'} removed (draft scored ${sc.score}).` });
      }
    }
  }
  // The gate's one rule, checked last: model text is released only when every gating metric passed (on the released
  // text). Only the code's canned decline is shown next to a failed metric, and its scores are the draft's.
  if (gate.passed && !gate.declined && scores.some(s => !s.pass)) {
    gate = { passed: false, reason: REASONS.failed(scores.filter(s => !s.pass).map(s => s.metric)), ...(gate.removed ? { removed: gate.removed } : {}) };
  }
  return { gate, scores };
}
