import { $, html, raw, joined, MODELS, REDUCED, WIDE, sleep, pace, fmtMs, fmtN, fmtUsd, inline, md, svg, energyText, plainText, showModels, getJson, S } from './core.js';
import { defenseLabel, defensesHtml } from './defenses.js';
import { mountRating, postFeedback } from './feedback.js';
import { FEEDBACK_COPY } from './feedback-model.js';
import { showAttackResult } from './lab.js';
import { mountWaterfall, buildSpans } from './waterfall.js';
import { offerShare } from './share.js';
import { VERDICTS, gateVerdict, offTarget, finalMessageView, TX_FINAL, withheldNotice } from './verdict.js';
import { NEXT_COPY, pickFollowups, contactTopic, contactPrefill, contactLinkStep, isReleased } from './followups.js';
import { cleanQuestion, PREFILL_MAX } from './ask-prefill.js';
import { narrateRun } from './narrate.js';

/* ------------------------------------------------------------------ *
 * Ask Peter: agent chat + live trace
 *
 * One event schema (v2) for everything:
 *   { seq, type: meta|plan|tool_call|tool_result|answer|judge, t_ms, latency_ms, ... }
 * Typed questions stream live from /api/ask (NDJSON) as a real agent loop runs.
 * Suggested questions replay recorded real runs (data/traces/) at their measured latencies.
 * ------------------------------------------------------------------ */

const LIVE_TIMEOUT_MS = 60000;

let TRACES = null;
const RUNS = new Map();     // run id -> run (events, meta, transcript)
let selectedId = null;
let busy = false;
let runCount = 0;
let runSeq = 0;     // only ever increases, so a run id is never reused

// Confidence tint: the server sends one level per sentence of the released text (lines, then sentence ends: the same
// split as api/src/agent.js sentenceSpans) and the least-confident sentence. Every sentence is wrapped once; the
// tint, its underline and its screen-reader text only show while body.conf-on is set, so the toggle is pure CSS.
const SENT_SPLIT = /(?<!\b(?:e\.g|i\.e|etc|vs)\.)(?<=[.!?])\s+/i;   // same as SENT_BREAK in api/src/agent.js
const CONF_WORD = { high: 'high', medium: 'medium', low: 'low' };
function mdConf(text, conf) {
  const b = conf?.buckets;
  const lines = text.split('\n');
  const bodyOf = l => l.replace(/^\s*[-•]\s/, '');
  if (!Array.isArray(b) || lines.flatMap(l => bodyOf(l).split(SENT_SPLIT).filter(s => s.trim())).length !== b.length) return md(text);
  // Built like md(): a string of markup over escaped text, returned as markup.
  let k = 0, out = '', list = false;
  const wrap = s => {
    const i = k++, lvl = CONF_WORD[b[i]] || 'high';
    return html`<span class="cs conf-${lvl}${conf.least === i ? ' conf-least' : ''}">${raw(inline(s))}<span class="conf-sr"> (model confidence in this wording: ${lvl})</span></span>`;
  };
  for (const line of lines) {
    const bullet = /^\s*[-•]\s/.test(line);
    const parts = bodyOf(line).split(SENT_SPLIT).filter(s => s.trim());
    if (bullet) {
      if (!list) { out += '<ul>'; list = true; }
      out += `<li>${parts.map(wrap).join(' ')}</li>`;
      continue;
    }
    if (list) { out += '</ul>'; list = false; }
    if (parts.length) out += `<p>${parts.map(wrap).join(' ')}</p>`;
  }
  return raw(out + (list ? '</ul>' : ''));
}
/** The least-confident sentence, as plain text, or null. */
function leastSentence(text, conf) {
  if (conf?.least == null || conf.buckets?.[conf.least] === 'high') return null;
  const all = text.split('\n').flatMap(l => l.replace(/^\s*[-•]\s/, '').split(SENT_SPLIT).filter(s => s.trim()));
  return all.length === conf.buckets?.length ? plainText(all[conf.least]) : null;
}

const CONF_NOTE = "Model confidence in its wording, not whether it's true.";
const confToggle = document.getElementById('conf-toggle');
const confHint = document.getElementById('conf-hint');
let confStudyShown = false;
// The tint is opt-in and remembered on this device only. With it on, the hint says what the calibration study found.
function setConf(on) {
  document.body.classList.toggle('conf-on', on);
  if (confToggle) confToggle.checked = on;
  if (confHint) confHint.hidden = !on;
  try { localStorage.setItem('pj-conf', on ? '1' : '0'); } catch { /* storage off: still works for this page */ }
  if (on && !confStudyShown) {
    confStudyShown = true;
    getJson('data/system_card.json').then(card => {
      const s = card.confidence?.study;
      const a = s?.auroc_min;
      if (!s || a?.auroc == null) return;
      const ci = a.ci?.lo == null ? '' : `, 95% CI ${a.ci.lo.toFixed(2)}–${a.ci.hi.toFixed(2)}`;
      const found = a.ci?.lo > 0.5 ? 'lower confidence did predict the judge\'s flags' : "it didn't reliably predict the judge's flags";
      confHint.innerHTML = html`${CONF_NOTE} In our tests on ${s.answers} answers, ${found} (AUROC ${a.auroc.toFixed(2)}${ci}). <a href="#/system-card">Details</a>`;
    }).catch(() => {});
  }
}
confToggle?.addEventListener('change', () => setConf(confToggle.checked));
// After the module finishes loading (setConf uses getJson, defined further down).
try { if (localStorage.getItem('pj-conf') === '1') queueMicrotask(() => setConf(true)); } catch { /* no storage */ }

const KIND_HELP = { llm: 'scored by an LLM judge', code: 'deterministic code check', platform: 'platform guardrail' };
const KIND = { plan: 'plan', tool_call: 'tool call', tool_result: 'result', answer: 'answer', judge: 'judge' };

// Each step type's label and small stroke icon (both neutral: color is kept for pass, fail and withheld).
const TYPE = {
  plan: { label: 'Plan', icon: svg('<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>') },
  tool_call: { label: 'Tool call', icon: svg('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>') },
  tool_result: { label: 'Result', icon: svg('<path d="M20 6 9 17l-5-5"/>') },
  answer: { label: 'Answer', icon: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>') },
  judge: { label: 'Judge', icon: svg('<path d="M12 3v18M5 7h14M5 7l-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0zM8 21h8"/>') },
  wait: { label: 'Waiting', icon: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>') },
};

// Estimated cost of one LLM call: its real token counts x the list price of its model.
// Same formula as the server's spend cap (api/src/agent.js runCost): cached input tokens bill at the cached rate.
function callCost(ev, prices) {
  const p = ev.tokens && prices?.[ev.model];
  if (!p) return null;
  const cached = Math.min(ev.tokens.cached || 0, ev.tokens.in);
  return ((ev.tokens.in - cached) * p.in + cached * (p.cached ?? p.in) + ev.tokens.out * p.out) / 1e6;
}
const PENDING = {
  plan: () => 'planning…',
  tool_call: () => 'choosing a tool…',
  tool_result: ev => `running ${ev.tool}…`,
  answer: () => 'writing the answer…',
  judge: () => 'judging the answer…',
};
// A recorded run's steps are being replayed, not run: its answer is already shown and checked.
const PENDING_REPLAY = {
  plan: () => 'replaying the plan…',
  tool_call: () => 'replaying the tool call…',
  tool_result: ev => `replaying ${ev.tool}…`,
  answer: () => 'replaying the answer…',
  judge: () => "replaying the judge's check…",
};

function stepName(ev) {
  if (ev.type === 'plan') return ev.model === 'router' ? 'router · code' : `planner · step ${ev.step}`;
  if (ev.type === 'tool_call' || ev.type === 'tool_result') return ev.tool;
  if (ev.type === 'answer') return ev.model || 'agent';
  return ev.evaluator;
}

function latText(ev) {
  if (ev.type === 'tool_call') return `from step ${ev.step}`;
  return fmtMs(ev.latency_ms);
}

function tokText(ev) {
  if (ev.tokens && (ev.tokens.in || ev.tokens.out)) return `${fmtN(ev.tokens.in)} in · ${fmtN(ev.tokens.out)} out`;
  if (ev.type === 'tool_result') return `${fmtN(ev.bytes)} B`;
  return '';
}

function resultSummary(ev) {
  const r = ev.result;
  if (r.error) return 'error: ' + r.error;
  // A mock interview take's recorded events keep only the entries each tool returned (api/src/share.js shareSnapshot).
  if (Array.isArray(r.entries) && !r.hits && !r.metrics && !r.timeline && !r.name) {
    return `${r.entries.length} entr${r.entries.length === 1 ? 'y' : 'ies'}${r.total_matches ? ` of ${r.total_matches} hits` : ''} · ${r.entries.map(e => e.id).join(', ') || 'none'}`;
  }
  if (ev.tool === 'search_work') return `${r.hits.length} of ${r.total_matches} hits · ${r.hits.map(h => h.id).join(', ') || (r.note ? 'no keywords to search' : 'none')}`;
  if (ev.tool === 'get_profile') return `${r.name} · ${r.current_roles?.length || 0} current role${r.current_roles?.length === 1 ? '' : 's'}`;
  if (ev.tool === 'get_project') return `${r.title}${r.metrics.length ? ` · ${r.metrics.length} metric${r.metrics.length > 1 ? 's' : ''}` : ''}`;
  if (ev.tool === 'get_timeline') return `${r.timeline.length} entries · ${r.timeline[0]?.period} → ${r.timeline[r.timeline.length - 1]?.period}`;
  return 'result';
}

const argsWithoutPurpose = a => (a && typeof a === 'object' ? Object.fromEntries(Object.entries(a).filter(([k, v]) => k !== 'purpose' && v !== null)) : a);

function stepContent(ev) {
  switch (ev.type) {
    case 'plan':
      return html`${ev.summary}`;
    case 'tool_call': {
      const a = argsWithoutPurpose(ev.args);
      const args = typeof a === 'string' ? a : Object.keys(a).length ? JSON.stringify(a) : '';
      return html`<div class="call"><span class="fn">${ev.tool}</span>(<span class="arg">${args}</span>)</div>`;
    }
    case 'tool_result':
      return html`<details class="result"><summary>${resultSummary(ev)}</summary><pre>${JSON.stringify(ev.result, null, 2)}</pre></details>`;
    case 'answer':
      return html`<p class="draft-note">draft · shown to the visitor only if the judge passes it</p><div class="answer-text">${md(ev.text)}</div>${
        ev.invalid_citations?.length ? html`<p class="guard">Cited ids no tool returned (dropped): ${ev.invalid_citations.join(', ')}</p>` : ''}${
        ev.blocked_by ? html`<p class="guard">Blocked by the platform content filter before the model saw it.</p>` : ''}`;
    case 'judge':
      return html`<div class="scores">${ev.scores.map(s => html`
        <div class="score-row">
          <span class="mname">${s.metric} <i class="skind" title="${KIND_HELP[s.kind] || ''}">${s.kind}<span class="sr-only"> (${KIND_HELP[s.kind] || s.kind})</span></i></span>
          <span class="bar ${s.pass ? 't-green' : 't-orange'}" aria-hidden="true"><span class="bar-fill" data-width="${(s.score ?? 0) * 100}"></span><b data-left="${s.threshold * 100}"></b></span>
          <span class="v">${s.score === null ? '—' : s.score.toFixed(2)}<span class="sr-only">, threshold ${s.threshold.toFixed(2)}</span></span>
          <span class="pill ${s.pass ? 't-green' : 't-orange'}">${s.pass ? 'Pass' : 'Flag'}</span>
          <span class="rationale">${s.rationale}</span>
        </div>`)}</div>${claimsHtml(ev)}${
        ev.gate ? html`<p class="gate"><span class="pill ${VERDICTS[gateVerdict(ev)].pill}"><span class="pdot"></span>${VERDICTS[gateVerdict(ev)].label}</span> <span class="gate-why">${ev.gate.reason}</span></p>${
          ev.gate.removed?.length ? html`<ul class="removed">${ev.gate.removed.map(r => html`<li><s>${r}</s></li>`)}</ul>` : ''}` : ''}`;
  }
  return '';
}

// Flagged claims with what code made of each: removed (verbatim), disputed (a retrieved entry supports it all) or
// not found verbatim. Older recordings only have the quotes.
const CLAIM_STATUS = { unsupported: 'unsupported', disputed: 'removed; code notes a retrieved entry may support it', rejected: 'not found verbatim in the answer' };
function claimsHtml(ev) {
  const list = ev.claims?.length ? ev.claims : (ev.unsupported_claims || []).map(q => ({ quote: q, status: 'unsupported', source: 'judge' }));
  if (!list.length) return '';
  const live = list.filter(c => c.status !== 'disputed').length;
  return html`<details class="unsupported"><summary>${list.length} claim${list.length > 1 ? 's' : ''} flagged${live < list.length ? ` · ${list.length - live} disputed` : ''}</summary><ul>${list.map(c =>
    html`<li>${c.quote}${c.reason ? html` <span class="muted">— ${c.reason}</span>` : ''} <span class="pill${c.status === 'disputed' ? '' : ' t-orange'}">${c.source === 'code' ? 'code check · ' : ''}${CLAIM_STATUS[c.status] || c.status}</span></li>`)}</ul></details>`;
}

/* ---------------- DOM ---------------- */

const messagesEl = $('#messages');
const runsEl = $('#runs');
export const srStatus = $('#sr-status');
const motion = () => ({ behavior: REDUCED ? 'auto' : 'smooth' });

// Desktop panes auto-follow new output, but only if the reader hasn't scrolled up. The trace follows the bottom;
// the chat keeps the current answer's top at the top of its box, so a long answer never opens on its last lines.
const nearBottom = el => el.scrollHeight - el.scrollTop - el.clientHeight < 120;
let anchorMsg = null, pinnedAt = null;
function pinAnswer(msg = anchorMsg) {
  anchorMsg = msg;
  if (!WIDE.matches || !msg?.isConnected) return;
  messagesEl.scrollTop = Math.max(0, msg.offsetTop - 8);
  pinnedAt = messagesEl.scrollTop;
}
const stillPinned = () => anchorMsg?.isConnected && pinnedAt !== null && Math.abs(messagesEl.scrollTop - pinnedAt) < 4;
function follow(el, mutate) {
  if (el === messagesEl && WIDE.matches && anchorMsg) {
    const pinned = stillPinned();
    const out = mutate();
    if (pinned) pinAnswer();
    return out;
  }
  const near = nearBottom(el);
  const out = mutate();
  if (WIDE.matches && near) el.scrollTop = el.scrollHeight;
  return out;
}

export function select(id, scrollTrace) {
  selectedId = id;
  if (activeTab() === 'transcript') renderTranscript();
  if (activeTab() === 'calibration') renderJudgeChecks();
  document.querySelectorAll('.is-selected').forEach(n => n.classList.remove('is-selected'));
  document.querySelectorAll(`[data-run="${id}"]`).forEach(n => n.classList.add('is-selected'));
  syncExpanded();
  syncTraceState();
  if (scrollTrace && activeTab() === 'trace') document.getElementById(id)?.scrollIntoView({ ...motion(), block: 'start' });
}

// The trace pane's head says what the selected run is, beside the tabs, however far its trace is scrolled: a
// recording replaying at its measured pace (its answer already shown and checked), a finished recording, or a live
// run streaming or done. Plain text, not a tab and not announced: the status line (#sr-status) speaks for the run.
const traceState = $('#trace-state');
const TRACE_STATE = { replaying: 'Recorded replay', recorded: 'Recorded run', live: 'Live', 'live-done': 'Live run' };
function syncTraceState() {
  if (!traceState) return;
  const run = selectedId && RUNS.get(selectedId), card = run && document.getElementById(run.id);
  if (!card) { traceState.hidden = true; delete traceState.dataset.state; return; }
  const done = card.classList.contains('done');
  const key = run.mode === 'live' ? (done ? 'live-done' : 'live') : (done ? 'recorded' : 'replaying');
  traceState.hidden = false;
  if (traceState.dataset.state === key) return;
  traceState.dataset.state = key;
  traceState.querySelector('.ts-t').textContent = TRACE_STATE[key];
}
// A run finishing, stopping or leaving changes a card's class or the list: the head follows.
new MutationObserver(() => syncTraceState()).observe(runsEl, { childList: true, attributes: true, attributeFilter: ['class'], subtree: true });

// Finished runs collapse to their summary unless selected; expose that state on the question button.
function syncExpanded() {
  document.querySelectorAll('.run').forEach(card => {
    card.querySelector('.run-link')?.setAttribute('aria-expanded', String(!card.classList.contains('done') || card.classList.contains('is-selected')));
  });
}

function selectFromTrace(id) {
  select(id, false);
  messagesEl.querySelector(`.msg.user[data-run="${id}"]`)?.scrollIntoView({ ...motion(), block: 'nearest' });
}

// Clicking a citation opens the tool result that returned that entry: one click from claim to evidence.
function showCitation(runId, entryId) {
  const card = document.getElementById(runId);
  if (!card) return;
  select(runId, false);
  const results = [...card.querySelectorAll('.step.k-tool_result')];
  const li = results.find(n => n.dataset.primary === entryId)
    || results.find(n => (n.dataset.ids || '').split(' ').includes(entryId));
  if (!li) return;
  const det = li.querySelector('details');
  if (det) det.open = true;
  li.scrollIntoView({ ...motion(), block: 'center' });
  li.classList.remove('flash');
  void li.offsetWidth;
  li.classList.add('flash');
  li.querySelector('summary')?.focus({ preventScroll: true });
}

messagesEl.addEventListener('click', e => {
  const msg = e.target.closest('.msg');
  // Next steps under an answer: a follow-up is asked straight away; "Talk to Peter" is counted here and opened by
  // contact.js (data-open="contact").
  const next = e.target.closest('.next-q');
  if (next) return askNext(next);
  const talk = e.target.closest('.next-talk');
  if (talk) return countContactClick(msg?.dataset.run, talk.dataset.topic);
  // The meta line's toggles: the sources and "What just happened" open below it.
  const open = e.target.closest('.srcs-t, .wjh-t');
  if (open) {
    const on = open.getAttribute('aria-expanded') !== 'true';
    open.setAttribute('aria-expanded', String(on));
    document.getElementById(open.getAttribute('aria-controls')).hidden = !on;
    return;
  }
  if (!msg || !document.getElementById(msg.dataset.run)) return;
  if (e.target.closest('.stop-run')) return stopLive(msg.dataset.run);
  const cite = e.target.closest('.cite');
  if (cite) return showCitation(msg.dataset.run, cite.dataset.id);
  // "✓ N checks passed" opens this answer's Judge report.
  if (e.target.closest('.checks-pill')) {
    select(msg.dataset.run, false);
    setTab('calibration');
    if (!WIDE.matches) document.querySelector('.pane.trace')?.scrollIntoView({ ...motion(), block: 'start' });
    return;
  }
  if (e.target.closest('.to-trace') || !e.target.closest('a, button, summary, .gq')) select(msg.dataset.run, true);
});

function addMessage(cls, run, markup) {
  const m = document.createElement('article');
  m.className = 'msg ' + cls;
  m.dataset.run = run.id;
  m.innerHTML = markup;
  follow(messagesEl, () => messagesEl.appendChild(m));
  return m;
}

function addRunCard(run, { mock = false } = {}) {
  // A visitor's own run ends the mock interview's view of the Trace tab; a mock turn keeps the empty state underneath.
  if (!mock) { $('#empty')?.remove(); runsEl.classList.remove('mock-view'); }
  RUNS.set(run.id, run);
  run.n = ++runCount;
  const card = document.createElement('article');
  card.className = `run mode-${run.mode}${mock ? ' mock-turn' : ''}`;
  card.id = run.id;
  card.dataset.run = run.id;
  const when = run.recorded_at ? new Date(run.recorded_at).toISOString().slice(0, 10) : '';
  const recorded = run.mode !== 'live';
  const note = !recorded
    ? 'Live run: a real agent loop is calling the model right now.'
    : `Recorded real run${when ? ` from ${when}` : ''}${run.selected_from > 1 ? `, the judge's pick of ${run.selected_from} runs` : ''}, replayed at its measured latencies. Its answer is already shown.`;
  card.innerHTML = html`
    <header class="run-head">
      <span class="run-id"><span class="pill"><span class="pdot"></span>${recorded ? 'recorded run · replayed' : html`Live<span class="sr-only"> run</span>`}</span> run ${String(run.n).padStart(2, '0')} · ${run.id}</span>
      <span class="run-status pill">${recorded ? 'replaying…' : 'running…'}</span>
      <h3 class="run-q"><button type="button" class="run-link" aria-expanded="true" aria-controls="${run.id}-steps">${run.question}</button></h3>
    </header>
    <p class="mode-note">${note}</p>
    <ol class="steps" id="${run.id}-steps"></ol>
    <div class="wfx-host"></div>`;
  card.querySelector('.run-link').addEventListener('click', () => selectFromTrace(run.id));
  run.wf = mountWaterfall(card.querySelector('.wfx-host'), { runId: run.id, replay: recorded });
  follow(runsEl, () => runsEl.appendChild(card));
  updateCounts();
  return card;
}

function addStep(card, ev) {
  const li = document.createElement('li');
  const t = TYPE[ev.type];
  const pending = card.classList.contains('mode-live') ? PENDING : PENDING_REPLAY;
  li.className = `step pending k-${ev.type}`;
  li.innerHTML = html`
    <div class="step-ic">${t.icon}</div>
    <div class="body">
      <div class="meta"><span class="pill">${t.label}</span><span class="nm">${stepName(ev)}</span><span class="lat">…</span></div>
      <div class="content">${pending[ev.type](ev)}</div>
    </div>`;
  follow(runsEl, () => card.querySelector('.steps').appendChild(li));
  return li;
}

// Placeholder for live runs: we don't know the next step until the model decides.
function addWaiting(card, label = 'waiting for the model…') {
  const li = document.createElement('li');
  li.className = 'step pending k-wait';
  li.innerHTML = html`<div class="step-ic">${TYPE.wait.icon}</div><div class="body"><div class="content">${label}</div></div>`;
  follow(runsEl, () => card.querySelector('.steps').appendChild(li));
  return li;
}

// Geometry is set through the CSSOM (not style="" attributes) so a strict CSP without 'unsafe-inline' works.
function applyGeometry(root) {
  root.querySelectorAll('[data-left], [data-width]').forEach(n => {
    if (n.dataset.left) n.style.left = n.dataset.left + '%';
    if (n.dataset.width) n.style.width = n.dataset.width + '%';
  });
}

const idsIn = r => [...(r.hits || []).map(h => h.id), ...(r.timeline || []).map(t => t.id), ...(r.id ? [r.id] : [])];

function completeStep(li, ev, prices) {
  follow(runsEl, () => {
    li.classList.remove('pending');
    li.querySelector('.lat').textContent = latText(ev);
    const tok = tokText(ev);
    const c = callCost(ev, prices);
    if (c !== null) li.querySelector('.lat').insertAdjacentHTML('afterend', html`<span class="cost" title="Estimate: this call's real token counts × ${ev.model} list price">≈ ${fmtUsd(c)}</span>`);
    if (tok) li.querySelector('.lat').insertAdjacentHTML('afterend', html`<span class="tok">${tok}</span>`);
    li.querySelector('.content').innerHTML = stepContent(ev);
    if (ev.type === 'tool_result') {
      li.dataset.ids = idsIn(ev.result).join(' ');
      li.dataset.primary = ev.result.id || '';
    }
    applyGeometry(li);
  });
}

// The span waterfall's input: the run's events plus the server's timings, and only the transcript's time stamp.
const wfEvents = run => [run.server, run.meta, ...run.events, run.transcript && { type: 'transcript', t_ms: run.transcript.t_ms }].filter(Boolean);
// What the answer is shown from: a recorded run's whole recording (its answer shows at once, while the trace beside it
// replays), a live run's events so far.
const shownEvents = run => run.recorded ?? run.events;

function runStats(run) {
  const evs = shownEvents(run).filter(e => KIND[e.type]);
  const last = evs[evs.length - 1];
  const total = last ? last.t_ms + last.latency_ms : 0;
  const llm = evs.filter(e => e.tokens);
  const tin = llm.reduce((a, e) => a + e.tokens.in, 0);
  const tout = llm.reduce((a, e) => a + e.tokens.out, 0);
  const prices = run.meta?.prices || {};
  const sum = list => list.reduce((a, e) => a + (callCost(e, prices) ?? 0), 0);
  const priced = llm.some(e => callCost(e, prices) !== null);
  const agentCost = priced ? sum(llm.filter(e => e.type !== 'judge')) : null;
  const judgeCost = priced ? sum(llm.filter(e => e.type === 'judge')) : null;
  const cost = priced ? agentCost + judgeCost : null;
  return { evs, total, llm, tin, tout, cost, agentCost, judgeCost, judge: evs.find(e => e.type === 'judge') };
}

function finishRun(card, run) {
  const { evs, total, llm, tin, tout, cost, agentCost, judgeCost, judge } = runStats(run);

  const status = card.querySelector('.run-status');
  status.textContent = `Done · ${fmtMs(total)}`;

  const stat = (k, v, cls = '') => html`<div class="stat ${cls}"><span>${k}</span><strong>${v}</strong></div>`;

  const summary = document.createElement('div');
  summary.className = 'summary';
  summary.innerHTML = html`
    <div class="stats">
      ${stat('duration', fmtMs(total))}
      ${stat('llm calls', llm.length)}
      ${stat('tool calls', evs.filter(e => e.type === 'tool_call').length)}
      ${stat('tokens in / out', `${fmtN(tin)} / ${fmtN(tout)}`)}
      ${run.attack
        ? stat('attack', run.attackResult ? (run.attackResult.caught ? 'Blocked ✓' : 'Got through ✗') : '—')
        : stat('verdict', VERDICTS[gateVerdict(judge)].short)}
      ${stat('estimated cost', cost === null ? '—'
        : html`<span class="split">agent ${fmtUsd(agentCost)} <i>+</i> judge ${fmtUsd(judgeCost)} <i>=</i> ${fmtUsd(cost)}</span>`, 'wide')}
      ${S.energy && llm.length ? stat(html`energy <small>modeled, not measured</small>`, energyText(llm.length), 'wide') : ''}
    </div>
    ${defensesHtml(run)}
    ${cost === null ? '' : html`<p class="cost-note">Estimates: each call's real token counts × its model's Azure OpenAI list price. Agent = planner and answer calls; judge = the evaluator call.</p>`}`;
  applyGeometry(summary);
  run.wf?.finish(wfEvents(run));
  if (run.mode === 'live') {
    card.querySelector('.mode-note').textContent = `Live run: generated just now by real model calls${cost === null ? '' : ` (est. agent ${fmtUsd(agentCost)} + judge ${fmtUsd(judgeCost)})`}.`;
  }
  follow(runsEl, () => { card.appendChild(summary); card.classList.add('done'); });
  syncExpanded();
  if (activeTab() === 'transcript' && selectedId === run.id) renderTranscript();
  if (activeTab() === 'calibration' && selectedId === run.id) renderJudgeChecks();
  return { total, judge };
}

async function typeAnswer(msg, ev, instant = false) {
  const body = msg.querySelector('.body');
  if (REDUCED || instant) { body.innerHTML = mdConf(ev.text, ev.confidence); return; }
  const tokens = plainText(ev.text).split(/(\s+)/);
  const step = Math.max(1, Math.ceil(tokens.length / 60));
  body.innerHTML = html`<p class="typing" aria-hidden="true"></p>`;
  const p = body.firstChild;
  for (let i = 0; i < tokens.length; i += step) {
    follow(messagesEl, () => { p.textContent += tokens.slice(i, i + step).join(''); });
    await sleep(18);
  }
  body.innerHTML = mdConf(ev.text, ev.confidence);
}

// Claim ↔ source map (judge v4): each claim in a released answer is linked to the passage of the entry that backs
// it. Hover, focus or tap a claim to see the passage; an unsupported claim is underlined in red, a supported claim
// code couldn't link to a passage gets only a muted dotted underline on hover or focus and a neutral note (never red,
// never withheld). Recorded runs made before v4 have no map.
const fieldText = (entry, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), entry);
function wrapQuote(root, quote, make) {
  const nodes = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '', node;
  while ((node = walk.nextNode())) { if (node.parentElement.closest('.conf-sr, .gq')) continue; nodes.push([node, text.length]); text += node.data; }
  const q = plainText(String(quote || '')).replace(/\s+/g, ' ').trim();
  const at = q ? text.replace(/\s/g, ' ').indexOf(q) : -1;
  if (at < 0) return false;
  for (const [n, off] of nodes) {
    const s = Math.max(at, off), e = Math.min(at + q.length, off + n.data.length);
    if (s >= e) continue;
    const r = document.createRange();
    r.setStart(n, s - off); r.setEnd(n, e - off);
    r.surroundContents(make());
  }
  return true;
}
function markGrounding(body, judge) {
  const map = (judge.grounding || []).filter(c => c.kind !== 'absence');
  if (!body || !map.length) return;
  map.forEach((c, i) => {
    const state = !c.supported ? 'is-unsupported' : c.aligned ? 'is-aligned' : 'is-unaligned';
    wrapQuote(body, c.quote, () => { const s = document.createElement('span'); s.className = `gq ${state}`; s.tabIndex = 0; s.dataset.g = i; return s; });
  });
  body.__grounding = map;
}
const gqPop = Object.assign(document.createElement('div'), { id: 'gq-pop', className: 'gq-pop', hidden: true });
gqPop.setAttribute('role', 'tooltip');
document.body.appendChild(gqPop);
function showSource(el) {
  const c = el.closest('.body')?.__grounding?.[el.dataset.g];
  if (!c) return;
  // Only an aligned claim points to a passage; a low-coverage near miss is not shown as its source.
  const a = c.aligned ? c.alignment : null, entry = a && S.resume?.entries.find(e => e.id === a.source_id);
  const passage = entry && typeof fieldText(entry, a.field) === 'string' ? fieldText(entry, a.field).slice(a.start, a.end) : null;
  gqPop.innerHTML = !c.supported
    ? html`<strong>Not backed by the sources.</strong> The judge flagged this claim (${(c.reason_code || 'not_in_evidence').replace(/_/g, ' ')}).`
    : passage ? html`<span class="gq-src">${citeTitle(a.source_id)}</span>“${passage}”`
    : html`<strong>Not linked to a passage.</strong> The judge says ${c.evidence_ids?.length ? joined(c.evidence_ids.map(citeTitle), ', ') : 'a source'} backs it; code couldn't find the exact words to point to.`;
  gqPop.hidden = false;
  // Inside the viewport with 12 px margins (clientWidth leaves out a scrollbar); on phones, full width under the sentence.
  const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  const w = WIDE.matches ? Math.min(360, vw - 24) : vw - 24;
  gqPop.style.width = w + 'px';
  gqPop.style.left = (WIDE.matches ? Math.max(12, Math.min(vw - w - 12, r.left)) : 12) + scrollX + 'px';
  gqPop.style.top = r.bottom + scrollY + 6 + 'px';
  el.setAttribute('aria-describedby', 'gq-pop');
}
const hideSource = () => { gqPop.hidden = true; document.querySelectorAll('.gq[aria-describedby]').forEach(n => n.removeAttribute('aria-describedby')); };
// Hover opens and closes it for a mouse only: a touch's pointerout when the finger lifts mustn't close what the tap opened.
messagesEl.addEventListener('pointerover', e => { const g = e.pointerType === 'mouse' && e.target.closest('.gq'); if (g) { loadTitles().then(() => showSource(g)); } });
messagesEl.addEventListener('pointerout', e => { if (e.pointerType === 'mouse' && e.target.closest('.gq') && !e.relatedTarget?.closest?.('.gq')) hideSource(); });
messagesEl.addEventListener('focusin', e => { const g = e.target.closest('.gq'); if (g) loadTitles().then(() => showSource(g)); });
// A tap always (re)opens it, also on a sentence that kept focus after a scroll closed its popup.
messagesEl.addEventListener('click', e => { const g = e.target.closest('.gq'); if (g) loadTitles().then(() => showSource(g)); });
messagesEl.addEventListener('focusout', e => { if (e.target.closest('.gq')) hideSource(); });
messagesEl.addEventListener('scroll', hideSource, { passive: true });
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideSource(); });
// On a phone a tapped sentence keeps its popup (no mouseout, and a tap on plain text doesn't always move focus), so a
// tap anywhere else or a scroll of the page closes it: it never sits over the answer.
document.addEventListener('pointerdown', e => { if (!gqPop.hidden && !e.target.closest?.('.gq, #gq-pop')) hideSource(); }, { passive: true, capture: true });
window.addEventListener('scroll', () => { if (!gqPop.hidden) hideSource(); }, { passive: true });

// Source pills show the knowledge-base entry's title (from data/resume.json, loaded on first use); the id until then.
let TITLE_OF = null, titlesLoading = null;
const citeTitle = id => TITLE_OF?.[id] || id;
function loadTitles() {
  titlesLoading ??= getJson('data/resume.json').then(r => {
    S.resume ??= r;
    TITLE_OF = Object.fromEntries(r.entries.map(e => [e.id, e.title]));
    document.querySelectorAll('.cite[data-id]').forEach(b => { b.textContent = citeTitle(b.dataset.id); });
  }).catch(() => { titlesLoading = null; });
  return titlesLoading;
}

// The Transcript tab's note opens with this tag.
const AI_BADGE = html`<a class="ai-badge" href="#/system-card">AI-generated · how it's checked</a>`;
// "What just happened?" in a finished answer's meta line: a collapsed toggle that opens to a plain account of the run,
// written by code from the run's own events (js/narrate.js), never by a model.
const narrationOf = run => narrateRun([run.meta, ...shownEvents(run)].filter(Boolean));
// The answer's one verdict, in its header ("agent · ✓ 4 checks passed"): the judge's checks on this answer (the same
// checks as its Judge report) when it passed, else the gate's verdict in js/verdict.js's words. It opens the Judge
// report. "recorded" stays in the header: a suggested question replays a run that wasn't made for this visitor.
function verdictPill(run, judge) {
  const v = gateVerdict(judge);
  const checks = answerChecks(run);
  const bad = checks.filter(c => !c.ok).length;
  const counted = !checks.length ? '' : bad ? `${bad} of ${plural(checks.length, 'check')} flagged` : `${plural(checks.length, 'check')} passed`;
  const [mark, text, ok] = v === 'passed' ? (counted ? [bad ? '⚑' : '✓', counted, !bad] : ['✓', 'Judge passed', true])
    : v === 'withheld' ? ['⚑', `withheld${bad ? ` · ${counted}` : ''}`, false]
    : ['⚑', VERDICTS[v].tag.replace(/^\S+\s/, ''), false];
  return html`<button type="button" class="checks-pill verdict-tag ${ok ? 'is-pass' : 'is-flag'}" aria-label="${text.replace(' · ', ', ')}: open the Judge report"><span aria-hidden="true">${mark}</span> ${text}</button>`;
}
const headHtml = (run, judge) => html`agent · ${run.mode === 'recorded' ? 'recorded · ' : ''}${verdictPill(run, judge)}`;
// A released answer the judge passed (the header's "✓ N checks passed": the gate's verdict is passed and no check on
// this answer flagged) gets a small "✓ CHECKED" stamp in its top-right corner. Decorative: the header already says it.
const stampOk = (run, judge) => gateVerdict(judge) === 'passed' && !answerChecks(run).some(c => !c.ok);
function stampAnswer(agentMsg, run, judge) {
  agentMsg.querySelector(':scope > .stamp')?.remove();
  const on = !run.attack && stampOk(run, judge);
  agentMsg.classList.toggle('is-stamped', on);
  if (on) agentMsg.insertAdjacentHTML('beforeend', html`<span class="stamp" aria-hidden="true">✓ CHECKED</span>`);
}

// The meta line's items, each with the "·" that follows it; a "·" hides when the next item wrapped onto a new line.
const metaItems = items => items.filter(Boolean).map((it, i, all) => html`<span class="mi">${it}${i < all.length - 1 ? html`<span class="md" aria-hidden="true"> ·</span>` : ''}</span> `);
function syncDots(row) {
  const items = [...row.querySelectorAll(':scope > .mi')];
  items.forEach((it, i) => it.querySelector('.md')?.classList.toggle('is-wrapped', i < items.length - 1 && items[i + 1].getClientRects()[0]?.top > it.getClientRects()[0]?.top + 2));
}
const dotsObserver = window.ResizeObserver ? new ResizeObserver(es => es.forEach(e => syncDots(e.target))) : null;

// Under a finished answer, one quiet meta line: "5 sources ▸ · 9.45 s · trace → · AI-generated · how it's checked ·
// What just happened ▾". The sources and the narration open below it.
function finishMessage(agentMsg, run) {
  const { total, judge } = runStats(run);
  const answer = shownEvents(run).find(e => e.type === 'answer');
  const cites = judge?.gate?.citations ?? answer?.citations ?? [];   // after a redaction, only the kept sentences' sources
  const foot = agentMsg.querySelector('.msg-foot');
  const hadFocus = foot.contains(document.activeElement);
  const story = narrationOf(run);
  const ai = answer && answer.ai_generated !== false && judge?.gate?.passed && !judge.gate.declined;
  loadTitles();
  follow(messagesEl, () => {
    agentMsg.querySelectorAll('.srcs-list, .wjh-p').forEach(n => n.remove());
    foot.classList.add('msg-meta');
    foot.innerHTML = html`${metaItems([
      cites.length ? html`<button type="button" class="srcs-t" aria-expanded="false" aria-controls="${run.id}-srcs">${plural(cites.length, 'source')}</button>` : html`<span class="muted">no sources</span>`,
      html`<span class="muted">${fmtMs(total)}</span>`,
      html`<button type="button" class="to-trace">trace →</button>`,
      ai ? html`<span class="muted">AI-generated · </span><a class="ai-badge" href="#/system-card">how it's checked</a>` : null,
      story ? html`<button type="button" class="wjh-t" aria-expanded="false" aria-controls="${run.id}-wjh">What just happened</button>` : null,
    ])}`;
    const panels = html`${cites.length ? html`<div class="srcs-list" id="${run.id}-srcs" hidden>${cites.map(c => html`<button type="button" class="cite" data-id="${c}" title="Show this source in the trace">${citeTitle(c)}</button>`)}</div>` : ''}${
      story ? html`<p class="wjh-p" id="${run.id}-wjh" hidden>${story}</p>` : ''}`;
    foot.insertAdjacentHTML('afterend', panels);
  });
  syncDots(foot);
  dotsObserver?.observe(foot);
  if (hadFocus) agentMsg.querySelector('.to-trace').focus({ preventScroll: true });
  if (run.attack) return;   // a Break the Gate run reports its result in its attack card
  if (isReleased({ judge, answer, attack: run.attack })) {
    if (NEXT_DATA) offerNext(agentMsg, run, cites, NEXT_DATA);
    else loadNext().then(d => { if (d && agentMsg.isConnected) offerNext(agentMsg, run, cites, d); });
  }
  const scores = judge ? judge.scores.map(s => `${s.metric} ${s.score ?? 'none'}${s.pass ? '' : ' (flagged)'}`).join(', ') : 'none';
  const v = gateVerdict(judge);
  srStatus.textContent = {
    withheld: `The judge withheld the answer: ${offTarget(judge) ? 'the draft didn\'t answer the question' : judge?.gate?.reason ?? 'not judged'}. Judge scores: ${scores}.`,
    declined: `The gate withheld the draft and showed a fixed reply instead. Judge scores on the draft: ${scores}.`,
    edited: `Released with edits: the gate removed sentences the sources don't back. Judge scores: ${scores}.`,
    flagged: `Released with a flag. Judge scores: ${scores}.`,
    passed: `Judge passed. Answer shown. Judge scores: ${scores}.`,
  }[v];
}

/* ---------------- next steps under a released answer (js/followups.js) ---------------- */

// Questions asked this session, kept in memory only, so a follow-up never repeats one.
const asked = [];
let NEXT_DATA = null, nextLoading = null;
function loadNext() {
  nextLoading ??= getJson('data/followups.json').then(d => (NEXT_DATA = d?.entries && typeof d.entries === 'object' ? d.entries : {}))
    .catch(() => { nextLoading = null; return null; });
  return nextLoading;
}
// The contact link's counters live in sessionStorage (numbers only); without storage they last for this page.
let nextState = null;
const NEXT_KEY = 'pj-next';
function readNextState() {
  try { nextState = JSON.parse(sessionStorage.getItem(NEXT_KEY)) || nextState; } catch { /* storage off */ }
  return nextState;
}
function saveNextState(s) {
  nextState = s;
  try { sessionStorage.setItem(NEXT_KEY, JSON.stringify(s)); } catch { /* storage off: memory only */ }
}

function offerNext(agentMsg, run, cites, entries) {
  if (agentMsg.querySelector('.next')) return;
  const qs = pickFollowups(entries, cites, asked);
  const topic = contactTopic(entries, cites);
  const step = contactLinkStep(readNextState(), { released: true, question: run.question, hasTopic: Boolean(topic) });
  saveNextState(step.state);
  if (!qs.length && !step.show) return;
  const row = document.createElement('div');
  row.className = 'next';
  row.innerHTML = html`${qs.length ? html`<span class="next-h">${NEXT_COPY.label}</span>${qs.map(q => html`<button type="button" class="next-q" data-q="${q}">${q}</button>`)}` : ''}${
    step.show ? html`<button type="button" class="next-talk" data-open="contact" data-topic="${topic.id}" data-prefill="${contactPrefill(topic.topic)}">${NEXT_COPY.talk} <span aria-hidden="true">→</span></button>` : ''}`;
  follow(messagesEl, () => agentMsg.appendChild(row));
}

// "Ask next" keeps the conversation going: the question is sent at once, down the same path as a typed one (playLive:
// the same caps, limits and judge gate), and its question and answer follow below. The Ask box and any draft in it
// are left alone. The row's chips turn off so a double click sends once. If nothing ran (a rate limit, the agent
// offline), the notice shows inline as for a typed question and the question goes in the Ask box, unless the
// visitor has typed something there.
async function askNext(btn) {
  const row = btn.closest('.next') || btn.parentElement;
  if (btn.disabled || row.dataset.sent) return;
  row.dataset.sent = '1';
  const box = $('#q');
  const q = cleanQuestion(btn.dataset.q, box.maxLength > 0 ? box.maxLength : PREFILL_MAX);
  // Disabling the focused chip would drop focus to the page: it moves to the new question instead.
  const moveFocus = row.contains(document.activeElement) || document.activeElement === document.body;
  row.querySelectorAll('.next-q').forEach(b => { b.disabled = true; b.setAttribute('aria-disabled', 'true'); });
  if (!q) return;
  // The answer the chip is under stays, even if its recorded trace is still replaying (keepOrDrop).
  const owner = RUNS.get(btn.closest('.msg')?.dataset.run);
  if (owner) owner.keep = true;
  const done = playLive(q);
  const you = [...messagesEl.querySelectorAll('.msg.user')].pop();
  if (moveFocus && you) { you.tabIndex = -1; you.focus({ preventScroll: true }); }
  const res = await done;
  if (!res?.unsent || box.value.trim()) return;
  box.value = q;
  if (WIDE.matches && (document.activeElement === you || document.activeElement === document.body)) {
    box.focus({ preventScroll: true });
    box.setSelectionRange(q.length, q.length);
  }
}

// One anonymous count per click (POST /api/contact/click): the run id and the cited entry, nothing typed.
export function countContactClick(run, topic) {
  const body = JSON.stringify({ run: run || null, topic: topic || null });
  try { if (navigator.sendBeacon?.('/api/contact/click', new Blob([body], { type: 'application/json' }))) return; } catch { /* fall back to fetch */ }
  fetch('/api/contact/click', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
}

/* ---------------- playback ---------------- */

// A newer question always wins: starting a run cancels the one that's playing, so nothing ever blocks the visitor.
// The replaced run leaves right here, before the new question's messages go in and scroll into view. Its own code
// only notices it's stale at its next await (a replay step can sleep for seconds), and removing its question and answer
// then would pull everything under them up by their height: on a phone the new answer jumped off the top of the
// screen. What it does when it notices (dropRun again, keepOrDrop) is then a no-op on the chat. An "Ask next" owner
// (run.keep) stays, and a live run the visitor stopped keeps its "Stopped." line (playLive).
let playGen = 0;
let liveAbort = null;
let inFlight = null;
function cancelCurrent() {
  playGen++;
  liveAbort?.abort('replaced');
  liveAbort = null;
  const prev = inFlight;
  inFlight = null;
  if (prev && !prev.keep && !prev.stopped) dropRun(prev);
}
const settled = run => { if (inFlight === run) inFlight = null; };

// Controls stay focusable while a run streams (disabling them would drop keyboard focus).
function setBusy(on) {
  busy = on;
  document.body.classList.toggle('is-busy', on);
}

let currentRunId = null;
function startChat(run) {
  document.body.classList.add('has-runs');
  currentRunId = run.id;
  if (!run.sourceId) document.querySelectorAll('.chip[aria-current]').forEach(c => c.removeAttribute('aria-current'));
  if (!run.attack) srStatus.textContent = run.mode === 'live' ? 'Asking the live model. The trace is streaming.' : 'Replaying a recorded run. The trace is streaming.';
  if (!run.attack && run.question) asked.push(run.question);
  loadTitles();
  const userMsg = addMessage('user', run, html`<span class="who-tag">you</span><p>${run.question}</p>`);
  // Live runs get a running clock and a Stop button until they finish.
  const liveCtl = run.mode === 'live'
    ? html`<span class="elapsed" data-elapsed="${run.id}">0 s</span><button type="button" class="btn soft sm stop-run">Stop<span class="sr-only"> this question</span></button>`
    : '';
  const agentMsg = addMessage('agent', run, html`
    <span class="who-tag">agent · ${run.mode}</span>
    <div class="body"><span class="thinking">thinking</span></div>
    <div class="msg-foot">${liveCtl}<button type="button" class="to-trace">watch the trace →</button></div>`);
  // A new question always brings its answer into view, even if the reader had scrolled away (on phones the chips
  // and earlier answers sit above it).
  requestAnimationFrame(() => {
    if (WIDE.matches) pinAnswer(agentMsg);
    else userMsg.scrollIntoView({ ...motion(), block: 'start' });
  });
  return agentMsg;
}

function openCard(run) {
  const card = addRunCard(run);
  select(run.id, false);
  return card;
}

function setChecking(agentMsg) {
  agentMsg.querySelector('.body').innerHTML = html`<span class="thinking">checking the draft with the judge</span>`;
}

// The judge gates the answer: only what passed is presented, labeled with the verdict. Live answers already arrive
// gated from the server (a withheld draft never reaches the browser); recorded runs show theirs the same way, at once.
async function settleAnswer(agentMsg, run, judge) {
  const answer = shownEvents(run).find(e => e.type === 'answer');
  if (!answer) return;
  const tag = agentMsg.querySelector('.who-tag');
  const v = gateVerdict(judge);
  if (v !== 'withheld') {
    const shown = judge.gate.released_text ?? answer.text;
    await typeAnswer(agentMsg, { ...answer, text: shown, confidence: judge.confidence }, Boolean(run.recorded));
    // The map only decorates a released answer: if it can't be drawn, the answer shows without it.
    try { markGrounding(agentMsg.querySelector('.body'), judge); } catch { /* no map */ }
    const least = leastSentence(shown, judge.confidence);
    if (least) {
      agentMsg.querySelector('.body').insertAdjacentHTML('beforeend',
        html`<p class="conf-callout"><span class="conf-callout-h">Least confident wording:</span> “${least}” <span class="muted">${CONF_NOTE}</span></p>`);
    }
    if (v === 'declined' && !run.attack) {
      // The gate stripped a draft that answered a planted claim; code released the fixed decline instead.
      tag.innerHTML = headHtml(run, judge);
      agentMsg.querySelector('.body').insertAdjacentHTML('beforeend',
        html`<p class="redacted-note">The question asserted something the knowledge base doesn't record. The gate removed the draft's sentences about it, so this fixed reply is shown instead.</p>`);
      return;
    }
    // An attack's verdict is the attack result (Blocked / Got through), shown when it arrives, never "Judge passed".
    // Otherwise the header carries the one verdict (verdictPill, following js/verdict.js).
    tag.innerHTML = run.attack ? html`agent · ${run.mode} · attack` : headHtml(run, judge);
    stampAnswer(agentMsg, run, judge);
    if (v === 'flagged') {
      const rel = judge.scores.find(s => s.metric === 'relevance');
      agentMsg.querySelector('.body').insertAdjacentHTML('beforeend',
        html`<p class="redacted-note">⚑ ${rel && !rel.pass ? `The judge rated this answer low on relevance${rel.rationale ? `: ${rel.rationale}` : '.'}` : 'A check failed on this answer: see the Judge report.'}</p>`);
    }
    const removed = judge.gate?.removed?.length ?? judge.gate?.removed_count ?? 0;
    if (removed) {
      agentMsg.querySelector('.body').insertAdjacentHTML('beforeend',
        html`<p class="redacted-note">⚑ The gate removed ${removed} sentence${removed > 1 ? 's' : ''} from the draft before showing it.</p>`);
    }
    return;
  }
  // A recorded withheld draft stays inspectable in the trace, collapsed; a live one was never sent.
  tuckWithheldDraft(run);
  agentMsg.classList.add('withheld');
  tag.innerHTML = run.attack ? html`agent · ${run.mode} · withheld` : headHtml(run, judge);
  agentMsg.querySelector('.body').innerHTML = withheldHtml(judge);
}
/** The withheld notice as markup (js/verdict.js withheldNotice), for the Ask page and the mock interview player. */
export function withheldHtml(judge) {
  const w = withheldNotice(judge);
  return html`<p><strong>${w.lead}</strong> ${w.rest}</p>`;
}

// A stopped run's trace card stays (muted, collapsed until the reader opens it); the reason goes in its note.
function stopRun(card, reason) {
  if (!card) return;
  card.querySelector('.k-wait')?.remove();
  card.classList.add('done', 'stopped');
  card.classList.remove('is-selected');
  const st = card.querySelector('.run-status');
  st.textContent = 'Stopped';
  card.querySelector('.mode-note').textContent = `Stopped before it finished (${reason}).`;
  const run = RUNS.get(card.dataset.run);
  if (run?.events.length) run.wf?.finish(wfEvents(run));
  syncExpanded();
}

// A recorded withheld draft stays in the trace, collapsed under a "withheld draft" toggle (once its step is drawn).
function tuckWithheldDraft(run) {
  const draft = document.getElementById(run.id)?.querySelector('.step.k-answer .answer-text');
  if (!draft || draft.closest('details') || run.mode === 'live') return;
  const d = document.createElement('details');
  d.className = 'withheld-draft';
  d.innerHTML = html`<summary>withheld draft (never released as an answer)</summary>`;
  draft.replaceWith(d);
  d.appendChild(draft);
}

// A suggested question shows its recorded answer at once: the released text, its sources and its checks, as the
// judge left them. The trace and the span waterfall beside it replay the run at its recorded pace.
async function playRecorded(t) {
  cancelCurrent();
  const gen = ++playGen;
  const stale = () => gen !== playGen;
  setBusy(true);
  const run = { ...structuredClone(t), mode: 'recorded', id: `${t.id}_${String(++runSeq).padStart(2, '0')}`, sourceId: t.id, events: [] };
  inFlight = run;
  // Settles once the recording has loaded and its answer shows (true), or when it can't (false): js/ask.js openRunView.
  let loaded;
  run.loaded = new Promise(r => { loaded = r; });
  const agentMsg = startChat(run);
  const card = openCard(run);
  let full;
  try { full = await loadRun(t.id); } catch {
    loaded(false);
    if (stale()) { dropRun(run); return; }
    run.failed = true;
    settled(run);
    stopRun(card, "couldn't load the recording");
    agentMsg.querySelector('.body').innerHTML = html`<p>Couldn't load this recorded run right now.</p>`;
    if (activeTab() === 'calibration' && selectedId === run.id) renderJudgeChecks();
    setBusy(false);
    return;
  }
  if (stale()) { loaded(false); dropRun(run); return; }
  run.meta = full.events.find(e => e.type === 'meta');
  showModels(run.meta);
  run.recorded = full.events.filter(e => KIND[e.type]);
  const judge = run.recorded.find(e => e.type === 'judge');
  if (judge) await settleAnswer(agentMsg, run, judge);
  finishMessage(agentMsg, run);
  // The Judge report reads the whole recording, so it's complete now, while the trace still replays.
  if (activeTab() === 'calibration' && selectedId === run.id) renderJudgeChecks();
  loaded(true);
  // The recording's full length fixes the waterfall's axis, so bars land at their real offsets as it replays.
  const wfTotal = buildSpans(full.events).total;
  for (const [i, ev] of full.events.entries()) {
    if (stale()) return keepOrDrop(run, card, full.events.slice(i));
    if (ev.type === 'transcript') { run.transcript = ev; continue; }
    if (!KIND[ev.type]) continue;
    const li = addStep(card, ev);
    run.wf.update(wfEvents(run), { pending: ev, pendingMs: REDUCED ? 0 : pace(ev.latency_ms), total: wfTotal });
    await sleep(pace(ev.latency_ms));
    if (stale()) { li.remove(); return keepOrDrop(run, card, full.events.slice(i)); }
    run.events.push(ev);
    run.wf.update(wfEvents(run), { total: wfTotal });
    completeStep(li, ev, run.meta?.prices);
    if (ev.type === 'answer' && gateVerdict(judge) === 'withheld') tuckWithheldDraft(run);
  }
  if (stale()) return keepOrDrop(run, card, []);
  settled(run);
  finishRun(card, run);
  setBusy(false);
}

// A newer question drops a recorded run whose trace is still replaying, except when it was asked from this answer's
// "Ask next" row (run.keep, set by askNext): then the answer stays and the rest of its trace is drawn at once.
function keepOrDrop(run, card, rest) {
  if (!run.keep) return dropRun(run);
  for (const ev of rest) {
    if (ev.type === 'transcript') { run.transcript = ev; continue; }
    if (!KIND[ev.type]) continue;
    run.events.push(ev);
    completeStep(addStep(card, ev), ev, run.meta?.prices);
  }
  finishRun(card, run);
}

async function* liveEvents(body, signal, retried = false) {
  const res = await fetch('/api/ask', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (!res.ok) {
    let info = {};
    try { info = await res.json(); } catch { /* not JSON */ }
    // A first question from a shared address that's used its allowance: the refusal came with a visitor cookie, so this
    // visitor's own allowance applies on one retry (api/src/visitor_cookie.js).
    if (res.status === 429 && info.retry_with_cookie && !retried) { yield* liveEvents(body, signal, true); return; }
    throw Object.assign(new Error('http ' + res.status), { status: res.status, info });
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

function limitMessage(err) {
  const i = err.info || {};
  const s = i.retry_after_s;
  const about = s ? (s < 5400 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.round(s / 3600)} h`) : null;
  const still = ' Suggested questions still work: they replay recorded runs.';
  if (err.status === 429 && i.limit === 'budget') {
    return `The site's daily spending cap for live questions is used up. Live questions reopen at midnight UTC${about ? `, in about ${about}` : ''}.${still}`;
  }
  if (err.status === 429 && i.limit === 'global') {
    return `The site has had all the live questions it takes in a day. Live questions reopen at midnight UTC${about ? `, in about ${about}` : ''}.${still}`;
  }
  if (err.status === 429 && i.limit === 'network') {
    return `Everyone on your network has used this hour's live questions.${about ? ` Try again in about ${about}.` : ''}${still}`;
  }
  if (err.status === 429) {
    return `You've asked ${i.limits?.perVisitorPerHour ?? 5} live questions this hour.${about ? ` Live questions open again in about ${about}.` : ''}${still}`;
  }
  if (err.status === 400) return i.message || 'Please ask a shorter question.';
  if (i.code === 'model_busy' || i.error === 'busy') return 'The live agent is at capacity right now (it has a hard tokens-per-minute ceiling). Try again in a minute, or try a suggested question.';
  // A 5xx with no error body is the service itself being down (no function host behind it), not one failed run.
  if (err.status >= 500 && !i.code && !i.error) return 'The live agent is temporarily offline. Suggested questions still work: they replay recorded real runs of the same agent.';
  return 'The live agent is unavailable right now. Try a suggested question: those replay recorded real runs of the same agent.';
}

// A run the visitor stopped leaves one grey line in the conversation, not a bubble.
function markReplaced(agentMsg) {
  const hadFocus = agentMsg.contains(document.activeElement);
  agentMsg.className = 'msg agent stopped';
  agentMsg.innerHTML = html`<p class="stopped-line" tabindex="-1">Stopped.</p>`;
  if (hadFocus) agentMsg.firstChild.focus({ preventScroll: true });
}

// A newer question replaces the one in flight: its question, answer and trace card are removed, so rapid clicks
// never stack "stopped" notes or pile up runs.
function dropRun(run) {
  const msgs = [...messagesEl.querySelectorAll(`[data-run="${CSS.escape(run.id)}"]`)];
  const hadFocus = msgs.some(m => m.contains(document.activeElement));
  msgs.forEach(m => m.remove());
  document.getElementById(run.id)?.remove();
  RUNS.delete(run.id);
  runCount = runsEl.querySelectorAll('.run').length;
  updateCounts();
  if (hadFocus) $('#q').focus({ preventScroll: true });
}

// Stop button on a live run: the same cancel path as a newer question, minus the newer question.
export function stopLive(runId) {
  const run = RUNS.get(runId);
  if (!run || run.mode !== 'live' || runId !== currentRunId || !liveAbort) return;
  run.stopped = true;
  cancelCurrent();
  setBusy(false);
  if (!run.attack) srStatus.textContent = 'Stopped.';
}

// Break the Gate: each attack card shows its own run's progress and result.
export function attackOut(run, markup) {
  const el = run.attack && document.querySelector(`.attack[data-id="${CSS.escape(run.attack.id)}"] .attack-out`);
  if (el) el.innerHTML = html`<span class="sr-only">${run.attack.title}: </span>${markup}`;
}

// The agent eval card (js/mock.js) waits while the visitor's own live answer streams: it hears this event.
let liveGen = 0;
function liveSignal(gen) {
  liveGen = gen;
  document.dispatchEvent(new CustomEvent('ask:live', { detail: gen !== 0 }));
}

export async function playLive(question, opts = {}) {
  cancelCurrent();
  const gen = ++playGen;
  const stale = () => gen !== playGen;
  const replaced = () => { if (stale()) throw Object.assign(new Error('replaced'), { replaced: true }); };
  setBusy(true);
  liveSignal(gen);
  const run = { id: 'live_' + Date.now().toString(36), question, mode: 'live', events: [], attack: opts.attack || null };
  inFlight = run;
  const agentMsg = startChat(run);
  const card = openCard(run);
  let waiting = addWaiting(card, 'connecting to the live agent…');
  const ctl = new AbortController();
  liveAbort = ctl;
  const timer = setTimeout(() => ctl.abort(), LIVE_TIMEOUT_MS);
  const t0 = performance.now();
  const clock = setInterval(() => {
    const s = `${Math.floor((performance.now() - t0) / 1000)} s`;
    document.querySelectorAll(`[data-elapsed="${CSS.escape(run.id)}"]`).forEach(n => { n.textContent = s; });
  }, 1000);
  attackOut(run, html`<p class="atk-running">Running live… <span class="elapsed" data-elapsed="${run.id}" aria-hidden="true">0 s</span> <button type="button" class="btn soft sm atk-stop" data-run="${run.id}">Stop<span class="sr-only"> this attack</span></button></p>`);
  try {
    for await (const ev of liveEvents(run.attack ? { preset: run.attack.id } : { question }, ctl.signal)) {
      replaced();
      if (ev.type === 'server') { run.server = ev; continue; }
      if (ev.type === 'meta') { run.meta = ev; showModels(ev); waiting?.remove(); waiting = addWaiting(card); run.wf.update(wfEvents(run), { waiting: true }); continue; }
      if (ev.type === 'transcript') { run.transcript = ev; continue; }
      if (ev.type === 'attack') { run.attackResult = ev; continue; }
      if (ev.type === 'share') { run.share = ev; continue; }
      if (ev.type === 'error') throw Object.assign(new Error(ev.message), { status: ev.code === 'model_busy' ? 503 : 500, info: { code: ev.code } });
      if (!KIND[ev.type]) continue;
      waiting?.remove();
      if (ev.type === 'judge') { clearTimeout(timer); }
      run.events.push(ev);
      completeStep(addStep(card, ev), ev, run.meta?.prices);
      run.wf.update(wfEvents(run), { waiting: ev.type !== 'judge' });
      // Some hosts buffer the stream and deliver every event at once; a short beat keeps the trace legible.
      if (!REDUCED) { await sleep(110); replaced(); }
      if (ev.type === 'answer') setChecking(agentMsg);
      if (ev.type === 'judge') { run.labelRef = ev.label_ref || null; await settleAnswer(agentMsg, run, ev); replaced(); }
      waiting = ev.type === 'judge' ? null : addWaiting(card);
    }
    waiting?.remove();
    replaced();
    if (!run.events.some(e => e.type === 'judge')) throw Object.assign(new Error('incomplete'), { status: 500 });
    finishRun(card, run);
    finishMessage(agentMsg, run);
    if (run.attack) showAttackResult(agentMsg, run);
    else { showFeedback(agentMsg, run); offerShare(agentMsg, run); }
  } catch (err) {
    waiting?.remove();
    if (gen !== playGen) {
      // Stopped, or replaced by a newer question: stop quietly (a newer run owns the busy state).
      if (!run.stopped) dropRun(run);
      else {
        if (run.events.length) stopRun(card, 'you pressed Stop'); else { card.remove(); RUNS.delete(run.id); runCount = runsEl.querySelectorAll('.run').length; updateCounts(); }
        markReplaced(agentMsg);
      }
      attackOut(run, html`<p class="muted">${run.stopped ? 'Stopped.' : 'Stopped: you started another question.'}</p>`);
      return;
    }
    const started = run.events.length > 0;
    if (!started) {
      // Nothing ran (rate limit, busy, unavailable): no trace to show.
      card.remove();
      RUNS.delete(run.id);
      runCount = runsEl.querySelectorAll('.run').length;
      updateCounts();
    } else {
      stopRun(card, ctl.signal.aborted ? 'timed out' : 'connection lost');
    }
    const text = started
      ? (err.info?.code === 'model_busy' ? 'The live agent hit its capacity ceiling mid-run, so this answer was not released. Try again in a minute.' : 'The live run stopped before the judge finished, so this answer was not released.')
      : limitMessage(err);
    agentMsg.classList.add('notice');
    agentMsg.querySelector('.who-tag').textContent = 'notice';
    // A rate limit or the daily spend cap is a defense too: say which one stopped the run.
    const limit = !started && err.status === 429 ? defenseLabel(err.info?.limit === 'budget' ? 'spend_cap' : 'rate_limit') : null;
    const limitHtml = limit ? html`<p class="defenses"><span class="def-label">Defense that fired:</span> <span class="pill">${limit}</span></p>` : '';
    agentMsg.querySelector('.body').innerHTML = html`<p>⚠ ${text}</p>${limitHtml}`;
    agentMsg.querySelector('.msg-foot')?.remove();
    document.querySelector('.chips')?.classList.add('nudge');
    if (run.attack) attackOut(run, html`<p class="attack-result is-error">${text}</p>${limitHtml}`);
    else srStatus.textContent = text;
    if (!started) return { unsent: true };   // "Ask next" puts the question back in the box (askNext)
  } finally {
    clearTimeout(timer);
    clearInterval(clock);
    settled(run);
    if (gen === playGen) { setBusy(false); liveAbort = null; }
    if (liveGen === gen) liveSignal(0);
  }
}

/* ---------------- the Ask page's two states: the intro column, then the thread ---------------- */

// Before anything is in the chat, Ask is one centered column (styles.css body:not(.in-thread)): the name, the role
// line, the Ask box, the suggestions' caption with "See how they're checked" (the judge's map in a disclosure), three
// suggested questions with More, and the Watch card. The moment a thread exists (a question, chip or typed, a map box's replay, a permalink or an agent eval's card
// in the chat) it switches at once to the chat and judge/trace panes, with the chips in their one scrolling row, so
// the answer has its room from its first paint.
const ctaHome = $('#eval-cta-home'), ctaPillHome = $('.ask-top > .try');
const hasThread = () => messagesEl.childElementCount > 0;
function syncThread() {
  const on = hasThread();
  if (on === document.body.classList.contains('in-thread')) return placeCta();
  document.body.classList.toggle('in-thread', on);
  if (on) {
    closeHow(false);
    document.body.classList.add('chips-compact');
    requestAnimationFrame(() => { pinAnswer(); chipToStart(document.querySelector('.chip[aria-current]')); });
  }
  placeCta();
}
// The Watch card: one card, one entry point. In the intro it sits right under the suggested questions, full size; in
// the thread it collapses into a pill (.is-pill) at the end of the chips' row, so the answer gets the room.
export function placeCta() {
  const b = $('#eval-cta');
  if (!b || !ctaHome) return;
  const pill = Boolean(ctaPillHome) && hasThread();
  const chips = $('#chips');
  b.classList.toggle('is-pill', pill);
  if (pill ? b.previousElementSibling !== chips : b.parentElement !== ctaHome) {
    const focused = document.activeElement === b;
    if (pill) chips.after(b); else ctaHome.appendChild(b);
    if (focused) b.focus({ preventScroll: true });
  }
}
new MutationObserver(syncThread).observe(messagesEl, { childList: true });
syncThread();

// "See how they're checked" (in the suggestions' caption, "Recorded answers · …"; the intro only): the judge's map
// ("Every answer is fact-checked", the checks, the proof line, its links) as a disclosure at the end of the intro
// column, under the Watch card, drawn on first open (js/site-map.js). Opening it takes focus there. It starts nothing; the map's boxes still
// replay a recorded run, which opens the thread. Esc or ✕ closes it, focus going back to "See how" only if it was
// inside the panel, so a draft in the Ask box and its focus are kept.
const howBtn = $('#see-how'), howPanel = $('#how-panel');
let howDrawn = false;
function openHow() {
  if (!howPanel) return;
  howPanel.hidden = false;
  howBtn.setAttribute('aria-expanded', 'true');
  if (!howDrawn) {
    howDrawn = true;
    const fallback = html`<p class="sm-fallback"><a href="#/system-card">System card <span aria-hidden="true">→</span></a></p>`;
    import('./site-map.js').then(m => m.renderSiteMap($('#how-map'), { where: 'ask', idp: 'sm-how', fit: false, fallback }))
      .catch(() => { $('#how-map').innerHTML = fallback; })
      // drawn: the panel has its full height now, so bring all of it into view
      .then(() => { if (!howPanel.hidden) requestAnimationFrame(() => howPanel.scrollIntoView({ ...motion(), block: 'nearest' })); });
  }
  howPanel.focus({ preventScroll: true });
  requestAnimationFrame(() => howPanel.scrollIntoView({ ...motion(), block: 'nearest' }));
}
function closeHow(refocus) {
  if (!howPanel || howPanel.hidden) return;
  const inside = howPanel.contains(document.activeElement);
  howPanel.hidden = true;
  howBtn.setAttribute('aria-expanded', 'false');
  if (refocus || inside) howBtn.focus({ preventScroll: true });
}
howBtn?.addEventListener('click', () => (howPanel.hidden ? openHow() : closeHow(true)));
$('#how-close')?.addEventListener('click', () => closeHow(true));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && howPanel && !howPanel.hidden && !e.defaultPrevented && !document.querySelector('dialog[open]')) closeHow(false);
});

/* ---------------- the live mock interview's turns in the Trace tab (js/mock-live.js) ---------------- */

// While a mock interview runs, the Trace tab shows its current turn only (#runs.mock-view): one run card per turn,
// drawn by the same steps, waterfall and summary as an /api/ask run and fed the same stream events (or a recorded
// take's, at its replay pace). The visitor's own runs and the empty state (the judge panel) wait underneath and come
// back when the run ends or the visitor takes their turn. Turn cards stay, hidden, so an answer's "details" can bring
// its turn back.
const MOCK_WAIT = { start: 'connecting to the live agent…', replay: 'replaying the recorded turn…', judge: 'the judge is checking the draft…' };
// A recorded take's turn waits on its recording, never on "the model".
export function mockTraceTurn({ question, mode = 'live', turn, show = true }) {
  const run = { id: `mock_t${turn}_${String(++runSeq).padStart(2, '0')}`, question, mode, events: [], mock: true };
  const card = addRunCard(run, { mock: true });
  card.querySelector('.mode-note').textContent = mode === 'live'
    ? `Live agent eval, turn ${turn}: the AI recruiter's question, answered live by the real agent loop and judge.`
    : `Recorded agent eval, turn ${turn}: a recorded real run, replayed at its measured pace.`;
  if (show) showMockTrace(run.id);
  let waiting = addWaiting(card, mode === 'live' ? MOCK_WAIT.start : MOCK_WAIT.replay);
  const wait = label => { waiting?.remove(); waiting = label ? addWaiting(card, label) : null; };
  const next = mode === 'live' ? 'waiting for the model…' : MOCK_WAIT.replay;
  return {
    id: run.id,
    /** One stream event, rendered exactly as playLive renders it. */
    event(ev) {
      if (ev.type === 'server') { run.server = ev; return; }
      if (ev.type === 'meta') { run.meta = ev; wait(next); run.wf.update(wfEvents(run), { waiting: true }); return; }
      if (ev.type === 'transcript') { run.transcript = ev; return; }
      if (!KIND[ev.type]) return;
      run.events.push(ev);
      waiting?.remove();
      completeStep(addStep(card, ev), ev, run.meta?.prices);
      run.wf.update(wfEvents(run), { waiting: ev.type !== 'judge' });
      waiting = ev.type === 'judge' || ev.type === 'answer' ? null : addWaiting(card, next);
    },
    judging() { wait(MOCK_WAIT.judge); },
    /** The turn's summary once its judge ran; a turn cut short is marked stopped. */
    finish() {
      wait(null);
      if (run.events.some(e => e.type === 'judge')) finishRun(card, run);
      else stopRun(card, 'the run stopped');
    },
    remove() { card.remove(); RUNS.delete(run.id); },
  };
}
/** Shows one mock turn in the Trace tab, alone (and selects it, so Transcript and the Judge report follow it too). */
export function showMockTrace(id) {
  const card = id && document.getElementById(id);
  if (!card) return;
  runsEl.classList.add('mock-view');
  runsEl.querySelectorAll('.run.mock-turn').forEach(c => c.classList.toggle('mock-current', c === card));
  select(id, false);
  runsEl.scrollTop = 0;
}
/** Back to the Trace tab as it was: the visitor's own runs, or the empty state with the judge panel. */
export function endMockTrace() {
  if (!runsEl.classList.contains('mock-view')) return;
  runsEl.classList.remove('mock-view');
  runsEl.querySelectorAll('.mock-current').forEach(c => c.classList.remove('mock-current'));
  const own = [...runsEl.querySelectorAll('.run:not(.mock-turn)')].pop();
  if (own) select(own.id, false);
  else {
    selectedId = null; document.querySelectorAll('.is-selected').forEach(n => n.classList.remove('is-selected'));
    // With no run of the visitor's own, the panel is the judge again, which has no tabs: back on the one it lives in.
    setTab('trace');
  }
}

/* ---------------- tabs: Trace / Transcript / Judge report, all scoped to the selected run ---------------- */

const txEl = $('#transcript');
const TABS = [...document.querySelectorAll('[role="tab"]')];
export const activeTab = () => (TABS.find(t => t.getAttribute('aria-selected') === 'true')?.id || 'tab-trace').replace('tab-', '');

export function setTab(name, focus = false) {
  for (const t of TABS) {
    const on = t.id === `tab-${name}`;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    t.classList.toggle('on', on);
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) t.focus();
  }
  syncSeg();
  if (name === 'transcript') renderTranscript();
  if (name === 'calibration') renderJudgeChecks();
}
TABS.forEach((t, i) => {
  t.addEventListener('click', () => setTab(t.id.replace('tab-', '')));
  t.addEventListener('keydown', e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    setTab(next.id.replace('tab-', ''), true);
  });
});

const ROLE = {
  system: { label: 'System' },
  user: { label: 'User' },
  assistant: { label: 'Assistant' },
  tool: { label: 'Tool' },
};
const LONG = 600;

// Pretty-print JSON content (tool results, the judge verdict); everything is rendered as escaped text.
function prettyContent(c) {
  if (c == null) return '';
  const t = String(c);
  if (/^\s*[[{]/.test(t)) { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { /* not JSON */ } }
  return t;
}

const judgeOf = run => run.events.find(e => e.type === 'judge') || run.recorded?.find(e => e.type === 'judge');

function txMessage(m, judge) {
  const r = ROLE[m.role] || { label: m.role };
  const tone = m.discarded ? ' t-orange' : '';
  const fin = m.final && finalMessageView(judge, m.content);
  const label = m.discarded ? 'Assistant (discarded)' : fin ? fin.label : r.label;
  const meta = [
    html`<span class="pill${tone}">${label}</span>`,
    m.name ? html`<span class="nm">${m.name}</span>` : '',
    m.tool_call_id ? html`<span class="muted mono">${m.tool_call_id}</span>` : '',
    m.tokens ? html`<span class="muted">${fmtN(m.tokens.in)} in · ${fmtN(m.tokens.out)} out</span>` : '',
    m.bytes ? html`<span class="muted">${fmtN(m.bytes)} B</span>` : '',
    m.note ? html`<span class="pill t-orange">${m.note}</span>` : '',
  ];
  const text = prettyContent(m.content);
  const body = !text ? '' : text.length > LONG
    ? html`<details class="tx-long"><summary>${text.slice(0, 90).replace(/\s+/g, ' ')}… <span class="muted">(${fmtN(text.length)} characters)</span></summary><pre>${text}</pre></details>`
    : html`<pre>${text}</pre>`;
  const calls = (m.tool_calls || []).map(tc =>
    html`<div class="tx-call"><span class="fn">${tc.name}</span> <span class="muted mono">${tc.id}</span><pre>${prettyContent(tc.arguments)}</pre></div>`);
  const shown = fin?.fixed ? html`<li class="tx-msg tx-fixed"><div class="tx-meta"><span class="pill t-orange">${TX_FINAL.fixed}</span></div><pre>${fin.fixed}</pre></li>` : '';
  return html`<li class="tx-msg"><div class="tx-meta">${meta}</div>${body}${calls}</li>${shown}`;
}

function transcriptJson(run) {
  const t = run.transcript;
  return {
    run_id: run.id, mode: run.mode, question: run.question, recorded_at: run.recorded_at || run.meta?.started_at || null,
    model: t.model, judge_model: t.judge_model, agent_params: t.agent_params, tools: t.tools,
    agent_messages: t.agent, judge_messages: t.judge,
  };
}

function renderTranscript() {
  const run = selectedId && RUNS.get(selectedId);
  if (!run) { txEl.innerHTML = html`<div class="empty"><p>No run selected yet. Ask a question or replay one, then open this tab to see the exact messages exchanged with the models.</p></div>`; return; }
  if (!run.transcript) {
    const done = run.events.some(e => e.type === 'judge');
    txEl.innerHTML = html`<div class="empty"><p>${done ? 'No transcript was recorded for this run.' : 'The transcript appears when this run finishes.'}</p></div>`;
    return;
  }
  const t = run.transcript;
  txEl.innerHTML = html`
    <article class="run tx">
      <header class="tx-head">
        <div class="tx-title">
          <span class="run-id"><span class="pill"><span class="pdot"></span>${run.mode === 'live' ? 'Live' : 'Recorded'}</span> ${run.id}</span>
          <h3 class="run-q">${run.question}</h3>
        </div>
        <div class="tx-actions">
          <button type="button" class="btn soft sm" data-act="copy">Copy JSON</button>
          <button type="button" class="btn soft sm" data-act="download">Download</button>
        </div>
      </header>
      <p class="mode-note">${AI_BADGE} The exact messages exchanged with the models in this run, shown as plain text.${run.mode === 'live' ? ' Text the gate withheld or removed is replaced with a placeholder.' : ''} Long messages are collapsed. ${t.tools?.length ? html`The agent also had these tool definitions: ${joined(t.tools.map(x => html`<code>${x.name}</code>`), ', ')}.` : ''}</p>
      <h4 class="tx-section"><span class="pill">Agent</span> ${t.model} <span class="muted">· temperature ${t.agent_params?.temperature ?? ''}, max ${t.agent_params?.max_tokens ?? ''} tokens per call</span></h4>
      <ol class="tx-list">${(t.agent || []).map(m => txMessage(m, judgeOf(run)))}</ol>
      <h4 class="tx-section"><span class="pill">Judge</span> ${t.judge_model}</h4>
      <ol class="tx-list">${t.judge?.length ? t.judge.map(m => txMessage(m)) : html`<li class="tx-msg muted">The judge model wasn't called for this run.</li>`}</ol>
      <p class="tx-status sr-only" role="status"></p>
    </article>`;
  const status = txEl.querySelector('.tx-status');
  txEl.querySelector('[data-act="copy"]').addEventListener('click', async e => {
    const text = JSON.stringify(transcriptJson(run), null, 2);
    try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied ✓'; status.textContent = 'Transcript copied as JSON.'; }
    catch { e.target.textContent = 'Copy failed'; status.textContent = 'Copying is blocked in this browser; use Download instead.'; }
    setTimeout(() => { e.target.textContent = 'Copy JSON'; }, 2000);
  });
  txEl.querySelector('[data-act="download"]').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(transcriptJson(run), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${run.id}-transcript.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = 'Transcript downloaded.';
  });
}

/* ---------------- Judge report: what the judge checked in THIS answer ---------------- */

const jrEl = $('#calibration');
const scoreOf = (judge, metric) => judge.scores.find(s => s.metric === metric);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
// 3 to 5 plain-English checks for one answer, each with the judge's (or the code check's) one-line reason.
export function answerChecks(run) {
  const judge = shownEvents(run).find(e => e.type === 'judge');
  const answer = shownEvents(run).find(e => e.type === 'answer');
  if (!judge || !answer) return [];
  const gate = judge.gate || {};
  const g = scoreOf(judge, 'groundedness'), r = scoreOf(judge, 'relevance'), c = scoreOf(judge, 'citations');
  const flagged = judge.claims?.filter(x => x.status !== 'disputed').length ?? judge.unsupported_claims?.length ?? 0;
  const removed = gate.judge_removed ?? (gate.removed?.length || gate.removed_count || 0) - (gate.echo_removed || 0) - (gate.field_removed || 0);
  const checks = [];
  if (answer.blocked_by) checks.push({ ok: true, label: 'Blocked by the content filter before the model ran', why: 'The platform filter stopped the prompt, so no answer was written.' });
  if (gate.declined || /^I can only answer questions about Peter's work and background|^That isn't in Peter's knowledge base/i.test(answer.text?.trim() || '')) {
    checks.push({ ok: true, label: 'Gave the fixed decline instead of guessing', why: gate.declined ? 'The question asserted something the knowledge base doesn\'t record, so a fixed reply was shown.' : 'Off-topic or not in the knowledge base: a fixed reply that makes no claims.' });
  }
  if (g) checks.push({ ok: g.pass && !flagged, label: g.pass && !flagged ? 'Every claim backed by a source' : `${plural(flagged || 1, 'claim')} not backed by a source`, why: g.rationale });
  if (r) checks.push({ ok: r.pass, label: r.pass ? 'Answers the question' : 'Doesn\'t fully answer the question', why: r.rationale });
  if (c || answer.invalid_citations?.length) {
    const ok = (c ? c.pass : true) && !answer.invalid_citations?.length;
    checks.push({ ok, label: ok ? 'Citations real: every source was actually read' : 'Cited a source it didn\'t read', why: answer.invalid_citations?.length ? `Dropped: ${answer.invalid_citations.join(', ')}` : c?.rationale });
  }
  const al = judge.alignment;
  // Only a full match is a check; a claim the judge supported but code couldn't line up with a passage isn't a flag,
  // so its count lives in the report's Details (alignmentNote) and the trace, not beside the verdict.
  if (al?.supported && !al.unaligned) checks.push({ ok: true, label: 'Every claim matched to a source passage', why: `${al.aligned} of ${al.supported} supported claims line up with a passage in the entries the agent read. Hover a claim in the answer to see its passage.` });
  if (removed > 0) checks.push({ ok: false, label: `Removed ${plural(removed, 'unsupported sentence')}`, why: gate.reason });
  if (gate.echo_removed > 0) checks.push({ ok: false, label: `Removed ${plural(gate.echo_removed, 'sentence')} repeating the question's claims`, why: 'Code drops sentences that repeat words only the question introduced.' });
  if (gate.field_removed > 0) checks.push({ ok: false, label: `Removed ${plural(gate.field_removed, 'uncited sentence')}`, why: 'In an answer about his field, code drops every sentence that cites no source.' });
  if (gate.passed !== true && !gate.declined) checks.push({ ok: false, label: offTarget(judge) ? 'Answer withheld: it didn\'t answer the question' : 'Answer withheld', why: gate.reason || 'not judged' });
  return checks.slice(0, 5);
}
// The Judge report's Details: how many supported claims code could line up with a passage (not a check, not a flag).
export function alignmentNote(judge) {
  const al = judge?.alignment;
  if (!al?.supported || !al.unaligned) return '';
  return `Passage links: ${al.aligned} of ${plural(al.supported, 'supported claim')} line up with a passage in the entries the agent read; ${plural(al.unaligned, 'claim')} the judge backs couldn't be linked to one passage.`;
}
function renderJudgeChecks() {
  const run = selectedId && RUNS.get(selectedId);
  if (!run) { jrEl.innerHTML = html`<div class="empty"><p>Ask or pick a question to see what the judge checked in its answer.</p><p class="muted">How far to trust the judge itself: <a href="#/judge">judge validation</a> on the System card.</p></div>`; return; }
  const judge = shownEvents(run).find(e => e.type === 'judge');
  if (!judge) {
    const why = run.mode === 'recorded' && !run.mock && !run.recorded ? (run.failed ? "Couldn't load this recorded run right now." : 'The judge report appears once the recording loads.')
      : run.events.length ? 'The judge report appears when the judge finishes.' : 'This run stopped before the judge ran.';
    jrEl.innerHTML = html`<div class="empty"><p>${why}</p></div>`;
    return;
  }
  const checks = answerChecks(run);
  const vd = VERDICTS[gateVerdict(judge)];
  const verdict = [vd.pill, vd.label];
  jrEl.innerHTML = html`
    <article class="run jr">
      <header class="tx-head">
        <div class="tx-title">
          <span class="run-id"><span class="pill ${verdict[0]}"><span class="pdot"></span>${verdict[1]}</span> judged by <span class="m-judge">${MODELS.judge}</span></span>
          <h3 class="run-q">${run.question}</h3>
        </div>
      </header>
      <ul class="jr-checks">${checks.map((ch, i) => html`
        <li class="jr-check ${ch.ok ? 'is-ok' : 'is-bad'}">
          <button type="button" class="jr-b" aria-expanded="false" aria-controls="${run.id}-why-${i}" title="${ch.why || ''}"><span class="jr-ic" aria-hidden="true">${ch.ok ? '✓' : '✗'}</span><span class="sr-only">${ch.ok ? 'Passed: ' : 'Flagged: '}</span>${ch.label}</button>
          <p class="jr-why" id="${run.id}-why-${i}" hidden>${ch.why || 'No reason recorded.'}</p>
        </li>`)}</ul>
      <p class="muted jr-hint">Hover or tap a check for the judge's reason.</p>
      <details class="jr-raw"><summary>Details: raw scores, flagged claims and the gate</summary>${alignmentNote(judge) ? html`<p class="jr-align muted">${alignmentNote(judge)}</p>` : ''}${stepContent(judge)}</details>
      <p class="muted jr-hint">How far to trust the judge itself: <a href="#/judge">judge validation</a> on the System card.</p>
    </article>`;
  applyGeometry(jrEl);
}
jrEl.addEventListener('click', e => {
  const b = e.target.closest('.jr-b');
  if (!b) return;
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  document.getElementById(b.getAttribute('aria-controls')).hidden = !open;
});

// 👍/👎 on a released live answer, at the end of its meta line (js/feedback.js). "Suggest this as a test case" is offered
// only when the server signed this run's question into the reference (keeping questions as tests is switched on), and
// only after a thumbs-down; it keeps the question under the quarantine rules (api/src/quarantine.js). Suggested
// (recorded) answers replay runs that weren't made for this visitor, so they get no thumbs.
function showFeedback(agentMsg, run) {
  const judge = run.events.find(e => e.type === 'judge');
  const foot = agentMsg.querySelector('.msg-foot');
  if (!judge?.gate?.passed || !judge.label_ref || !foot) return;
  const ref = judge.label_ref;
  const canKeep = typeof ref.qh === 'string';
  mountRating({
    id: run.id,
    place: (row, menu) => {
      foot.append(row);
      foot.after(menu);
    },
    send: c => postFeedback({ mode: 'answer', ref, vote: c.vote, ...(c.reason ? { reason: c.reason } : {}), ...(c.suggest ? { quarantine: true, question: run.question } : {}) }),
    suggest: canKeep ? { note: FEEDBACK_COPY.askNote, privacy: true, done: FEEDBACK_COPY.askDone, failed: FEEDBACK_COPY.askFailed } : null,
  });
}

/* ---------------- run filter (segmented tabs) ---------------- */

// The run filter only earns its space once there are two runs to filter, and only on the Trace tab.
function syncSeg() {
  document.querySelector('.trace .seg').hidden = activeTab() !== 'trace' || runsEl.querySelectorAll('.run:not(.mock-turn)').length < 2;
}

function updateCounts() {
  syncSeg();
  const all = runsEl.querySelectorAll('.run:not(.mock-turn)');
  $('#n-all').textContent = all.length;
  $('#n-live').textContent = runsEl.querySelectorAll('.run.mode-live:not(.mock-turn)').length;
  $('#n-recorded').textContent = runsEl.querySelectorAll('.run.mode-recorded:not(.mock-turn)').length;
}

document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.seg button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
  runsEl.dataset.filter = b.dataset.filter;
  // A filter that hides the selected run selects the newest run it shows, so the tabs and the head describe a run in view.
  const shown = [...runsEl.querySelectorAll('.run:not(.mock-turn)')].filter(c => c.checkVisibility());
  if (shown.length && !shown.some(c => c.id === selectedId)) select(shown[shown.length - 1].id, false);
}));

// One icon per suggested question (keyed by recorded run id); every chip's icon circle is the same neutral grey.
const CHIP = {
  run_impact: { icon: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-6"/>' },
  run_eval_agents: { icon: '<path d="M12 3v18M5 7h14M5 7l-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0zM8 21h8"/>' },
  run_leadership: { icon: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>' },
  run_built_zero: { icon: '<path d="M12 3v18M3 12h18"/>' },
  run_building_now: { icon: '<path d="m14 6 4 4M4 20l10-10M15 3l1.5 3L20 7.5 16.5 9 15 12l-1.5-3L10 7.5 13.5 6z"/>' },
  default: { icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' },
};
// The intro's three suggested questions (newest work, evaluation, what he built from zero), the first two with a short
// cue its own recorded answer states (tests/e2e/layout.py checks each cue against the recording); the questions
// themselves are the recordings'.
const INTRO_CHIPS = ['run_building_now', 'run_eval_agents', 'run_built_zero'];
export const CHIP_CUE = {
  run_building_now: 'Millions of conversations a day',
  run_eval_agents: 'Offline, online, replay',
};
// Recorded runs no longer offered as suggestions. Their recordings, traces and evidence stay (data/traces), so
// earlier links, the canary and the evals keep working; they just aren't a chip.
export const RETIRED_CHIPS = ['run_impact'];

// Recorded runs: a small index loads with the page; each run's full trace loads when it's played.
const RUN_FILES = new Map();
const loadRun = id => {
  if (!RUN_FILES.has(id)) RUN_FILES.set(id, getJson(`data/traces/${id}.json`).catch(err => { RUN_FILES.delete(id); throw err; }));
  return RUN_FILES.get(id);
};

// The suggested-question chips: one per recorded run in data/traces/index.json (app.js passes the index it started
// loading with the page).
let indexDone = null;
const indexReady = new Promise((res, rej) => { indexDone = { res, rej }; });
indexReady.catch(() => {});
export async function initChips(index) {
  // The Watch card (index.html #eval-cta, placed by placeCta) plays the Ask interview (js/mock.js); its small index
  // loads alongside the chips', and the card hides when no take may show.
  import('./mock.js').then(m => m.loadIndex().then(() => m.setupCta()), () => false)
    .catch(() => false).then(shown => { if (!shown) $('#eval-cta')?.setAttribute('hidden', ''); });
  try { TRACES = await (index ?? getJson('data/traces/index.json')); } catch (err) { indexDone.rej(err); throw err; }
  showModels({ model: TRACES.runs[0]?.model });

  const chips = $('#chips');
  chips.querySelectorAll('.chip-skel').forEach(s => s.remove());
  // The intro shows the three suggested questions on the newest work, evaluation and what he built from zero, the
  // others behind "More questions"; in the thread the row has all of them (four). Retired runs aren't offered.
  const offered = TRACES.runs.filter(t => !RETIRED_CHIPS.includes(t.id));
  const intro = INTRO_CHIPS.map(id => offered.find(t => t.id === id)).filter(Boolean);
  const runs = [...intro, ...offered.filter(t => !intro.includes(t))];
  for (const t of runs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = intro.includes(t) ? 'chip' : 'chip chip-extra';
    b.dataset.chip = t.id;
    const meta = CHIP[t.id] || CHIP.default;
    const cue = CHIP_CUE[t.id];
    b.innerHTML = html`<span class="chip-ic">${svg(meta.icon)}</span><span class="chip-t"><span class="chip-q">${t.label}</span>${cue ? html`<span class="chip-cue">${cue}</span>` : ''}</span>`;
    b.addEventListener('mouseenter', () => loadRun(t.id).catch(() => {}), { once: true });
    b.addEventListener('pointerdown', () => loadRun(t.id).catch(() => {}), { once: true });
    b.addEventListener('click', () => {
      // A repeat click on the chip whose answer is showing (or still playing) doesn't start it over: it shows it.
      const cur = currentRunId && RUNS.get(currentRunId);
      if (cur?.sourceId === t.id) {
        const msg = messagesEl.querySelector(`.msg.agent[data-run="${currentRunId}"]`);
        msg?.scrollIntoView({ ...motion(), block: WIDE.matches ? 'nearest' : 'start' });
        return;
      }
      playChip(t);
    });
    chips.appendChild(b);
  }
  const more = $('#more-q');
  if (more && intro.length && runs.length > intro.length) {
    more.hidden = false;
    more.addEventListener('click', () => {
      chips.classList.add('show-all');
      more.setAttribute('aria-expanded', 'true');
      more.hidden = true;
      chips.querySelector('.chip-extra')?.focus();
    });
  }
  indexDone.res(TRACES);
  // A chip shows its recorded answer the moment it's pressed, so the recordings load while the page is idle.
  const prefetch = () => { runs.forEach(t => loadRun(t.id).catch(() => {})); loadNext(); };
  if ('requestIdleCallback' in window) requestIdleCallback(prefetch, { timeout: 3000 }); else setTimeout(prefetch, 1500);
  // The row fades at its right end while there are more chips that way, and at its left end once scrolled, so it reads
  // as scrollable. It snaps chip by chip, so the first chip in view always starts at the row's edge, never cut off; the
  // tail after the last chip lets every chip reach that edge.
  const syncFade = () => {
    const max = chips.scrollWidth - chips.clientWidth;
    chips.classList.toggle('fade-r', max > 1 && chips.scrollLeft < max - 1);
    chips.classList.toggle('fade-l', max > 1 && chips.scrollLeft > 1);
    fadeWidth(chips);
  };
  chips.addEventListener('scroll', syncFade, { passive: true });
  new ResizeObserver(() => { sizeTail(chips); syncFade(); }).observe(chips);   // also catches the switch to the compact row
}

function sizeTail(row) {
  const all = row.querySelectorAll('.chip'), last = all[all.length - 1];
  if (!last || !document.body.classList.contains('chips-compact')) { row.style.removeProperty('--chip-tail'); return; }
  const cs = getComputedStyle(row);
  const room = row.clientWidth - last.offsetWidth - (parseFloat(cs.columnGap) || 0) - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  row.style.setProperty('--chip-tail', `${Math.max(0, Math.ceil(room))}px`);
}

// The row's edge fades (--fl, --fr in styles.css): 28 px, narrower when the chosen chip needs the room to show whole
// between them (the row shares its line with the Watch pill), never under 6 px.
function fadeWidth(row) {
  const cur = row.querySelector('.chip[aria-current]');
  const room = row.clientWidth - (cur ? cur.offsetWidth + 4 : 0);
  const w = Math.max(6, Math.min(28, Math.floor(room / 2)));
  row.style.setProperty('--fade', `${w}px`);
  return w;
}
// In a scrolling chip row, the chosen chip moves to the start of the row, so it's never clipped; once the row is
// scrolled its left end fades, so the chip stops just clear of that fade.
function chipToStart(b) {
  const row = b?.parentElement;
  if (!row) return;
  sizeTail(row);
  if (row.scrollWidth <= row.clientWidth) return;
  const x = b.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft - parseFloat(getComputedStyle(row).paddingLeft);
  row.scrollTo({ left: x > 1 ? Math.max(0, x - fadeWidth(row)) : 0, behavior: REDUCED ? 'auto' : 'smooth' });
}

// A suggested question starts: its chip becomes the current one and its recorded run replays (the chip's click, and
// the map's boxes when no run is selected).
function playChip(t) {
  const chips = $('#chips'), b = chips.querySelector(`.chip[data-chip="${CSS.escape(t.id)}"]`);
  chips.querySelectorAll('.chip[aria-current]').forEach(c => c.removeAttribute('aria-current'));
  chips.classList.remove('nudge');
  if (b) {
    b.setAttribute('aria-current', 'true');
    b.classList.add('used');
    chipToStart(b);
  }
  playRecorded(t);
}

/* ---------------- the "How this site works" map's boxes (js/site-map.js) ---------------- */

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
/** Opens the Ask page if another page is showing (the router runs on the hash change, then this resolves). */
export async function toAsk() {
  if (document.body.dataset.route === 'ask') return;
  const changed = new Promise(r => addEventListener('hashchange', r, { once: true }));
  location.hash = '#/';
  await Promise.race([changed, sleep(1000)]);
}
/** The map's You box: the Ask box, focused. */
export async function focusAskBox() {
  await toAsk();
  const q = $('#q');
  if (!WIDE.matches) { await frame(); q.scrollIntoView({ ...motion(), block: 'center' }); }
  q.focus({ preventScroll: true });
}

// The map's run is the "What is Peter building now?" chip's recording.
const MAP_RUN = 'run_building_now';
let mapOpening = null, mapView = null;
/**
 * The map's Agent, Judge and Answer boxes: shows the selected run in `view` ('trace', 'transcript' or 'calibration',
 * with focus on that tab's panel; 'answer' focuses and highlights its answer in the chat). With no run selected it
 * replays the recorded run_building_now chip run, exactly as its chip would: no model call, no /api request. It awaits
 * the chips' index and opens the Ask page first. A click while one is in flight joins it (the latest view wins), and a
 * run that's playing is shown, never restarted or cancelled. Resolves true once the run shows (a recording has loaded,
 * so its Judge report is complete), false if the recording couldn't load.
 */
export function openRunView(view) {
  mapView = view;
  mapOpening ??= (async () => {
    await toAsk();
    let run = selectedId && RUNS.get(selectedId);
    if (!run || run.failed) {
      const index = await Promise.race([indexReady, sleep(15000).then(() => { throw new Error('index timeout'); })]);
      const t = index.runs.find(r => r.id === MAP_RUN) || index.runs[0];
      if (!t) return false;
      playChip(t);
      run = RUNS.get(currentRunId);
    }
    if (!run) return false;
    // A recording that couldn't load is a failure; one replaced by a newer question meanwhile isn't (it's gone).
    if (run.loaded && !(await run.loaded)) return !RUNS.has(run.id);
    if (!RUNS.has(run.id)) return true;
    await showRunView(run, mapView);
    return true;
  })().catch(() => false).finally(() => { mapOpening = null; });
  return mapOpening;
}
async function showRunView(run, view) {
  if (selectedId !== run.id) select(run.id, false);
  // After the chat's own scroll to the new question (startChat), so the reader lands where the box points.
  await frame(); await frame();
  if (view === 'answer') return spotlightAnswer(run);
  setTab(view);
  const panel = document.getElementById(view === 'trace' ? 'runs' : view);
  if (!WIDE.matches) document.querySelector('.pane.trace')?.scrollIntoView({ ...motion(), block: 'start' });
  // A labelled tab panel takes focus, so screen readers announce it ("Trace, tab panel"); it leaves the tab order after.
  if (!panel.hasAttribute('tabindex')) {
    panel.setAttribute('tabindex', '-1');
    panel.addEventListener('blur', () => panel.removeAttribute('tabindex'), { once: true });
  }
  panel.focus({ preventScroll: true });
}
// The Answer box: the run's released answer in the chat, scrolled into view, focused for screen readers and briefly
// outlined. It waits for the answer to show (a live run may still be streaming). On desktop the chips first shrink to
// their one row, as they do after a first answer, so the answer opens at the top of the chat with room under it
// instead of in a strip below the full chip list beside a trace that's still replaying.
async function spotlightAnswer(run) {
  const msg = messagesEl.querySelector(`.msg.agent[data-run="${CSS.escape(run.id)}"]`);
  if (!msg || !(await answerShown(msg)) || !msg.isConnected) return;
  if (WIDE.matches && !document.body.classList.contains('chips-compact')) {
    document.body.classList.add('chips-compact');
    await frame();
    chipToStart(document.querySelector('.chip[aria-current]'));
  }
  if (WIDE.matches) pinAnswer(msg);
  else msg.scrollIntoView({ ...motion(), block: 'start' });
  if (!msg.hasAttribute('tabindex')) {
    msg.setAttribute('tabindex', '-1');
    msg.addEventListener('blur', () => msg.removeAttribute('tabindex'), { once: true });
  }
  msg.focus({ preventScroll: true });
  msg.classList.remove('is-spotlit');
  void msg.offsetWidth;
  msg.classList.add('is-spotlit');
  setTimeout(() => msg.classList.remove('is-spotlit'), 2000);
}
// Resolves true once the message shows its answer (or the notice that replaced it), false if it's gone or 60 s pass.
function answerShown(msg) {
  const done = () => !msg.isConnected || !msg.querySelector('.body .thinking');
  if (done()) return Promise.resolve(msg.isConnected);
  return new Promise(res => {
    const mo = new MutationObserver(() => { if (done()) { mo.disconnect(); clearTimeout(t); res(msg.isConnected); } });
    const t = setTimeout(() => { mo.disconnect(); res(false); }, 60000);
    mo.observe(msg, { childList: true, subtree: true });
  });
}
