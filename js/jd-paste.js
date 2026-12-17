// The Ask box takes questions (up to 200 characters) and job descriptions. A paste that wouldn't fit is caught before
// the browser cuts it: a clear job description goes, intact, to the fit check's form (#/fit) for the visitor to review
// and send with Check fit; a paste that could be either gets a small choice under the box. Nothing is sent, stored,
// logged or put in the URL here: the text only lives in this page's memory until the fit form holds it. The box's
// placeholder also says both things it does, in a shorter form where the long one wouldn't fit.
import { $ } from './core.js';
import { classifyPaste } from './jd-paste-model.js';

/** Opens the fit check with `text` in its job description box, focused, not sent. */
export async function handOffJd(text) {
  const fit = await import('./fit.js');
  // The router's own hashchange listener runs first (it focuses the page's heading); this one then fills the box.
  if (location.hash === '#/fit') { fit.prefillJd(text); return; }
  addEventListener('hashchange', () => fit.prefillJd(text), { once: true });
  location.hash = '#/fit';
}

export function wirePaste(box = $('#q')) {
  const choice = $('#paste-choice');
  if (!box) return;
  let held = null;   // an ambiguous paste, waiting for the visitor's choice: { text, start, end }
  const close = (refocus = true) => {
    held = null;
    if (choice) choice.hidden = true;
    if (refocus) box.focus({ preventScroll: true });
  };
  box.addEventListener('paste', e => {
    const text = e.clipboardData?.getData('text') ?? '';
    const max = box.maxLength > 0 ? box.maxLength : 200;
    const start = box.selectionStart ?? box.value.length, end = box.selectionEnd ?? start;
    const kind = classifyPaste(text, max);
    if (kind === 'paste') return;
    e.preventDefault();
    if (kind === 'jd' || !choice) { close(false); handOffJd(text.trim()); return; }
    held = { text, start, end };
    choice.hidden = false;
    const sr = $('#sr-status');
    if (sr) sr.textContent = 'Looks like a job description. Check fit with it, or keep as a question.';
  });
  $('#paste-fit')?.addEventListener('click', () => { const t = held?.text; close(false); if (t) handOffJd(t.trim()); });
  // As a question: inserted where it was pasted, cut to the box's length, as a paste always was.
  $('#paste-keep')?.addEventListener('click', () => {
    if (held) {
      const { text, start, end } = held;
      box.focus({ preventScroll: true });
      box.setSelectionRange(start, end);
      const max = box.maxLength > 0 ? box.maxLength : 200;
      const room = Math.max(0, max - [...box.value].length + [...box.value.slice(start, end)].length);
      box.setRangeText([...text.replace(/\s+/g, ' ')].slice(0, room).join(''), start, end, 'end');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    close();
  });
  // Esc, or a new question sent, puts the choice away and leaves the draft as it was.
  box.addEventListener('keydown', e => { if (e.key === 'Escape' && held) { e.preventDefault(); close(); } });
  choice?.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  box.form?.addEventListener('submit', () => { if (held) close(false); });
  fitPlaceholder(box);
}

// The longest placeholder that fits the box's text area: the full one, else data-ph-short, else data-ph-tiny (a phone's
// box beside the thread's Ask button). Each says both things the box does.
export function fitPlaceholder(box) {
  const forms = [box.getAttribute('placeholder'), box.dataset.phShort, box.dataset.phTiny].filter(Boolean);
  if (forms.length < 2 || !window.ResizeObserver) return;
  const ctx = document.createElement('canvas').getContext('2d');
  const sync = () => {
    const s = getComputedStyle(box), p = getComputedStyle(box, '::placeholder');
    const room = box.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    if (!ctx || room <= 0) return;
    ctx.font = `${p.fontStyle} ${p.fontWeight} ${p.fontSize} ${p.fontFamily}`;
    box.placeholder = forms.find(t => ctx.measureText(t).width <= room - 2) ?? forms[forms.length - 1];
  };
  new ResizeObserver(sync).observe(box);
  document.fonts?.ready.then(sync);
  sync();
}
