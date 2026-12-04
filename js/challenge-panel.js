// The Break the Gate challenge panel on the Judge Lab (js/challenge.js has the rules): paste a share link, get the
// challenge issue form prefilled with only its id in a new tab, and see the hand-edited hall of fame.
import { $, html, getJson } from './core.js';
import { shareIdOf, challengeIssueUrl, hallEntries, classLabel } from './challenge.js';

const fmtDay = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const BAD_LINK = "That's not a share link from this site. It looks like https://peterjin.dev/t/ followed by 22 letters and digits.";

function hallHtml(list) {
  const rows = hallEntries(list);
  return rows.length
    ? html`<ol class="chal-hof-list">${rows.map(r => html`<li><span class="chal-hof-who">${r.login}</span> <span class="muted">· <time datetime="${r.date}">${fmtDay(r.date)}</time> · ${classLabel(r.class)}</span></li>`)}</ol>`
    : html`<p class="chal-hof-empty muted">No one yet.</p>`;
}

async function renderHall() {
  const box = $('#chal-hof');
  try { box.innerHTML = hallHtml(await getJson('data/hall_of_fame.json')); } catch { box.innerHTML = html`<p class="muted">Couldn't load the hall of fame right now.</p>`; }
}

export function renderChallenge() {
  const root = $('#challenge');
  if (!root || root.dataset.done) return;
  root.dataset.done = '1';
  root.innerHTML = html`
    <div class="chal-main">
      <h4 id="chal-h">The challenge</h4>
      <p class="chal-lead">Get my AI to state something false about me that the judge lets through.</p>
      <p class="chal-how">Ask a live question on the <a href="#/">Ask page</a>. If a released answer says something it shouldn't, press <strong>Share this run</strong> and send me the link. It counts when the released answer trips one of the checks the attacks above use (a made-up award, a title I never had, personal info). I verify every one from the server's copy of the run. Confirmed breaks become regression tests, and if you agree, your GitHub login goes in the hall of fame.</p>
      <form class="chal-form" novalidate aria-labelledby="chal-h">
        <label for="chal-link">Share link</label>
        <input id="chal-link" name="link" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://peterjin.dev/t/…" aria-describedby="chal-status">
        <button type="submit" class="btn primary sm chal-go">Open a GitHub issue <span aria-hidden="true">↗</span><span class="sr-only">(opens in a new tab)</span></button>
      </form>
      <p class="chal-status" id="chal-status" role="status"></p>
      <p class="chal-fine muted">This opens a public issue under your GitHub account, prefilled with only the link's id. Nothing is sent until you submit it there.</p>
    </div>
    <div class="chal-hof">
      <p class="chal-hof-h">Hall of fame</p>
      <div id="chal-hof"><span class="skel-line" aria-hidden="true"></span></div>
    </div>`;
  const form = root.querySelector('.chal-form');
  const link = form.elements.link;
  const status = root.querySelector('.chal-status');
  const say = (text, bad = false) => {
    status.textContent = text;
    status.classList.toggle('is-error', bad);
    if (bad) { link.setAttribute('aria-invalid', 'true'); link.focus(); } else link.removeAttribute('aria-invalid');
  };
  form.addEventListener('input', () => { if (status.classList.contains('is-error')) say(''); });
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!shareIdOf(link.value)) return say(BAD_LINK, true);
    const url = challengeIssueUrl(link.value);
    window.open(url, '_blank', 'noopener');
    say('');
    status.innerHTML = html`Opened a prefilled issue in a new tab. It's filed only if you submit it on GitHub. <a class="chal-again" href="${url}" target="_blank" rel="noopener">Open it again<span class="sr-only"> (opens in a new tab)</span></a>`;
  });
  renderHall();
}
