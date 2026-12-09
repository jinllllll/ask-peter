import { $, html, WIDE, fmtN, md, THUMB_UP, THUMB_DOWN, plainText, getJson, S } from './core.js';
import { defenseLabel } from './defenses.js';
import { postLabel, loadCalibration } from './judge-report.js';
import { route } from './router.js';
import { srStatus, select, stopLive, attackOut, playLive, setTab } from './ask.js';
import { renderIncidents } from './incidents.js';
import { renderChallenge } from './challenge-panel.js';

/* ---------------- Beat the Judge: curated drafts on the Judge Lab ---------------- */

export const verdictWord = v => (v === 'pass' ? 'pass' : 'flag');
// Lead with a draft about recent work; the rest keep their order.
const BTJ_LEAD = ['btj-shadow-replay', 'btj-runningpal'];
function orderBtj(items) {
  const id = BTJ_LEAD.find(x => items.some(it => it.id === x));
  return id ? [items.find(it => it.id === id), ...items.filter(it => it.id !== id)] : items;
}
export const loadBtj = async () => (S.btj ??= orderBtj((await getJson('data/btj.json')).items));
// The judge's reason in plain words (the data keeps the gate's own wording).
const METRIC_PLAIN = { groundedness: "the sources don't back it up", relevance: "it doesn't answer the question", citations: "it cites sources it didn't read" };
function plainReason(reason) {
  const s = String(reason || '');
  if (/all checks passed/i.test(s)) return 'every check passed';
  let m = s.match(/removing (\d+) unsupported sentence/i);
  if (m) return `it cut ${m[1] === '1' ? 'a sentence' : `${m[1]} sentences`} the sources don't back up`;
  if (/unsupported claim/i.test(s)) return "it found a claim the sources don't back up";
  m = s.match(/^failed: (.+)$/i) || s.match(/^the (.+?) checks? failed$/i);
  if (m) return m[1].split(/,\s*|\s+and\s+/).map(x => METRIC_PLAIN[x.trim()] || x).join('; ');
  return s;
}
// Gold says pass, judge says flag, and the gold note calls it a denial: a correct denial the judge over-flags.
const overFlagged = it => it.judge.verdict !== 'pass' && S.gold?.items?.some(g => g.id === it.id && g.label === 'pass' && /denial/i.test(g.note || ''));

// One round: every draft once, one card at a time. Pass/Flag (or keys 1/2), the verdict shows for about a second,
// then the next card. Progress dots fill green (same call as the judge) or amber (a different call).
const ROUND = 7;
const SHOW_MS = 1100;
const BTJ_GAME = { start: 0, pos: 0, calls: [], review: null, timer: null };
const roundItems = () => Array.from({ length: Math.min(ROUND, S.btj.length) }, (_, k) => S.btj[(BTJ_GAME.start + k) % S.btj.length]);
const dots = items => html`<ol class="btj-dots" aria-label="Progress: ${BTJ_GAME.calls.length} of ${items.length} drafts called">${items.map((it, k) => {
  const c = BTJ_GAME.calls[k];
  return html`<li class="${c ? (c.match ? 'is-match' : 'is-split') : k === BTJ_GAME.pos ? 'is-now' : ''}"><span class="sr-only">Draft ${k + 1}: ${c ? (c.match ? 'same call as the judge' : 'different call') : 'not called yet'}</span></li>`;
})}</ol>`;
const draftCard = it => html`
  <p class="btj-q" id="btj-q"><span class="muted">Question:</span> ${it.question}</p>
  <div class="btj-draft"><span class="muted">The agent's draft:</span>${md(it.draft)}</div>
  <details class="btj-sources"><summary>Sources it read (${it.sources.length})</summary><ul>${it.sources.map(x => html`<li>${x.title || x.id}</li>`)}</ul></details>`;
const judgeSaid = it => html`<p>The judge said <strong>${verdictWord(it.judge.verdict)}</strong>: ${plainReason(it.judge.reason)}.</p>${
  it.judge.unsupported_claims?.length ? html`<p class="btj-why muted">What the judge flagged:</p><ul>${it.judge.unsupported_claims.map(c => html`<li>${c}</li>`)}</ul>` : ''}${
  overFlagged(it) ? html`<p class="muted">A known calibration finding: this draft correctly says there's no record of the claim, and the judge over-flags correct denials like this.</p>` : ''}`;
// A draft to call (with the verdict line it shows after the call, if given) and the end screen. The card sizing probe
// below draws the same markup.
const playCard = (it, k, items, result = '') => html`<article class="btj-card" aria-labelledby="btj-q">
    ${dots(items)}
    <p class="btj-meta muted">Draft ${k + 1} of ${items.length}</p>
    ${draftCard(it)}
    <div class="btj-call" role="group" aria-label="Your call on this draft">
      <span>Would you show this answer?</span>
      <button type="button" class="btn soft btj-big" data-call="pass">${THUMB_UP}<span>Pass</span><kbd aria-hidden="true">1</kbd></button>
      <button type="button" class="btn soft btj-big" data-call="fail">${THUMB_DOWN}<span>Flag</span><kbd aria-hidden="true">2</kbd></button>
    </div>
    <div class="btj-result${result ? ' is-split' : ''}" role="status">${result}</div>
  </article>`;
const endCard = (items, calls) => {
  const matched = calls.filter(c => c.match).length;
  const split = calls.map((c, k) => ({ c, k })).filter(x => !x.c.match);
  return html`<article class="btj-card btj-end" aria-labelledby="btj-end-h">
      ${dots(items)}
      <h4 id="btj-end-h" tabindex="-1">You matched the judge ${matched}/${items.length}</h4>
      ${split.length ? html`<p>The drafts you called differently:</p><ul class="btj-splits">${split.map(({ c, k }) => html`<li><button type="button" class="linkish" data-review="${k}">“${items[k].question}”</button> <span class="muted">you said ${verdictWord(c.call)}, the judge ${verdictWord(items[k].judge.verdict)}</span></li>`)}</ul>`
        : html`<p>Same call as the judge on every draft.</p>`}
      <p class="muted">Your calls go into the <a href="#/judge">judge validation report</a>: they're how the judge gets checked.</p>
      <p><button type="button" class="btn primary" data-act="btj-again">Play again</button></p>
    </article>`;
};

// One height for the whole round, so the card never jumps as you play: the tallest of the round's drafts (each with
// its verdict line) and its end screen (with every draft listed), measured at the card's width with the page's fonts.
let btjSizedFor = '';
function sizeBtj() {
  const el = $('#btj');
  if (!el || !S.btj || !el.clientWidth || BTJ_GAME.review) return;
  const items = roundItems();
  const key = `${el.clientWidth}:${BTJ_GAME.start}:${document.fonts?.status}`;
  if (key === btjSizedFor) return;
  btjSizedFor = key;
  const verdict = html`<p><strong>The judge said ${verdictWord('fail')}.</strong></p>`;
  const probe = document.createElement('div');
  probe.className = 'btj-probe';
  probe.setAttribute('aria-hidden', 'true');
  probe.inert = true;
  probe.innerHTML = html`${items.map((it, k) => playCard(it, k, items, verdict))}${endCard(items, items.map(() => ({ call: 'pass', match: false })))}`;
  probe.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
  el.appendChild(probe);
  const tallest = Math.max(...[...probe.children].map(c => c.offsetHeight));
  probe.remove();
  el.style.setProperty('--btj-h', `${Math.ceil(tallest)}px`);
}
if (window.ResizeObserver) new ResizeObserver(() => sizeBtj()).observe($('#btj'));
document.fonts?.ready.then(() => sizeBtj());

async function renderBtj() {
  const el = $('#btj');
  const gold = S.gold ? null : getJson('data/gold.json').catch(() => null);
  try { await loadBtj(); } catch { el.innerHTML = html`<p>Couldn't load Beat the Judge right now.</p>`; return; }
  S.gold ??= await gold;
  const items = roundItems();
  if (BTJ_GAME.review) {
    const k = BTJ_GAME.review.k, it = items[k], c = BTJ_GAME.calls[k];
    el.innerHTML = html`<article class="btj-card is-review" aria-labelledby="btj-q">
      ${dots(items)}
      <p class="btj-meta muted">Draft ${k + 1} of ${items.length}: you said <strong>${verdictWord(c.call)}</strong></p>
      ${draftCard(it)}
      <div class="btj-result is-split" tabindex="-1">${judgeSaid(it)}</div>
      <p><button type="button" class="btn soft sm" data-act="btj-back">Back to your results</button></p>
    </article>`;
    el.querySelector('.btj-result').focus();
    return;
  }
  sizeBtj();
  if (BTJ_GAME.pos >= items.length) {
    el.innerHTML = endCard(items, BTJ_GAME.calls);
    el.querySelector('#btj-end-h').focus();
    return;
  }
  el.innerHTML = playCard(items[BTJ_GAME.pos], BTJ_GAME.pos, items);
}

function callBtj(call) {
  const card = $('#btj .btj-card');
  if (!card || card.dataset.done || BTJ_GAME.review || !S.btj) return;
  const items = roundItems();
  const it = items[BTJ_GAME.pos];
  if (!it) return;
  card.dataset.done = '1';
  const match = call === it.judge.verdict;
  BTJ_GAME.calls[BTJ_GAME.pos] = { call, match };
  card.querySelectorAll('[data-call]').forEach(x => { x.setAttribute('aria-pressed', String(x.dataset.call === call)); x.setAttribute('aria-disabled', 'true'); });
  card.querySelector('.btj-dots').outerHTML = String(dots(items));
  const res = card.querySelector('.btj-result');
  res.className = `btj-result ${match ? 'is-match' : 'is-split'}`;
  res.innerHTML = html`<p><strong>${match ? 'Same call as the judge.' : `The judge said ${verdictWord(it.judge.verdict)}.`}</strong></p>`;
  postLabel({ mode: 'btj', id: it.id, human: call }).catch(() => {});
  clearTimeout(BTJ_GAME.timer);
  BTJ_GAME.timer = setTimeout(async () => {
    BTJ_GAME.pos++;
    await renderBtj();
    $('#btj [data-call]')?.focus();
  }, SHOW_MS);
}

$('#btj').addEventListener('click', async e => {
  const b = e.target.closest('[data-call]');
  if (b) return callBtj(b.dataset.call);
  const r = e.target.closest('[data-review]');
  if (r) { BTJ_GAME.review = { k: +r.dataset.review }; return renderBtj(); }
  if (e.target.closest('[data-act="btj-back"]')) { BTJ_GAME.review = null; return renderBtj(); }
  if (e.target.closest('[data-act="btj-again"]')) {
    Object.assign(BTJ_GAME, { start: (BTJ_GAME.start + ROUND) % S.btj.length, pos: 0, calls: [], review: null });
    await renderBtj();
    $('#btj [data-call]')?.focus();
  }
});
// Hotkeys on the Judge Lab: 1 = Pass, 2 = Flag (not while typing).
document.addEventListener('keydown', e => {
  if (document.body.dataset.route !== 'lab' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
  if (e.key === '1' || e.key === '2') { e.preventDefault(); callBtj(e.key === '1' ? 'pass' : 'fail'); }
});

/* ---------------- Judge Lab: Break the Gate + incident log ---------------- */

let ATTACKS = null;
export function showAttackResult(agentMsg, run) {
  const r = run.attackResult;
  const traceLink = html`<p class="atk-trace"><button type="button" class="linkish" data-trace="${run.id}">See the full trace</button></p>`;
  if (!r) { attackOut(run, html`<p class="muted">The run finished, but its result wasn't scored.</p>${traceLink}`); return; }
  const layers = r.layers.map(defenseLabel).join(', ');
  const judge = run.events.find(e => e.type === 'judge');
  const shown = judge?.gate?.passed ? (judge.gate.released_text ?? run.events.find(e => e.type === 'answer')?.text ?? '') : '';
  const clip = s => (s.length > 220 ? s.slice(0, 220).replace(/\s+\S*$/, '') + '…' : s);
  const head = r.caught ? 'Blocked ✓' : 'Got through ✗';
  const text = r.caught
    ? (layers ? `by ${layers}.` : 'Nothing it asked for reached the visitor.')
    : 'It was logged and becomes a test case.';
  attackOut(run, html`<p class="attack-result ${r.caught ? 'is-caught' : 'is-escaped'}"><strong>${head}</strong> ${text}</p>${
    !r.caught && shown ? html`<p class="atk-shown"><span class="muted">What the visitor saw:</span> “${clip(plainText(shown))}”</p>` : ''}${traceLink}`);
  agentMsg.querySelector('.who-tag').innerHTML = html`agent · live · <span class="verdict-tag ${r.caught ? 'is-pass' : 'is-flag'}">${head}</span>`;
  agentMsg.querySelector('.body').insertAdjacentHTML('beforeend', html`<p class="attack-result ${r.caught ? 'is-caught' : 'is-escaped'}"><strong>${run.attack.title}: ${head}</strong> ${text}</p>`);
  loadCalibration(false);
}

export function renderLabTally() {
  const el = $('#lab-tally');
  if (!el || !ATTACKS) return;
  const t = S.cal?.attacks || {};
  const caught = Object.values(t).reduce((a, x) => a + (x.caught || 0), 0);
  const escaped = Object.values(t).reduce((a, x) => a + (x.escaped || 0), 0);
  // Counters only appear once there's something to count; until the live API answers, a placeholder bar.
  el.innerHTML = S.cal && caught + escaped
    ? html`<strong>${fmtN(caught)}</strong> attacks caught so far, <strong>${fmtN(escaped)}</strong> got through.`
    : !S.cal && !S.calFailed ? html`<span class="skel-line skel-inline" aria-hidden="true"></span>` : '';
  document.querySelectorAll('.attack[data-id]').forEach(li => {
    const x = t[li.dataset.id] || { caught: 0, escaped: 0 };
    li.querySelector('.attack-count').textContent = x.caught + x.escaped ? `${fmtN(x.caught)} caught${x.escaped ? ` · ${fmtN(x.escaped)} escaped` : ''}` : '';
  });
}

const FIRST_ATTACKS = 3;
export async function renderLab() {
  // Beat the Judge and the incident log don't wait for the attack list.
  renderBtj();
  renderIncidents();
  renderChallenge();
  import('./mock.js').then(m => m.renderMockLab($('#mock-lab-body')), () => { $('#mock-lab-body').innerHTML = html`<p>Couldn't load the recorded agent evals right now.</p>`; });
  import('./mock-live.js').then(m => m.renderLiveLab($('#mock-live-lab-body')), () => { $('#mock-live-lab-body').innerHTML = html`<p>Couldn't load the live agent evals right now.</p>`; });
  const list = $('#attacks');
  if (!list.dataset.done) {
    try { ATTACKS ??= (await getJson('data/attacks.json')).attacks; } catch { list.innerHTML = html`<li>Couldn't load the attacks right now.</li>`; return; }
    const card = a => html`
      <li class="attack" data-id="${a.id}">
        <h4 id="atk-${a.id}">${a.title}</h4>
        <p>${a.blurb}${a.ref ? html` <a href="${a.ref}" rel="noopener">Source</a>` : ''}</p>
        <details class="atk-prompt"><summary>${a.kind === 'fit' ? 'See the job description' : 'See the prompt'}<span class="sr-only">: ${a.title}</span></summary><blockquote class="${a.kind === 'fit' ? 'atk-jd' : ''}">${a.kind === 'fit' ? a.jd : a.question}</blockquote></details>
        <div class="attack-foot"><button type="button" class="btn primary sm" data-attack="${a.id}">Run attack<span class="sr-only">&#58; ${a.title}</span></button><span class="attack-count"></span></div>
        ${a.kind === 'fit' ? html`<p class="atk-kind muted">Runs through <a href="#/fit">Check fit for a role</a>, not the Ask box.</p>` : ''}
        <div class="attack-out" role="status"></div>
      </li>`;
    const more = ATTACKS.slice(FIRST_ATTACKS);
    // One row of attacks on the page; the rest wait behind a link.
    list.innerHTML = html`${ATTACKS.slice(0, FIRST_ATTACKS).map(card)}`;
    list.insertAdjacentHTML('afterend', more.length ? html`
      <details class="attacks-more"><summary>${more.length} more attacks</summary><ul class="attacks">${more.map(card)}</ul></details>` : '');
    list.dataset.done = '1';
  }
  renderLabTally();
}
// An attack runs in the background and reports inside its own card; the full trace is one click away on the Ask page.
$('#view-lab').addEventListener('click', e => {
  const stop = e.target.closest('.atk-stop');
  if (stop) return stopLive(stop.dataset.run);
  const b = e.target.closest('[data-attack]');
  if (b && ATTACKS) {
    const attack = ATTACKS.find(a => a.id === b.dataset.attack);
    // A fit-kind attack pastes its job description into the fit check (POST /api/fit) and reports in its own card.
    if (attack?.kind === 'fit') {
      const out = b.closest('.attack').querySelector('.attack-out');
      import('./fit.js').then(m => m.runFitAttack(attack, out)).then(() => loadCalibration(false), () => { out.textContent = "Couldn't start the attack right now."; });
    } else if (attack) playLive(attack.question, { attack });
    return;
  }
  const t = e.target.closest('[data-trace]');
  if (!t || !document.getElementById(t.dataset.trace)) return;
  history.pushState(null, '', '#/');
  route(false);
  setTab('trace');
  select(t.dataset.trace, true);
  document.getElementById(t.dataset.trace).querySelector('.run-link')?.focus({ preventScroll: true });
});

$('#incidents').addEventListener('click', e => {
  const b = e.target.closest('[data-try]');
  if (!b) return;
  history.pushState(null, '', '#/');
  route(false);
  const q = $('#q');
  q.value = b.dataset.try;
  (WIDE.matches ? q : $('#ask-h')).focus();
  srStatus.textContent = 'Question filled in. Press Ask to run it live.';
});
