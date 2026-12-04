import { $, html, joined, getJson, S, REDUCED } from './core.js';
import { DIRECT_EMAIL_LIVE, directEmail } from './config.js';
import { caseStudiesHtml, coveredIds, seeAboveHtml } from './case-studies.js';
import { yearSpan, stripItems } from './resume-facts.js';

/* ---------------- pages: Résumé and Timeline (hash routes) ---------------- */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtYm = ym => (ym === 'present' ? 'present' : `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`);
// Job titles with their own dates, newest first: "Senior Software Engineer (Sep 2024 – present) · Software Engineer II (…)".
const titlesLine = e => (e.positions || []).slice().reverse().map(p => `${p.title} (${fmtYm(p.from)} – ${fmtYm(p.to)})`).join(' · ');
const PROJECTS_OF = { 'ms-copilot-studio': /^cs-/, 'ms-bizapps-ai': /^d365-/, 'ms-azure-ad': /^aad-/, gensler: /^(one-embarcadero|stockton-100)$/ };
export const MS_TEAMS = ['ms-copilot-studio', 'ms-bizapps-ai', 'ms-azure-ad'];
export const SCHOOLS = ['berkeley-march', 'tianjin-barch'];

// What the Résumé page and its one-page print layout (the PDF) show: data/resume.json as data/resume_view.json presents
// it (plain-word copy, the top projects per role, hidden cards, hand-written titles lines). Both read from here, so
// the PDF has the same top projects and wording as the page.
export function resumeModel(resume, view) {
  const E = Object.fromEntries(resume.entries.filter(e => !view.hide.includes(e.id)).map(e => [e.id, { ...e, ...view.copy[e.id] }]));
  // Skip a bullet that only repeats its card's text (same wording, or the same numbers).
  const norm = x => String(x).toLowerCase().replace(/[^a-z0-9+]+/g, ' ').trim();
  const repeats = (metric, text) => {
    const nums = metric.match(/\d[\d,.]*\+?/g);
    return norm(text).includes(norm(metric)) || (nums && nums.every(n => text.includes(n)));
  };
  const metrics = (m, text = '') => (m || []).filter(x => !repeats(x, text));
  // A summary that only restates the title adds nothing; one that starts with the title drops it.
  const cap1 = t => t.charAt(0).toUpperCase() + t.slice(1);
  const said = p => p.summary && !(norm(p.summary).includes(norm(p.title)) && p.summary.length < p.title.length + 40);
  const summary = p => (said(p) ? cap1(p.summary.replace(new RegExp('^' + p.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*', 'i'), '')) : '');
  const projects = r => {
    const kids = Object.values(E).filter(e => e.type === 'project' && PROJECTS_OF[r.id]?.test(e.id));
    const top = view.top[r.id]?.map(id => E[id]).filter(Boolean) ?? kids;
    return { top, more: kids.filter(k => !top.includes(k)) };
  };
  // A hand-written titles line (resume_view.json 'titles') wins where the generated one would read as a contradiction.
  const titles = e => view.titles?.[e.id] ?? titlesLine(e);
  // An undergraduate degree's summary only restates its title.
  const roleSummary = r => (r.type === 'education' && r.summary.startsWith('Undergraduate') ? '' : r.summary);
  // The PDF's extras (resume_view.json 'print'): metric lines quoted from another entry, a role line backed by another
  // entry's summary, and the two Skills lines.
  const printMetrics = p => (view.print?.metrics?.[p.id] || []).filter(m => (resume.entries.find(e => e.id === m.source)?.metrics || []).includes(m.quote)).map(m => m.text);
  const printRole = p => { const r = view.print?.roles?.[p.id]; return r && resume.entries.find(e => e.id === r.source)?.summary?.includes(r.quote) ? r.text : p.role; };
  const printSkills = view.print?.skills || [];
  return { E, person: resume.person, metrics, summary, projects, titles, roleSummary, printMetrics, printRole, printSkills };
}

export async function renderResume() {
  const el = $('#resume');
  if (el.dataset.done) return;
  let view, work;
  // The Selected work cards are extra: without them the page shows its full project lists.
  const workP = getJson('data/case_studies.json').catch(() => null);
  try { [S.resume, view, work] = await Promise.all([S.resume ?? getJson('data/resume.json'), getJson('data/resume_view.json'), workP]); } catch { el.innerHTML = html`<p>Couldn't load the résumé right now.</p>`; return; }
  const M = resumeModel(S.resume, view), { E } = M;
  const covered = coveredIds(work);
  const list = (m, text) => { const keep = M.metrics(m, text); return keep.length ? html`<ul class="r-metrics">${keep.map(x => html`<li>${x}</li>`)}</ul>` : ''; };
  const project = p => html`<li><strong>${p.title}</strong>${p.role ? html`<span class="r-prole">${p.role}</span>` : p.period ? html`<span class="r-prole">${p.period}</span>` : ''}${M.summary(p) ? html`<p>${M.summary(p)}</p>` : ''}${list(p.metrics, p.summary)}</li>`;
  const block = (r, sub) => {
    const all = M.projects(r), moved = [...all.top, ...all.more].filter(p => covered.has(p.id)).map(p => p.id);
    const top = all.top.filter(p => !covered.has(p.id)), more = all.more.filter(p => !covered.has(p.id));
    return html`<article class="r-role"><div class="r-head"><h4>${r.title}</h4><span class="r-period">${r.period}</span></div>${
      sub ? html`<p class="r-org">${sub}</p>` : ''}${M.roleSummary(r) ? html`<p>${M.roleSummary(r)}</p>` : ''}${list(r.metrics, r.summary)}${
      top.length ? html`<ul class="r-projects">${top.map(project)}</ul>` : ''}${seeAboveHtml(work, moved)}${
      more.length ? html`<details class="r-more"><summary>More projects (${more.length})</summary><ul class="r-projects">${more.map(project)}</ul></details>` : ''}</article>`;
  };
  const ms = E.microsoft;
  el.innerHTML = html`
    ${caseStudiesHtml(work)}
    <h3>Experience</h3>
    <p class="r-group"><strong>${ms.org}</strong> · ${ms.period}<br>${M.titles(ms)}</p>
    ${MS_TEAMS.map(id => block(E[id], [M.titles(E[id]), E[id].role].filter(Boolean).join(' · ')))}
    ${block(E.gensler, E.gensler.org)}
    <h3>Education</h3>
    ${SCHOOLS.map(id => block(E[id], ''))}
    <h3>Skills</h3>
    <ul class="r-skills">${[...E.skills.summary.split(/\.\s+(?=[A-Z][^:.]{2,40}:)/), ...E.skills.metrics].map(s => s.replace(/\.$/, '').split(/:\s*/)).map(([k, ...v]) => html`<li>${v.length ? html`<strong>${k}:</strong> ${v.join(': ')}` : k}</li>`)}</ul>
    <p class="r-outside">Also building: AgentDeck, a dashboard for fleets of coding agents · runningPal, an AI running coach.</p>
    <p class="r-outside">Outside work: ${/^Marathons: /.test(E.interests.metrics[0] || '') ? `Marathons (${E.interests.metrics[0].slice(11)}), ${E.interests.summary.replace(/^Marathons,\s*/, '')}` : E.interests.summary}</p>
    ${printLayout(M)}`;
  el.addEventListener('click', e => {
    const card = document.getElementById(e.target.closest('[data-work]')?.dataset.work || '');
    if (!card) return;
    card.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
    card.focus({ preventScroll: true });
  });
  el.dataset.done = '1';
}

// The proof strip on Ask: four numbers quoted from data/resume.json (js/resume-facts.js), above the fold on both widths
// (the trace pane's empty state on desktop, a card above the chat on phones, under the header's role line).
export async function renderProofStrip() {
  const role = $('.head .role')?.textContent.trim();
  document.querySelectorAll('.pstrip-role').forEach(p => { p.textContent = role || ''; });
  const hosts = [...document.querySelectorAll('[data-strip]')];
  if (!hosts.length) return;
  let items = [];
  try { S.resume ??= await getJson('data/resume.json'); items = stripItems(S.resume); } catch { /* shown below */ }
  const list = items.length
    ? html`<ul class="pstrip-items">${items.map(i => html`<li><strong class="pstrip-big">${i.big}</strong> <span class="pstrip-label">${i.label}</span>${i.part ? html`<span class="pstrip-who">${i.area ? html`<span class="pstrip-area">${i.area}, </span>` : ''}<span class="pstrip-part">${i.part}</span></span>` : ''}</li>`)}</ul>`
    : html`<p class="muted">Couldn't load the numbers right now. The <a href="#/resume">résumé</a> has them.</p>`;
  hosts.forEach(h => { h.innerHTML = list; });
}

// The one-page résumé: shown only when printing the Résumé page, and saved as resume.pdf at build time
// (tools/resume_pdf.py). Name, the header's role line, contact, the roles with the Copilot Studio top projects and
// their metrics (plus resume_view.json's print metrics), education and two Skills lines (resume_view.json print).
const bare = u => u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
function printLayout(M) {
  const { E, person } = M;
  const [name, aka] = person.name.match(/^(.*?)\s*(\(.*\))?$/).slice(1);
  const role = document.querySelector('.head .role')?.textContent.trim() || E.profile.short;
  const link = (href, text) => html`<a href="${href}">${text}</a>`;
  const contact = [
    person.location,
    link('https://peterjin.dev/', 'peterjin.dev'),
    link(person.links.linkedin, bare(person.links.linkedin)),
    link(person.links.github, bare(person.links.github)),
    DIRECT_EMAIL_LIVE ? link(`mailto:${directEmail()}`, directEmail()) : null,
  ].filter(Boolean);
  const facts = (m, text) => { const keep = M.metrics(m, text); return keep.length ? html`<p class="rp-metrics">${joined(keep, ' · ')}</p>` : ''; };
  const project = p => { const role = M.printRole(p); return html`<li><strong>${p.title}</strong>${role ? html` <span class="rp-dim">· ${role}</span>` : ''}${M.summary(p) ? html`<br>${M.summary(p)}` : ''}${facts([...M.printMetrics(p), ...(p.metrics || [])], p.summary)}</li>`; };
  const job = (r, sub) => html`<div class="rp-job">
      <p class="rp-job-h"><strong>${r.title}</strong><span>${r.period}</span></p>
      ${sub ? html`<p class="rp-dim">${sub}</p>` : ''}${M.roleSummary(r) ? html`<p>${M.roleSummary(r)}</p>` : ''}${facts([...M.printMetrics(r), ...(r.metrics || [])], r.summary)}
      ${M.projects(r).top.length && r.id === 'ms-copilot-studio' ? html`<ul class="rp-projects">${M.projects(r).top.map(project)}</ul>` : ''}
    </div>`;
  const ms = E.microsoft;
  return html`<section class="rp">
    <header class="rp-head">
      <h1 class="rp-name">${name}${aka ? html` <small>${aka}</small>` : ''}</h1>
      <p class="rp-role">${role}</p>
      <p class="rp-contact">${joined(contact, ' · ')}</p>
    </header>
    <h2>Experience</h2>
    <p class="rp-job-h rp-org"><strong>${ms.org}</strong><span>${ms.period}</span></p>
    <p class="rp-dim">${M.titles(ms)}</p>
    ${MS_TEAMS.map(id => job(E[id], [M.titles(E[id]), E[id].role].filter(Boolean).join(' · ')))}
    ${job(E.gensler, E.gensler.org)}
    <h2>Education</h2>
    ${SCHOOLS.map(id => html`<p class="rp-job-h"><span><strong>${E[id].role}</strong>, ${E[id].org}</span><span>${E[id].period}</span></p>`)}
    ${M.printSkills.length ? html`<h2>Skills</h2>${M.printSkills.map(s => html`<p class="rp-skill"><strong>${s.label}:</strong> ${s.terms.join(', ')}</p>`)}` : ''}
  </section>`;
}

// Photos live in images/timeline/ and are listed in data/timeline.json (see the README); null shows a placeholder tile.
export async function renderTimeline() {
  const el = $('#timeline');
  if (el.dataset.done) return;
  let data;
  // The résumé only dates the "Earlier" range (each role's end year); without it the milestones' own years do.
  const resumeP = (S.resume ? Promise.resolve(S.resume) : getJson('data/resume.json')).catch(() => null);
  try { data = await getJson('data/timeline.json'); } catch { el.innerHTML = html`<li>Couldn't load the timeline right now.</li>`; return; }
  const resume = await resumeP;
  S.resume ??= resume;
  const photo = m => (typeof m.photo === 'string' && /^images\/[\w./-]+$/.test(m.photo) && !m.photo.includes('..')
    ? html`<figure class="tl-photo"><img src="${m.photo}" alt="${m.alt || ''}" loading="lazy">${m.caption ? html`<figcaption>${m.caption}</figcaption>` : ''}</figure>`
    : '');
  // Newest first; the first entry is "now" (marked by placement and spacing, not size); the oldest collapse into "Earlier".
  const item = (m, i) => html`
    <li class="tl-item${i === 0 ? ' tl-now' : ''}">
      <span class="tl-year">${m.year}</span>
      <div class="tl-body"><h3>${m.title}</h3>${m.place ? html`<p class="tl-place">${m.place}</p>` : ''}<p>${m.text}</p></div>
      ${photo(m)}
    </li>`;
  const main = data.milestones.filter(m => m.group !== 'earlier');
  const earlier = data.milestones.filter(m => m.group === 'earlier');
  el.innerHTML = html`${main.map(item)}${earlier.length ? html`
    <li class="tl-earlier">
      <details>
        <summary>Earlier · ${yearSpan(earlier, resume)} · ${joined(earlier.map(m => m.label || m.place), ', ')}</summary>
        <ol class="timeline">${earlier.map(m => item(m, -1))}</ol>
      </details>
    </li>` : ''}`;
  $('#timeline-also').textContent = data.also ? `Also building: ${data.also}` : '';
  $('#timeline-outside').textContent = data.outside ? `Outside work: ${data.outside}` : '';
  el.dataset.done = '1';
}