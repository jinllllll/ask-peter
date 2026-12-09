// The pure parts of the mock interview player (no DOM, no fetch), so they can be unit-tested in Node and shared with
// tools/mock_index.mjs: pacing, which takes may show and which plays by default, the reviewer overlay (classifications,
// redacted turns), the end card's headline and bullets, the take header and the Copy summary text. js/mock.js draws them.
import { withheldNotice } from './verdict.js';

// Every visitor-facing string of the player, in one place (design §12.5).
export const MOCK_COPY = {
  play: s => `▶ Play · ${s} s`,
  // The Ask page's button card (index.html #eval-cta, its copy there) waits with this while the visitor's answer streams.
  chipBusy: 'Ready after this answer.',
  // A live run's card is a live agent eval; a recorded take (the fallback, a permalink, the Lab) is never called live.
  titleLive: 'Live agent eval',
  title: 'Recorded agent eval',
  recruiter: 'AI recruiter · mock',
  agent: "Peter's AI",
  yourTurn: '✋ Your turn',
  pause: 'Pause',
  resume: 'Play',
  nextTurn: 'Next turn',
  paused: 'Paused. Your turn.',
  checking: 'checking…',
  details: 'details ▸',
  passed: 'Passed release checks',
  missed: 'Missed the question',
  missedTip: "The checker found this answer didn't address the question.",
  notShown: 'Not shown by the agent',
  askPeter: 'Ask Peter.',
  talk: 'Talk to Peter about this',
  askOwn: 'Ask your own',
  copy: 'Copy summary',
  copied: 'Copied ✓',
  copyFailed: 'Copy failed',
  howItWorks: 'How this works',
  whatChanged: 'What changed',
  fixed: 'Fixed and re-recorded:',
  preview: 'Preview: not approved',
  trust: 'AI-generated answers, checked by AI',
  trustOwner: 'AI-generated answers, checked by AI, reviewed by Peter',
  unsupported: 'Unsupported claim',
  unsupportedTip: "Review found a claim the knowledge base doesn't support; it was removed from this recording.",
  redacted: n => `${n} turn${n === 1 ? '' : 's'} redacted in review`,
  topic: 'Recorded agent eval',
  topicLive: 'Live agent eval',
  site: 'peterjin.dev',
};

// The Judge Lab's line under an interview that isn't on Ask (keyed by slug).
export const NOT_ON_ASK = { hero: "Not on Ask yet: hero returns once Peter's case-study decision lines are in the knowledge base." };

// What review puts in a take's answer text in place of sentences it removed ("[Unsupported claim removed in review ·
// incident #6]"). Shown muted in the answer; never part of a quote or the Copy summary.
export const REDACTION_RE = /\[Unsupported claim removed in review[^\]<>]*\]/g;

/* ---------------- pacing ---------------- */

export const WPM = 220;
export const CHECKING_MS = 600;
export const READ_CAP_MS = 6000;
export const wordCount = text => (String(text ?? '').match(/\S+/g) || []).length;
/** The reading pause after a bubble: its words at 220 words a minute, capped at 6 s. */
export const readMs = text => Math.min(READ_CAP_MS, Math.round((wordCount(text) / WPM) * 60000));
/** One turn's playing time: the question's reading pause, "checking…", then the answer's reading pause. */
export const turnMs = (question, shownAnswer) => readMs(question) + CHECKING_MS + readMs(shownAnswer);
/** A take's playing time in seconds, rounded up to 5 s (what "▶ Play · 45 s" says). */
export function takeSeconds(turns) {
  const ms = (turns || []).reduce((a, t) => a + turnMs(t.question, t.shown), 0);
  return Math.max(5, Math.ceil(ms / 5000) * 5);
}

/* ---------------- what a withheld turn shows (the site's own withheld notice) ---------------- */

/** The text a turn's answer bubble shows: the released answer, or the Ask page's withheld notice. */
export function shownAnswer(turn) {
  const a = turn?.answer || {};
  if (a.released) return a.text || '';
  const w = withheldNotice((turn?.events || []).find(e => e?.type === 'judge'));
  return `${w.lead} ${w.rest}`;
}

/* ---------------- artifacts, review overlay and which takes may show ---------------- */

/** A take's artifact text as hashed: the file with LF line endings, so a CRLF checkout hashes the same. */
export const artifactText = text => String(text).replace(/\r\n/g, '\n');
export const reviewKey = (slug, take) => `${slug}/take${take}`;
const STATUSES = new Set(['answered', 'missed', 'not_shown', 'unscored']);

/**
 * The reviewer's entry for a take, if its sha256 names this exact artifact: { entry, matches, approved, ownerApproved,
 * isDefault }. An entry for another hash (the take changed after review) counts for nothing.
 */
export function reviewFor(review, slug, take, sha256) {
  const entry = review && typeof review === 'object' && Object.hasOwn(review, reviewKey(slug, take)) ? review[reviewKey(slug, take)] : null;
  const matches = Boolean(entry && typeof entry.sha256 === 'string' && sha256 && entry.sha256.toLowerCase() === String(sha256).toLowerCase());
  return { entry: matches ? entry : null, matches, approved: matches && entry.approved === true, ownerApproved: matches && entry.approved === true && entry.owner_approved === true,
    isDefault: !(matches && entry.default === false) };
}

/** The turns review redacted ("unsupported_turns" of a matching entry), sorted. */
export const unsupportedTurns = rv => [...new Set((rv?.matches && Array.isArray(rv.entry?.unsupported_turns) ? rv.entry.unsupported_turns : []).filter(Number.isInteger))].sort((a, b) => a - b);

/** The classifications to show: the reviewed ones when the review matches the artifact, else the take's own checker results. */
export function classificationsOf(take, rv) {
  const src = rv?.matches && Array.isArray(rv.entry?.classifications) ? rv.entry.classifications : take?.checklist_results || [];
  return src.filter(c => c && typeof c.item === 'string').map(c => ({
    item: c.item, status: STATUSES.has(c.status) ? c.status : 'unscored',
    turn: Number.isInteger(c.turn) ? c.turn : null, quote: typeof c.quote === 'string' ? c.quote : '',
  }));
}

/**
 * The takes an interview may show and the one it shows first. Without preview, only approved takes count; the latest
 * one that review didn't mark "default": false plays by default (the latest of all if every one is), and `requested`
 * (?take=N) picks another when it's available.
 */
export function pickTake(takes, { preview = false, requested = null } = {}) {
  const available = (takes || []).filter(t => preview || t.approved).sort((a, b) => a.take - b.take);
  if (!available.length) return { available, take: null, fallback: null };
  const asked = available.find(t => t.take === Number(requested));
  const fallback = [...available].reverse().find(t => t.default !== false) || available[available.length - 1];
  return { available, take: asked || fallback, fallback };
}

/* ---------------- end card ---------------- */

export function counts(cls) {
  const c = { answered: 0, not_shown: 0, missed: 0, unscored: 0 };
  for (const x of cls || []) c[x.status] = (c[x.status] || 0) + 1;
  return c;
}
/** "N answered · N not shown · N missed", plus "· N unscored" only when an item went unscored. */
export function headline(cls) {
  const c = counts(cls);
  return `${c.answered} answered · ${c.not_shown} not shown · ${c.missed} missed${c.unscored ? ` · ${c.unscored} unscored` : ''}`;
}

// Same sentence split as js/ask.js and api/src/agent.js (SENT_BREAK).
const SENT_SPLIT = /(?<!\b(?:e\.g|i\.e|etc|vs)\.)(?<=[.!?])\s+/i;
/** Markdown-light text as the visitor reads it: no bullet markers or emphasis. */
export const plainAnswer = s => String(s ?? '').split('\n').map(l => l.replace(/^\s*[-•]\s+/, '')).join('\n')
  .replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1');

/**
 * The quote as one complete sentence of the released answer, word for word, or null. Never cut: a quote that isn't
 * a whole sentence (or isn't in the answer) is not shown at all.
 */
export function completeSentence(quote, answerText) {
  const q = plainAnswer(quote).replace(/\s+/g, ' ').trim();
  const text = plainAnswer(answerText);
  const flat = text.replace(/[ \t]+/g, ' ');
  if (!q || !/^[A-Z0-9“"(]/.test(q) || !/[.!?]["”')]?$/.test(q) || q.split(SENT_SPLIT).length !== 1 || /removed in review/i.test(q)) return null;
  for (let i = flat.indexOf(q); i >= 0; i = flat.indexOf(q, i + 1)) {
    const before = flat.slice(0, i), after = flat.slice(i + q.length);
    const starts = /(^|\n)\s*$/.test(before) || /[.!?]["”')]?\s+$/.test(before);
    if (starts && (!after || /^\s/.test(after))) return q;
  }
  return null;
}

/**
 * Up to 3 bullets: each answered item's quote as one complete sentence from its turn's released answer (in checklist
 * order; an item without one is left out), then "Not shown by the agent: <topic>. Ask Peter." for the first item the
 * agent didn't show, which keeps the third place. Labels come from the frozen checklist. Nothing is quoted from a turn
 * review redacted (`skipTurns`), and the redaction marker is never a quote.
 */
export function bullets(take, cls, checklist = take?.checklist, skipTurns = []) {
  const byId = new Map((checklist || []).map(c => [c.id, c]));
  const turnOf = n => (take?.turns || []).find(t => t.turn === n);
  const order = (checklist || []).map(c => c.id);
  const sorted = [...(cls || [])].sort((a, b) => order.indexOf(a.item) - order.indexOf(b.item));
  const quotes = [];
  for (const c of sorted) {
    if (c.status !== 'answered' || !byId.has(c.item) || skipTurns.includes(c.turn)) continue;
    const t = turnOf(c.turn);
    const s = t?.answer?.released ? completeSentence(c.quote, t.answer.text) : null;
    if (s) quotes.push({ kind: 'quote', item: c.item, label: byId.get(c.item).label, quote: s, turn: c.turn });
  }
  const ns = sorted.find(c => c.status === 'not_shown' && byId.has(c.item));
  const gap = ns ? { kind: 'not_shown', item: ns.item, label: MOCK_COPY.notShown, topic: byId.get(ns.item).text, turn: ns.turn } : null;
  return [...quotes.slice(0, gap ? 2 : 3), ...(gap ? [gap] : [])];
}
export const bulletText = b => (b.kind === 'quote' ? `${b.label}: “${b.quote}”` : `${b.label}: ${b.topic}. ${MOCK_COPY.askPeter}`);

/** The turns where the agent fell short (missed or not shown), and how many questions that is. */
export function shortfall(cls) {
  const bad = (cls || []).filter(c => c.status === 'missed' || c.status === 'not_shown');
  return { count: bad.length, turns: [...new Set(bad.map(c => c.turn).filter(Number.isInteger))].sort((a, b) => a - b) };
}
/** "Turn 3 missed." / "Turns 2 and 4 missed." */
export function missedText(turns) {
  if (!turns?.length) return '';
  if (turns.length === 1) return `Turn ${turns[0]} missed.`;
  return `Turns ${turns.slice(0, -1).join(', ')} and ${turns[turns.length - 1]} missed.`;
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The take line above the turns when an interview has more than one take, or null: on the latest take
 * "Take 2 of 2 · the first attempt missed 2 questions" (then a ▶ Take 1 button), or with three or more takes "Take 3 of 3 ·
 * earlier attempts missed questions" (then ▶ Take 1 · ▶ Take 2); on an earlier one "Take 1 of 2", which offers the
 * other takes only when it is the default one (review marked a later one "default": false). switchTo lists the takes to offer.
 */
export function takeLine({ take, total, firstShortfall = 0, isDefault = false }) {
  if (!(total > 1)) return null;
  const head = `Take ${take} of ${total}`;
  if (take !== total) return { text: head, switchTo: isDefault ? Array.from({ length: total }, (_, i) => i + 1).filter(n => n !== take) : [] };
  const earlier = Array.from({ length: total - 1 }, (_, i) => i + 1);
  if (total > 2) return { text: `${head} · earlier attempts missed questions`, switchTo: earlier };
  return { text: firstShortfall ? `${head} · the first attempt missed ${plural(firstShortfall, 'question')}` : head, switchTo: earlier };
}

export const subLine = (take, date) => `AI recruiter, AI answers · Take ${take} · ${date} · no memory between turns`;
export const srTurn = (n, total, question) => `Turn ${n} of ${total}. Recruiter: ${question}. Answer ready.`;
export const trustLabel = ownerApproved => (ownerApproved ? MOCK_COPY.trustOwner : MOCK_COPY.trust);

/* ---------------- Copy summary ---------------- */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-07" -> "Dec 2026". */
export function monthYear(date) {
  const m = /^(\d{4})-(\d{2})/.exec(String(date || ''));
  return m && +m[2] >= 1 && +m[2] <= 12 ? `${MONTHS[+m[2] - 1]} ${m[1]}` : '';
}

/**
 * The plain text Copy summary puts on the clipboard: where it's from and how it was checked, the name, the header's
 * title line as shown, the bullets, the permalink and the résumé.
 */
export function copySummary({ date, ownerApproved = false, name, title, list = [], permalink, resume }) {
  return [
    `From ${MOCK_COPY.site} · recorded ${monthYear(date)} · ${trustLabel(ownerApproved)}`,
    String(name || '').replace(/\s+/g, ' ').trim(),
    String(title || '').replace(/\s+/g, ' ').trim(),
    ...list.map(b => `- ${bulletText(b)}`),
    permalink,
    resume,
  ].filter(Boolean).join('\n');
}

/* ---------------- permalinks ---------------- */

/** "#/mock/hero?take=2" -> { slug: 'hero', take: 2 }; anything else -> null. */
export function parseMockHash(hash) {
  const m = /^#\/mock\/([a-z0-9-]{1,40})\/?(?:\?(.*))?$/.exec(String(hash || ''));
  if (!m) return null;
  const take = Number(new URLSearchParams(m[2] || '').get('take'));
  return { slug: m[1], take: Number.isInteger(take) && take > 0 ? take : null };
}
export const mockHash = (slug, take) => `#/mock/${slug}${take ? `?take=${take}` : ''}`;
/** ?mock=preview (in the query or the hash's query) shows takes that aren't approved yet, under a banner. */
export const isPreview = (search, hash) => /(?:^|[?&])mock=preview(?:&|$)/.test(String(search || '')) || /[?&]mock=preview(?:&|$)/.test(String(hash || ''));
