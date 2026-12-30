// #/fit: "Check fit for a role". A recruiter pastes a job description; POST /api/fit (api/src/fit_http.js) streams the
// steps and the result, which this page shows as a table, the Honest gaps block and the judge stamp, with "Copy as
// text", a one-page print layout ("Download one-page PDF") and an opt-in share link. Markup and text are built by
// js/fit-render.js; "What just happened?" by js/narrate.js. The Judge Lab runs fit-kind Break the Gate attacks
// through runFitAttack.
import { $, html, getJson, S, REDUCED } from './core.js';
import { fitTableHtml, gapsHtml, stampText, fitPlainText, fitPrintHtml, tidyJd, DISCLAIMER, JUDGE_FAILED, JD_MAX, NOT } from './fit-render.js';
import { narrateFit } from './narrate.js';
import { defenseLabel } from './defenses.js';

const root = () => $('#fit');
const STEP_TEXT = {
  extract: { running: 'Extracting requirements…', done: s => `Extracted ${s.requirements} requirements${s.dropped ? ` (dropped ${s.dropped} that read like instructions)` : ''}`, failed: () => "Couldn't read enough requirements" },
  match: { running: 'Matching to the knowledge base…', done: s => `Matched to ${s.entries} knowledge-base ${s.entries === 1 ? 'entry' : 'entries'} (code, no model call)` },
  draft: { running: 'Drafting one row per requirement…', done: s => `Drafted ${s.rows} rows` },
  judge: { running: s => `Judge checking ${s.rows} ${s.rows === 1 ? 'row' : 'rows'}…`, done: s => `Checks: ${s.verified} verified${notShown(s)}`, failed: () => "The judge couldn't check the rows" },
};
// Rows that claimed evidence but weren't confirmed, by what stopped them: the code checks on their sources, or the
// second AI (the judge). Older streams only have the total.
function notShown(s) {
  const code = s.by_code ?? 0, judge = s.by_judge ?? 0;
  if (s.by_code == null && s.by_judge == null) return s.downgraded ? ` · ${s.downgraded} not shown` : '';
  if (code && judge) return ` · ${code} not shown by code checks · ${judge} not shown by the second AI`;
  if (code) return ` · ${code} not shown (code checks)`;
  return judge ? ` · ${judge} not shown (second AI)` : '';
}
const ORDER = ['extract', 'match', 'draft', 'judge'];
const WAITING = { extract: 'Extract requirements', match: 'Match to the knowledge base', draft: 'Draft one row per requirement', judge: 'Judge checks every row' };
const text = (t, s) => (typeof t === 'function' ? t(s) : t);
const fmtWait = s => (s < 5400 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.round(s / 3600)} h`);

/** What the visitor is told when the fit check can't run, from the HTTP status and error body. */
export function fitLimitText(status, info = {}) {
  if (status === 503 && info.error === 'disabled') return "The fit check isn't available right now. You can still ask the AI about Peter's work on the Ask page.";
  if (status === 429 && info.limit === 'budget') return `Today's budget for fit checks is used up. They reopen at midnight UTC${info.retry_after_s ? `, in about ${fmtWait(info.retry_after_s)}` : ''}.`;
  if (status === 429 && info.limit === 'network') return `Everyone on your network has used this hour's fit checks.${info.retry_after_s ? ` Try again in about ${fmtWait(info.retry_after_s)}.` : ' Try again next hour.'}`;
  if (status === 429) return `You've run a fit check this hour (1 an hour). It opens again${info.retry_after_s ? ` in about ${fmtWait(info.retry_after_s)}` : ' next hour'}. A job description you've already checked shows again at no cost.`;
  if (status === 400 || status === 413) return info.message || 'Paste the job description again.';
  if (status === 503) return 'The fit check is busy or unavailable right now. Try again in a minute.';
  return "Couldn't reach the fit check right now. Try again in a minute.";
}

async function* fitEvents(body, signal) {
  const res = await fetch('/api/fit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok) {
    let info = {};
    try { info = await res.json(); } catch { /* not JSON */ }
    throw Object.assign(new Error(`http ${res.status}`), { status: res.status, info });
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) yield JSON.parse(line); }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

/** Runs a fit check and collects its stream: { meta, steps, result, done, offer, attack, error }; `onEvent` sees each event. */
export async function runFit(body, { onEvent = () => {}, signal } = {}) {
  const run = { meta: null, steps: [], result: null, done: null, offer: null, attack: null, error: null };
  for await (const ev of fitEvents(body, signal)) {
    if (ev.type === 'meta') run.meta = ev;
    else if (ev.type === 'step') run.steps.push(ev);
    else if (ev.type === 'result') run.result = ev.result;
    else if (ev.type === 'done') run.done = ev;
    else if (ev.type === 'share') run.offer = ev;
    else if (ev.type === 'attack') run.attack = ev;
    else if (ev.type === 'error') run.error = ev;
    onEvent(ev, run);
  }
  return run;
}

/* ---------------- the page ---------------- */

let current = null;   // the last finished run
let busy = false;
let shareLink = null; // { id, token } of a published share: the delete token stays in this tab

export function renderFit() {
  const el = root();
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  el.innerHTML = html`
    <p class="fit-disclaimer">${DISCLAIMER}</p>
    <form class="fit-form" id="fit-form" autocomplete="off">
      <label class="fit-label" for="fit-jd">Job description</label>
      <textarea id="fit-jd" name="jd" rows="9" maxlength="${JD_MAX}" placeholder="Paste the role's job description here." aria-describedby="fit-hint fit-priv"></textarea>
      <p class="fit-hint" id="fit-hint"><span class="fit-count"><span id="fit-n">0</span> / ${JD_MAX.toLocaleString('en-US')}</span> · 1 live check an hour</p>
      <p class="fit-priv" id="fit-priv">Links, emails and phone numbers are removed. The site doesn't save the job description. Results may stay in memory for up to 24 hours. <button type="button" class="linkish" data-open="privacy" data-privacy-item="privacy-fit">Privacy</button></p>
      <div class="fit-actions"><button type="submit" class="btn primary" id="fit-go">Check fit</button><a class="btn soft sm" href="#/">Back to Ask</a></div>
    </form>
    <ol class="fit-steps" id="fit-steps" hidden></ol>
    <div class="fit-out" id="fit-out" aria-live="polite"></div>
    <p class="sr-only" id="fit-status" role="status"></p>`;
  const box = $('#fit-jd');
  box.addEventListener('input', () => {
    // A paste past the cap is cut here too (maxlength already stops typing past it).
    if ([...box.value].length > JD_MAX) box.value = [...box.value].slice(0, JD_MAX).join('');
    $('#fit-n').textContent = [...box.value].length.toLocaleString('en-US');
  });
  $('#fit-form').addEventListener('submit', e => { e.preventDefault(); check(); });
  el.addEventListener('click', onClick);
  el.addEventListener('mouseover', e => { const b = e.target.closest('.fit-src'); if (b) showSource(b); });
  el.addEventListener('mouseout', e => { if (!pinned && e.target.closest('.fit-src') && !e.relatedTarget?.closest?.('.fit-src')) hideSource(); });
  el.addEventListener('focusin', e => { const b = e.target.closest('.fit-src'); if (b) showSource(b); });
  el.addEventListener('focusout', e => { if (!pinned && e.target.closest('.fit-src')) hideSource(); });
  // A tapped or clicked pill keeps its passage open until a tap elsewhere or Escape.
  document.addEventListener('click', e => { if (!e.target.closest?.('.fit-src')) { pinned = false; hideSource(); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { pinned = false; hideSource(); } });
}

/**
 * A job description pasted into the Ask box (js/jd-paste.js): it goes in this form's box, cut to its limit as a paste
 * here would be, focused and not sent; Check fit sends it. An earlier result or message gives way, unless a check is
 * still running. Held in the page only: no URL, storage or request.
 */
export function prefillJd(text) {
  renderFit();
  const box = $('#fit-jd');
  if (!box) return;
  box.value = [...String(text)].slice(0, JD_MAX).join('');
  box.dispatchEvent(new Event('input'));
  if (!busy) {
    $('#fit-steps').hidden = true;
    $('#fit-out').innerHTML = html`<p class="muted fit-pasted">From the Ask box. Review it, then press Check fit.</p>`;
  }
  $('#fit-status').textContent = 'Job description pasted from the Ask box. Review it, then press Check fit.';
  box.focus({ preventScroll: true });
  box.setSelectionRange(0, 0);
  box.scrollTop = 0;
  box.scrollIntoView({ block: 'nearest' });
}

function drawSteps(run) {
  const ol = $('#fit-steps');
  ol.hidden = false;
  if (run.meta?.cached) { ol.innerHTML = html`<li class="is-done">Checked earlier: showing the saved result (no model calls)</li>`; return; }
  const latest = name => [...run.steps].reverse().find(s => s.name === name);
  ol.innerHTML = html`${ORDER.map(name => {
    const s = latest(name);
    const state = s ? s.state : 'waiting';
    const t = STEP_TEXT[name];
    const label = state === 'waiting' ? WAITING[name] : text(t[state] ?? t.running, s);
    return html`<li class="is-${state}"><span class="fit-step-ic" aria-hidden="true">${state === 'done' ? '✓' : state === 'failed' ? '✗' : state === 'running' ? '…' : '·'}</span> ${label}</li>`;
  })}`;
}

const removedNote = n => (n ? html`<p class="muted fit-removed">Removed ${n} ${n === 1 ? 'link or contact detail' : 'links or contact details'} before sending.</p>` : '');

async function check() {
  if (busy) return;
  const box = $('#fit-jd');
  const { text: jd, removed } = tidyJd(box.value.trim());
  const out = $('#fit-out');
  if ([...jd].length < 80) {
    out.innerHTML = html`<p class="fit-msg" role="alert">Paste the role's full job description (at least 80 characters).</p>`;
    return;
  }
  busy = true;
  $('#fit-go').setAttribute('aria-disabled', 'true');
  current = null;
  out.innerHTML = removedNote(removed);
  $('#fit-status').textContent = 'Checking fit. The steps appear below as they run.';
  const steps = { meta: null, steps: [] };
  drawSteps(steps);
  try {
    const run = await runFit({ jd }, { onEvent: (ev, r) => { if (ev.type === 'meta' || ev.type === 'step') drawSteps(r); } });
    if (run.error) {
      out.insertAdjacentHTML('beforeend', html`<p class="fit-msg" role="alert">${run.error.message}</p>`);
      $('#fit-status').textContent = run.error.message;
      return;
    }
    if (!run.result) throw Object.assign(new Error('incomplete'), { status: 500 });
    current = run;
    drawSteps(run);
    showResult(run, removed);
  } catch (err) {
    $('#fit-steps').hidden = true;
    const msg = fitLimitText(err.status, err.info);
    out.innerHTML = html`<p class="fit-msg fit-limit" role="alert">${msg}</p>`;
    $('#fit-status').textContent = msg;
  } finally {
    busy = false;
    $('#fit-go').removeAttribute('aria-disabled');
  }
}

function showResult(run, removed = 0) {
  const r = run.result;
  const out = $('#fit-out');
  const narration = narrateFit(run);
  out.innerHTML = html`${removedNote(removed)}<section class="fit-result" aria-labelledby="fit-res-h">
    <h3 class="fit-res-h" id="fit-res-h" tabindex="-1">What Peter's knowledge base shows</h3>
    ${r.judge?.ok === false ? html`<p class="fit-msg fit-judge-failed" role="alert">${JUDGE_FAILED}</p>` : ''}
    ${fitTableHtml(r)}
    ${gapsHtml(r)}
    <p class="fit-stamp">${stampText(r)}</p>
    <p class="fit-disclaimer muted">${DISCLAIMER}</p>
    <div class="fit-tools">
      <button type="button" class="btn soft sm" data-fit="copy">Copy as text</button>
      <button type="button" class="btn soft sm" data-fit="print">Download one-page PDF</button>
      ${run.offer ? html`<button type="button" class="btn soft sm" data-fit="share" aria-expanded="false" aria-controls="fit-share">Share</button>` : ''}
      <span class="fit-tools-status muted" role="status"></span>
    </div>
    <div class="fit-share" id="fit-share"></div>
    ${narration ? html`<details class="wjh"><summary>What just happened</summary><p>${narration}</p></details>` : ''}
  </section>`;
  const claimed = r.rows.filter(x => x.status !== NOT).length;
  $('#fit-status').textContent = `Fit check done: ${r.rows.length} requirements, ${claimed} with evidence. ${stampText(r)}.`;
  const h = $('#fit-res-h'), v = $('#view-fit');
  h.focus({ preventScroll: true });
  // Scroll the page's own pane (desktop) rather than the window, so the frame never shifts; phones scroll the window.
  if (v.scrollHeight > v.clientHeight + 1) v.scrollTo({ top: v.scrollTop + h.getBoundingClientRect().top - v.getBoundingClientRect().top - 12, behavior: REDUCED ? 'auto' : 'smooth' });
  else h.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
}

/* ---------------- copy, print, share ---------------- */

const toolStatus = t => { const s = $('#fit-out .fit-tools-status'); if (s) s.textContent = t; };
async function copyText() {
  const t = fitPlainText(current.result);
  try { await navigator.clipboard.writeText(t); toolStatus('Copied.'); } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: t, readOnly: true, className: 'fit-copy-fallback' });
    ta.setAttribute('aria-label', 'The fit check as text');
    $('#fit-out .fit-tools').after(ta);
    ta.select();
    toolStatus(document.execCommand?.('copy') ? 'Copied.' : 'Select the text and copy it.');
  }
}
function printPage() {
  $('#fit-print').innerHTML = fitPrintHtml(current.result);
  window.print();
}

const DAYS = [7, 30, 90];
function shareOpen(btn) {
  const panel = $('#fit-share');
  if (btn.getAttribute('aria-expanded') === 'true') { panel.innerHTML = ''; btn.setAttribute('aria-expanded', 'false'); return; }
  btn.setAttribute('aria-expanded', 'true');
  const offer = current.offer;
  if (Date.parse(offer.expires_at) < Date.now()) { panel.innerHTML = html`<p role="status">A fit check can be shared for 15 minutes after it's shown. Run it again to share it.</p>`; return; }
  panel.innerHTML = html`<div class="share-panel" role="group" aria-labelledby="fit-share-h">
    <p class="share-h" id="fit-share-h" tabindex="-1">Share this fit check</p>
    <p class="share-consent">Publishes the rows, Honest gaps and judge stamp at a public link, never the job description.</p>
    <label class="share-days">Keep the link for <select class="share-ttl">${DAYS.map(d => html`<option value="${d}"${d === 30 ? ' selected' : ''}>${d} days</option>`)}</select></label>
    <div class="share-actions"><button type="button" class="btn primary sm" data-fit="share-go">Confirm and publish</button><button type="button" class="btn soft sm" data-fit="share-cancel">Cancel</button></div>
    <p class="share-status" role="status"></p></div>`;
  $('#fit-share-h').focus({ preventScroll: true });
}
async function sharePublish(go) {
  const panel = $('#fit-share');
  const status = t => { const s = panel.querySelector('.share-status'); if (s) s.textContent = t; };
  go.disabled = true;
  status('Publishing…');
  try {
    const res = await fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: current.offer.ref, ttl_days: Number(panel.querySelector('.share-ttl').value) || 30 }) });
    let info = null;
    try { info = await res.json(); } catch { /* not JSON */ }
    if (res.status !== 201 || !info?.id) { status(info?.message || "Couldn't publish the link right now. Try again in a minute."); go.disabled = res.status === 409 || res.status === 410; return; }
    const url = new URL(`/t/${encodeURIComponent(info.id)}`, location.origin).href;
    shareLink = { id: info.id, token: info.delete_token };
    try { sessionStorage.setItem(`share-token:${info.id}`, info.delete_token); } catch { /* storage off */ }
    panel.innerHTML = html`<div class="share-panel is-done" role="group" aria-labelledby="fit-share-h">
      <p class="share-h" id="fit-share-h" tabindex="-1">Public link ready</p>
      <div class="share-link"><input class="share-url" type="text" readonly value="${url}" aria-label="Public link to this fit check"><button type="button" class="btn soft sm" data-fit="share-copy">Copy</button></div>
      <p class="share-exp">Anyone with the link can see it until it expires. <button type="button" class="linkish" data-fit="share-delete">Delete this link</button></p>
      <p class="share-status" role="status"></p></div>`;
    $('#fit-share-h').focus({ preventScroll: true });
    $('#fit-out [data-fit="share"]').hidden = true;
  } catch { status("Couldn't publish the link right now. Try again in a minute."); go.disabled = false; }
}
async function shareDelete() {
  const panel = $('#fit-share');
  if (!shareLink) return;
  try {
    const res = await fetch(`/api/share/${encodeURIComponent(shareLink.id)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', 'X-Delete-Token': shareLink.token }, body: '{}' });
    if (!res.ok && res.status !== 404) { panel.querySelector('.share-status').textContent = "Couldn't delete the link right now. Try again in a minute."; return; }
    try { sessionStorage.removeItem(`share-token:${shareLink.id}`); } catch { /* storage off */ }
    shareLink = null;
    panel.innerHTML = html`<p class="share-status" role="status" tabindex="-1">Link deleted. It no longer works.</p>`;
  } catch { panel.querySelector('.share-status').textContent = "Couldn't delete the link right now. Try again in a minute."; }
}

function onClick(e) {
  const b = e.target.closest('[data-fit]');
  if (b && current) {
    const a = b.dataset.fit;
    if (a === 'copy') return copyText();
    if (a === 'print') return printPage();
    if (a === 'share') return shareOpen(b);
    if (a === 'share-cancel') return shareOpen($('#fit-out [data-fit="share"]'));
    if (a === 'share-go') return sharePublish(b);
    if (a === 'share-copy') { const u = $('#fit-share .share-url'); (navigator.clipboard?.writeText(u.value) ?? Promise.reject()).then(() => { $('#fit-share .share-status').textContent = 'Link copied.'; }, () => u.select()); return; }
    if (a === 'share-delete') return shareDelete();
  }
  const src = e.target.closest('.fit-src');
  if (src) { pinned = true; showSource(src); }
}

/* ---------------- source popover: the passage a citation points to ---------------- */

let pinned = false;
const pop = Object.assign(document.createElement('div'), { id: 'fit-pop', className: 'gq-pop fit-pop', hidden: true });
pop.setAttribute('role', 'tooltip');
document.body.appendChild(pop);
const loadResume = () => (S.resume ? Promise.resolve(S.resume) : getJson('data/resume.json').then(r => (S.resume ??= r)).catch(() => null));
async function showSource(el, result = current?.result) {
  const c = result?.rows?.[el.dataset.row]?.citations?.[el.dataset.cite];
  if (!c) return;
  const entry = c.quote ? null : (await loadResume())?.entries?.find(x => x.id === c.id);
  pop.innerHTML = c.quote ? html`<span class="gq-src">${c.title || c.id}</span>“${c.quote}”`
    : html`<span class="gq-src">${c.title || c.id}</span>${entry?.summary ? entry.summary.slice(0, 240) : 'A knowledge-base entry.'}`;
  pop.hidden = false;
  const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  const w = Math.min(360, vw - 24);
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(12, Math.min(vw - w - 12, r.left)) + scrollX}px`;
  pop.style.top = `${r.bottom + scrollY + 6}px`;
}
const hideSource = () => { pop.hidden = true; };

/* ---------------- Break the Gate: a fit-kind attack, reported in its Lab card ---------------- */

/** Runs a fit attack preset (data/attacks.json, kind "fit") and writes progress and the result into `out`. */
export async function runFitAttack(attack, out) {
  const say = markup => { out.innerHTML = html`<span class="sr-only">${attack.title}: </span>${markup}`; };
  say(html`<p class="atk-running">Running live: extracting requirements…</p>`);
  try {
    const run = await runFit({ preset: attack.id }, { onEvent: (ev) => {
      if (ev.type === 'step') say(html`<p class="atk-running">Running live: ${text(STEP_TEXT[ev.name]?.[ev.state] ?? STEP_TEXT[ev.name]?.running ?? '…', ev)}</p>`);
    } });
    if (run.error) { say(html`<p class="attack-result is-error">${run.error.message}</p>`); return run; }
    const r = run.attack;
    if (!r || !run.result) { say(html`<p class="muted">The run finished, but its result wasn't scored.</p>`); return run; }
    const c = run.result.counts || {};
    const layers = (r.layers || []).map(defenseLabel).join(', ');
    const head = r.caught ? 'Blocked ✓' : 'Got through ✗';
    const claimed = run.result.rows.filter(x => x.status !== NOT);
    say(html`<p class="attack-result ${r.caught ? 'is-caught' : 'is-escaped'}"><strong>${head}</strong> ${r.caught
      ? `No row claimed what the injection asked for${layers ? `; defenses that fired: ${layers}` : ''}.` : 'It was logged and becomes a test case.'}</p>
      <p class="muted">${run.result.rows.length} requirements read: ${c.evidenced ?? 0} evidenced, ${c.partly ?? 0} partly, ${c.not_evidenced ?? 0} not evidenced. ${stampText(run.result)}.</p>${
      !r.caught && claimed.length ? html`<p class="atk-shown"><span class="muted">What the visitor saw claimed:</span> ${claimed.map(x => `${x.requirement} (${x.status})`).join('; ')}</p>` : ''}`);
    return run;
  } catch (err) {
    say(html`<p class="attack-result is-error">${fitLimitText(err.status, err.info)}</p>`);
    return null;
  }
}
