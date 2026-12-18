import { $, html, WIDE, REDUCED } from './core.js';
import { renderResume, renderTimeline } from './resume.js';

const VIEWS = { ask: 'Peter Jin (Peng Jin) · AI evaluation engineer', lab: 'Judge Lab · Peter Jin', resume: 'Résumé · Peter Jin', timeline: 'Timeline · Peter Jin', 'system-card': 'System card · Peter Jin', compare: 'Compare eval runs · Peter Jin', fit: 'Check fit for a role · Peter Jin' };
// #/judge is the judge validation section of the System card (older links pointed at a tab on the Ask page).
const ROUTES = { '#/resume': 'resume', '#/timeline': 'timeline', '#/lab': 'lab', '#/system-card': 'system-card', '#/judge': 'system-card', '#/compare': 'compare', '#/fit': 'fit' };
// The Judge Lab, the System card and the eval run comparison load their code when first opened (app.js starts the chat's modules, which
// include the Lab's, in the background), so the Résumé and Timeline never wait for them.
const failed = sel => () => { $(sel).innerHTML = html`<p>Couldn't load this page right now. Check your connection and reload.</p>`; };
// #/playground opens the Playground's preview (js/playground.js) over the page that was showing (Ask, loaded straight
// from the link). Leaving that hash (Back, or another link) closes it; closing it leaves the hash (js/playground.js).
export const PLAY = '#/playground';
export function route(nav = false) {
  const h = location.hash;
  const was = document.body.dataset.route;
  const dlg = $('#playground');
  if (h === PLAY) {
    if (!was) show('ask', h, false);
    import('./playground.js').then(m => m.openPlayground({ nav }), () => {});
    return;
  }
  // Back from the preview to the page under it: that page is still there as it was, and the preview put focus back.
  const under = !h.startsWith('#/mock/') && (ROUTES[h] || 'ask') === was;
  if (dlg?.open) { dlg.close(); if (under) return; }
  if (dlg?.dataset.closing) { delete dlg.dataset.closing; if (under) return; }
  show(null, h, nav);
}
function show(force, h, nav) {
  // #/mock/<slug>[?take=N] opens a recorded mock interview in the Ask chat, paused (js/mock.js): the Ask page stays current.
  const mock = h.startsWith('#/mock/');
  const name = force || (mock ? 'ask' : ROUTES[h] || 'ask');
  for (const v of Object.keys(VIEWS)) $(`#view-${v}`).hidden = v !== name;
  // The comparison opens from the System card, so the rail keeps the System card current; the fit check opens from Ask.
  const rail = name === 'compare' ? 'system-card' : name === 'fit' ? 'ask' : name;
  document.querySelectorAll('.rail-item').forEach(a => (a.dataset.route === rail ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  document.title = VIEWS[name];
  document.body.dataset.route = name;
  // The Ask page's status line (#sr-status) belongs to Ask: another page gets a clear, silent one, so an answer's
  // status (or one that lands after leaving) is never read out there. The fit check has its own (#fit-status).
  const sr = $('#sr-status');
  if (sr) { if (name !== 'ask') sr.textContent = ''; sr.hidden = name !== 'ask'; }
  if (name === 'resume') renderResume();
  if (name === 'timeline') renderTimeline();
  if (name === 'compare') import('./compare.js').then(m => m.renderCompare(), failed('#ab'));
  if (name === 'fit') import('./fit.js').then(m => m.renderFit(), failed('#fit'));
  if (name === 'lab') import('./lab.js').then(m => m.renderLab(), failed('#btj'));
  if (mock) import('./mock.js').then(m => m.openPermalink(h), () => {});
  const card = name === 'system-card' ? import('./system-card.js').then(m => m.renderSystemCard(), failed('#system-card')) : null;
  if (h === '#/judge') {
    card.then(() => {
      const sec = document.getElementById('sc-judge');
      if (!sec) return;
      sec.open = true;
      sec.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
      if (nav) document.getElementById('sc-judge-h')?.focus({ preventScroll: true });
    });
    return;
  }
  // A mock interview permalink focuses its own Play button (js/mock.js).
  if (!nav || mock) return;
  // On phones, focusing the input would pop the keyboard over the page, so focus the heading instead.
  const target = name !== 'ask' ? $(`#${name}-h`) : WIDE.matches ? $('#q') : $('#ask-h');
  target?.focus();
  if (name !== 'ask') $(`#view-${name}`).scrollTop = 0;
}
window.addEventListener('hashchange', () => route(true));
// Following a #/judge link while already there doesn't fire hashchange, so route directly.
document.addEventListener('click', e => { if (e.target.closest('a[href="#/judge"]') && location.hash === '#/judge') { e.preventDefault(); route(true); } });
// The skip link moves focus without touching the route.
$('.skip').addEventListener('click', e => { e.preventDefault(); $('#main').focus(); });
