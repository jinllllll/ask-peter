// The pure parts of visitor feedback (no DOM, no fetch), unit-tested in Node (tests/feedback.test.mjs): every
// visitor-facing string of the 👍/👎 row, its menu and "Disagree?", the System card's public counts and the Judge Lab's
// disputes line. js/feedback.js draws the row; api/src/feedback.js stores what it sends.

export const FEEDBACK_COPY = {
  rate: 'Rate this answer',
  up: 'Good answer',
  down: 'Bad answer',
  what: 'What went wrong?',
  suggest: 'Suggest this as a test case',
  thanks: 'Thanks — noted',
  saving: 'Saving…',
  tooMany: 'Too many ratings this hour.',
  failed: "Couldn't save that.",
  // An Ask answer's suggestion is the question itself, kept under the quarantine rules (api/src/quarantine.js).
  askNote: 'Optional. Peter keeps your question, with emails, phone numbers, links and @handles removed, for up to 30 days so he can write a reworded test from it. Your wording is never published, and nothing else about you is kept with it.',
  askDone: 'Kept for review. It will be deleted within 30 days.',
  askFailed: "Couldn't keep your question.",
  // A live-eval turn has no visitor text: the suggestion names the run and turn in its private transcript.
  turnNote: "Optional. Peter reviews this turn in the run's private transcript (kept 30 days) and may write a test from it. Nothing about you is kept with it.",
  turnDone: 'Thanks — noted. Peter reviews suggested turns.',
  disagree: 'Disagree?',
  disputed: 'Noted — Peter reviews disputes',
};
export const REASONS = [
  { id: 'wrong', label: 'Wrong or made up' },
  { id: 'unanswered', label: "Didn't answer the question" },
  { id: 'vague', label: 'Too vague' },
];
// A live-eval verdict tag, by the checker's status ("Missed the question" is js/mock-model.js MOCK_COPY.missed).
export const VERDICT_TAGS = { answered: 'Answered', missed: 'Missed the question', not_shown: 'Not shown' };

const n = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const pct = x => `${Math.round(x * 100)}%`;

/**
 * The System card's public counts: answers rated (Ask answers and live-eval turns), the 👍 rate with its n, test cases
 * suggested (from /api/calibration) and test cases accepted (`accepted`, generated into data/system_card.json).
 */
export function feedbackCounts(cal, accepted) {
  const a = cal?.feedback || {}, l = cal?.feedback_live || {};
  const up = n(a.up) + n(l.up), down = n(a.down) + n(l.down), rated = up + down;
  return [
    { key: 'rated', label: 'Answers rated', value: String(rated) },
    { key: 'up', label: '👍 rate', value: rated ? `${pct(up / rated)} (n = ${rated})` : '— (n = 0)' },
    { key: 'suggested', label: 'Test cases suggested', value: String(n(a.suggested) + n(l.suggested)) },
    { key: 'accepted', label: 'Test cases accepted', value: Number.isFinite(accepted) ? String(accepted) : '—' },
  ];
}

export const DISPUTE_CI_MIN = 10;
/**
 * "Visitors disagreed with the goal checker on N of M verdicts" (GET /api/mock/stats disputes: k of n, Wilson 95% CI),
 * with the interval only from DISPUTE_CI_MIN disputes; null without any scored verdict.
 */
export function disputeLine(d) {
  if (!d || !(n(d.n) > 0)) return null;
  const k = Math.min(n(d.k), n(d.n));
  const ci = k >= DISPUTE_CI_MIN && Number.isFinite(d.lo) && Number.isFinite(d.hi) ? ` (${pct(k / d.n)}, 95% CI ${pct(d.lo).slice(0, -1)}–${pct(d.hi)})` : '';
  return `Visitors disagreed with the goal checker on ${k} of ${n(d.n)} verdicts${ci}`;
}
