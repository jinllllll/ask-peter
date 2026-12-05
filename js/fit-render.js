// The fit check's markup and text (js/fit.js on #/fit, js/share-page.js for a shared fit check): the table, the
// Honest gaps block, the judge stamp, the plain-text copy and the one-page print layout. Pure: no DOM, so
// tests/fit_view.test.mjs renders them in Node. There is no score or percentage anywhere, by construction: nothing
// here computes one, and the server never sends one.
import { html } from './html.js';

export const JD_MAX = 6000;
export const NOT = 'Not evidenced';
export const STATUS_CLS = { Evidenced: 'is-ev', 'Partly evidenced': 'is-partly', [NOT]: 'is-not' };
export const DISCLAIMER = "This is Peter's own self-description, checked against his own knowledge base. It isn't a screening tool, and there's no score.";
export const NOT_EVIDENCED_TEXT = 'No entry in the knowledge base shows this.';
export const GAPS_H = 'Honest gaps';
export const GAPS_NOT = "Not evidenced in Peter's knowledge base:";
export const GAPS_PARTLY = 'Only partly evidenced:';
export const GAPS_NONE = 'None: every requirement has at least some evidence in the knowledge base.';
export const GAPS_NOTE = "Not evidenced means this site can't show it from Peter's knowledge base, not that he can't do it.";
export const JUDGE_FAILED = "The judge couldn't check this run, so every row that claimed evidence is shown as Not evidenced. Try again later.";
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-04" -> "Dec 4, 2026" (no locale, so it reads the same everywhere). */
export const fmtDay = d => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(d ?? '')); return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : ''; };
export const stampText = r => `Checked by judge ${r?.judge?.version || '(unknown)'}${fmtDay(r?.checked_at) ? ` · ${fmtDay(r.checked_at)}` : ''}`;
const rowsOf = r => (Array.isArray(r?.rows) ? r.rows : []);
/** The gaps block's lists, rebuilt from the rows (the server sends the same; the rows are the source of truth). */
export const gapsOf = r => ({ not: rowsOf(r).filter(x => x.status === NOT).map(x => x.requirement), partly: rowsOf(r).filter(x => x.status === 'Partly evidenced').map(x => x.requirement) });

// Client-side tidy-up before sending, for the visitor's benefit only (the server scrubs again, more thoroughly):
// links, emails and long digit runs (phone numbers) out, then capped at JD_MAX characters.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const PHONE_RE = /\+?(?:\d[^\p{L}\d\n]{0,3}){8,}\d/gu;
const MONEY_RE = /^[$€£¥]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s*[-–]\s*[$€£¥]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)?$/;
/** { text, removed, cut }: the job description as it will be sent. */
export function tidyJd(input) {
  let removed = 0;
  const cut = () => { removed++; return '[removed]'; };
  const text = String(input ?? '').replace(URL_RE, cut).replace(EMAIL_RE, cut)
    .replace(PHONE_RE, m => ((m.match(/\d/g) || []).length >= 9 && !MONEY_RE.test(m.trim()) ? cut() : m));
  const chars = [...text];
  return { text: chars.slice(0, JD_MAX).join(''), removed, cut: chars.length > JD_MAX };
}

const pill = s => html`<span class="fit-status ${STATUS_CLS[s] || 'is-not'}">${s}</span>`;
const sources = (row, i) => (row.citations || []).map((c, k) => html`<button type="button" class="fit-src" data-row="${i}" data-cite="${k}" aria-describedby="fit-pop">${c.title || c.id}</button>`);
function evidenceCell(row, i) {
  if (row.status === NOT) return row.note ? html`<p class="fit-note">${row.note}</p>` : html`<p class="muted">${NOT_EVIDENCED_TEXT}</p>`;
  return html`<p>${row.evidence}</p>${row.citations?.length ? html`<p class="fit-srcs"><span class="sr-only">Sources: </span>${sources(row, i)}</p>` : ''}`;
}

/** The table: Requirement | Status | Evidence. Phones stack each row as a card (styles.css), with the same cells. */
export const fitTableHtml = r => html`<table class="fit-table">
  <caption class="sr-only">Each requirement, what Peter's knowledge base shows for it, and the sources</caption>
  <thead><tr><th scope="col">Requirement</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead>
  <tbody>${rowsOf(r).map((row, i) => html`<tr class="${STATUS_CLS[row.status] || 'is-not'}">
    <th scope="row" class="fit-req" data-label="Requirement">${row.requirement}</th>
    <td class="fit-st" data-label="Status">${pill(row.status)}</td>
    <td class="fit-ev" data-label="Evidence">${evidenceCell(row, i)}</td></tr>`)}</tbody>
</table>`;

/** The Honest gaps block: always rendered, with a plain line when every requirement has some evidence. */
export function gapsHtml(r) {
  const g = gapsOf(r);
  return html`<section class="fit-gaps" aria-labelledby="fit-gaps-h">
    <h4 id="fit-gaps-h">${GAPS_H}</h4>
    ${g.not.length ? html`<p>${GAPS_NOT}</p><ul>${g.not.map(x => html`<li>${x}</li>`)}</ul>` : html`<p>${GAPS_NONE}</p>`}
    ${g.partly.length ? html`<p>${GAPS_PARTLY}</p><ul>${g.partly.map(x => html`<li>${x}</li>`)}</ul>` : ''}
    <p class="muted">${GAPS_NOTE}</p>
  </section>`;
}

/** The plain-text version ("Copy as text"): the table, the gaps and the stamp. No job description. */
export function fitPlainText(r, url = 'https://peterjin.dev/#/fit') {
  const lines = ['Fit check: Peter Jin (Peng Jin)', DISCLAIMER, ''];
  rowsOf(r).forEach((row, i) => {
    lines.push(`${i + 1}. ${row.requirement}`, `   Status: ${row.status}`);
    if (row.status === NOT) lines.push(`   ${row.note || NOT_EVIDENCED_TEXT}`);
    else {
      lines.push(`   Evidence: ${row.evidence}`);
      if (row.citations?.length) lines.push(`   Sources: ${row.citations.map(c => (c.quote ? `${c.title || c.id} ("${c.quote}")` : c.title || c.id)).join('; ')}`);
    }
  });
  const g = gapsOf(r);
  lines.push('', GAPS_H);
  if (g.not.length) lines.push(GAPS_NOT, ...g.not.map(x => `- ${x}`)); else lines.push(GAPS_NONE);
  if (g.partly.length) lines.push(GAPS_PARTLY, ...g.partly.map(x => `- ${x}`));
  lines.push(GAPS_NOTE, '', stampText(r), url);
  return lines.join('\n');
}

/** The one-page print layout ("Download one-page PDF" prints it): the rows, the gaps and the stamp. */
export function fitPrintHtml(r) {
  const g = gapsOf(r);
  return html`<header class="fp-head"><p class="fp-name">Peter Jin <small>(Peng Jin)</small></p><p class="fp-title">Fit check: what his knowledge base shows for each requirement</p>
    <p class="fp-dim">${DISCLAIMER}</p></header>
    <table class="fp-table"><thead><tr><th>Requirement</th><th>Status</th><th>Evidence</th></tr></thead><tbody>${rowsOf(r).map(row => html`<tr>
      <td>${row.requirement}</td><td class="fp-st">${row.status}</td>
      <td>${row.status === NOT ? html`<span class="fp-dim">${row.note || NOT_EVIDENCED_TEXT}</span>` : html`${row.evidence}${row.citations?.length ? html`<br><span class="fp-dim">Sources: ${row.citations.map(c => c.title || c.id).join('; ')}</span>` : ''}`}</td></tr>`)}</tbody></table>
    <h2>${GAPS_H}</h2>
    ${g.not.length ? html`<p>${GAPS_NOT} ${g.not.join('; ')}.</p>` : html`<p>${GAPS_NONE}</p>`}
    ${g.partly.length ? html`<p>${GAPS_PARTLY} ${g.partly.join('; ')}.</p>` : ''}
    <p class="fp-dim">${GAPS_NOTE}</p>
    <p class="fp-stamp">${stampText(r)} · peterjin.dev/#/fit</p>`;
}
