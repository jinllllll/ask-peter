// 👍/👎 under a released answer (at the end of an Ask answer's meta line, or after a live-eval turn's release-check
// pill): small grey icons with 44 px targets on phones, aria-pressed, and "Thanks — noted" after a click. 👎 opens a
// small inline menu (no modal): three fixed reasons, pressed like radio buttons, and an opt-in "Suggest this as a test
// case" when the answer can be suggested. Nothing typed is ever sent. The caller says where the row and menu go and how
// to send.
import { html, THUMB_UP, THUMB_DOWN } from './core.js';
import { FEEDBACK_COPY as C, REASONS } from './feedback-model.js';

/** POST /api/feedback (api/src/feedback.js); throws { status, info } on a refusal. */
export async function postFeedback(body) {
  const res = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const info = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error('http ' + res.status), { status: res.status, info });
  return info;
}

const errorText = err => (err?.status === 429 && err.info?.error === 'rate_limited' ? C.tooMany : err?.info?.message || C.failed);

/**
 * Mounts the row. `place(row, menu)` puts both in the page; `send({ vote, reason?, suggest? })` saves the visitor's
 * current choice (a promise). `suggest`: { note, done } to offer "Suggest this as a test case" after a 👎, or null.
 */
export function mountRating({ id, place, send, suggest = null }) {
  const row = document.createElement('span');
  row.className = 'fb';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', C.rate);
  row.innerHTML = html`<button type="button" class="fb-btn" data-vote="up" aria-pressed="false" aria-label="${C.up}">${THUMB_UP}</button><button type="button" class="fb-btn" data-vote="down" aria-pressed="false" aria-label="${C.down}" aria-expanded="false" aria-controls="${id}-fbm">${THUMB_DOWN}</button><span class="fb-status" role="status"></span>`;
  const menu = document.createElement('div');
  menu.className = 'fb-menu';
  menu.id = `${id}-fbm`;
  menu.hidden = true;
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-labelledby', `${id}-fbm-h`);
  menu.innerHTML = html`<span class="fb-menu-h" id="${id}-fbm-h">${C.what}</span><span class="fb-reasons">${REASONS.map(r => html`<button type="button" class="fb-reason" data-reason="${r.id}" aria-pressed="false">${r.label}</button>`)}</span>${suggest ? html`<div class="fb-keep">
      <label class="fb-keep-l"><input type="checkbox" class="fb-keep-cb" aria-describedby="${id}-keep-note"> ${C.suggest}</label>
      <p class="fb-keep-note" id="${id}-keep-note">${suggest.note}${suggest.privacy ? html` <button type="button" class="linkish" data-open="privacy" data-privacy-item="privacy-test-case">Privacy</button>` : ''}</p>
      <p class="fb-keep-status" role="status"></p>
    </div>` : ''}`;
  place(row, menu);

  const state = { vote: null, reason: null, kept: false };
  const status = row.querySelector('.fb-status');
  const down = row.querySelector('[data-vote="down"]');
  const choice = () => ({ vote: state.vote, ...(state.vote === 'down' && state.reason ? { reason: state.reason } : {}) });
  const save = async () => {
    status.textContent = C.saving;
    try { await send(choice()); status.textContent = C.thanks; } catch (err) { status.textContent = errorText(err); }
  };
  const open = on => { menu.hidden = !on && !state.kept; down.setAttribute('aria-expanded', String(!menu.hidden)); };

  row.addEventListener('click', e => {
    const b = e.target.closest('[data-vote]');
    if (!b) return;
    state.vote = b.dataset.vote;
    if (state.vote === 'up') state.reason = null;
    row.querySelectorAll('.fb-btn').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    menu.querySelectorAll('.fb-reason').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.reason === state.reason)));
    open(state.vote === 'down');
    save();
  });
  menu.addEventListener('click', e => {
    const b = e.target.closest('[data-reason]');
    if (!b || state.vote !== 'down') return;
    state.reason = b.dataset.reason;
    menu.querySelectorAll('.fb-reason').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    save();
  });
  // Escape closes the menu (the 👎 stays pressed) and gives focus back to 👎.
  menu.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || state.kept) return;
    open(false);
    down.focus();
  });
  menu.querySelector('.fb-keep-cb')?.addEventListener('change', async e => {
    const cb = e.target;
    if (!cb.checked || state.vote !== 'down') return;
    const st = menu.querySelector('.fb-keep-status');
    cb.disabled = true;
    st.textContent = C.saving;
    try {
      await send({ ...choice(), suggest: true });
      state.kept = true;
      st.textContent = suggest.done;
      status.textContent = C.thanks;
    } catch (err) {
      cb.checked = false;
      cb.disabled = false;
      st.textContent = err?.info?.message || suggest.failed || C.failed;
    }
  });
  return { row, menu };
}
