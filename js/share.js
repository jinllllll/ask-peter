// "Share this run": an opt-in public link to a released live answer (api/src/share.js). The server builds the share
// from its own record of the run, so the page only sends the run's signed reference and how many days to keep it.
// The delete token stays in this tab (memory and sessionStorage), never in a URL.
import { html, md } from './core.js';
import { VERDICTS } from './verdict.js';
import { challengeIssueUrl } from './challenge.js';

const DAYS = [7, 30, 90];
const consent = days => `This publishes your question (with emails, phone numbers and links removed), the answer and the checks at a public link for ${days} days. Anyone with the link can see it.`;
const fmtDate = iso => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
const keepToken = (id, token) => { try { sessionStorage.setItem(`share-token:${id}`, token); } catch { /* storage off: memory only */ } };
const dropToken = id => { try { sessionStorage.removeItem(`share-token:${id}`); } catch { /* storage off */ } };

function errorText(status, info) {
  if (status === 429) return info?.limit === 'global' ? 'The site has published all the shared links it takes today. Try again tomorrow.' : "You've shared as many runs as you can today. Try again tomorrow.";
  if (status === 409) return 'This answer has already been shared.';
  if (status === 410 || status === 400) return info?.message || "This answer can't be shared any more.";
  if (status === 503 && info?.error === 'disabled') return 'Sharing is switched off right now.';
  return "Couldn't publish the link right now. Try again in a minute.";
}

/** Adds "Share" to the answer footer (next to the checks pill) of a released live answer whose stream offered it; the panel opens under the footer. */
export function offerShare(agentMsg, run) {
  const offer = run.share;
  const judge = run.events.find(e => e.type === 'judge');
  const foot = agentMsg.querySelector('.msg-foot');
  if (run.mode !== 'live' || run.attack || !foot || !offer?.ref || !offer.preview || judge?.gate?.passed !== true || judge.gate.declined) return;
  const p = offer.preview;
  const panelId = `${run.id}-share`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn soft sm share-open';
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', panelId);
  btn.textContent = 'Share this run';
  const box = document.createElement('div');
  box.className = 'share';
  box.id = panelId;
  let days = DAYS.includes(offer.default_days) ? offer.default_days : 30;
  let link = null;   // { id, url, expires_at, token } once published

  const focus = sel => box.querySelector(sel)?.focus({ preventScroll: true });
  const status = text => { const s = box.querySelector('.share-status'); if (s) s.textContent = text; };
  const open = on => btn.setAttribute('aria-expanded', String(on));

  const idle = () => { box.innerHTML = ''; open(false); btn.hidden = false; };
  // The server's verdict (api/src/share.js verdictOf); "Judge passed" never sits next to a failed score.
  const vk = !Object.hasOwn(VERDICTS, p.verdict) || (p.verdict === 'passed' && p.scores.some(x => !x.pass)) ? 'flagged' : p.verdict;
  const verdict = [vk === 'passed' ? 'is-pass' : 'is-flag', VERDICTS[vk].tag];
  const ask = () => {
    open(true);
    if (Date.parse(offer.expires_at) < Date.now()) {
      box.innerHTML = html`<p class="share-status" role="status">Answers can be shared for 15 minutes after they're shown. Ask again to share a new one.</p>`;
      return;
    }
    box.innerHTML = html`
      <div class="share-panel" role="group" aria-labelledby="${panelId}-h">
        <p class="share-h" id="${panelId}-h" tabindex="-1">Share this run</p>
        <p class="share-consent">${consent(days)}</p>
        <div class="share-preview">
          <p class="share-k">What will be published</p>
          <p class="share-q"><span class="share-k2">Question</span> ${p.question}</p>
          <div class="share-a"><span class="share-k2">Answer</span>${md(p.answer)}</div>
          <p class="share-checks"><span class="share-k2">Checks</span> <span class="verdict-tag ${verdict[0]}">${verdict[1]}</span>${
            p.scores.map(s => html` <span class="pill ${s.pass ? 't-green' : 't-orange'}">${s.metric} ${s.score === null ? '—' : Number(s.score).toFixed(2)}</span>`)}
            <span class="muted">and the trace's timings (${p.events} steps)</span></p>
        </div>
        <label class="share-days">Keep the link for <select class="share-ttl">${DAYS.map(d => html`<option value="${d}"${d === days ? ' selected' : ''}>${d} days</option>`)}</select></label>
        <div class="share-actions">
          <button type="button" class="btn primary sm share-confirm">Confirm and publish</button>
          <button type="button" class="btn ghost sm share-cancel">Cancel</button>
        </div>
        <p class="share-status" role="status"></p>
      </div>`;
    focus('.share-h');
  };
  const done = () => {
    btn.hidden = true;   // one link per answer; the panel below is its home now
    // The Break the Gate challenge issue carries only the share id; Peter verifies the break from the share row.
    const chal = challengeIssueUrl(link.id);
    box.innerHTML = html`
      <div class="share-panel is-done" role="group" aria-labelledby="${panelId}-h">
        <p class="share-h" id="${panelId}-h" tabindex="-1">Public link ready</p>
        <div class="share-link"><input class="share-url" type="text" readonly value="${link.url}" aria-label="Public link to this run"><button type="button" class="btn soft sm share-copy">Copy</button></div>
        <p class="share-exp">Expires ${fmtDate(link.expires_at)}. Anyone with the link can see it. <button type="button" class="linkish share-delete">Delete this link</button></p>${
          chal ? html`<p class="share-chal">Did it get something false past the judge? <a class="share-chal-go" href="${chal}" target="_blank" rel="noopener">Submit a challenge<span class="sr-only"> (opens a prefilled GitHub issue in a new tab)</span></a></p>` : ''}
        <p class="share-status" role="status"></p>
      </div>`;
    focus('.share-h');
  };

  box.addEventListener('change', e => {
    if (!e.target.closest('.share-ttl')) return;
    days = Number(e.target.value) || 30;
    box.querySelector('.share-consent').textContent = consent(days);
  });
  box.addEventListener('click', async e => {
    if (e.target.closest('.share-cancel')) { idle(); btn.focus({ preventScroll: true }); return; }
    if (e.target.closest('.share-confirm')) {
      const go = e.target.closest('.share-confirm');
      go.disabled = true;
      status('Publishing…');
      try {
        const res = await fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: offer.ref, ttl_days: days }) });
        let info = null;
        try { info = await res.json(); } catch { /* not JSON */ }
        if (res.status !== 201 || !info?.id) { status(errorText(res.status, info)); go.disabled = res.status === 409 || res.status === 410; return; }
        link = { id: info.id, url: new URL(`/t/${encodeURIComponent(info.id)}`, location.origin).href, expires_at: info.expires_at, token: info.delete_token };
        keepToken(link.id, link.token);
        done();
      } catch {
        status("Couldn't publish the link right now. Try again in a minute.");
        go.disabled = false;
      }
      return;
    }
    if (e.target.closest('.share-copy')) {
      const input = box.querySelector('.share-url');
      try { await navigator.clipboard.writeText(link.url); status('Link copied.'); } catch {
        input.select();
        status(document.execCommand?.('copy') ? 'Link copied.' : 'Select the link and copy it.');
      }
      return;
    }
    if (e.target.closest('.share-delete')) {
      // A body is required: the platform drops Content-Type from a DELETE without one, and the API needs JSON.
      status('Deleting…');
      try {
        const res = await fetch(`/api/share/${encodeURIComponent(link.id)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', 'X-Delete-Token': link.token }, body: '{}' });
        if (!res.ok && res.status !== 404) { status("Couldn't delete the link right now. Try again in a minute."); return; }
        dropToken(link.id);
        link = null;
        box.innerHTML = html`<p class="share-status" role="status" tabindex="-1">Link deleted. It no longer works.</p>`;
        focus('.share-status');
      } catch { status("Couldn't delete the link right now. Try again in a minute."); }
    }
  });

  // Open and close from the footer button; a second press closes the panel like Cancel.
  btn.addEventListener('click', () => (btn.getAttribute('aria-expanded') === 'true' ? idle() : ask()));
  idle();
  const pill = foot.querySelector('.checks-pill');
  if (pill) pill.after(btn); else foot.append(btn);
  foot.after(box);
}
