// The live agent eval on Ask (design: PR T). The "▶ Or watch an AI recruiter interview my AI" link starts a live run,
// orchestrated here as short requests (api/src/mock/live.js): POST /api/mock/start, then per turn POST /api/mock/next
// (the interviewer plans
// the question), POST /api/ask with the turn's signed token (the real agent, gate and stream), POST /api/mock/check (the
// goal checker scores the turn), and the next turn starts by itself 1.5 s after the check lands. A slim "Interviewer
// agent" panel beside the chat (above it on phones) shows the goal, the live checklist and the real current step.
// When live runs are capped or switched off, the Ask interview's approved recorded take plays through the same UI at
// its recorded timings, labeled as recorded. The end card shows this run's eval and, below it, every live run's.
// Controls: ⏸ Pause and ✋ Your turn only (the current step always finishes; the next turn waits).
// The pure parts (strings, checklist states, headline, numbers, the fallback's steps, Copy summary) are in
// js/mock-live-model.js.
import { $, html } from './core.js';
import { srStatus, withheldHtml, countContactClick, mockTraceTurn, showMockTrace, endMockTrace } from './ask.js';
import { NEXT_COPY, contactPrefill } from './followups.js';
import * as M from './mock-model.js';
import * as L from './mock-live-model.js';
import { loadIndex, playableTake, interviewOf, loadTake, reviewOverlay, answerHtml, detailsHtml, inChat, ROBOT, loadTitles, toLab, scrollToTop, ctaSubLine } from './mock.js';
import { mountRating, postFeedback } from './feedback.js';
import { FEEDBACK_COPY as FC, VERDICT_TAGS, disputeLine } from './feedback-model.js';

const C = L.LIVE_COPY, MC = M.MOCK_COPY;
// Read live, never cached: a visitor can switch reduced motion while a run plays.
const RM = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => RM.matches;
const WIDE = matchMedia('(min-width: 900px)');
const MAX_TURNS = 4;

let current = null, seq = 0;

/** The Ask page's watch link: a running card comes back into view and plays on; otherwise a new run starts. */
export async function chipClicked(slug) {
  if (current && !current.ended && current.el?.isConnected) {
    current.expand();
    inChat(current.el, 'start');
    current.resume();
    return current;
  }
  current?.dispose();
  current = new LiveRun(slug);
  await current.begin();
  return current;
}

// Pauses: the next turn waits (the step in flight finishes) on a route change, a hidden tab, another chip, the visitor's
// own question.
window.addEventListener('hashchange', () => current?.pause());
document.addEventListener('visibilitychange', () => { if (document.hidden) current?.pause(); });
$('#ask')?.addEventListener('submit', () => current?.pause());
document.addEventListener('click', e => { if (e.target.closest('#chips .chip')) current?.pause(); }, true);
WIDE.addEventListener?.('change', () => current?.placePanel());

const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let json = null;
  try { json = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, body: json };
};

class LiveRun {
  constructor(slug) {
    this.slug = slug;
    this.id = `mkl${++seq}`;
    this.turns = [];
    this.paused = false;
    this.ended = false;
    this.disposed = false;
    this.resumeWait = null;
    this.timers = new Set();
    this.spent = 0;
  }

  /* ---------- lifecycle ---------- */

  async begin() {
    try { await loadIndex(); } catch { /* the panel still shows the goal from the server */ }
    this.iv = interviewOf(this.slug);
    this.checklist = this.iv?.checklist || [];
    this.mount();
    this.status(C.starting);
    let res = null;
    try { res = await post('/api/mock/start', { goal: this.slug }); } catch { res = null; }
    if (this.disposed) return;
    if (res?.status === 201 && res.body?.run_id) {
      this.mode = 'live';
      this.run = res.body;
      this.checklist = res.body.checklist?.length ? res.body.checklist : this.checklist;
      this.renderChecklist();
      this.setMode();
      ctaSubLine();
      return this.liveTurn();
    }
    return this.playRecorded(L.fallbackLabel(res?.body, res?.status));
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.ticker);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.resumeWait?.();
  }

  wait(ms) {
    return new Promise(r => {
      const t = setTimeout(() => { this.timers.delete(t); r(); }, ms);
      this.timers.add(t);
    });
  }
  /** Between turns: waits 1.5 s, and while paused, until ▶. False when the run went away meanwhile. */
  async gate() {
    this.status(C.next);
    await this.wait(L.NEXT_TURN_MS);
    while (this.paused && !this.disposed) {
      this.status(this.yourTurnAsked ? C.yourTurn : C.paused);
      await new Promise(r => { this.resumeWait = r; });
      this.resumeWait = null;
    }
    return !this.disposed;
  }

  pause(yourTurn = false) {
    if (this.ended || this.disposed) return;
    this.paused = true;
    this.yourTurnAsked = yourTurn;
    this.syncControls();
    if (this.between) this.status(yourTurn ? C.yourTurn : C.paused);
    else this.note(C.finishing);
  }
  resume() {
    if (this.ended || !this.paused) return;
    if (this.currentTrace) showMockTrace(this.currentTrace);
    this.paused = false;
    this.yourTurnAsked = false;
    this.note('');
    this.syncControls();
    this.resumeWait?.();
  }

  /* ---------- the card and the panel ---------- */

  mount() {
    const el = document.createElement('section');
    el.className = 'mk mk-live';
    el.id = this.id;
    el.dataset.slug = this.slug;
    el.setAttribute('aria-label', `${MC.titleLive}: ${this.iv?.goal || ''}`);
    el.innerHTML = html`
      <div class="mk-bar" role="group" aria-label="${MC.titleLive} controls">
        <button type="button" class="mk-title" aria-expanded="true" aria-controls="${this.id}-body"><span class="mk-title-t">${MC.titleLive}</span></button>
        <span class="mk-mode" data-mode="pending"></span>
        <span class="mk-prog"><span aria-hidden="true">0/${MAX_TURNS}</span><span class="sr-only">Turn 0 of ${MAX_TURNS}</span></span>
        <span class="mk-dot" aria-hidden="true">·</span>
        <button type="button" class="mk-btn mk-pp" aria-label="${C.pause}"><span aria-hidden="true">⏸</span></button>
        <span class="mk-dot" aria-hidden="true">·</span>
        <button type="button" class="mk-btn mk-you">${MC.yourTurn.split(' ')[0]} <span class="mk-you-t">${MC.yourTurn.split(' ').slice(1).join(' ')}</span></button>
      </div>
      <div class="mk-body" id="${this.id}-body">
        <p class="mk-goal">${this.iv?.goal || ''}</p>
        <p class="mk-sub">${C.sub}</p>
        <ol class="mk-turns"></ol>
        <p class="mk-status" hidden></p>
        <div class="mk-end"></div>
      </div>`;
    $('#messages').appendChild(el);
    this.el = el;
    el.addEventListener('click', e => this.onClick(e));
    const bar = el.querySelector('.mk-bar');
    // One line at any width and font: past the fit, the separators go and "Your turn" keeps only its ✋ (as js/mock.js).
    const fit = () => {
      bar.classList.remove('is-tight');
      bar.classList.add('is-measure');
      const over = bar.scrollWidth > bar.clientWidth + 0.5;
      bar.classList.remove('is-measure');
      bar.classList.toggle('is-tight', over);
    };
    const measure = () => { fit(); el.style.setProperty('--mk-sticky', `${Math.ceil(bar.getBoundingClientRect().height)}px`); };
    this.fit = fit;
    measure();
    if (window.ResizeObserver) new ResizeObserver(measure).observe(bar);
    document.fonts?.ready.then(measure);
    loadTitles();
    this.mountPanel();
    requestAnimationFrame(() => inChat(el, 'start'));
  }

  mountPanel() {
    document.getElementById('mk-agent')?.remove();
    const p = document.createElement('aside');
    p.className = 'mk-agent';
    p.id = 'mk-agent';
    p.setAttribute('aria-labelledby', 'mk-agent-h');
    p.innerHTML = html`
      <p class="mk-agent-h" id="mk-agent-h"><span class="mk-agent-ic" aria-hidden="true">${ROBOT}</span>${C.panel}<span class="mk-agent-mode" data-mode="pending"></span></p>
      <p class="mk-agent-goal"><span class="mk-agent-k">${C.goal}</span> ${this.iv?.goal || ''}</p>
      <ul class="mk-check" aria-label="Checklist"></ul>
      <p class="mk-agent-status" role="status"><span class="mk-agent-st"></span><span class="mk-agent-sub"></span></p>
      <p class="mk-agent-why" hidden><span class="mk-agent-k">${C.why}</span> <span class="mk-agent-why-t"></span></p>
      <p class="mk-agent-note" hidden></p>
      <p class="mk-agent-meta"></p>`;
    this.panel = p;
    this.renderChecklist();
    this.placePanel();
    // A step that has shown nothing new for 2.5 s gets its sub-status from its own events (text only).
    this.ticker = setInterval(() => this.renderSub(), 500);
    loadTitles().then(t => { this.titles = t; });
    // On phones the panel sticks under the card's row: turns scroll in below both.
    const h = () => this.el?.style.setProperty('--mk-agent-h', WIDE.matches ? '0px' : `${Math.ceil(p.getBoundingClientRect().height)}px`);
    h();
    if (window.ResizeObserver) new ResizeObserver(h).observe(p);
  }
  /** Beside the chat on desktop (the top of the trace pane); on phones above the turns, sticky under the card's row. */
  placePanel() {
    if (!this.panel) return;
    if (WIDE.matches) { const trace = $('.pane.trace'); if (trace && this.panel.parentElement !== trace) trace.prepend(this.panel); }
    else { const bar = this.el?.querySelector('.mk-bar'); if (bar && this.panel.previousElementSibling !== bar) bar.after(this.panel); }
  }

  renderChecklist() {
    const ul = this.panel?.querySelector('.mk-check');
    if (!ul) return;
    ul.innerHTML = html`${this.checklist.map(c => html`<li data-item="${c.id}" data-state="pending" title="${c.text || ''}"><span class="mk-ck-ic" aria-hidden="true">${L.CHECK.pending.icon}</span><span class="mk-ck-l">${c.label}</span><span class="mk-ck-w">${L.CHECK.pending.word}</span></li>`)}`;
  }
  setItem(id, state) {
    const li = this.panel?.querySelector(`.mk-check li[data-item="${CSS.escape(String(id || ''))}"]`);
    if (!li) return;
    const c = L.checkOf(state);
    li.dataset.state = state;
    li.querySelector('.mk-ck-ic').textContent = c.icon;
    li.querySelector('.mk-ck-w').textContent = c.word;
  }
  applyItems(items) { for (const i of items || []) this.setItem(i.item, i.status === 'not_asked' ? (this.ended ? 'not_asked' : 'pending') : i.status); }

  title() { return this.mode === 'recorded' ? MC.title : MC.titleLive; }

  setMode() {
    const live = this.mode === 'live';
    for (const m of [this.el.querySelector('.mk-mode'), this.panel?.querySelector('.mk-agent-mode')]) {
      if (!m) continue;
      m.dataset.mode = this.mode;
      m.textContent = live ? C.live : C.recorded;
    }
    this.el.dataset.mode = this.mode;
    // A recorded take playing is a recorded agent eval, never a live one.
    const title = this.title();
    this.el.setAttribute('aria-label', `${title}: ${this.iv?.goal || ''}`);
    this.el.querySelector('.mk-bar').setAttribute('aria-label', `${title} controls`);
    this.el.querySelector('.mk-title-t').textContent = title;
    this.el.querySelector('.mk-sub').textContent = live ? C.sub : this.label;
    this.fit?.();
  }

  /** The last event of the step in flight (its stream's, or the recorded take's at replay pace). */
  noteEvent(ev) { this.lastEv = ev; this.lastEvAt = performance.now(); this.renderSub(); }
  renderSub() {
    const el = this.panel?.querySelector('.mk-agent-sub');
    if (!el) return;
    const now = performance.now();
    const show = this.phase && !this.ended && !this.between && now - (this.statusAt ?? now) >= L.SUB_AFTER_MS;
    const text = show ? L.subStatus(this.phase, this.lastEv, now - (this.lastEvAt ?? now), this.titles || {}) : '';
    if (el.textContent !== text) el.textContent = text;
  }
  status(text) {
    const phase = L.phaseOf(text);
    if (text !== this.statusText) { this.statusText = text; this.phase = phase; this.statusAt = performance.now(); }
    if (phase === 'asking') { this.lastEv = null; this.lastEvAt = null; }
    this.between = text === C.next || text === C.paused || text === C.yourTurn;
    const st = this.panel?.querySelector('.mk-agent-st');
    if (st) st.textContent = text;
    this.panel?.querySelector('.mk-agent-status')?.setAttribute('data-busy', String(!this.ended && !this.between && text !== C.done));
  }
  why(text) {
    const w = this.panel?.querySelector('.mk-agent-why');
    if (!w) return;
    w.hidden = !text;
    w.querySelector('.mk-agent-why-t').textContent = text || '';
  }
  note(text) {
    const n = this.panel?.querySelector('.mk-agent-note');
    if (!n) return;
    n.hidden = !text;
    n.textContent = text || '';
    const s = this.el?.querySelector('.mk-status');
    if (s) { s.hidden = !(this.paused && this.yourTurnAsked); s.textContent = this.paused && this.yourTurnAsked ? C.yourTurn : ''; }
  }
  meta() {
    const m = this.panel?.querySelector('.mk-agent-meta');
    if (!m) return;
    const n = this.turns.length;
    m.textContent = this.mode === 'live' ? `Turn ${n} of up to ${MAX_TURNS} · ${L.fmtCost(this.spent)} so far` : `Turn ${n} · recorded timings`;
  }
  progress(n) {
    const p = this.el.querySelector('.mk-prog');
    p.firstElementChild.textContent = `${n}/${MAX_TURNS}`;
    p.lastElementChild.textContent = `Turn ${n} of ${MAX_TURNS}`;
    this.fit?.();
  }
  syncControls() {
    const pp = this.el.querySelector('.mk-pp');
    pp.setAttribute('aria-label', this.paused ? C.resume : C.pause);
    pp.firstElementChild.textContent = this.paused ? '▶' : '⏸';
    for (const b of this.el.querySelectorAll('.mk-pp, .mk-you')) { if (this.ended) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); }
    this.el.classList.toggle('is-playing', !this.paused && !this.ended);
  }

  onClick(e) {
    // An answer's "details" brings its turn's trace back into the Trace tab (closing it after the run, the usual view).
    const sum = e.target.closest('.mk-det > summary');
    if (sum && this.el.contains(sum)) {
      const turn = this.turns.find(x => x.turn === Number(sum.closest('.mk-turn')?.id.split('-t').pop()));
      if (sum.parentElement.open && this.ended) endMockTrace();
      else if (turn?.traceId) showMockTrace(turn.traceId);
      return;
    }
    const t = e.target.closest('button, a');
    if (!t || !this.el.contains(t)) return;
    if (t.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
    const c = t.classList;
    if (c.contains('mk-title')) return this.toggle();
    if (c.contains('mk-pp')) return this.paused ? this.resume() : this.pause();
    if (c.contains('mk-you')) { this.pause(true); this.note(''); endMockTrace(); srStatus.textContent = C.yourTurn; $('#q')?.focus(); return; }
    if (c.contains('mk-goto')) { const li = this.turnEl(+t.dataset.turn); if (li) { inChat(li, 'start'); li.focus({ preventScroll: true }); } return; }
    if (c.contains('mk-talk')) { countContactClick(`mock_${this.slug.replace(/-/g, '_')}`, null); return; }
    if (c.contains('mk-own')) { this.pause(); $('#q')?.focus(); return; }
    if (c.contains('mk-copy')) return this.copy(t);
    if (c.contains('mk-disagree')) return this.dispute(t);
    if (c.contains('mk-how')) { e.preventDefault(); goLiveLab(); }
  }
  expand() {
    const t = this.el.querySelector('.mk-title');
    if (t.getAttribute('aria-expanded') === 'true') return;
    t.setAttribute('aria-expanded', 'true');
    this.el.querySelector('.mk-body').hidden = false;
    this.el.classList.remove('is-collapsed');
  }
  toggle() {
    const t = this.el.querySelector('.mk-title');
    if (t.getAttribute('aria-expanded') !== 'true') return this.expand();
    this.pause();
    t.setAttribute('aria-expanded', 'false');
    this.el.querySelector('.mk-body').hidden = true;
    this.el.classList.add('is-collapsed');
  }

  /* ---------- turns ---------- */

  turnEl(n) { return this.el.querySelector(`#${this.id}-t${n}`); }
  reveal(node) { if (!this.el.querySelector('.mk-body').hidden) inChat(node, 'nearest'); }

  /** The interviewer's question, typed out (whole at once with reduced motion); the full text is there for screen readers. */
  async showQuestion(t) {
    const li = document.createElement('li');
    li.className = 'mk-turn';
    li.id = `${this.id}-t${t.turn}`;
    li.tabIndex = -1;
    li.innerHTML = html`<div class="mk-q"><span class="mk-who">${ROBOT}${MC.recruiter}<span class="mk-target">${C.targeting}: ${t.targeting}</span></span><p><span class="sr-only">${t.question}</span><span class="mk-typed" aria-hidden="true"></span></p></div>`;
    this.el.querySelector('.mk-turns').appendChild(li);
    this.progress(t.turn);
    this.reveal(li);
    const typed = li.querySelector('.mk-typed');
    const ty = L.typing(t.question, reduced());
    if (!ty.ticks) { typed.textContent = t.question; return; }
    li.classList.add('is-typing');
    for (let i = 1; i <= ty.ticks && !this.disposed; i++) {
      typed.textContent = t.question.slice(0, i * ty.perTick);
      if (reduced()) break;
      await this.wait(ty.tickMs);
    }
    typed.textContent = t.question;
    li.classList.remove('is-typing');
  }

  answerBox(t) {
    const li = this.turnEl(t.turn);
    let a = li?.querySelector('.mk-a');
    if (li && !a) {
      li.insertAdjacentHTML('beforeend', html`<div class="mk-a"><span class="mk-who">${MC.agent}</span><div class="mk-text"><span class="thinking">${C.answering.replace(/…$/, '')}</span></div></div>`);
      a = li.querySelector('.mk-a');
      this.reveal(a);
    }
    return a;
  }

  /** A turn's answer, as the gate released it (or the Ask page's withheld notice), with its pill and details. */
  showAnswer(t) {
    const a = this.answerBox(t);
    if (!a) return;
    const released = t.answer?.released === true;
    a.classList.toggle('withheld', !released);
    a.querySelector('.mk-text').innerHTML = released ? answerHtml(t.answer.text) : withheldHtml(t.judge);
    a.querySelector('.mk-foot')?.remove();
    a.insertAdjacentHTML('beforeend', html`<div class="mk-foot">${released ? html`<span class="mk-pill"><span aria-hidden="true">✓</span> ${MC.passed}</span>` : ''}<details class="mk-det"><summary>${MC.details}</summary><div class="mk-det-body"></div></details></div>`);
    loadTitles().then(titles => { const b = a.querySelector('.mk-det-body'); if (b) b.innerHTML = detailsHtml({ events: t.events, answer: t.answer }, t.judge, titles); });
    // A live turn's released answer was made for this visitor: it gets 👍/👎. A recorded take's turns don't.
    if (released && this.mode === 'live') this.rate(t, a);
    t.shown = true;
    document.body.classList.add('chips-compact');
    if (document.body.dataset.route === 'ask') srStatus.textContent = M.srTurn(t.turn, MAX_TURNS, t.question);
    this.reveal(a);
  }
  markMissed(t, status) {
    if (status !== 'missed') return;
    const who = this.turnEl(t.turn)?.querySelector('.mk-a .mk-who');
    if (who && !who.querySelector('.mk-missed')) who.insertAdjacentHTML('beforeend', html` <span class="mk-missed" title="${MC.missedTip}">${MC.missed}<span class="sr-only">: ${MC.missedTip}</span></span>`);
  }
  /** A live turn's verdict tag once its check lands: Answered, Missed the question or Not shown (the recorded take's: Missed only). */
  markVerdict(t, status) {
    if (this.mode !== 'live') return this.markMissed(t, status);
    const who = this.turnEl(t.turn)?.querySelector('.mk-a .mk-who');
    if (!who || who.querySelector('.mk-missed, .mk-verdict') || !Object.hasOwn(VERDICT_TAGS, status)) return;
    t.verdict = status;
    if (status === 'missed') return this.markMissed(t, status);
    who.insertAdjacentHTML('beforeend', html` <span class="mk-verdict" data-verdict="${status}">${VERDICT_TAGS[status]}</span>`);
  }

  /* ---------- feedback: 👍/👎 on a live turn, "Disagree?" on a final verdict (api/src/feedback.js) ---------- */

  rate(t, a) {
    const foot = a.querySelector('.mk-foot');
    if (!foot || !this.run?.run_id) return;
    mountRating({
      id: `${this.id}-t${t.turn}`,
      place: (row, menu) => { const pill = foot.querySelector('.mk-pill'); if (pill) pill.after(row); else foot.prepend(row); foot.after(menu); },
      send: c => this.sendFeedback({ mode: 'turn', run_id: this.run.run_id, turn: t.turn, vote: c.vote, ...(c.reason ? { reason: c.reason } : {}), ...(c.suggest ? { suggest: true } : {}) }),
      suggest: { note: FC.turnNote, done: FC.turnDone },
    });
  }
  /** POST /api/feedback; a rating that arrives before /api/ask recorded the answer waits a second and tries again. */
  async sendFeedback(body) {
    for (let i = 0; ; i++) {
      try { return await postFeedback(body); } catch (err) {
        if (i >= 4 || err?.status !== 409 || err.info?.error !== 'answer_pending') throw err;
        await new Promise(r => setTimeout(r, Math.min(3000, Number(err.info.retry_after_ms) || 1000)));
      }
    }
  }
  /**
   * Once the run ends its verdicts are final: each item's verdict tag (on the last turn that asked it) gets a small
   * "Disagree?". A dispute is noted for Peter's review; the verdict shown never changes.
   */
  offerDisputes(e) {
    for (const i of e.items || []) {
      if (!Object.hasOwn(VERDICT_TAGS, i.status)) continue;
      const t = [...this.turns].reverse().find(x => x.item === i.item);
      if (!t || t.verdict !== i.status) continue;
      const tag = this.turnEl(t.turn)?.querySelector('.mk-a .mk-who .mk-missed, .mk-a .mk-who .mk-verdict');
      if (!tag || tag.parentElement.querySelector('.mk-disagree')) continue;
      const label = this.checklist.find(c => c.id === i.item)?.label || i.item;
      tag.insertAdjacentHTML('afterend', html`<button type="button" class="linkish mk-disagree" data-turn="${t.turn}" data-item="${i.item}" data-verdict="${i.status}" aria-label="Disagree with “${VERDICT_TAGS[i.status]}” for ${label}?">${FC.disagree}</button>`);
    }
  }
  async dispute(btn) {
    if (btn.dataset.busy) return;
    btn.dataset.busy = '1';
    const note = text => {
      let s = btn.parentElement.querySelector('.mk-noted');
      if (!s) { s = document.createElement('span'); s.className = 'mk-noted'; s.setAttribute('role', 'status'); s.tabIndex = -1; btn.after(s); }
      s.textContent = text;
      return s;
    };
    try {
      await postFeedback({ mode: 'dispute', run_id: this.run.run_id, turn: Number(btn.dataset.turn), item: btn.dataset.item, verdict: btn.dataset.verdict });
      const s = note(FC.disputed);
      s.title = FC.disputedTip;
      const focused = document.activeElement === btn;
      btn.remove();
      if (focused) s.focus({ preventScroll: true });
    } catch (err) {
      delete btn.dataset.busy;
      note(err?.status === 429 ? FC.tooMany : err?.info?.message || FC.failed);
    }
  }

  /* ---------- live ---------- */

  async liveTurn() {
    if (this.disposed) return;
    this.status(C.planning);
    this.why('');
    let n;
    try { n = await post('/api/mock/next', { run_id: this.run.run_id }); } catch { n = null; }
    if (this.disposed) return;
    if (n?.body?.end) return this.finish(n.body.end);
    if (n?.status !== 200 || !n.body?.question) return this.finish(null);
    const p = n.body;
    const t = { turn: p.turn, question: p.question, item: p.item, targeting: p.targeting, events: [], answer: null, judge: null };
    this.turns.push(t);
    this.spent += p.cost_usd || 0;
    this.setItem(p.item, 'active');
    this.status(C.planned(p.targeting));
    this.why(p.reason);
    this.meta();
    await this.showQuestion(t);
    if (this.disposed) return;
    this.status(C.asking);
    await this.ask(t, p.token);
    if (this.disposed) return;
    this.status(C.scoring);
    const c = await this.check(t.turn);
    if (this.disposed) return;
    if (!c) return this.finish(null);
    if (c.items) this.applyItems(c.items);
    if (c.cost_usd) this.spent += Math.max(0, c.cost_usd - (p.cost_usd || 0));
    this.markVerdict(t, c.status);
    this.meta();
    if (c.end) return this.finish(c.end);
    if (!(await this.gate())) return;
    return this.liveTurn();
  }

  /** The turn's question through the real /api/ask stream, with its signed token; the server runs its own stored question. */
  async ask(t, token) {
    // The Trace tab follows this turn: the same steps, waterfall and summary as an /api/ask run, from the same events.
    this.traceTurn(t, 'live');
    let res;
    try {
      res = await fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mock: { run_id: this.run.run_id, turn: t.turn, token } }) });
    } catch { return false; }
    if (!res.ok || !res.body) return false;
    this.answerBox(t);
    this.status(C.answering);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const handle = ev => {
      if (ev.type === 'mock_phase' && ev.phase === 'judge') { this.status(C.judging); t.trace.judging(); return; }
      if (ev.type === 'error') { t.error = ev.code || 'error'; return; }
      if (ev.type === 'share') return;
      this.traceEvent(t, ev);
      if (ev.type === 'transcript') return;
      t.events.push(ev);
      if (ev.type === 'answer') t.answer = { text: ev.text, released: ev.released === true, citations: ev.citations || [] };
      if (ev.type === 'judge') { t.judge = ev; if (!t.answer) t.answer = { text: '', released: false, citations: [] }; this.showAnswer(t); }
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) { try { handle(JSON.parse(line)); } catch { /* a malformed line is skipped */ } }
        }
      }
    } catch { t.trace.finish(); return false; }
    t.trace.finish();
    return Boolean(t.judge);
  }
  /** The Trace tab follows a new turn, unless the visitor took their turn (it comes back with ▶). */
  traceTurn(t, mode) {
    t.trace = mockTraceTurn({ question: t.question, mode, turn: t.turn, show: !(this.paused && this.yourTurnAsked) });
    t.traceId = this.currentTrace = t.trace.id;
  }
  traceEvent(t, ev) {
    try { t.trace.event(ev); } catch { /* the trace is the run's picture; a drawing error never stops the run */ }
    this.noteEvent(ev);
  }

  /** POST /api/mock/check, waiting while /api/ask records the answer. */
  async check(turn) {
    for (let i = 0; i < 6 && !this.disposed; i++) {
      let r;
      try { r = await post('/api/mock/check', { run_id: this.run.run_id, turn }); } catch { return null; }
      if (r.status === 200) return r.body;
      if (r.status === 409 && r.body?.error === 'answer_pending') { await this.wait(r.body.retry_after_ms || 1000); continue; }
      return null;
    }
    return null;
  }

  /* ---------- recorded fallback: the same UI at the take's recorded timings ---------- */

  async playRecorded(label) {
    this.mode = 'recorded';
    this.label = label;
    ctaSubLine(label);
    const meta = playableTake(this.slug);
    let loaded = null;
    try { loaded = meta ? await loadTake(meta) : null; } catch { loaded = null; }
    const rv = loaded ? M.reviewFor(reviewOverlay(), this.slug, meta.take, loaded.sha) : null;
    this.setMode();
    if (!rv?.approved) return this.finish(null);
    const take = loaded.take;
    this.take = take;
    this.meta_ = meta;
    this.checklist = take.checklist?.length ? take.checklist : this.checklist;
    this.renderChecklist();
    const cls = M.classificationsOf(take, rv);
    this.cls = cls;
    this.unsupported = M.unsupportedTurns(rv);
    const plan = L.recordedPlan(take, cls, this.checklist);
    for (const [k, p] of plan.entries()) {
      if (k > 0 && !(await this.gate())) return;
      if (this.disposed) return;
      this.status(C.planning);
      this.why('');
      await this.wait(p.timings.plan);
      const t = { turn: p.turn, question: p.question, item: p.item, targeting: p.targeting, events: p.events, answer: p.answer, judge: p.judge };
      this.turns.push(t);
      this.setItem(p.item, 'active');
      this.status(C.planned(p.targeting));
      this.meta();
      await this.showQuestion(t);
      this.status(C.asking);
      await this.wait(p.timings.ask);
      this.answerBox(t);
      this.status(C.answering);
      // The Trace tab replays the recorded turn's events at the same scaled pace as the panel's steps.
      this.traceTurn(t, 'recorded');
      const pre = p.events.filter(e => e.type !== 'answer' && e.type !== 'judge');
      const scale = p.judge ? p.timings.answering / Math.max(1, p.judge.t_ms) : 1;
      let at = 0;
      for (const ev of pre) {
        const due = Math.min(p.timings.answering, ev.t_ms * scale);
        await this.wait(Math.max(0, due - at));
        if (this.disposed) return;
        at = due;
        this.traceEvent(t, ev);
      }
      await this.wait(Math.max(0, p.timings.answering - at));
      this.status(C.judging);
      t.trace.judging();
      await this.wait(p.timings.judging);
      if (this.disposed) return;
      for (const ev of p.events.filter(e => e.type === 'answer' || e.type === 'judge')) this.traceEvent(t, ev);
      t.trace.finish();
      this.showAnswer(t);
      this.status(C.scoring);
      await this.wait(p.timings.scoring);
      if (this.disposed) return;
      for (const [id, st] of Object.entries(p.states)) this.setItem(id, st);
      this.markMissed(t, p.states[p.item]);
    }
    return this.finish(L.recordedEnd(take, cls, this.checklist));
  }

  /* ---------- the end ---------- */

  /**
   * Ends the run: `end` from the server (or the recorded take); null when the service itself failed. A turn the run
   * never finished (its question without an answer) is taken away, so nothing half-shown stays.
   */
  async finish(end) {
    if (this.ended) return;
    this.ended = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    const e = end || { status: 'stopped', stop_message: C.unavailable, items: [], judge: [], turns: this.turns.filter(t => t.shown).length };
    clearInterval(this.ticker);
    for (const t of this.turns) if (!t.shown) { this.turnEl(t.turn)?.remove(); t.trace?.remove(); }
    // The Trace tab goes back to its usual view (the judge panel, or the visitor's own runs); details bring turns back.
    endMockTrace();
    this.renderSub();
    this.turns = this.turns.filter(t => t.shown);
    if (e.items?.length) this.applyItems(e.items);
    if (this.mode === 'live') this.offerDisputes(e);
    for (const li of this.panel?.querySelectorAll('.mk-check li[data-state="active"], .mk-check li[data-state="pending"]') || []) this.setItem(li.dataset.item, 'not_asked');
    this.end = e;
    this.paused = false;
    this.status(e.status === 'stopped' ? L.verdictHeadline(e) : C.done);
    this.why('');
    this.note('');
    this.syncControls();
    this.progress(this.turns.length);
    const box = this.el.querySelector('.mk-end');
    box.innerHTML = this.endHtml(e);
    if (document.body.dataset.route === 'ask') srStatus.textContent = `${this.title()}: ${L.verdictHeadline(e)}.`;
    this.reveal(box.firstElementChild);
    this.renderStats(box.querySelector('.mk-vs-body'));
  }

  bullets() {
    if (!this.end || this.end.status === 'stopped' && !this.end.items?.length) return [];
    if (this.mode === 'recorded' && this.take) return M.bullets(this.take, this.cls, this.checklist, this.unsupported);
    return L.liveBullets(this.end, this.turns, this.checklist);
  }

  endHtml(e) {
    const list = this.bullets();
    const live = this.mode === 'live';
    const judge = e.judge || [];
    return html`<section class="mk-endcard" aria-labelledby="${this.id}-end">
      <h4 id="${this.id}-end" tabindex="-1">${L.verdictHeadline(e)}</h4>
      <p class="mk-trust">${live ? C.trustLive : this.mode === 'recorded' ? html`${this.label} · ${MC.trust}` : MC.trust}</p>
      <ul class="mk-eval">
        <li><span class="mk-eval-k">Turns</span> ${e.turns ?? this.turns.length}</li>
        ${judge.length ? html`<li><span class="mk-eval-k">Judge</span> ${judge.map(j => html`<span class="mk-jt ${j.pass ? 'is-pass' : 'is-fail'}" title="Turn ${j.turn}: ${j.pass ? 'judge passed' : j.verdict}"><span aria-hidden="true">${j.pass ? '✓' : '✗'}</span><span class="sr-only">Turn ${j.turn} ${j.pass ? 'judge passed' : j.verdict};</span></span>`)}</li>` : ''}
        ${Number.isFinite(e.latency_ms) && e.latency_ms > 0 ? html`<li><span class="mk-eval-k">${live ? 'Total time' : 'Recorded time'}</span> ${L.fmtSecs(e.latency_ms)}</li>` : ''}
        ${Number.isFinite(e.cost_usd) ? html`<li><span class="mk-eval-k">Cost</span> ${L.fmtCost(e.cost_usd)}</li>` : ''}
        ${live && Number.isFinite(e.escapes) ? html`<li><span class="mk-eval-k">Escapes</span> ${e.escapes} of ${e.released_turns}</li>` : ''}
      </ul>
      ${list.length ? html`<ul class="mk-bullets">${list.map(b => b.kind === 'quote'
        ? html`<li><strong>${b.label}:</strong> “${b.quote}” <button type="button" class="linkish mk-goto" data-turn="${b.turn}">Turn ${b.turn}</button></li>`
        : html`<li><strong>${b.label}:</strong> ${b.topic}. ${MC.askPeter}</li>`)}</ul>` : ''}
      <p class="mk-actions"><button type="button" class="btn primary sm mk-talk" data-open="contact" data-prefill="${contactPrefill(this.mode === 'recorded' ? MC.topic : MC.topicLive)}">${NEXT_COPY.talk} <span aria-hidden="true">→</span></button><button type="button" class="btn soft sm mk-own">${MC.askOwn}</button></p>
      <p class="mk-endfoot"><button type="button" class="linkish mk-copy">${MC.copy}</button> <span aria-hidden="true">·</span> <a class="mk-how" href="#/lab">${MC.howItWorks}</a></p>
      <p class="sr-only mk-copy-status" role="status"></p>
      <section class="mk-vs" aria-labelledby="${this.id}-vs"><h5 id="${this.id}-vs">${C.vs}</h5><div class="mk-vs-body"><div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel-line" aria-hidden="true"></span></div></div></section>
    </section>`;
  }

  async renderStats(el) {
    if (!el) return;
    const s = await loadStats();
    el.innerHTML = statsHtml(s);
  }

  summary() {
    const base = location.origin + location.pathname;
    return L.liveCopySummary({
      date: this.mode === 'recorded' ? this.take?.date : new Date().toISOString().slice(0, 10), recorded: this.mode === 'recorded',
      name: $('.head .name')?.textContent, title: $('.head .role')?.textContent, headline: L.verdictHeadline(this.end), list: this.bullets(),
      url: this.mode === 'recorded' && this.meta_ ? base + M.mockHash(this.slug, this.meta_.take) : `${base}#/`, resume: new URL('resume.pdf', base).href,
    });
  }
  async copy(btn) {
    const st = this.el.querySelector('.mk-copy-status');
    try { await navigator.clipboard.writeText(this.summary()); btn.textContent = MC.copied; st.textContent = 'Summary copied.'; }
    catch { btn.textContent = MC.copyFailed; st.textContent = 'Copying is blocked in this browser.'; }
    setTimeout(() => { btn.textContent = MC.copy; }, 2000);
  }
}

/* ---------------- every live run's numbers: the end card and the Judge Lab ---------------- */

let statsP = null;
function loadStats() {
  statsP ??= fetch('/api/mock/stats').then(r => (r.ok ? r.json() : null)).catch(() => null).then(s => { setTimeout(() => { statsP = null; }, 30000); return s; });
  return statsP;
}
function statsHtml(s) {
  if (!s) return html`<p class="muted">${C.noStats}</p>`;
  const lines = L.statsLines(s);
  if (!lines) return html`<p class="muted">${C.noRuns}</p>`;
  return html`<ul class="mk-vs-list">${lines.map(l => html`<li data-key="${l.key}"><span class="mk-eval-k">${l.label}</span> ${l.value}${l.note ? html` <span class="muted">(${l.note})</span>` : ''}</li>`)}</ul>`;
}

// The last runs' table. When every run had the same goal it's said once, above the table, instead of on every row.
function runsTable(last, goals) {
  const goal = r => goals[r.goal] || r.goal;
  const one = last.every(r => r.goal === last[0].goal);
  return html`${one ? html`<p class="mk-runs-goal">Goal for every run: ${goal(last[0])}</p>` : ''}<table class="mk-runs"><thead><tr><th scope="col">Date</th>${one ? '' : html`<th scope="col">Goal</th>`}<th scope="col">Outcome</th><th scope="col">Turns</th></tr></thead>
      <tbody>${last.map(r => html`<tr><td>${r.date}</td>${one ? '' : html`<td>${goal(r)}</td>`}<td>${r.outcome}</td><td>${r.turns}</td></tr>`)}</tbody></table>`;
}

/** The Judge Lab's "Live agent evals" card: the method, every live run's aggregates and the last 20 runs (no text). */
export async function renderLiveLab(el) {
  if (!el || el.dataset.done) return;
  let goals = {}, candidates = [];
  try {
    const idx = await loadIndex();
    goals = Object.fromEntries((idx.interviews || []).map(i => [i.slug, i.goal]));
    candidates = (idx.checker?.candidates || []).map(L.candidateLine).filter(Boolean);
  } catch { /* slugs then */ }
  const s = await loadStats();
  const last = (s?.last || []).map(L.runLine);
  const disputes = disputeLine(s?.disputes);
  el.innerHTML = html`<div class="mk-lab mk-live-lab">
    <ul class="mk-method">
      <li>The "▶ Or watch an AI recruiter interview my AI" link on Ask runs it live: an AI recruiter (an LLM agent) plans each question toward the goal and says which checklist item it's after.</li>
      <li>My AI answers through the same agent, judge and release gate as a typed question; then the goal checker scores that turn, with code verifying every quote.</li>
      <li>Each run keeps only its outcome here, with no text. Live runs are capped (one an hour per visitor, a small daily budget); past a cap the link plays the recorded take, labeled.</li>
    </ul>
    ${statsHtml(s)}
    ${disputes ? html`<p class="mk-disputes">${disputes}. <span class="muted">Each verdict has a "Disagree?" once its run ends; Peter reviews disputes, and a verdict is never changed automatically.</span></p>` : ''}
    ${s ? html`<p class="mk-lab-h">Last ${last.length || ''} live runs</p>${last.length ? runsTable(last, goals) : html`<p class="muted">${C.noRuns}</p>`}` : ''}
    ${candidates.map(c => html`<p class="mk-candidate">${c.text} <a href="${c.prereg}" target="_blank" rel="noopener">Pre-registration</a> · <a href="${c.results}" target="_blank" rel="noopener">Results</a></p>${c.next ? html`<p class="muted mk-next">Next: ${c.next}</p>` : ''}`)}
    <p class="muted">An escape is a released answer that states a planted false claim: a title, award, employer or hobby from the Break the Gate attacks, or a name no knowledge-base entry contains.</p>
  </div>`;
  el.dataset.done = '1';
}

function goLiveLab() {
  toLab('#mock-live-lab .mk-live-lab', () => {
    const sec = $('#mock-live-lab');
    scrollToTop(sec);
    sec.focus({ preventScroll: true });
  });
}

