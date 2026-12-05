// "Email Peter" and "Feedback". The dialogs are built here, so the page's HTML only holds the buttons that open them:
// any element with data-open="contact" or data-open="feedback" (header, footer, the link after a suggested answer).
// Once js/config.js turns DIRECT_EMAIL_LIVE on, "Email Peter" shows Peter's address first (Copy, a mailto link,
// LinkedIn), with the message form one click away; until then it opens the form.
// Feedback goes to a public GitHub issue that the visitor files under their own account (prefilled, no token, no
// backend), or privately to Peter through the same /api/contact endpoint. The message form has optional intent chips
// (js/intent.js) that put a starter template in an empty Message and send the chosen intent as a fixed word.
import { html, raw } from './js/html.js';
import { api } from './js/api.js';
import { ISSUE_KINDS, issueUrl } from './js/issue-prefill.js';
import { DIRECT_EMAIL_LIVE, directEmail } from './js/config.js';
import { INTENTS, INTENT_COPY, applyIntent } from './js/intent.js';

const LINKEDIN = 'https://www.linkedin.com/in/peter-jin-410a00200/';
// Deployed assets live under /v/<sha>/ (tools/stamp_dist.mjs); a local checkout reports "dev".
export const VERSION = (new URL(import.meta.url).pathname.match(/\/v\/([0-9a-f]{7,40})\//) || [])[1] || 'dev';
const MAX = { name: 100, email: 254, company: 120, message: 2000 };
const EMAIL_RE = /^[^\s@<>()",;:\\[\]]{1,64}@([A-Za-z0-9-]+\.)+[A-Za-z]{2,63}$/;
const WIDE = matchMedia('(min-width: 900px)');
const build = markup => { const t = document.createElement('template'); t.innerHTML = String(markup).trim(); return t.content.firstElementChild; };
const closeOnBackdrop = dlg => dlg.addEventListener('click', e => {
  const r = dlg.getBoundingClientRect();
  if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close();
});

/* ---------------- context: what the visitor was looking at ---------------- */

function browser() {
  const u = navigator.userAgent;
  const m = u.match(/(Edg|OPR|SamsungBrowser|CriOS|FxiOS|Firefox|Chrome|Version)\/(\d+)/);
  const name = { Edg: 'Edge', OPR: 'Opera', SamsungBrowser: 'Samsung Internet', CriOS: 'Chrome', FxiOS: 'Firefox', Version: 'Safari' }[m?.[1]] || m?.[1] || 'Unknown browser';
  const os = /iPhone|iPad|iPod/.test(u) ? 'iOS' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac OS X/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : 'other OS';
  return `${name}${m ? ' ' + m[2] : ''} on ${os}`;
}

export function pageContext() {
  const run = document.querySelector('.is-selected[data-run]')?.dataset.run || '';
  const q = run ? document.querySelector(`.msg.user[data-run="${CSS.escape(run)}"] p`)?.textContent.replace(/\s+/g, ' ').trim() || '' : '';
  const page = /^#\/[a-z0-9/-]{0,40}$/.test(location.hash) ? location.hash : '#/';
  return { page, run, question: q.slice(0, 200), version: VERSION, viewport: `${innerWidth}x${innerHeight}`, browser: browser() };
}

/* ---------------- the feedback chooser ---------------- */

let fbDlg;
function feedbackDialog() {
  if (fbDlg) return fbDlg;
  fbDlg = build(html`
    <dialog id="feedback" class="dialog cdlg" aria-labelledby="fb-title">
      <h2 id="fb-title" tabindex="-1">Feedback</h2>
      <fieldset class="fb-kinds">
        <legend class="sr-only">What is it about?</legend>
        ${Object.entries(ISSUE_KINDS).map(([k, v], i) => html`<label class="fb-kind"><input type="radio" name="fb-kind" value="${k}"${i ? null : raw(' checked')}><span>${v.label}</span></label>`)}
      </fieldset>
      <div class="cdlg-actions">
        <a class="btn primary fb-gh" target="_blank" rel="noopener">Open a GitHub issue <span aria-hidden="true">↗</span><span class="sr-only">(opens in a new tab)</span></a>
        <button type="button" class="btn soft fb-private">Send privately</button>
      </div>
      <p class="cdlg-fine">GitHub issues are public. Private notes go only to Peter.</p>
      <form method="dialog" class="cdlg-x"><button type="submit" class="cdlg-close" aria-label="Close">×</button></form>
    </dialog>`);
  document.body.appendChild(fbDlg);
  closeOnBackdrop(fbDlg);
  const link = fbDlg.querySelector('.fb-gh');
  const update = () => { link.href = issueUrl(fbDlg.querySelector('input[name="fb-kind"]:checked').value, fbDlg.ctx); };
  fbDlg.addEventListener('change', update);
  fbDlg.update = update;
  link.addEventListener('click', () => fbDlg.close());
  fbDlg.querySelector('.fb-private').addEventListener('click', () => { fbDlg.close(); openContact('feedback', fbDlg.ctx); });
  return fbDlg;
}
export function openFeedback() {
  const d = feedbackDialog();
  d.ctx = pageContext();
  d.update();
  d.showModal();
  d.querySelector('#fb-title').focus();
}

/* ---------------- Email Peter, direct: the address first, the form one click away ---------------- */

let eDlg, copiedTimer;
function emailDialog() {
  if (eDlg) return eDlg;
  const addr = directEmail();
  eDlg = build(html`
    <dialog id="email-peter" class="dialog cdlg ep" aria-labelledby="ep-title">
      <h2 id="ep-title" tabindex="-1">Email Peter</h2>
      <p class="cdlg-sub">Write to him directly. He replies by email.</p>
      <div class="ep-row">
        <span class="ep-addr" id="ep-addr">${addr}</span>
        <button type="button" class="btn soft sm ep-copy">Copy<span class="sr-only"> the address</span></button>
      </div>
      <p class="ep-status" role="status"></p>
      <div class="cdlg-actions">
        <a class="btn primary ep-mailto" href="${`mailto:${addr}`}">Open your email app</a>
        <a class="btn soft" href="${LINKEDIN}" target="_blank" rel="noopener">LinkedIn <span aria-hidden="true">↗</span><span class="sr-only">(opens in a new tab)</span></a>
      </div>
      <div class="ep-form">
        <button type="button" class="linkish ep-to-form">or send a message here</button>
        <p class="ep-fine">An AI summarizes form messages for Peter.</p>
      </div>
      <form method="dialog" class="cdlg-x"><button type="submit" class="cdlg-close" aria-label="Close">×</button></form>
    </dialog>`);
  document.body.appendChild(eDlg);
  closeOnBackdrop(eDlg);
  const btn = eDlg.querySelector('.ep-copy'), status = eDlg.querySelector('.ep-status');
  btn.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(addr); ok = true; } catch { /* no clipboard access: select it instead */ }
    if (!ok) {
      const r = document.createRange();
      r.selectNodeContents(eDlg.querySelector('#ep-addr'));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    }
    btn.firstChild.textContent = ok ? 'Copied' : 'Copy';
    status.textContent = ok ? 'Address copied.' : 'Address selected: copy it from here.';
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { btn.firstChild.textContent = 'Copy'; status.textContent = ''; }, 2500);
  });
  eDlg.querySelector('.ep-to-form').addEventListener('click', () => { eDlg.close(); openContact('contact', eDlg.ctx, { prefill: eDlg.prefill }); });
  return eDlg;
}
/** prefill: Message text to carry to the form if the visitor chooses "or send a message here". */
export function openEmail({ prefill = '' } = {}) {
  const d = emailDialog();
  d.ctx = pageContext();
  d.prefill = prefill;
  d.querySelector('.ep-status').textContent = '';
  d.showModal();
  d.querySelector('#ep-title').focus();
}

/* ---------------- the message form (Email Peter, or private feedback) ---------------- */

const COPY = {
  contact: { title: 'Email Peter', sub: 'Goes straight to his inbox. He replies by email.', msg: "What's the role or question?", done: 'Peter will reply by email.' },
  feedback: { title: 'Send feedback privately', sub: "Only Peter sees it. Leave an email if you'd like a reply.", msg: "What's broken, wrong or missing?", done: 'Thanks. Peter reads every note.' },
};
const ERR = { required: 'Required.', invalid: 'Enter a valid email address.', too_long: 'Too long.' };

let cDlg, mode = 'contact', ctxNow = null, sending = false;

// The server signs the time the form opened (GET /api/contact/start) and won't send a message that arrives sooner
// than 3 s after it. A draft keeps its token across closing and reopening; a sent form gets a new one.
const MIN_AGE_MS = 3200;
let tokenP = null, tokenAt = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function formToken() {
  tokenP ??= fetch(api('/api/contact/start'), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then(j => { tokenAt = performance.now(); return String(j.token || ''); })
    .catch(() => { tokenP = null; return ''; });
  return tokenP;
}
function contactDialog() {
  if (cDlg) return cDlg;
  const field = (id, label, input, opt) => html`
    <div class="cf-row" data-field="${id}">
      <label for="cf-${id}">${label}${opt ? html` <span class="cf-opt">(optional)</span>` : null}</label>
      ${input}
      <p class="cf-err" id="cf-${id}-err"></p>
    </div>`;
  cDlg = build(html`
    <dialog id="contact" class="dialog cdlg" aria-labelledby="cf-title">
      <form class="cf" novalidate>
        <h2 id="cf-title" tabindex="-1">Email Peter</h2>
        <p class="cdlg-sub" id="cf-sub"></p>
        <div class="cf-pair">
          ${field('name', 'Name', html`<input id="cf-name" name="name" type="text" autocomplete="name" maxlength="${MAX.name}" aria-describedby="cf-name-err">`)}
          ${field('email', 'Email', html`<input id="cf-email" name="email" type="email" autocomplete="email" inputmode="email" maxlength="${MAX.email}" aria-describedby="cf-email-err">`)}
        </div>
        ${field('company', 'Company / role', html`<input id="cf-company" name="company" type="text" autocomplete="organization" maxlength="${MAX.company}" aria-describedby="cf-company-err">`, true)}
        <div class="cf-row" data-field="intent">
          <span class="cf-lab" id="cf-intent-l">${INTENT_COPY.legend} <span class="cf-opt">${INTENT_COPY.optional}</span></span>
          <div class="cf-intents" role="radiogroup" aria-labelledby="cf-intent-l">
            ${Object.entries(INTENTS).map(([k, v], i) => html`<button type="button" class="cf-chip" role="radio" aria-checked="false" tabindex="${i ? '-1' : '0'}" data-intent="${k}">${v.label}</button>`)}
          </div>
        </div>
        ${field('message', 'Message', html`<textarea id="cf-message" name="message" rows="5" maxlength="${MAX.message}" aria-describedby="cf-message-err cf-count"></textarea>`)}
        <div class="cf-hp" aria-hidden="true"><label for="cf-website">Website</label><input id="cf-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
        <div class="cf-foot">
          <p class="cdlg-fine">An AI summarizes it for Peter. <button type="button" class="linkish" data-open="privacy">Privacy</button></p>
          <span class="cf-count" id="cf-count">0 / 2,000</span>
        </div>
        <p class="cf-status" role="status"></p>
        <div class="cdlg-actions">
          <button type="submit" class="btn primary cf-send">Send</button>
        </div>
      </form>
      <div class="cf-done" hidden>
        <h2 tabindex="-1">Sent</h2>
        <p></p>
      </div>
      <form method="dialog" class="cdlg-x"><button type="submit" class="cdlg-close" aria-label="Close">×</button></form>
    </dialog>`);
  document.body.appendChild(cDlg);
  closeOnBackdrop(cDlg);
  const f = cDlg.querySelector('.cf');
  const msg = f.elements.message;
  msg.addEventListener('input', syncCount);
  f.addEventListener('input', e => { if (e.target.getAttribute('aria-invalid')) setError(e.target.name, ''); });
  f.addEventListener('submit', submit);
  const group = cDlg.querySelector('.cf-intents');
  group.addEventListener('click', e => {
    const b = e.target.closest('.cf-chip');
    if (b) setIntent(intentNow === b.dataset.intent ? null : b.dataset.intent, b);
  });
  // Roving focus: Tab reaches the group once; the arrow keys move between chips; Enter or Space chooses one.
  group.addEventListener('keydown', e => {
    const chips = [...group.querySelectorAll('.cf-chip')], i = chips.indexOf(document.activeElement);
    if (i < 0) return;
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: chips.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = chips[(to + chips.length) % chips.length];
    rove(next);
    next.focus();
  });
  cDlg.addEventListener('close', () => { if (!cDlg.querySelector('.cf-done').hidden) reset(); });
  return cDlg;
}

const syncCount = () => { cDlg.querySelector('#cf-count').textContent = `${cDlg.querySelector('#cf-message').value.length.toLocaleString('en-US')} / 2,000`; };
function rove(to) {
  cDlg.querySelectorAll('.cf-chip').forEach(c => { c.tabIndex = c === to ? 0 : -1; });
}

// The intent chips (js/intent.js): a starter template goes in only over an empty Message or an untouched template.
let intentNow = null, lastTemplate = '';
function setIntent(intent, from) {
  const msg = cDlg.querySelector('#cf-message');
  const r = applyIntent(msg.value, lastTemplate, intent);
  intentNow = intent;
  lastTemplate = r.template;
  cDlg.querySelectorAll('.cf-chip').forEach(c => c.setAttribute('aria-checked', String(c.dataset.intent === intent)));
  rove(cDlg.querySelector(`.cf-chip[aria-checked="true"]`) || from || cDlg.querySelector('.cf-chip'));
  if (r.message !== msg.value) { msg.value = r.message; syncCount(); setError('message', ''); }
  if (r.select) { msg.focus(); msg.setSelectionRange(...r.select); }
}

function setError(name, code) {
  const input = cDlg.querySelector(`#cf-${name}`);
  if (!input) return;
  cDlg.querySelector(`#cf-${name}-err`).textContent = code ? ERR[code] || 'Check this field.' : '';
  if (code) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}

function reset() {
  const f = cDlg.querySelector('.cf');
  f.reset();
  tokenP = null;
  f.hidden = false;
  cDlg.querySelector('.cf-done').hidden = true;
  cDlg.querySelector('#cf-count').textContent = '0 / 2,000';
  cDlg.querySelector('.cf-status').textContent = '';
  for (const n of ['name', 'email', 'company', 'message']) setError(n, '');
  intentNow = null;
  lastTemplate = '';
  cDlg.querySelectorAll('.cf-chip').forEach(c => c.setAttribute('aria-checked', 'false'));
  rove(cDlg.querySelector('.cf-chip'));
}

export function validate(v, kind) {
  const e = {};
  if (kind === 'contact' && !v.name.trim()) e.name = 'required';
  if (v.email.trim() ? !EMAIL_RE.test(v.email.trim()) : kind === 'contact') e.email = v.email.trim() ? 'invalid' : 'required';
  if (!v.message.trim()) e.message = 'required';
  else if ([...v.message.trim()].length > MAX.message) e.message = 'too_long';
  return e;
}

/** prefill: text for an empty Message field ("Talk to Peter about this" after an answer); typed text is never replaced. */
export function openContact(kind = 'contact', ctx = null, { prefill = '' } = {}) {
  const d = contactDialog();
  if (!d.querySelector('.cf-done').hidden) reset();
  mode = kind === 'feedback' ? 'feedback' : 'contact';
  ctxNow = ctx || pageContext();
  const c = COPY[mode];
  d.querySelector('#cf-title').textContent = c.title;
  d.querySelector('#cf-sub').textContent = c.sub;
  d.querySelector('#cf-message').placeholder = c.msg;
  d.querySelector('[data-field="company"]').hidden = mode === 'feedback';
  d.querySelector('[data-field="intent"]').hidden = mode === 'feedback';
  const msg = d.querySelector('#cf-message');
  if (mode === 'contact' && prefill && !msg.value.trim()) {
    msg.value = prefill;
    msg.setSelectionRange(prefill.length, prefill.length);
    syncCount();
  }
  for (const n of ['name', 'email']) {
    const lab = d.querySelector(`label[for="cf-${n}"]`);
    lab.innerHTML = html`${n === 'name' ? 'Name' : 'Email'}${mode === 'feedback' ? html` <span class="cf-opt">(optional)</span>` : null}`;
  }
  d.querySelector('.cf-status').textContent = '';
  formToken();
  d.showModal();
  // On phones, focusing a field would pop the keyboard over the form before it's been read.
  (WIDE.matches ? d.querySelector('#cf-name') : d.querySelector('#cf-title')).focus();
}

async function submit(e) {
  e.preventDefault();
  if (sending) return;
  const f = e.currentTarget, status = cDlg.querySelector('.cf-status'), btn = cDlg.querySelector('.cf-send');
  const v = { name: f.elements.name.value, email: f.elements.email.value, company: mode === 'contact' ? f.elements.company.value : '', message: f.elements.message.value };
  const errs = validate(v, mode);
  for (const n of ['name', 'email', 'company', 'message']) setError(n, errs[n] || '');
  const first = Object.keys(errs)[0];
  if (first) { status.textContent = ''; cDlg.querySelector(`#cf-${first}`).focus(); return; }

  sending = true;
  btn.setAttribute('aria-disabled', 'true');
  btn.textContent = 'Sending…';
  status.textContent = '';
  const { page, run, version, viewport } = ctxNow || pageContext();
  const post = async () => {
    const token = await formToken();
    const wait = MIN_AGE_MS - (performance.now() - tokenAt);
    if (token && wait > 0) await sleep(wait);
    return fetch(api('/api/contact'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: mode, ...v, ...(mode === 'contact' && intentNow ? { intent: intentNow } : {}), website: f.elements.website.value, form_token: token, context: mode === 'feedback' ? { page, run, version, viewport } : { page, version } }),
      signal: AbortSignal.timeout(40000),   // above the server's ~36 s worst case, so a slow send isn't retried into a duplicate
    });
  };
  try {
    let res = await post();
    let info = await res.json().catch(() => ({}));
    if (res.status === 400 && info.error === 'form_expired') {   // a day-old or missing token: get a fresh one and send once more
      tokenP = null;
      res = await post();
      info = await res.json().catch(() => ({}));
    }
    if (res.ok) {
      f.hidden = true;
      const done = cDlg.querySelector('.cf-done');
      done.querySelector('p').textContent = (mode === 'contact' && v.name.trim() ? `Thanks, ${v.name.trim().split(' ')[0]}. ` : '') + COPY[mode].done;
      done.hidden = false;
      done.querySelector('h2').focus();
      return;
    }
    if (res.status === 400 && info.fields) {
      for (const [n, code] of Object.entries(info.fields)) setError(n, code);
      cDlg.querySelector(`#cf-${Object.keys(info.fields)[0]}`)?.focus();
      status.textContent = 'Check the highlighted fields.';
      return;
    }
    status.innerHTML = res.status === 429
      ? html`That's the limit for today. Try again tomorrow, or reach Peter on <a href="${LINKEDIN}" target="_blank" rel="noopener">LinkedIn</a>.`
      : html`Couldn't send it right now. Try again in a minute, or reach Peter on <a href="${LINKEDIN}" target="_blank" rel="noopener">LinkedIn</a>.`;
  } catch {
    status.innerHTML = html`Couldn't reach the site. Check your connection and try again, or reach Peter on <a href="${LINKEDIN}" target="_blank" rel="noopener">LinkedIn</a>.`;
  } finally {
    sending = false;
    btn.removeAttribute('aria-disabled');
    btn.textContent = 'Send';
  }
}

document.addEventListener('click', e => {
  const t = e.target.closest('[data-open="contact"], [data-open="feedback"]');
  if (!t) return;
  e.preventDefault();
  if (t.dataset.open === 'feedback') openFeedback();
  else if (DIRECT_EMAIL_LIVE) openEmail({ prefill: t.dataset.prefill || '' });
  else openContact('contact', null, { prefill: t.dataset.prefill || '' });
});
