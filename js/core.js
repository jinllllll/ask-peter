// Shared helpers and state for the site's ES modules. Nothing here touches a particular view.
import { energyRange } from '../stats.js';
import { esc, html, raw } from './html.js';

export { esc, html, raw, joined } from './html.js';
export const $ = (s, r = document) => r.querySelector(s);
export const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const WIDE = matchMedia('(min-width: 900px)');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
// Recorded runs replay at their real measured latencies (tiny steps get a minimum so they're visible).
export const pace = ms => Math.min(6000, Math.max(180, ms));
export const fmtMs = ms => (ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms < 10 ? ms.toFixed(1) + ' ms' : Math.round(ms) + ' ms');
export const fmtN = n => n.toLocaleString('en-US');
export const fmtUsd = n => (n < 0.01 ? '$' + n.toFixed(4) : '$' + n.toFixed(3));

/* ---------------- rendering helpers ---------------- */

// Light markdown (bullets, paragraphs, **bold**, *italic*) over escaped text.
export const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
export function md(text) {
  let out = '', list = false;
  for (const line of text.split('\n')) {
    if (/^\s*[-•]\s/.test(line)) {
      if (!list) { out += '<ul>'; list = true; }
      out += `<li>${inline(line.replace(/^\s*[-•]\s/, ''))}</li>`;
      continue;
    }
    if (list) { out += '</ul>'; list = false; }
    if (line.trim()) out += `<p>${inline(line)}</p>`;
  }
  return raw(out + (list ? '</ul>' : ''));
}

// A small stroke icon (inline SVG markup, CSP-safe). The path data is static markup from this code.
export const svg = d => raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`);

export const THUMB_UP = svg('<path d="M7 10v12M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 8a2 2 0 0 1-1.9 1.4H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.8a2 2 0 0 0 1.8-1.1L12 2a3.1 3.1 0 0 1 3 3.9z"/>');
export const THUMB_DOWN = svg('<path d="M17 14V2M9 18.1 10 14H4.2a2 2 0 0 1-1.9-2.6l2.3-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.8a2 2 0 0 0-1.8 1.1L12 22a3.1 3.1 0 0 1-3-3.9z"/>');

export const f2 = x => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toFixed(2));
export const pct = x => (x === null || x === undefined || !Number.isFinite(x) ? '—' : Math.round(x * 100) + '%');

// A placeholder for something still loading (mostly what waits on the live API): grey bars on screen, the words for
// screen readers. The page's static parts never wait for it.
export const skeleton = (label, lines = 3) => html`<div class="skel" role="status"><span class="sr-only">${label}…</span>${Array.from({ length: lines }, () => html`<span class="skel-line" aria-hidden="true"></span>`)}</div>`;

// Data several views share, loaded once: the energy model, the eval stats, the judge report, Beat the Judge drafts,
// their gold labels and the résumé. Modules read and fill these fields; none of them reassigns another's bindings.
export const S = { energy: null, stats: null, cal: null, calFailed: false, btj: null, gold: null, resume: null };

// Modeled from public figures (data/energy_model.json), shown as a range next to the cost.
export function energyNums(calls) {
  const r = energyRange(calls, S.energy);
  const f = x => (x < 1 ? x.toFixed(2) : x.toFixed(1));
  return `${f(r.wh[0])}–${f(r.wh[1])} Wh · ${f(r.gco2e[0])}–${f(r.gco2e[1])} g CO₂e`;
}
export const energyText = calls => html`${energyNums(calls)} <a class="muted" href="#/system-card">how</a>`;

export const plainText = s => s.replace(/\*\*/g, '').replace(/\*(.+?)\*/g, '$1');

/* ---------------- models: shown from the runs' own meta events, never hard-coded ---------------- */

export const MODELS = { agent: 'gpt-4.1-mini', judge: 'gpt-5-mini' };
export function showModels(meta) {
  if (!meta) return;
  if (meta.model) MODELS.agent = meta.model;
  if (meta.judge_model && !/not configured/.test(meta.judge_model)) MODELS.judge = meta.judge_model;
  document.querySelectorAll('.m-agent').forEach(n => { n.textContent = MODELS.agent; });
  document.querySelectorAll('.m-judge').forEach(n => { n.textContent = MODELS.judge; });
}

// The deploy serves the modules from /v/<version>/js/ (tools/stamp_dist.mjs); data files get the same version,
// so the first page load after a deploy never mixes new code with cached data.
const ASSET_V = new URL(import.meta.url).pathname.match(/\/v\/([0-9a-f]{7,40})\//)?.[1] || '';
export const getJson = url => fetch(ASSET_V && url.startsWith('data/') ? `${url}?v=${ASSET_V}` : url).then(r => {
  if (!r.ok) throw Object.assign(new Error(`${url}: HTTP ${r.status}`), { status: r.status });
  return r.json();
});
/** Like getJson, as text (the mock interview player hashes a take's exact bytes). */
export const getText = url => fetch(ASSET_V && url.startsWith('data/') ? `${url}?v=${ASSET_V}` : url).then(r => {
  if (!r.ok) throw Object.assign(new Error(`${url}: HTTP ${r.status}`), { status: r.status });
  return r.text();
});
