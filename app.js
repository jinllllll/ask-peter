import './contact.js';
import { $, html, WIDE, getJson, S } from './js/core.js';
import { route } from './js/router.js';
import { applyPrefill } from './js/ask-prefill.js';
import { renderProofStrip } from './js/resume.js';

// Canonical host: send www.peterjin.dev to the apex (SWA config has no host-based redirect rules).
if (location.hostname === 'www.peterjin.dev') location.replace('https://peterjin.dev' + location.pathname + location.search + location.hash);

/* ------------------------------------------------------------------ *
 * Ask Peter. The page is split into ES modules under js/:
 *   core.js          helpers, data loading and the state several views share
 *   config.js        Peter's direct email address and whether it's shown yet
 *   ask.js           the chat, the live/recorded run trace and the transcript
 *   judge-report.js  label posting and the judge validation report
 *   lab.js           Judge Lab: Beat the Judge, Break the Gate, the incident log
 *   defenses.js      which defense layer fired in a run
 *   system-card.js   the System card
 *   proof.js         "Built like production": proof points on Ask and the System card (lines in proof-lines.js)
 *   site-map.js      "How this site works": the You → Agent → Judge → Answer map in Ask's empty Trace tab and on the
 *                    System card, from data/site_map.json (its pure parts: site-map-model.js)
 *   resume.js        Résumé (and its one-page print/PDF layout), Timeline and the outcome lines on Ask
 *   resume-facts.js  the facts those quote from data/resume.json (the outcome lines, the Timeline's year range)
 *   router.js        hash routes
 *   ask-prefill.js   #/?q= links that put a question in the Ask box (never sent)
 *   followups.js     next steps under a released answer: follow-up questions and "Talk to Peter about this"
 *   mock.js          the recorded agent eval: the Ask button card, player card, end card, #/mock/ permalinks and Lab card
 *                    (its pure parts: mock-model.js)
 *   intent.js        the intent chips and starter templates in Email Peter (contact.js)
 *   case-studies.js  the Selected work cards on the Résumé page
 * This file only wires the page up. Only what every page needs is imported up front, so the Résumé and Timeline
 * render as soon as their data arrives; the chat and the other pages load alongside, and only what uses them waits.
 * ------------------------------------------------------------------ */

const askP = import('./js/ask.js');
const judgeP = import('./js/judge-report.js');
// The chips' index starts loading now rather than after the chat's modules.
const tracesP = getJson('data/traces/index.json');
tracesP.catch(() => {});

const chipsFailed = err => { $('#chips').innerHTML = html`<p class="muted">Couldn't load the suggested questions (${err.message}). You can still type a question.</p>`; };

// Attached before anything else loads so an early Enter never falls through to a native form submit.
$('#ask').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  $('#q').value = '';
  askP.then(m => m.playLive(q), chipsFailed);
});

const privacyDlg = $('#privacy');
// data-privacy-item: open the dialog at that item (e.g. the test-case note under a 👎 links to its full detail).
document.addEventListener('click', e => {
  const t = e.target.closest('[data-open="privacy"]');
  if (!t) return;
  privacyDlg.showModal();
  const item = t.dataset.privacyItem && document.getElementById(t.dataset.privacyItem);
  if (item) item.scrollIntoView({ block: 'start' });
});
privacyDlg.addEventListener('click', e => {
  const r = privacyDlg.getBoundingClientRect();
  if (e.target === privacyDlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) privacyDlg.close();
});

window.addEventListener('hashchange', applyPrefill);

async function init() {
  route();
  applyPrefill();
  renderProofStrip();
  // "How this site works" in the empty Trace tab: its data and the System card's headline only, no API.
  import('./js/site-map.js').then(m => m.renderSiteMap($('#site-map'), { where: 'ask' }), () => {
    const el = $('#site-map');
    if (el) el.innerHTML = html`<p class="sm-fallback">Pick a question to see its trace here.</p>`;
  });
  // The question box works straight away; nothing below blocks it.
  if (WIDE.matches && document.body.dataset.route === 'ask' && location.hash !== '#/judge' && !location.hash.startsWith('#/mock/') && document.activeElement === document.body) $('#q').focus({ preventScroll: true });
  Promise.all([getJson('data/stats.json'), judgeP]).then(([v, m]) => { S.stats = v; m.renderBotStats(); }).catch(() => {});
  getJson('data/energy_model.json').then(v => { S.energy ??= v; }).catch(() => {});
  judgeP.then(m => m.loadCalibration(false)).catch(() => {});
  // "Built like production", below the fold on Ask: after the chips' index, so it never holds them up.
  tracesP.catch(() => {}).then(() => import('./js/proof.js')).then(m => m.renderProof($('#proof')), () => { $('#proof .proof-body').innerHTML = html`<p class="muted">Couldn't load this right now.</p>`; });
  const { initChips } = await askP;
  await initChips(tracesP);
}

init().catch(chipsFailed);
