// The map (data/site_map.json, checked and drawn by js/site-map-model.js): four boxes (You → Agent → Judge → Answer)
// and a links row. On Ask it's the right panel before any question ("Every answer is fact-checked", with the judge's
// checks and the proof line from data/system_card.json); on the System card, "How this site works" at the top. Every box
// action is $0: You focuses the Ask box, and the others open the selected run, or replay a recorded one, through
// js/ask.js openRunView (never /api/ask). The links are plain hash links; "Incidents" opens the Lab's incident log
// through js/proof.js's data-proof-goto.
import { $, REDUCED, WIDE, getJson } from './core.js';
import { loadCard } from './proof.js';
import { validateSiteMap, siteMapHtml, parseAction, SITE_MAP_FALLBACK } from './site-map-model.js';

let mapP = null;
const loadMap = () => (mapP ??= getJson('data/site_map.json').then(validateSiteMap).catch(e => { mapP = null; throw e; }));

/** Draws the map into `el`. `card` is data/system_card.json if the caller already has it. */
export async function renderSiteMap(el, { where = 'ask', card = null } = {}) {
  if (!el) return;
  const [m, c] = await Promise.all([loadMap().catch(() => null), card || loadCard().catch(() => null)]);
  if (!el.isConnected) return;
  // The Watch card never goes down with a redraw: it waits in its home in the chat pane.
  const cta = el.querySelector('#eval-cta');
  if (cta) document.getElementById('eval-cta-home')?.appendChild(cta);
  if (!m) {
    // Quiet: the Ask page keeps its old one-line empty state; the System card goes without the map.
    el.innerHTML = where === 'ask' ? SITE_MAP_FALLBACK : '';
    if (where === 'ask') { watchFit(); askMapDone('failed'); }
    return;
  }
  el.innerHTML = siteMapHtml(m, c, { where, idp: `sm-${where}` });
  if (!el.dataset.wired) { el.dataset.wired = '1'; el.addEventListener('click', onClick); }
  watchDots(el.querySelector('.sm-links'));
  pulseOnce(el.querySelector('.sm-flow'));
  if (where === 'ask') { watchFit(); askMapDone('ok'); }
}
/** Tells js/ask.js (placeCta) that the Ask panel is drawn, so the Watch card can take its place in it (or stay in the
 *  chat pane when the map couldn't load). */
export function askMapDone(state) {
  document.body.dataset.siteMap = state;
  document.dispatchEvent(new CustomEvent('sitemap:ask'));
}

async function onClick(e) {
  const b = e.target.closest('.sm-box[data-act]');
  if (!b) return;
  const a = parseAction(b.dataset.act);
  if (!a) return;
  const status = b.closest('.site-map')?.querySelector('.sm-status');
  if (status) status.textContent = '';
  let ok = false;
  try {
    const ask = await import('./ask.js');
    ok = a.kind === 'focusAsk' ? (await ask.focusAskBox(), true)
      : await ask.openRunView(a.kind === 'focusAnswer' ? 'answer' : a.arg);
  } catch { ok = false; }
  if (ok) return;
  // The box's own status line if the map is still on screen, else the Ask page's.
  const msg = "Couldn't load the recorded run right now. You can still type a question.";
  if (status?.isConnected && status.offsetParent) status.textContent = msg;
  else { const sr = $('#sr-status'); if (sr) sr.textContent = msg; }
}

// The links row's "·" before a link that wrapped onto a new line hides (visibility, so nothing re-flows).
function watchDots(row) {
  if (!row || !window.ResizeObserver) return;
  const sync = () => row.querySelectorAll('.sm-dot').forEach(d => {
    const prev = d.previousElementSibling, next = d.nextElementSibling;
    d.classList.toggle('is-wrapped', !!prev && !!next && next.getBoundingClientRect().top > prev.getBoundingClientRect().top + 2);
  });
  new ResizeObserver(sync).observe(row);
}

// One soft pulse along the flow (You → Agent → Judge → Answer), once per session, 600 ms after a map first shows;
// none with reduced motion.
const PULSE_KEY = 'pj-map-pulse';
const pulsed = () => { try { return sessionStorage.getItem(PULSE_KEY) === '1'; } catch { return false; } };
function pulseOnce(flow) {
  if (!flow || REDUCED || pulsed() || !window.IntersectionObserver) return;
  const io = new IntersectionObserver(entries => {
    if (!entries.some(x => x.isIntersecting)) return;
    io.disconnect();
    setTimeout(() => {
      if (pulsed() || !flow.isConnected) return;
      try { sessionStorage.setItem(PULSE_KEY, '1'); } catch { /* storage off: once for this page */ }
      flow.classList.add('is-pulsing');
      setTimeout(() => flow.classList.remove('is-pulsing'), 1300);
    }, 600);
  }, { threshold: 0.6 });
  io.observe(flow);
}

// Desktop: the map fits the right panel's empty state without scrolling it. When the panel is short, the map gives way
// one step at a time, only as far as it must: first the spacing tightens (nothing is lost), then the captions go,
// then the links row, then the day-job line. On phones the page scrolls, so nothing is hidden.
export const FIT_STEPS = ['sm-fit-tight', 'sm-fit-caps', 'sm-fit-links', 'sm-fit-job'];
let fitting = false;
function fit() {
  const empty = $('#empty'), runs = $('#runs');
  if (!empty?.isConnected || !runs) return;
  empty.classList.remove(...FIT_STEPS);
  if (!WIDE.matches || runs.hidden) return;
  for (const c of FIT_STEPS) {
    if (runs.scrollHeight <= runs.clientHeight) break;
    empty.classList.add(c);
  }
}
function watchFit() {
  fit();
  if (fitting) return;
  fitting = true;
  let raf = 0;
  const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); };
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(later);
    ['#runs', '#empty'].forEach(s => { const n = $(s); if (n) ro.observe(n); });
  }
  WIDE.addEventListener('change', later);
  document.fonts?.ready.then(later);
}
