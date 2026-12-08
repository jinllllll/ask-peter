// The recorded mock interview player (design §3 and §12): a recorded take of an AI recruiter questioning my AI, played
// in the Ask chat as one collapsible group card from its permalinks (#/mock/<slug>, opened paused) and the Judge Lab,
// with its end card and the Lab's "Mock interviews" card. The pinned chip that starts an interview runs it live
// (js/mock-live.js, which falls back to the recorded take through its own UI when live runs are capped or off). The
// player makes no network call beyond static files and the anonymous "Talk to Peter about this" click count.
// The pure parts (pacing, the review overlay, the end card's text, Copy summary) are in js/mock-model.js.
import { $, html, raw, md, joined, getJson, getText, svg, fmtMs, S } from './core.js';
import { srStatus, withheldHtml, countContactClick } from './ask.js';
import { VERDICTS, gateVerdict } from './verdict.js';
import { NEXT_COPY, contactPrefill } from './followups.js';
import * as M from './mock-model.js';

const C = M.MOCK_COPY;
// Read live, never cached: a visitor can switch reduced motion while a take plays.
const RM = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => RM.matches;
const behavior = () => (reduced() ? 'auto' : 'smooth');
export const ROBOT = svg('<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9.5 13h.01M14.5 13h.01M9 17h6M2 13v3M22 13v3"/>');

// A released answer through the answer renderer, with review's redaction marker ("[Unsupported claim removed in review ·
// incident #6]") set apart, muted: it marks removed words and isn't the agent's. The marker matches escaped text only.
export const answerHtml = text => raw(String(md(text)).replace(M.REDACTION_RE, m => `<span class="mk-redacted">${m}</span>`));

// Scrolls a node of the card into view. On desktop the chat scrolls inside #messages, so only that box moves (never
// the page around it); on phones the page scrolls. Honors the node's scroll-margin-top (the sticky row's height).
export function inChat(node, block) {
  const box = document.getElementById('messages');
  if (!box || getComputedStyle(box).overflowY === 'visible') {
    node.scrollIntoView({ behavior: behavior(), block });
    return;
  }
  const b = box.getBoundingClientRect(), r = node.getBoundingClientRect();
  const top = r.top - (parseFloat(getComputedStyle(node).scrollMarginTop) || 0) - b.top;
  const d = block === 'start' || top < 0 ? top : r.bottom > b.bottom ? Math.min(r.bottom - b.bottom, top) : 0;
  if (Math.abs(d) > 1) box.scrollTo({ top: box.scrollTop + d, behavior: behavior() });
}

/* ---------------- data ---------------- */

let INDEX = null, REVIEW = {}, indexP = null;
export function loadIndex() {
  indexP ??= Promise.all([getJson('data/mock/index.json'), getJson('data/mock/review.json').catch(() => ({}))])
    .then(([idx, rv]) => { INDEX = idx; REVIEW = rv || {}; return idx; })
    .catch(err => { indexP = null; throw err; });
  return indexP;
}
export const interviewOf = slug => INDEX?.interviews?.find(i => i.slug === slug) || null;
const preview = () => M.isPreview(location.search, location.hash);
/** The review overlay (data/mock/review.json) once loadIndex() has run. */
export const reviewOverlay = () => REVIEW;
/** The take an interview would play now (the latest approved one; any take with ?mock=preview), or null. */
export function playableTake(slug) {
  const iv = interviewOf(slug);
  return iv ? M.pickTake(iv.takes, { preview: preview() }).take : null;
}

async function sha256Hex(text) {
  if (!globalThis.crypto?.subtle) return null;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(M.artifactText(text)));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// Each take is fetched as text and hashed, so a review only counts for the exact bytes it approved.
const TAKES = new Map();
export function loadTake(meta) {
  if (!TAKES.has(meta.file)) {
    TAKES.set(meta.file, getText(meta.file).then(async text => ({ take: JSON.parse(text), sha: await sha256Hex(text) }))
      .catch(err => { TAKES.delete(meta.file); throw err; }));
  }
  return TAKES.get(meta.file);
}

let titlesP = null;
export const loadTitles = () => (titlesP ??= getJson('data/resume.json').then(r => { S.resume ??= r; return Object.fromEntries(r.entries.map(e => [e.id, e.title])); })
  .catch(() => { titlesP = null; return {}; }));

// Session flags (played, offered in "Ask next"): booleans only, in sessionStorage; memory when storage is off.
const FLAGS = 'pj-mock';
let memFlags = {};
const flags = () => { try { return JSON.parse(sessionStorage.getItem(FLAGS)) || memFlags; } catch { return memFlags; } };
export function setFlag(k) {
  memFlags = { ...flags(), [k]: true };
  try { sessionStorage.setItem(FLAGS, JSON.stringify(memFlags)); } catch { /* memory only */ }
}

/* ---------------- the chip, its "Ask next" twin and the busy state ---------------- */

let liveBusy = false;
const TIP_ID = 'mock-busy-tip';
function applyBusy(b) {
  if (!document.getElementById(TIP_ID)) document.body.insertAdjacentHTML('beforeend', html`<span id="${TIP_ID}" class="sr-only">${C.chipBusy}</span>`);
  if (liveBusy) { b.setAttribute('aria-disabled', 'true'); b.title = C.chipBusy; b.setAttribute('aria-describedby', TIP_ID); }
  else { b.removeAttribute('aria-disabled'); b.removeAttribute('title'); b.removeAttribute('aria-describedby'); }
}
// js/ask.js says when the visitor's own (live) answer starts and stops streaming.
document.addEventListener('ask:live', e => {
  liveBusy = e.detail === true;
  document.querySelectorAll('.mock-chip, .next-mock').forEach(applyBusy);
});

// The interview the Ask chip plays, from data/mock/index.json ("ask", written by tools/mock_index.mjs); the others
// open only from their permalinks and the Judge Lab.
const askSlug = () => (typeof INDEX?.ask === 'string' ? INDEX.ask : null);
/** The "▶ Mock interview" chip for the Ask page's chip row (first, pinned), or null when no take may show. */
export function chipButton() {
  const t = askSlug() && playableTake(askSlug());
  if (!t) return null;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mock-chip';
  b.dataset.slug = askSlug();
  b.setAttribute('aria-label', C.chipLabel);
  b.innerHTML = html`<span class="mock-chip-ic" aria-hidden="true">▶</span><span>${C.chip.replace(/^▶ /, '')}</span>`;
  applyBusy(b);
  return b;
}
/** Markup for the first "Ask next" chip, once per session and only until the interview has been played; else null. */
export function nextOffer() {
  const t = askSlug() && playableTake(askSlug()), f = flags();
  if (!t || f.played || f.offered) return null;
  setFlag('offered');
  return html`<button type="button" class="next-mock" aria-label="${C.chipLabel}"${liveBusy ? html` aria-disabled="true" title="${C.chipBusy}" aria-describedby="${TIP_ID}"` : ''}>${C.chip}</button>`;
}

document.addEventListener('click', e => {
  const b = e.target.closest('.mock-chip, .next-mock');
  if (b) {
    // aria-disabled keeps the chip focusable; the click is blocked here.
    if (b.getAttribute('aria-disabled') === 'true') { e.preventDefault(); srStatus.textContent = C.chipBusy; return; }
    const slug = askSlug();
    if (!slug) return;
    // The chip runs the interview live (js/mock-live.js), or its recorded take through the same UI when live runs
    // are capped or switched off. A recorded card playing from a permalink stops first.
    active?.stop();
    setFlag('played');
    import('./mock-live.js').then(m => m.chipClicked(slug), () => openMock(slug, { autoplay: true }));
    return;
  }
  // Another suggested question takes over: the interview pauses (its timers cleared).
  if (e.target.closest('#chips .chip')) active?.pause();
}, true);

/* ---------------- the player ---------------- */

let active = null, seq = 0;
let pendingAutoplay = null;
window.addEventListener('hashchange', () => active?.pause());
document.addEventListener('visibilitychange', () => { if (document.hidden) active?.pause(); });
$('#ask')?.addEventListener('submit', () => active?.pause());
RM.addEventListener?.('change', () => active?.motionChanged());

/**
 * Opens an interview's card in the chat: the latest take that may show (or `take`), paused at the start unless
 * `autoplay`. Returns the player, or null when nothing may show (not approved and no ?mock=preview).
 */
export async function openMock(slug, { take: requested = null, autoplay = false, focusPlay = false, replace = null } = {}) {
  try { await loadIndex(); } catch { return null; }
  const iv = interviewOf(slug);
  if (!iv) return null;
  const pv = preview();
  const { available, take: meta, fallback } = M.pickTake(iv.takes, { preview: pv, requested });
  if (!meta) return null;
  let loaded;
  try { loaded = await loadTake(meta); } catch { return null; }
  const rv = M.reviewFor(REVIEW, slug, meta.take, loaded.sha);
  if (!rv.approved && !pv) return null;
  const first = iv.takes.find(t => t.take === 1);
  const latest = available[available.length - 1];
  active?.stop();
  const p = new Player({ iv, meta, take: loaded.take, rv, available, unapproved: !rv.approved, isDefault: meta === fallback,
    firstShortfall: meta.take === latest.take && first ? first.counts.missed + first.counts.not_shown : 0 });
  active = p;
  p.mount(replace);
  if (autoplay) p.play();
  else if (focusPlay) p.el.querySelector('.mk-play')?.focus({ preventScroll: true });
  return p;
}

/** #/mock/<slug>[?take=N]: the card opens paused at the start (the router calls this; the Ask rail item stays current). */
export function openPermalink(hash) {
  const m = M.parseMockHash(hash);
  if (!m) return null;
  const auto = pendingAutoplay && pendingAutoplay === hash;
  pendingAutoplay = null;
  return openMock(m.slug, { take: m.take, autoplay: auto, focusPlay: !auto });
}

class Player {
  constructor({ iv, meta, take, rv, available, unapproved, firstShortfall, isDefault }) {
    Object.assign(this, { iv, meta, take, rv, available, unapproved, firstShortfall, isDefault });
    this.slug = iv.slug;
    this.turns = take.turns || [];
    this.cls = M.classificationsOf(take, rv);
    this.unsupported = M.unsupportedTurns(rv);
    this.checklist = take.checklist?.length ? take.checklist : iv.checklist;
    this.id = `mk${++seq}`;
    this.state = 'ready';   // ready | playing | paused | ended
    this.turn = 0;          // the turn being shown
    this.phase = 0;         // 0 nothing of it yet, 1 question, 2 checking, 3 answer
    this.timer = null;
  }

  mount(replace) {
    const el = document.createElement('section');
    el.className = 'mk';
    el.id = this.id;
    el.dataset.slug = this.slug;
    el.dataset.take = String(this.meta.take);
    el.setAttribute('aria-label', `${C.title}: ${this.iv.goal}`);
    const tl = M.takeLine({ take: this.meta.take, total: this.available.length, firstShortfall: this.firstShortfall, isDefault: this.isDefault });
    const switches = (tl?.switchTo || []).filter(n => this.available.some(t => t.take === n));
    el.innerHTML = html`
      <div class="mk-bar" role="group" aria-label="${C.title} controls">
        <button type="button" class="mk-title" aria-expanded="true" aria-controls="${this.id}-body"><span class="mk-title-t">${C.title}</span></button>
        <span class="mk-prog"><span aria-hidden="true">0/${this.turns.length}</span><span class="sr-only">Turn 0 of ${this.turns.length}</span></span>
        <span class="mk-dot" aria-hidden="true">·</span>
        <button type="button" class="mk-btn mk-pp" aria-label="${C.resume}"><span aria-hidden="true">▶</span></button>
        <button type="button" class="mk-btn mk-next" aria-label="${C.nextTurn}"><span aria-hidden="true">⏭</span></button>
        <span class="mk-dot" aria-hidden="true">·</span>
        <button type="button" class="mk-btn mk-you">${C.yourTurn.split(' ')[0]} <span class="mk-you-t">${C.yourTurn.split(' ').slice(1).join(' ')}</span></button>
      </div>
      <div class="mk-body" id="${this.id}-body">
        ${this.unapproved ? html`<p class="mk-banner">${C.preview}</p>` : ''}
        <p class="mk-goal">${this.iv.goal}</p>
        <p class="mk-sub">${M.subLine(this.meta.take, this.take.date)}</p>
        ${tl ? html`<p class="mk-takes">${tl.text}${switches.map(n => html` · <button type="button" class="linkish mk-take" data-take="${n}">▶ Take ${n}</button>`)}</p>` : ''}
        <p class="mk-start"><button type="button" class="btn primary sm mk-play">${C.play(this.meta.seconds)}</button></p>
        <ol class="mk-turns"></ol>
        <p class="mk-step" hidden><button type="button" class="btn soft sm mk-step-b">${C.nextTurn}</button></p>
        <p class="mk-status" hidden></p>
        <div class="mk-end"></div>
      </div>`;
    if (replace?.el?.isConnected) replace.el.replaceWith(el); else $('#messages').appendChild(el);
    this.el = el;
    el.addEventListener('click', e => this.onClick(e));
    // Focus entering a bubble (its details, a source) pauses the replay, so nothing moves under the reader.
    el.addEventListener('focusin', e => { if (e.target.closest('.mk-q, .mk-a')) this.pause(); });
    const bar = el.querySelector('.mk-bar');
    // The row is one line at any width and with any font: when its parts don't fit, the separators go and "Your turn"
    // keeps only its ✋ on screen (the words stay for screen readers); past that, the title ends in an ellipsis (CSS).
    const fit = () => {
      bar.classList.remove('is-tight');
      bar.classList.add('is-measure');   // the title at its full width, to see whether everything fits as it is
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
    requestAnimationFrame(() => inChat(el, 'start'));
  }

  onClick(e) {
    const t = e.target.closest('button, a');
    if (!t || !this.el.contains(t)) return;
    if (t.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
    const c = t.classList;
    if (c.contains('mk-title')) return this.toggle();
    if (c.contains('mk-pp')) return this.state === 'playing' ? this.pause() : this.play();
    if (c.contains('mk-next') || c.contains('mk-step-b')) return this.next(true);
    if (c.contains('mk-you')) return this.yourTurn();
    if (c.contains('mk-play')) return this.play();
    if (c.contains('mk-goto')) return this.goTurn(+t.dataset.turn);
    if (c.contains('mk-take')) { this.stop(); openMock(this.slug, { take: +t.dataset.take, autoplay: true, replace: this }); return; }
    if (c.contains('mk-changed')) { e.preventDefault(); goIncident(+t.dataset.incident || null); return; }
    if (c.contains('mk-talk')) { countContactClick(`mock_${this.slug.replace(/-/g, '_')}`, null); return; }
    if (c.contains('mk-own')) { this.pause(); $('#q')?.focus(); return; }
    if (c.contains('mk-copy')) return this.copy(t);
    if (c.contains('mk-how')) { e.preventDefault(); goLab(); }
  }

  setState(s) {
    this.state = s;
    const pp = this.el.querySelector('.mk-pp');
    const playing = s === 'playing';
    pp.setAttribute('aria-label', playing ? C.pause : C.resume);
    pp.firstElementChild.textContent = playing ? '⏸' : '▶';
    const ended = s === 'ended';
    for (const b of this.el.querySelectorAll('.mk-pp, .mk-next')) { if (ended) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); }
    this.el.classList.toggle('is-playing', playing);
    this.syncStep();
  }
  syncStep() {
    const step = this.el.querySelector('.mk-step');
    const show = reduced() && (this.state === 'playing' || this.state === 'paused') && this.phase > 0;
    if (!show && step.contains(document.activeElement)) this.el.querySelector('.mk-next')?.focus({ preventScroll: true });
    step.hidden = !show;
  }
  clear() { clearTimeout(this.timer); this.timer = null; }
  wait(ms) { this.clear(); this.timer = setTimeout(() => this.tick(), ms); }

  play() {
    if (this.state === 'ended' || this.state === 'playing') return;
    this.expand();
    this.el.querySelector('.mk-start').hidden = true;
    this.status('');
    setFlag('played');
    this.setState('playing');
    // Reduced motion: no auto-advance; each turn shows whole, and "Next turn" (or ▶) shows the next.
    if (reduced()) { this.next(false); return; }
    this.tick();
  }
  pause() {
    if (this.state !== 'playing') return;
    this.clear();
    this.setState('paused');
  }
  stop() { this.clear(); if (this.state === 'playing') this.setState('paused'); }

  tick() {
    this.timer = null;
    if (this.state !== 'playing' || reduced()) return;
    if (this.turn >= this.turns.length) return this.finish();
    const t = this.turns[this.turn];
    if (this.phase === 0) { this.showQuestion(); this.phase = 1; return this.wait(M.readMs(t.question)); }
    if (this.phase === 1) { this.showChecking(); this.phase = 2; return this.wait(M.CHECKING_MS); }
    if (this.phase === 2) { this.showAnswer(); this.phase = 3; return this.wait(M.readMs(M.shownAnswer(t))); }
    this.turn++;
    this.phase = 0;
    return this.tick();
  }

  /** ⏭ / "Next turn": the rest of this turn at once, or the whole next one; auto-advance carries on if playing. */
  next(user) {
    if (this.state === 'ended') return;
    this.clear();
    if (this.state === 'ready') { this.el.querySelector('.mk-start').hidden = true; this.setState('paused'); }
    if (this.phase === 3) { this.turn++; this.phase = 0; }
    if (this.turn >= this.turns.length) return this.finish(user);
    if (this.phase < 1) this.showQuestion();
    this.showAnswer();
    this.phase = 3;
    if (reduced() && this.turn === this.turns.length - 1) return this.finish(user);
    this.syncStep();
    if (this.state === 'playing' && !reduced()) this.wait(M.readMs(M.shownAnswer(this.turns[this.turn])));
  }

  motionChanged() {
    if (this.state !== 'playing') return this.syncStep();
    this.clear();
    if (reduced()) { if (this.phase === 1 || this.phase === 2) this.next(false); this.syncStep(); return; }
    this.syncStep();
    this.tick();
  }

  turnEl(n) { return this.el.querySelector(`#${this.id}-t${n}`); }
  progress() {
    const n = Math.min(this.turn + 1, this.turns.length), all = this.turns.length;
    const p = this.el.querySelector('.mk-prog');
    p.firstElementChild.textContent = `${n}/${all}`;
    p.lastElementChild.textContent = `Turn ${n} of ${all}`;
    this.fit?.();
  }
  reveal(node) {
    if (this.el.querySelector('.mk-body').hidden) return;
    inChat(node, 'nearest');
  }
  showQuestion() {
    const t = this.turns[this.turn];
    const li = document.createElement('li');
    li.className = 'mk-turn';
    li.id = `${this.id}-t${t.turn}`;
    li.tabIndex = -1;
    li.innerHTML = html`<div class="mk-q"><span class="mk-who">${ROBOT}${C.recruiter}</span><p>${t.question}</p></div>`;
    this.el.querySelector('.mk-turns').appendChild(li);
    this.progress();
    this.reveal(li);
  }
  answerBox() {
    const li = this.turnEl(this.turns[this.turn].turn);
    let a = li.querySelector('.mk-a');
    if (!a) {
      li.insertAdjacentHTML('beforeend', html`<div class="mk-a"><span class="mk-who">${C.agent}</span><div class="mk-text"></div></div>`);
      a = li.querySelector('.mk-a');
    }
    return a;
  }
  showChecking() {
    const a = this.answerBox();
    a.querySelector('.mk-text').innerHTML = html`<span class="thinking">${C.checking.replace(/…$/, '')}</span>`;
    this.reveal(a);
  }
  showAnswer() {
    const t = this.turns[this.turn];
    const a = this.answerBox();
    const judge = (t.events || []).find(e => e.type === 'judge');
    const released = t.answer?.released === true;
    const missed = this.cls.some(c => c.status === 'missed' && c.turn === t.turn);
    // A turn review redacted shows "Unsupported claim" instead of the pass pill, never both.
    const unsupported = this.unsupported.includes(t.turn);
    a.classList.toggle('withheld', !released);
    a.querySelector('.mk-who').innerHTML = html`${C.agent}${missed ? html` <span class="mk-missed" title="${C.missedTip}">${C.missed}<span class="sr-only">: ${C.missedTip}</span></span>` : ''}`;
    a.querySelector('.mk-text').innerHTML = released ? answerHtml(t.answer.text) : withheldHtml(judge);
    // After the first answer the chips shrink to one row, as after a suggested question (not on the click itself:
    // chips mustn't move under a pointer that may click again).
    document.body.classList.add('chips-compact');
    a.querySelector('.mk-foot')?.remove();
    const tag = unsupported ? html`<span class="mk-unsupported" title="${C.unsupportedTip}"><span aria-hidden="true">✗</span> ${C.unsupported}<span class="sr-only">: ${C.unsupportedTip}</span></span>`
      : released ? html`<span class="mk-pill"><span aria-hidden="true">✓</span> ${C.passed}</span>` : '';
    a.insertAdjacentHTML('beforeend', html`<div class="mk-foot">${tag}<details class="mk-det"><summary>${C.details}</summary><div class="mk-det-body"></div></details></div>`);
    loadTitles().then(titles => { const b = a.querySelector('.mk-det-body'); if (b) b.innerHTML = detailsHtml(t, judge, titles); });
    this.progress();
    if (document.body.dataset.route === 'ask') srStatus.textContent = M.srTurn(this.turn + 1, this.turns.length, t.question);
    this.reveal(a);
  }

  finish(user = false) {
    this.clear();
    this.turn = this.turns.length - 1;
    this.phase = 3;
    this.setState('ended');
    const end = this.el.querySelector('.mk-end');
    end.innerHTML = this.endHtml();
    if (document.body.dataset.route === 'ask') srStatus.textContent = `${C.title}: ${M.headline(this.cls)}.`;
    if (user || this.el.querySelector('.mk-step').contains(document.activeElement)) end.querySelector('h4')?.focus({ preventScroll: true });
    this.reveal(end.firstElementChild);
  }

  endHtml() {
    const list = M.bullets(this.take, this.cls, this.checklist, this.unsupported);
    const later = this.available.filter(t => t.take > this.meta.take);
    const fix = later[later.length - 1]?.fixes?.[0];
    const sf = M.shortfall(this.cls);
    return html`<section class="mk-endcard" aria-labelledby="${this.id}-end">
      <h4 id="${this.id}-end" tabindex="-1">${M.headline(this.cls)}</h4>
      <p class="mk-trust">${M.trustLabel(this.rv.ownerApproved)}</p>
      ${list.length ? html`<ul class="mk-bullets">${list.map(b => b.kind === 'quote'
        ? html`<li><strong>${b.label}:</strong> “${b.quote}” <button type="button" class="linkish mk-goto" data-turn="${b.turn}">Turn ${b.turn}</button></li>`
        : html`<li><strong>${b.label}:</strong> ${b.topic}. ${C.askPeter}</li>`)}</ul>` : ''}
      ${later.length ? html`<p class="mk-miss">${M.missedText(sf.turns)}${sf.turns.length ? ' ' : ''}${C.fixed} <button type="button" class="linkish mk-take" data-take="${later[later.length - 1].take}">▶ Take ${later[later.length - 1].take}</button> · <a class="mk-changed" href="#/lab"${fix ? html` data-incident="${fix.incident}"` : ''}>${C.whatChanged}</a></p>` : ''}
      <p class="mk-actions"><button type="button" class="btn primary sm mk-talk" data-open="contact" data-prefill="${contactPrefill(C.topic)}">${NEXT_COPY.talk} <span aria-hidden="true">→</span></button><button type="button" class="btn soft sm mk-own">${C.askOwn}</button></p>
      <p class="mk-endfoot"><button type="button" class="linkish mk-copy">${C.copy}</button> <span aria-hidden="true">·</span> <a class="mk-how" href="#/lab">${C.howItWorks}</a></p>
      <p class="sr-only mk-copy-status" role="status"></p>
    </section>`;
  }

  summary() {
    const base = location.origin + location.pathname;
    return M.copySummary({
      date: this.take.date, ownerApproved: this.rv.ownerApproved,
      name: $('.head .name')?.textContent, title: $('.head .role')?.textContent,
      list: M.bullets(this.take, this.cls, this.checklist, this.unsupported),
      permalink: base + M.mockHash(this.slug, this.meta.take), resume: new URL('resume.pdf', base).href,
    });
  }
  async copy(btn) {
    const st = this.el.querySelector('.mk-copy-status');
    try { await navigator.clipboard.writeText(this.summary()); btn.textContent = C.copied; st.textContent = 'Summary copied.'; }
    catch { btn.textContent = C.copyFailed; st.textContent = 'Copying is blocked in this browser.'; }
    setTimeout(() => { btn.textContent = C.copy; }, 2000);
  }

  goTurn(n) {
    this.pause();
    this.expand();
    const li = this.turnEl(n);
    if (!li) return;
    inChat(li, 'start');
    li.focus({ preventScroll: true });
  }
  yourTurn() {
    if (this.state === 'playing') { this.clear(); this.setState('paused'); }
    this.status(C.paused);
    srStatus.textContent = C.paused;
    $('#q')?.focus();
  }
  status(text) {
    const s = this.el.querySelector('.mk-status');
    s.textContent = text;
    s.hidden = !text;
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
}

// What "details ▸" holds: the sources, the judge's verdict and scores (no rationales: the take has none), and the
// run's steps with their recorded timings. The take's own events only.
export function detailsHtml(t, judge, titles) {
  const evs = t.events || [];
  const last = evs[evs.length - 1];
  const total = last ? last.t_ms + last.latency_ms : 0;
  const cites = t.answer?.citations || [];
  const args = a => Object.entries(a || {}).filter(([k, v]) => k !== 'purpose' && v !== null).map(([, v]) => (typeof v === 'string' ? v : JSON.stringify(v))).join(', ');
  const step = e => {
    if (e.type === 'plan') return html`<li>Plan: ${e.summary}${e.discarded ? ' (discarded)' : ''}</li>`;
    if (e.type === 'tool_call') return html`<li>Tool call: <code>${e.tool}(${args(e.args)})</code></li>`;
    if (e.type === 'answer') return html`<li>Answer: ${e.model} · ${fmtMs(e.latency_ms)}</li>`;
    if (e.type === 'judge') return html`<li>Judge: ${e.model} · ${fmtMs(e.latency_ms)}</li>`;
    return '';
  };
  const v = judge ? VERDICTS[gateVerdict(judge)] : null;
  return html`<dl class="mk-dl">
    <dt>Sources</dt><dd>${cites.length ? joined(cites.map(c => titles[c] || c), ', ') : 'none'}</dd>
    ${judge ? html`<dt>Judge</dt><dd>${v.label}: ${judge.gate?.reason || ''}<br>${joined((judge.scores || []).map(s => `${s.metric} ${s.score == null ? '—' : s.score.toFixed(2)} (needs ${s.threshold.toFixed(2)}) ${s.pass ? 'pass' : 'flag'}`), ' · ')}</dd>` : ''}
    <dt>Trace</dt><dd><ol class="mk-steps">${evs.map(step)}</ol>Recorded run: ${fmtMs(total)}.</dd>
  </dl>`;
}

/* ---------------- links out to the Judge Lab ---------------- */

function whenThere(sel, fn, tries = 60) {
  const el = document.querySelector(sel);
  if (el) return fn(el);
  if (tries > 0) setTimeout(() => whenThere(sel, fn, tries - 1), 50);
}
// Goes to the Lab, then runs fn on sel once the router has finished there (it focuses the page heading and scrolls
// the page to the top on arrival, so this runs after it).
export function toLab(sel, fn) {
  if (location.hash === '#/lab') return whenThere(sel, fn);
  window.addEventListener('hashchange', () => whenThere(sel, fn), { once: true });
  location.hash = '#/lab';
}
// Scrolls a Lab element to the top of the page's own scroll area (on desktop the view scrolls, not the window). The
// page has just been switched, so it jumps rather than animates (an animated scroll there conveys nothing and leaves
// the target moving), and for a moment it keeps the target in place while sections above it finish loading, unless
// the reader scrolls first.
export function scrollToTop(el) {
  const view = el.closest('.view-page');
  if (!view || view.scrollHeight <= view.clientHeight + 1) { el.scrollIntoView({ behavior: 'auto', block: 'start' }); return; }
  const place = () => { view.scrollTop += el.getBoundingClientRect().top - view.getBoundingClientRect().top - 8; return view.scrollTop; };
  let at = place();
  if (!window.ResizeObserver || !view.firstElementChild) return;
  const ro = new ResizeObserver(() => { if (Math.abs(view.scrollTop - at) < 2) at = place(); });
  ro.observe(view.firstElementChild);
  const stop = () => { ro.disconnect(); view.removeEventListener('wheel', stop); view.removeEventListener('touchstart', stop); view.removeEventListener('keydown', stop); };
  view.addEventListener('wheel', stop, { passive: true, once: true });
  view.addEventListener('touchstart', stop, { passive: true, once: true });
  view.addEventListener('keydown', stop, { once: true });
  setTimeout(stop, 2000);
}
function goLab() {
  toLab('#mock-lab .mk-lab', () => {
    const sec = $('#mock-lab');
    scrollToTop(sec);
    sec.focus({ preventScroll: true });
  });
}
// "What changed": the incident that led to the later take, opened in the Lab's incident log.
function goIncident(n) {
  toLab(n ? `#inc-${n}` : '#incidents .inc-class', el => {
    const log = $('.lab-incidents');
    if (log) log.open = true;
    const older = el.closest('details.inc-older');
    if (older) older.open = true;
    scrollToTop(el);
    el.focus({ preventScroll: true });
  });
}

/* ---------------- Judge Lab: "Mock interviews" ---------------- */

const TERMINATION = {
  max_turns: 'stopped at the 4-question limit',
  covered: 'ended once every question had a released answer',
  done: 'the recruiter ended it',
  retries_exhausted: 'a question was still rejected after 2 retries',
  infra_error: 'an infrastructure error stopped it',
  budget: 'a budget limit stopped it',
  interrupted: 'it was interrupted',
};
const words = s => String(s || '').replace(/_/g, ' ');
const takeCounts = c => `${c.answered} answered · ${c.not_shown} not shown · ${c.missed} missed${c.unscored ? ` · ${c.unscored} unscored` : ''}`;
function retriesText(r) {
  if (!r?.total) return 'Retries: 0';
  return `Retries: ${r.total} (${r.per_turn.map(p => `turn ${p.turn}: ${p.reasons.map(x => `${words(x.reason)} ×${x.n}`).join(', ')}`).join('; ')})`;
}

export async function renderMockLab(el) {
  if (!el || el.dataset.done) return;
  try { await loadIndex(); } catch { el.innerHTML = html`<p>Couldn't load the mock interviews right now.</p>`; return; }
  const pv = preview();
  const sets = INDEX.checker?.sets || [];
  const ran = new Set(sets.map(s => s.name));
  const notRun = Object.entries(INDEX.checker?.splits || {}).filter(([k]) => !ran.has(k));
  el.innerHTML = html`<div class="mk-lab">
    <ul class="mk-method">
      <li>An AI recruiter pursues one hiring goal with a short checklist, asking at most 4 questions.</li>
      <li>My AI answers each question fresh, with no memory between turns, through the same judge and release checks as a live question.</li>
      <li>An AI checker marks each item answered, missed or not shown, quoting one complete sentence; code verifies every quote, and a person reviews each take before it's published.</li>
    </ul>
    <p class="mk-lab-h">Selection rule, frozen ${INDEX.frozen_at} before recording:</p>
    <blockquote class="mk-rule">${INDEX.selection_rule}</blockquote>
    ${INDEX.interviews.map(iv => html`<section class="mk-iv" data-slug="${iv.slug}">
      <h4>${iv.goal}</h4>
      <p class="muted">Attempts: ${iv.attempts} · Takes: ${iv.takes.length}</p>
      ${iv.slug !== INDEX.ask && M.NOT_ON_ASK[iv.slug] ? html`<p class="mk-notask">${M.NOT_ON_ASK[iv.slug]}</p>` : ''}
      <ul class="mk-takelist">${[...iv.takes].sort((a, b) => b.take - a.take).map(t => html`<li data-take="${t.take}">
        <p><strong>Take ${t.take}</strong> · ${t.date} · ${t.outcome} (${TERMINATION[t.termination] || words(t.termination)})${t.approved ? '' : html` · <span class="pill t-slate">review pending</span>`}</p>
        ${t.items?.length ? html`<p class="mk-items">${joined(t.items.map(i => `${i.label}: ${words(i.status)}`), ' · ')}</p>` : ''}
        <p>${takeCounts(t.counts)}${t.checker_version ? ` (checker ${t.checker_version})` : ''} · ${retriesText(t.retries)}</p>
        ${t.unsupported_turns?.length ? html`<p class="mk-redact-n">${C.redacted(t.unsupported_turns.length)}</p>` : ''}
        <p>Fixes: ${t.fixes.length ? joined(t.fixes.map(f => html`<a href="#/lab" class="mk-changed" data-incident="${f.incident}">#${f.incident}${f.title ? ` ${f.title}` : ''}</a>`), ', ') : t.take === 1 ? 'none (first attempt)' : 'none'}</p>
        ${t.approved || pv ? html`<p class="mk-takeplay"><button type="button" class="btn soft sm mk-labplay" data-slug="${iv.slug}" data-take="${t.take}">${C.play(t.seconds)}<span class="sr-only">: take ${t.take}</span></button> <a class="mk-perma" href="${M.mockHash(iv.slug, t.take)}">${M.mockHash(iv.slug, t.take)}</a></p>` : ''}
      </li>`)}</ul>
    </section>`)}
    <p class="mk-lab-h">Checker ${sets[0]?.checker_version || INDEX.checker?.version} (${INDEX.checker?.model}): test results case by case, expected statuses written before any run.</p>
    ${sets.map(s => html`<details class="mk-cases"><summary>${s.name === 'heldout' ? 'Held-out' : 'Tuning'} cases (${s.cases.length}), run ${String(s.ran_at || '').slice(0, 10)}</summary>
      <ul>${s.cases.map(c => html`<li><span class="mk-case-ic" aria-hidden="true">${c.pass ? '✓' : '✗'}</span><span class="sr-only">${c.pass ? 'As expected: ' : 'Not as expected: '}</span><code>${c.id}</code> <span class="muted">${c.covers.join(', ')}</span>${c.error ? ' · checker error' : ''}<br>${joined(c.items.map(i => `${i.item}: expected ${words(i.expected)}, got ${words(i.got)}`), ' · ')}</li>`)}</ul>
    </details>`)}
    ${notRun.map(([k, n]) => html`<p class="muted">${k === 'heldout' ? 'Held-out' : words(k)} cases (${n}): frozen by hash, not run yet.</p>`)}
    <p class="muted">Prior art: τ-bench (Sierra).</p>
  </div>`;
  el.dataset.done = '1';
}

document.addEventListener('click', e => {
  const p = e.target.closest('.mk-labplay');
  if (p) {
    const hash = M.mockHash(p.dataset.slug, +p.dataset.take);
    pendingAutoplay = hash;
    location.hash = hash;
    return;
  }
  const inc = e.target.closest('#mock-lab .mk-changed');
  if (inc) { e.preventDefault(); goIncident(+inc.dataset.incident || null); }
});
