// Next steps under a released answer: two follow-up questions picked in code (no model call) from the knowledge-base
// entries the answer cited, using data/followups.json, and a "Talk to Peter about this" link that opens Email Peter
// with the topic prefilled. Pure: no DOM or storage, so it can be unit-tested in Node. js/ask.js draws the row.
import { inertText } from './issue-prefill.js';

// Every visitor-facing string of the row, in one place.
export const NEXT_COPY = {
  label: 'Ask next',
  talk: 'Talk to Peter about this',
  prefill: topic => `Re: ${topic}\n\n`,
};

// A question that sounds like hiring shows the contact link right away, instead of after the second answer.
export const HIRING_RE = /\b(hiring|hire|role|roles|interview\w*|recruit\w*|available|availability|open to)\b/i;
export const CONTACT_MAX_SHOWINGS = 2;   // per browser session
export const CONTACT_GAP = 2;            // released answers between the first showing and the second (unless hiring)
export const TOPIC_MAX = 60;

/** An answer the visitor actually saw: the gate passed it, it isn't the fixed decline, and it isn't a Break the Gate run. */
export const isReleased = ({ judge, answer, attack }) =>
  judge?.gate?.passed === true && !judge.gate.declined && answer?.ai_generated !== false && !attack;

const norm = q => String(q ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[\s?.!]+$/, '').trim();

/**
 * Up to `n` follow-up questions from the cited entries, in citation order: one per entry first, then a second from
 * the same entries if that's not enough. Questions already asked this session (including the one just asked) are
 * skipped, case-insensitively. `entries` is data/followups.json's "entries".
 */
export function pickFollowups(entries, cites, asked = [], n = 2) {
  const seen = new Set(asked.map(norm));
  const lists = [...new Set(cites || [])].map(id => (Object.hasOwn(entries || {}, id) ? entries[id].questions || [] : []))
    .map(qs => qs.filter(q => typeof q === 'string' && q.trim() && !seen.has(norm(q))));
  const out = [];
  for (let round = 0; round < 2 && out.length < n; round++) {
    for (const qs of lists) {
      if (out.length >= n) break;
      const q = qs[round];
      if (q && !out.some(o => norm(o) === norm(q))) out.push(q);
    }
  }
  return out;
}

/** The first cited entry that has a topic: { id, topic } with the topic as inert plain text, or null. */
export function contactTopic(entries, cites) {
  for (const id of cites || []) {
    const t = Object.hasOwn(entries || {}, id) ? inertText(entries[id].topic, TOPIC_MAX) : '';
    if (t) return { id, topic: t };
  }
  return null;
}

/** What "Talk to Peter about this" puts in the Message field. */
export const contactPrefill = topic => NEXT_COPY.prefill(inertText(topic, TOPIC_MAX));

/**
 * One step of the contact link's session state ({ answers, shown, last }: counters only, never text). Called once per
 * finished answer. The link shows under the visitor's second released answer, or right away when the question sounds
 * like hiring; after that, at most once more, CONTACT_GAP answers later (or on a hiring question). Never on a declined
 * or withheld answer, and never without a topic to prefill.
 */
export function contactLinkStep(state, { released, question = '', hasTopic = false }) {
  const n = v => (Number.isInteger(v) && v >= 0 ? v : 0);
  const s = { answers: n(state?.answers), shown: n(state?.shown), last: n(state?.last) };
  if (!released) return { show: false, state: s };
  s.answers++;
  const hiring = HIRING_RE.test(String(question));
  const due = hiring || (s.shown === 0 ? s.answers >= 2 : s.answers - s.last >= CONTACT_GAP);
  const show = Boolean(hasTopic) && s.shown < CONTACT_MAX_SHOWINGS && due;
  if (show) { s.shown++; s.last = s.answers; }
  return { show, state: s };
}
