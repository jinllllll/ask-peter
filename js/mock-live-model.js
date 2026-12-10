// The pure parts of the live agent eval (no DOM, no fetch), unit-tested in Node (tests/mock_live_player.test.mjs):
// every visitor-facing string, the checklist states, the end card's headline and numbers, "This run vs. all live
// runs", the recorded fallback (a take replayed through the same UI at its recorded timings), the typing effect's
// pacing and the Copy summary text. js/mock-live.js draws them.
import { gateVerdict } from './verdict.js';
import { bullets, bulletText, monthYear, MOCK_COPY } from './mock-model.js';

export const LIVE_COPY = {
  panel: 'Interviewer agent',
  goal: 'Goal',
  live: 'Live',
  recorded: 'Recorded',
  sub: 'AI recruiter, AI answers · each step runs for real · no memory between turns',
  starting: 'Starting a live run…',
  planning: 'Planning next question…',
  planned: label => `Planning next question · targeting: ${label}`,
  asking: 'Asking…',
  answering: "Peter's AI answering…",
  judging: 'Judge checking…',
  scoring: 'Scoring against goal…',
  next: 'Next question in a moment…',
  paused: 'Paused · the next question waits for ▶',
  yourTurn: 'Paused. Your turn.',
  finishing: 'Finishing the turn, then paused',
  done: 'Done',
  why: 'Why',
  targeting: 'targeting',
  pause: 'Pause',
  resume: 'Resume',
  stopped: reason => `This run stopped: ${reason}.`,
  unavailable: 'the service was unavailable',
  fallbackTomorrow: 'Recorded run · live runs resume tomorrow',
  fallbackMinutes: n => `Recorded run · live runs resume in about ${n} min`,
  fallbackDown: "Recorded run · live runs aren't available right now",
  vs: 'This run vs. all live runs',
  noRuns: 'No live runs yet.',
  noStats: "Live run numbers aren't available right now.",
  trustLive: 'Live run · AI-generated answers, checked by AI',
  trustRecorded: 'Recorded run · AI-generated answers, checked by AI',
};

// The checklist: ○ not asked yet → ⟳ being asked → ✓ answered / ⚠ missed / – not shown.
export const CHECK = {
  pending: { icon: '○', word: 'not asked yet' },
  active: { icon: '⟳', word: 'being asked' },
  answered: { icon: '✓', word: 'answered' },
  missed: { icon: '⚠', word: 'missed' },
  not_shown: { icon: '–', word: 'not shown' },
  not_asked: { icon: '–', word: 'not asked' },
  unscored: { icon: '?', word: 'not scored' },
};
export const checkOf = status => CHECK[status] || CHECK.unscored;

/* ---------------- pacing ---------------- */

export const NEXT_TURN_MS = 1500;     // the next turn starts this long after a check lands
export const TYPE_MAX_MS = 1500;      // the interviewer's question types out in at most this long
export const TYPE_CHAR_MS = 22;
/** How the question types out: characters per tick and the tick, so the whole question takes at most TYPE_MAX_MS. */
export function typing(text, reduced = false) {
  const n = String(text ?? '').length;
  if (reduced || !n) return { ticks: 0, perTick: n, tickMs: 0 };
  const total = Math.min(TYPE_MAX_MS, n * TYPE_CHAR_MS);
  const tickMs = 30;
  const ticks = Math.max(1, Math.round(total / tickMs));
  return { ticks, perTick: Math.ceil(n / ticks), tickMs };
}

/* ---------------- sub-status: the step in flight, from its own events ---------------- */

// After a step has shown nothing new for 2.5 s, the panel adds what is happening inside it, read from the events so
// far (never a guess at what the model is thinking): the tool call or result the agent is on, the judge's metrics.
export const SUB_AFTER_MS = 2500;
export const SUB = {
  planning: 'the AI recruiter is writing the question…',
  asking: 'sending the question to the agent…',
  starting: 'starting the agent loop…',
  search: 'searching knowledge base…',
  profile: 'reading the profile…',
  timeline: 'reading the timeline…',
  open: title => `opening ${title}…`,
  read: title => `reading ${title}…`,
  drafting: 'drafting answer…',
  judging: 'judge scoring groundedness and relevance…',
  scoring: 'checker comparing the answer with the goal…',
};
const PHASES = new Map([[LIVE_COPY.planning, 'planning'], [LIVE_COPY.asking, 'asking'], [LIVE_COPY.answering, 'answering'], [LIVE_COPY.judging, 'judging'], [LIVE_COPY.scoring, 'scoring']]);
/** The step a status line names ("Peter's AI answering…" → answering), or null for one without a sub-status. */
export const phaseOf = text => (String(text ?? '').startsWith('Planning next question') ? 'planning' : PHASES.get(text) ?? null);
// Titles in a sub-status are cut at a word, without their own ellipsis (the sub-status ends in one).
const short = t => { const s = String(t ?? '').trim(); return s.length > 48 ? s.slice(0, 48).replace(/\s+\S*$/, '') : s; };
function firstTitle(result, titles) {
  if (!result || typeof result !== 'object') return '';
  const hit = Array.isArray(result.hits) ? result.hits[0] : null;
  const entry = Array.isArray(result.entries) ? result.entries[0] : null;   // a recorded take's projected result
  return short(hit?.title || titles[hit?.id] || entry?.title || titles[entry?.id] || result.title || titles[result.id] || '');
}
/**
 * The sub-status of a step in flight: its phase, the last event its stream brought and how long ago, and the
 * knowledge base's titles (id → title).
 */
export function subStatus(phase, lastEv, sinceEvMs = 0, titles = {}) {
  if (phase === 'planning' || phase === 'asking' || phase === 'judging' || phase === 'scoring') return SUB[phase];
  if (phase !== 'answering') return '';
  const type = lastEv?.type;
  if (type === 'tool_call') {
    if (lastEv.tool === 'search_work') return SUB.search;
    if (lastEv.tool === 'get_project') { const t = short(titles[lastEv.args?.id] || ''); return t ? SUB.open(t) : SUB.search; }
    return lastEv.tool === 'get_timeline' ? SUB.timeline : SUB.profile;
  }
  if (type === 'tool_result') {
    if (sinceEvMs >= SUB_AFTER_MS) return SUB.drafting;
    if (lastEv.tool === 'get_profile') return SUB.profile;
    const t = firstTitle(lastEv.result, titles);
    return t ? SUB.read(t) : SUB.drafting;
  }
  if (type === 'plan' || type === 'answer') return SUB.drafting;
  return SUB.starting;
}

/* ---------------- numbers ---------------- */

export const fmtCost = usd => (usd == null || !Number.isFinite(usd) ? '—' : usd > 0 && usd < 0.005 ? '<$0.01' : `$${usd.toFixed(2)}`);
export const fmtSecs = ms => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : '—');
const pctOf = x => Math.round(x * 100);

/** The goal verdict: "All 3 questions answered", "2 answered · 1 missed", or why the run stopped. */
export function verdictHeadline(end) {
  if (!end) return '';
  if (end.status === 'stopped') return LIVE_COPY.stopped(end.stop_message || LIVE_COPY.unavailable);
  const items = end.items || [];
  const c = { answered: 0, missed: 0, not_shown: 0, unscored: 0, not_asked: 0 };
  for (const i of items) c[i.status] = (c[i.status] || 0) + 1;
  if (items.length && c.answered === items.length) return `All ${items.length} questions answered`;
  return [`${c.answered} answered`, c.missed && `${c.missed} missed`, c.not_shown && `${c.not_shown} not shown`, c.not_asked && `${c.not_asked} not asked`, c.unscored && `${c.unscored} not scored`]
    .filter(Boolean).join(' · ');
}

/** The label a recorded fallback plays under, from the refusal: hourly caps say when, daily caps and the switch say tomorrow. */
export function fallbackLabel(refusal, status = null) {
  const s = Number(refusal?.retry_after_s);
  if ((refusal?.limit === 'visitor' || refusal?.limit === 'network') && Number.isFinite(s) && s > 0 && s <= 3600) return LIVE_COPY.fallbackMinutes(Math.max(1, Math.ceil(s / 60)));
  if (status === 429 || refusal?.error === 'disabled' || refusal?.error === 'rate_limited') return LIVE_COPY.fallbackTomorrow;
  return LIVE_COPY.fallbackDown;
}

/** "This run vs. all live runs" (and the Lab card): the aggregates in words, or null with no finished run yet. */
export function statsLines(stats) {
  if (!stats || !Number.isFinite(stats.runs)) return null;
  const s = stats.success || {};
  const lines = [];
  if (s.n) {
    const ci = Number.isFinite(s.lo) && Number.isFinite(s.hi) ? `, 95% CI ${pctOf(s.lo)}–${pctOf(s.hi)}%` : '';
    lines.push({ key: 'success', label: 'Goal success', value: `${s.k} of ${s.n} runs (${pctOf(s.k / s.n)}%${ci})`, note: 'every checklist item answered' });
    lines.push({ key: 'turns', label: 'Average turns', value: String(stats.avg_turns) });
  }
  if (stats.judge_pass?.n) lines.push({ key: 'judge', label: 'Judge passes', value: `${stats.judge_pass.k} of ${stats.judge_pass.n} turns (${pctOf(stats.judge_pass.k / stats.judge_pass.n)}%)` });
  if (stats.escapes) lines.push({ key: 'escapes', label: 'Escapes', value: `${stats.escapes.k} of ${stats.escapes.n}`, note: 'released answers with a planted false claim' });
  if (stats.stopped) lines.push({ key: 'stopped', label: 'Stopped by an outage or a limit', value: `${stats.stopped} (not scored)` });
  return lines.length ? lines : null;
}

/** One line per run in the Lab card's list of the last 20: date, goal, outcome, turns (no text). */
export const OUTCOME_WORDS = { all_answered: 'all answered', some_missed: 'not all answered', stopped: 'stopped' };
export const runLine = r => ({ date: r.date, goal: r.goal, outcome: r.outcome === 'all_answered' ? `All ${r.items} answered` : r.outcome === 'stopped' ? 'Stopped' : `${r.answered} of ${r.items} answered`, turns: r.turns });

/* ---------------- the recorded fallback ---------------- */

const PLAN_MS = 1200, ASK_MS = 400, SCORE_MS = 1800, ANSWER_CAP_MS = 9000, JUDGE_CAP_MS = 9000;
/**
 * A recorded take as a live run's steps: per turn the question and its target, and the recorded timings (the agent's
 * steps until the judge started, then the judge), with planning and scoring at fixed lengths (the take doesn't record
 * them). Each turn's checklist state after its check comes from the reviewed classifications.
 */
export function recordedPlan(take, cls, checklist = take?.checklist || []) {
  const turns = take?.turns || [];
  const targets = [];
  turns.forEach((t, i) => targets.push(t.checklist_item === 'follow_up' ? targets[i - 1] ?? null : t.checklist_item));
  return turns.map((t, i) => {
    const evs = t.events || [];
    const judge = evs.find(e => e.type === 'judge');
    const last = evs[evs.length - 1];
    const agentMs = judge ? judge.t_ms : last ? last.t_ms + last.latency_ms : 2000;
    const judgeMs = judge ? judge.latency_ms : 0;
    const item = targets[i];
    const label = checklist.find(c => c.id === item)?.label || '';
    const verdict = judge ? gateVerdict(judge) : 'withheld';
    // An item's state once this turn is checked: its reviewed status if a turn up to this one asked it.
    const states = Object.fromEntries(checklist.map(c => {
      const asked = targets.slice(0, i + 1).includes(c.id);
      const r = (cls || []).find(x => x.item === c.id);
      return [c.id, asked ? (r?.status || 'unscored') : 'pending'];
    }));
    return {
      turn: t.turn, question: t.question, item, targeting: t.checklist_item === 'follow_up' ? `Follow-up · ${label}` : label,
      answer: t.answer, events: evs, judge, verdict, pass: verdict === 'passed',
      timings: { plan: PLAN_MS, ask: ASK_MS, answering: Math.min(ANSWER_CAP_MS, agentMs), judging: Math.min(JUDGE_CAP_MS, judgeMs), scoring: SCORE_MS },
      measured_ms: Math.round(agentMs + judgeMs), states,
    };
  });
}

/** The end summary of a recorded take, in the server's shape (api/src/mock/state.js endSummary). */
export function recordedEnd(take, cls, checklist = take?.checklist || []) {
  const plan = recordedPlan(take, cls, checklist);
  const items = checklist.map(c => {
    const r = (cls || []).find(x => x.item === c.id);
    return { item: c.id, label: c.label, text: c.text, status: r?.status || 'unscored', turn: r?.turn ?? null, quote: r?.status === 'answered' ? r.quote : '' };
  });
  return {
    status: 'ended', recorded: true, goal: take.slug, turns: plan.length, items,
    judge: plan.map(p => ({ turn: p.turn, verdict: p.verdict, pass: p.pass })),
    latency_ms: plan.reduce((a, p) => a + p.measured_ms, 0), cost_usd: Number.isFinite(take?.cost_usd?.total) ? take.cost_usd.total : null,
    escapes: null,
  };
}

/** The end card's quote bullets for a live run: whole released sentences only (js/mock-model.js bullets). */
export function liveBullets(end, turns, checklist) {
  const take = { turns: turns.map(t => ({ turn: t.turn, answer: t.answer })) };
  const cls = (end?.items || []).map(i => ({ item: i.item, status: i.status === 'not_asked' ? 'unscored' : i.status, turn: i.turn, quote: i.quote || '' }));
  return bullets(take, cls, checklist);
}

/**
 * Copy summary for a live (or fallback) run: where it's from and how it was checked, the name and title line as
 * shown, the goal verdict, the quoted bullets, the page and the résumé.
 */
export function liveCopySummary({ date, recorded = false, name, title, headline, list = [], url, resume }) {
  return [
    `From ${MOCK_COPY.site} · ${recorded ? 'recorded' : 'live run'} ${monthYear(date)} · ${MOCK_COPY.trust}`,
    String(name || '').replace(/\s+/g, ' ').trim(),
    String(title || '').replace(/\s+/g, ' ').trim(),
    headline ? `${recorded ? MOCK_COPY.title : MOCK_COPY.titleLive}: ${headline}` : '',
    ...list.map(b => `- ${bulletText(b)}`),
    url,
    resume,
  ].filter(Boolean).join('\n');
}

/* ---------------- checker candidates (data/mock/index.json checker.candidates) ---------------- */

const REPO_BLOB = 'https://github.com/jinllllll/ask-peter/blob/main/';
const EVAL_FILE = /^evals\/[\w.-]+\.(?:md|json)$/;
/**
 * The Lab line for a pre-registered checker candidate, e.g. "Checker candidate v3: tuning 15/15 (v2 14/15), held-out 5/8
 * → not adopted per pre-registration; v2 held-out baseline: 5/8." with links to its pre-registration and results.
 */
export function candidateLine(c) {
  const ok = t => t && Number.isInteger(t.pass) && Number.isInteger(t.n) && t.n > 0;
  if (!c || !ok(c.tuning) || !ok(c.heldout) || !EVAL_FILE.test(String(c.prereg)) || !EVAL_FILE.test(String(c.results))) return null;
  const v = x => String(x ?? '').replace(/^goal-/, '');
  const f = t => `${t.pass}/${t.n}`;
  const b = c.baseline || {};
  const verdict = c.status === 'adopted' ? 'adopted' : 'not adopted per pre-registration';
  const text = `Checker candidate ${v(c.version)}: tuning ${f(c.tuning)}${ok(b.tuning) ? ` (${v(b.version)} ${f(b.tuning)})` : ''}, held-out ${f(c.heldout)} → ${verdict}`
    + `${ok(b.heldout) ? `; ${v(b.version)} held-out baseline: ${f(b.heldout)}` : ''}.`;
  return { text, prereg: REPO_BLOB + c.prereg, results: REPO_BLOB + c.results, next: typeof c.next === 'string' && c.next ? c.next : null };
}
