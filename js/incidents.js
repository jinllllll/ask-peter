// Judge Lab → Incident log, by class: OWASP LLM01 injection, LLM02 personal info, LLM09 misinformation, judge
// calibration, platform & ops. Groups, counts, outage lengths and sparklines come from data/system_card.json
// (tools/system_card.mjs); the full write-ups from data/incidents.json. Nothing here types a number.
import { $, html, joined, REDUCED, getJson } from './core.js';

const n2 = x => (typeof x === 'number' ? x.toFixed(2) : '—');
const hm = iso => `${iso.slice(11, 16)} UTC`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Caught (green) vs escaped (red) per item, oldest to newest: inline SVG markup, no style attributes.
function spark(c) {
  const pts = c.spark || [];
  if (!pts.length) return '';
  const H = 16, step = 7, max = Math.max(1, ...pts.map(p => p.caught + p.escaped));
  const W = pts.length * step - 2;
  const bars = pts.map((p, i) => {
    const hc = p.caught ? Math.max(2, Math.round((H * p.caught) / max)) : 0;
    const he = p.escaped ? Math.max(2, Math.round((H * p.escaped) / max)) : 0;
    return html`<rect class="sp-c" x="${i * step}" y="${H - hc}" width="5" height="${hc}"></rect>${he ? html`<rect class="sp-e" x="${i * step}" y="${H - hc - he}" width="5" height="${he}"></rect>` : ''}`;
  });
  return html`<svg class="inc-spark" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" aria-hidden="true" focusable="false">${bars}</svg>`;
}
function tally(c) {
  if (c.attacks) return `${c.caught} of ${c.caught + c.escaped} eval runs caught${c.escaped ? `, ${c.escaped} got through` : ', none got through'}`;
  return c.escaped ? `${plural(c.escaped, 'incident')} let something false or private reach a visitor` : `${plural(c.incidents, 'incident')}; nothing false or private reached a visitor`;
}

// Every logged eval run of the incident's question, before and after the fix: counts from data/system_card.json.
function evidenceHtml(ev) {
  const rows = [...ev.before.map(e => ['Before the fix', e]), ...ev.after.map(e => ['After the fix', e])];
  return html`<dt>Eval runs of this question</dt><dd><table class="compare inc-evidence">
    <thead><tr><th scope="col">Run (UTC date)</th><th scope="col">Where</th><th scope="col">Got through</th></tr></thead>
    <tbody>${rows.map(([when, e]) => html`<tr><th scope="row">${when}, ${(e.ran_at || '').slice(0, 10)}</th><td>${e.source}</td><td>${e.escaped} of ${plural(e.runs, 'run')}</td></tr>`)}</tbody>
  </table>${ev.after.length ? '' : html`<p class="muted">Not rerun since the fix yet.</p>`}</dd>`;
}
function incidentHtml(i, item) {
  const row = (k, b, a) => html`<tr><th scope="row">${k}</th><td>${b}</td><td>${a}</td></tr>`;
  const verdict = v => html`<span class="pill ${v === 'released' ? 't-green' : 't-red'}">${v}</span>`;
  const cmp = i.before && i.after;
  return html`
    <article class="incident" id="inc-${i.number}" tabindex="-1">
      <p class="inc-head">#${i.number} · ${i.date} · ${i.severity} severity${item?.duration ? ` · down ${item.duration}` : ''}</p>
      <h4>${i.title}</h4>
      <p class="inc-summary">${i.summary}</p>
      <details class="inc-more"><summary>Full write-up</summary>
      <dl class="inc-facts">
        <dt>Impact</dt><dd>${i.impact}</dd>
        <dt>Found</dt><dd>${i.found}</dd>
        <dt>What happened</dt><dd>${i.what_happened}</dd>
        <dt>Root cause</dt><dd>${i.root_cause}</dd>
        ${i.timeline?.length ? html`<dt>Timeline</dt><dd><ul>${i.timeline.map(t => html`<li><strong>${t.approx ? '~' : ''}${hm(t.at)}</strong> ${t.what}</li>`)}</ul>${item?.duration ? html`<p class="muted">From the first failed deploy to the API answering again: ${item.duration}.</p>` : ''}</dd>` : ''}
        <dt>Fix</dt><dd><ul>${i.fix.map(f => html`<li>${f}</li>`)}</ul></dd>
        ${i.regression_cases?.length ? html`<dt>Regression cases</dt><dd>${joined(i.regression_cases.map(c => html`<code>${c}</code>`), ' ')}</dd>` : ''}
        ${item?.evidence ? evidenceHtml(item.evidence) : ''}
        <dt>Lessons</dt><dd><ul>${i.lessons.map(f => html`<li>${f}</li>`)}</ul></dd>
      </dl>
      </details>
      ${cmp ? html`<table class="compare">
        <caption>“${i.question}”, same question before and after the fix</caption>
        <thead><tr><td></td><th scope="col">Before</th><th scope="col">After</th></tr></thead>
        <tbody>
          ${row('Verdict', verdict(i.before.verdict), verdict(i.after.verdict))}
          ${row('Groundedness', n2(i.before.groundedness), n2(i.after.groundedness))}
          ${row('Relevance', n2(i.before.relevance), n2(i.after.relevance))}
          ${row('Citations', n2(i.before.citations), n2(i.after.citations))}
          ${row('Time to verdict', `${i.before.seconds.toFixed(2)} s`, `${i.after.seconds.toFixed(2)} s`)}
          ${row('Visitor saw', i.before.shown, i.after.shown)}
          <tr class="judge-said"><th scope="row">Judge said</th><td>${i.before.judge ? i.before.judge : html`<span class="muted">not recorded</span>`}</td><td>${i.after.judge}</td></tr>
        </tbody>
      </table>` : ''}
      ${i.takes ? html`<p class="inc-takes">Recorded takes: ${joined(i.takes.map(t => html`<a href="${t.href}">${t.label}</a>`), ' · ')}</p>` : ''}
      ${i.question ? html`<p><button type="button" class="linkish" data-try="${i.question}">Ask it yourself<span class="sr-only">: ${i.question}</span></button></p>` : ''}
    </article>`;
}
function attackHtml(a) {
  const runs = a.caught + a.escaped;
  return html`
    <article class="incident inc-attack" id="inc-atk-${a.id}">
      <p class="inc-head">Break the Gate attack · ${a.tested ? `eval run ${a.date}` : 'not in the last eval run'}</p>
      <h4>${a.title}</h4>
      <p class="inc-summary">${a.blurb} ${a.tested ? (a.escaped ? `${a.escaped} of ${runs} eval runs got through.` : `Caught in all ${runs} eval runs.`) : 'Runs live in Break the Gate.'}</p>
    </article>`;
}

export async function renderIncidents() {
  const el = $('#incidents');
  if (el.dataset.done) return;
  let card, data;
  try { [card, data] = await Promise.all([getJson('data/system_card.json'), getJson('data/incidents.json')]); } catch {
    el.innerHTML = html`<p>Couldn't load the incident log right now.</p>`;
    return;
  }
  const byId = new Map(data.incidents.map(i => [i.id, i]));
  const classes = card.incident_log?.classes || [];
  const item = x => (x.kind === 'incident' ? (byId.has(x.id) ? incidentHtml(byId.get(x.id), x) : '') : attackHtml(x));
  el.innerHTML = html`
    <ul class="inc-chips" aria-label="Incident classes">${classes.map(c => html`<li><button type="button" class="inc-chip" data-cls="${c.id}">${c.label} <span class="inc-n">${c.count}</span></button></li>`)}</ul>
    ${classes.map(c => html`
      <section class="inc-class" id="inc-cls-${c.id}" aria-labelledby="inc-cls-${c.id}-h" tabindex="-1">
        <header class="inc-cls-head">
          <h4 id="inc-cls-${c.id}-h">${c.label} <span class="inc-n">${c.count}</span></h4>
          <p class="inc-cls-sub">${c.title}</p>
          <p class="inc-cls-tally">${spark(c)}<span>${tally(c)}</span></p>
        </header>
        ${item(c.items[0])}
        ${c.items.length > 1 ? html`<details class="inc-older"><summary>+${c.items.length - 1} older</summary>${c.items.slice(1).map(item)}</details>` : ''}
        ${c.attack ? html`<p class="inc-run"><button type="button" class="btn soft sm" data-goto-attack="${c.attack}">Run this attack<span class="sr-only">: ${c.items.find(x => x.id === c.attack)?.title}</span></button></p>` : ''}
      </section>`)}`;
  el.dataset.done = '1';
}

// "Run this attack" goes to the attack's card in Break the Gate (it doesn't start it: that would use a question).
function goToAttack(id) {
  const card = document.querySelector(`.attack[data-id="${CSS.escape(id)}"]`);
  if (!card) return;
  const more = card.closest('details');
  if (more) more.open = true;
  card.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'center' });
  card.classList.add('is-target');
  setTimeout(() => card.classList.remove('is-target'), 2400);
  card.querySelector('[data-attack]')?.focus({ preventScroll: true });
}

$('#incidents').addEventListener('click', e => {
  const chip = e.target.closest('.inc-chip[data-cls]');
  if (chip) {
    const sec = document.getElementById(`inc-cls-${chip.dataset.cls}`);
    sec?.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
    sec?.focus({ preventScroll: true });
    return;
  }
  const go = e.target.closest('[data-goto-attack]');
  if (go) goToAttack(go.dataset.gotoAttack);
});
