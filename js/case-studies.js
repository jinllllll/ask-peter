// Selected work: the case-study cards at the top of the Résumé page, from data/case_studies.json. Pure (no DOM), so
// it can be unit-tested in Node.
import { html, joined } from './html.js';
import { askLink } from './ask-prefill.js';

export const studiesOf = data => (Array.isArray(data?.studies) ? data.studies : []);
/** The data/resume.json project ids the cards stand in for, so the page's project list leaves them out. */
export const coveredIds = data => new Set(studiesOf(data).flatMap(s => s.covers || []));
/** Only decisions Peter has confirmed are in the data; an empty list renders nothing. */
export const decisionsOf = s => (Array.isArray(s.decisions) ? s.decisions : []).filter(d => d && d.choice && d.tradeoff);

const cardId = s => `work-${s.id}`;

export function caseStudiesHtml(data) {
  const studies = studiesOf(data);
  if (!studies.length) return '';
  const decisions = s => {
    const ds = decisionsOf(s);
    return ds.length ? html`<div class="cs-decisions"><p class="cs-k">Decisions</p><ul>${ds.map(d => html`<li><strong>${d.choice}</strong> ${d.tradeoff}</li>`)}</ul></div>` : '';
  };
  const card = s => html`<article class="cs-card" id="${cardId(s)}" aria-labelledby="${cardId(s)}-h" tabindex="-1">
      <div class="cs-head"><h4 id="${cardId(s)}-h">${s.title}</h4><span class="cs-role">${s.role}</span></div>
      <p class="cs-problem"><span class="cs-k">Problem</span> ${s.problem}</p>
      <ul class="cs-built" aria-label="What Peter built">${s.built.map(b => html`<li>${b}</li>`)}</ul>
      <ul class="cs-chips" aria-label="Results">${s.metrics.map(m => html`<li>${m.text}</li>`)}</ul>
      ${decisions(s)}
      <a class="cs-ask" href="${askLink(s.ask)}">Ask my AI about this<span class="sr-only">: ${s.title}</span> <span aria-hidden="true">→</span></a>
    </article>`;
  return html`<h3 id="work-h">Selected work</h3><div class="cs-list">${studies.map(card)}</div>`;
}

/** A line under a role that points back up to the cards for the projects they replaced. */
export function seeAboveHtml(data, ids) {
  const studies = studiesOf(data).filter(s => (s.covers || []).some(id => ids.includes(id)));
  return studies.length
    ? html`<p class="r-see">In Selected work above: ${joined(studies.map(s => html`<button type="button" class="linkish" data-work="${cardId(s)}">${s.title}</button>`), ' · ')}</p>`
    : '';
}
