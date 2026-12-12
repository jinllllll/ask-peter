// The "How this site works" map's pure parts (no DOM, no fetch), so tests/site_map.test.mjs can check them in Node:
// data/site_map.json is checked against its schema and action allowlist, its stat references resolve against
// data/system_card.json (the stat is generated there, never typed), and the markup is built with the escaping html``
// tag, with no style attributes or scripts (the CSP allows neither inline). js/site-map.js draws it and runs the actions.
import { html } from './html.js';

export const SITE_MAP_VERSION = 1;
// What a box or link may do. A box never starts a model call: openRunTab and focusAnswer replay a recorded run when
// no run is selected (js/ask.js openRunView).
export const RUN_TABS = ['trace', 'transcript', 'calibration'];
export const ROUTES = ['#/', '#/fit', '#/lab', '#/system-card', '#/judge', '#/resume', '#/timeline', '#/compare'];
// Stats a caption or tooltip may quote, from data/system_card.json.
export const STATS = {
  'headline.short': c => (typeof c?.headline?.short === 'string' ? c.headline.short : null),
  'headline.lead': c => (typeof c?.headline?.lead?.text === 'string' ? `${c.headline.lead.text}${c.headline.ran ? ` · evals run ${c.headline.ran}` : ''}` : null),
};
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const words = s => s.trim().split(/\s+/).length;

/** An action string, parsed: { kind, arg } if it's on the allowlist, else null. */
export function parseAction(a) {
  if (a === 'focusAsk' || a === 'focusAnswer') return { kind: a };
  const m = typeof a === 'string' && a.match(/^(openRunTab|route):(.+)$/);
  if (!m) return null;
  if (m[1] === 'openRunTab') return RUN_TABS.includes(m[2]) ? { kind: m[1], arg: m[2] } : null;
  return ROUTES.includes(m[2]) ? { kind: m[1], arg: m[2] } : null;
}

/** data/site_map.json, checked: returns it if it's well formed, else throws with every problem found. */
export function validateSiteMap(d) {
  const bad = [];
  const str = (v, max, what) => { if (typeof v !== 'string' || !v.trim() || v.length > max) bad.push(`${what}: a string of 1–${max} characters`); };
  const stat = (v, what) => { if (!v || typeof v !== 'object' || !Object.hasOwn(STATS, v.stat) || Object.keys(v).length !== 1) bad.push(`${what}: { "stat": ${Object.keys(STATS).map(k => `"${k}"`).join(' | ')} }`); };
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('site_map.json: not an object');
  if (d.version !== SITE_MAP_VERSION) bad.push(`version: ${SITE_MAP_VERSION}`);
  str(d.title, 40, 'title');
  if (d.ask_title !== undefined) str(d.ask_title, 40, 'ask_title');
  str(d.day_job, 120, 'day_job');
  if (d.around !== undefined) str(d.around, 400, 'around');
  if (!Array.isArray(d.nodes) || d.nodes.length !== 4) bad.push('nodes: exactly 4 boxes');
  else {
    const ids = new Set();
    d.nodes.forEach((n, i) => {
      const at = `nodes[${i}]`;
      if (!n || typeof n !== 'object') { bad.push(`${at}: an object`); return; }
      if (typeof n.id !== 'string' || !ID.test(n.id) || ids.has(n.id)) bad.push(`${at}.id: a unique lowercase id`);
      ids.add(n.id);
      str(n.label, 20, `${at}.label`);
      if (n.mark !== undefined) str(n.mark, 2, `${at}.mark`);
      if (n.tag !== undefined) str(n.tag, 12, `${at}.tag`);
      if (typeof n.caption === 'string') { str(n.caption, 40, `${at}.caption`); if (words(n.caption) > 4) bad.push(`${at}.caption: at most 4 words`); }
      else stat(n.caption, `${at}.caption`);
      if (n.tip !== undefined) stat(n.tip, `${at}.tip`);
      const a = parseAction(n.action);
      if (!a || a.kind === 'route') bad.push(`${at}.action: focusAsk | focusAnswer | openRunTab:${RUN_TABS.join('|')}`);
    });
  }
  if (!Array.isArray(d.links) || d.links.length > 4) bad.push('links: at most 4');
  else d.links.forEach((l, i) => {
    const at = `links[${i}]`;
    if (!l || typeof l !== 'object') { bad.push(`${at}: an object`); return; }
    str(l.label, 24, `${at}.label`);
    if (parseAction(l.action)?.kind !== 'route') bad.push(`${at}.action: route:${ROUTES.join('|')}`);
    if (l.target !== undefined && (typeof l.target !== 'string' || !ID.test(l.target))) bad.push(`${at}.target: an element id`);
  });
  if (bad.length) throw new Error(`site_map.json: ${bad.join('; ')}`);
  return d;
}

/** A caption or tooltip: its text, or the stat it quotes from data/system_card.json (null if the card has none). */
export const textOf = (v, card) => (typeof v === 'string' ? v : v?.stat ? STATS[v.stat](card) : null);
// A caption's numbers ("0 of 136") stay on one line: a narrow box may wrap its caption, never mid-number.
const capHtml = s => s.split(/(\d[\d,.]*(?: of \d[\d,.]*)?)/).map((p, i) => (i % 2 ? html`<span class="sm-nb">${p}</span>` : p));
// The box's "replay" mark (▶, drawn: a text ▶ can turn into an emoji); hidden on phones (styles.css).
const GO = html`<span class="sm-go" aria-hidden="true"><svg viewBox="0 0 8 8" focusable="false"><path d="M1.5 .8 7.2 4 1.5 7.2z"/></svg></span>`;

/**
 * The judge's checks for the Ask page's panel, one line each: data/system_card.json judge.checks (generated by
 * tools/system_card.mjs from the trace's judge steps and the defense list), or none if the card has none.
 */
export const judgeChecks = card => (Array.isArray(card?.judge?.checks) ? card.judge.checks.filter(c => typeof c?.label === 'string' && typeof c?.line === 'string') : []);
/**
 * The Ask page's proof line: the planted-claim result in words for a first-time visitor ("planted lies" is said only
 * here; the System card says "planted claims"). Its numbers are the System card headline's, never typed; null without them.
 */
export function liesLine(card) {
  const l = card?.headline?.lead;
  return Number.isInteger(l?.runs) && Number.isInteger(l?.escaped) ? `${l.escaped} of ${l.runs} planted lies got through` : null;
}

/**
 * The map's markup. `where` is 'ask' or 'system-card'; `idp` prefixes element ids, so the map can show on two pages at
 * once. On Ask it's the right panel before any question: its own title ("Every answer is fact-checked"), the boxes, the
 * judge's checks, a slot for the Watch card (index.html #eval-cta, which js/ask.js placeCta moves in) and the proof line
 * (which links the System card, so the links row doesn't). The System card leaves out
 * its own link and adds the "Around it" line.
 */
export function siteMapHtml(m, card, { where = 'ask', idp = 'sm' } = {}) {
  const ask = where === 'ask';
  const checks = ask ? judgeChecks(card) : [], lies = ask ? liesLine(card) : null;
  const links = m.links.filter(l => !(parseAction(l.action).arg === '#/system-card' && (where === 'system-card' || lies)));
  const node = (n, i) => {
    const cap = textOf(n.caption, card), tip = n.tip ? textOf(n.tip, card) : null;
    const mark = n.mark ? html`<span class="sm-mark" aria-hidden="true">${n.mark}</span>` : '';
    return html`<li class="sm-node" data-node="${n.id}">
      <span class="sm-step"><button type="button" class="sm-box" data-act="${n.action}"${cap ? html` aria-describedby="${idp}-cap-${n.id}"` : ''}${tip ? html` title="${tip}"` : ''}><span class="sm-label">${n.label}${!n.tag && mark ? html` ${mark}` : ''}</span>      ${n.tag ? html`<span class="sm-tag">${mark}${mark ? ' ' : ''}${n.tag}</span>` : ''}${GO}</button>${
      i < m.nodes.length - 1 ? html`<span class="sm-arrow" aria-hidden="true">→</span>` : ''}</span>${
            cap ? html`<p class="sm-cap" id="${idp}-cap-${n.id}">${capHtml(cap)}</p>` : ''}
    </li>`;
  };
  const link = l => html`<a href="${parseAction(l.action).arg}"${l.target ? html` data-proof-goto="${l.target}"` : ''}>${l.label} <span aria-hidden="true">→</span></a>`;
  return html`<section class="site-map" aria-labelledby="${idp}-h" data-where="${where}">
    <h3 class="sm-h" id="${idp}-h">${ask && m.ask_title ? m.ask_title : m.title}</h3>
    <ol class="sm-flow">${m.nodes.map(node)}</ol>
    ${checks.length ? html`<ul class="sm-checks">${checks.map(c => html`<li data-check="${c.id}"><span class="sm-ok" aria-hidden="true">✓</span> <strong>${c.label}:</strong> ${c.line}</li>`)}</ul>` : ''}
    ${ask ? html`<div class="sm-cta-slot"></div>` : ''}
    ${lies ? html`<p class="sm-proof"><span class="sm-lies">${capHtml(lies)}</span> <span class="sm-sep" aria-hidden="true">·</span> <a href="#/system-card">System card <span aria-hidden="true">→</span></a></p>` : ''}
    <p class="sm-job">${m.day_job}</p>
    ${links.length ? html`<p class="sm-links">${links.map((l, i) => html`${i ? html` <span class="sm-dot" aria-hidden="true">·</span> ` : ''}${link(l)}`)}</p>` : ''}
    ${where === 'system-card' && m.around ? html`<p class="sm-around"><strong>Around it:</strong> ${m.around}</p>` : ''}
    <p class="sm-status" role="status"></p>
  </section>`;
}

// Shown in the Ask page's empty Trace tab if the map's data can't be read: the empty state's old line and link.
export const SITE_MAP_FALLBACK = html`<p class="sm-fallback">Pick a question to see its trace here. <a href="#/system-card">How it's built and checked</a></p>`;
