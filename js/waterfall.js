// Span waterfall for one run's trace: invoke_agent → server phases → router → execute_tool × N → chat per step →
// judge (its model call and the code checks after it). Built only from the run's events, the same ones the Trace
// tab shows: never the judge's input or a draft the gate withheld. The span model is js/spans.js; this adds the
// detail panel and a small DOM mount, so a read-only page can render it from a stored event list.
import { html } from './html.js';
import { buildSpans, fmtSpanMs } from './spans.js';
import { toOtlpJson } from './otlp.js';

export { buildSpans, fmtSpanMs };

const clip = (s, n = 420) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s);
const compact = v => clip(typeof v === 'string' ? v : JSON.stringify(v ?? null));
const tokens = t => (t && (t.in || t.out) ? `${t.in ?? 0} in · ${t.out ?? 0} out${t.cached ? ` (${t.cached} cached)` : ''}` : null);

/**
 * What a span's detail panel shows: { title, facts: [[k, v]], input, output }, all from what the trace already
 * shows a visitor. The judge's input never appears, and an answer the gate withheld shows as withheld.
 */
export function spanDetail(span, events = []) {
  const judge = events.find(e => e?.type === 'judge');
  const ev = span.ev || {};
  const facts = [['duration', fmtSpanMs(span.ms)], ['starts at', fmtSpanMs(Math.max(0, span.start - (span.origin ?? 0)))]];
  let input = null, output = null;
  if (span.kind === 'agent') {
    const meta = events.find(e => e?.type === 'meta');
    if (meta?.model) facts.push(['agent model', meta.model]);
    if (meta?.judge_model) facts.push(['judge model', meta.judge_model]);
    const v = judge?.judge_version || meta?.judge_version;
    if (v) facts.push(['judge version', v]);
    if (judge?.gate) output = `Gate: ${judge.gate.passed === true ? 'released' : 'withheld'} (${judge.gate.reason})`;
  } else if (span.kind === 'server') {
    output = span.key === 'server:rate_limit' ? 'Visitor and daily limits checked (no visitor data in the trace).' : 'Worst-case run cost reserved against the daily spend cap.';
  } else if (span.kind === 'router') {
    output = ev.summary || null;
  } else if (span.kind === 'tool') {
    if (span.call?.args) input = compact(span.call.args);
    output = ev.result === undefined ? null : compact(ev.result);
    facts.push(['result', ev.ok === false ? 'error' : `${ev.bytes ?? '?'} bytes`]);
  } else if (span.kind === 'chat') {
    facts.push(['model', ev.model || '?']);
    if (tokens(ev.tokens)) facts.push(['tokens', tokens(ev.tokens)]);
    if (ev.finish_reason) facts.push(['finish', ev.finish_reason]);
    input = 'The conversation so far: the Transcript tab shows the exact messages.';
    if (!span.final) output = ev.summary || null;
    else if (!judge) output = 'Held until the judge decides.';
    else if (judge.gate?.passed !== true) output = 'Withheld by the gate: not shown.';
    else output = clip(judge.gate.released_text ?? ev.text ?? '');
  } else if (span.kind === 'judge' || span.kind === 'check') {
    const j = judge || ev;
    if (span.phase === 'chat' || span.key === 'judge') {
      if (j.model) facts.push(['model', j.model]);
      if (tokens(j.tokens)) facts.push(['tokens', tokens(j.tokens)]);
      if (j.judge_version) facts.push(['judge version', j.judge_version]);
      input = "Not shown: the judge's input contains the draft.";
      output = (j.scores || []).map(s => `${s.metric} ${s.score == null ? '—' : Number(s.score).toFixed(2)} ${s.pass ? '✓' : '✗'}`).join(' · ') || null;
    } else if (span.phase === 'claim_check') {
      const n = j.unsupported_count ?? j.unsupported_claims?.length ?? 0;
      output = `${n} unsupported claim${n === 1 ? '' : 's'} flagged`;
    } else if (span.phase === 'alignment') {
      const a = j.alignment;
      output = a ? `${a.aligned} of ${a.supported} supported claims lined up with a source passage` : 'No claim map for this run.';
    } else {
      const c = (j.scores || []).find(s => s.metric === 'citations');
      output = [c ? `citations ${Number(c.score).toFixed(2)} ${c.pass ? '✓' : '✗'}` : null, j.gate ? `gate: ${j.gate.passed === true ? 'released' : 'withheld'} (${j.gate.reason})` : null].filter(Boolean).join(' · ');
    }
  }
  return { title: span.name, facts, input, output };
}

/* ---------------- DOM ---------------- */

// Geometry through the CSSOM (not style="" attributes), so the strict CSP holds.
function geometry(root) {
  root.querySelectorAll('[data-left], [data-width]').forEach(n => {
    if (n.dataset.left) n.style.left = `${n.dataset.left}%`;
    if (n.dataset.width) n.style.width = `${n.dataset.width}%`;
    if (n.dataset.dur) n.style.animationDuration = `${n.dataset.dur}ms`;
  });
}

let mounts = 0;
/**
 * Mounts a waterfall in `host`. update(events, { pending, pendingMs, total }) redraws while a run streams
 * (`pending` is the event in progress, drawn growing for pendingMs; `total` fixes the axis); finish(events)
 * draws the final tree with its critical path and enables the OTLP download. `replay` marks a recorded run being
 * replayed: its caption says "replaying…", not "running…".
 */
export function mountWaterfall(host, { runId = 'run', otlp = true, replay = false } = {}) {
  const id = `wfx-${++mounts}`;
  const st = { events: [], done: false, model: null, selected: null, seen: new Set(), origin: 0 };
  host.classList.add('wfx-host');
  host.innerHTML = html`
    <figure class="wfx" aria-labelledby="${id}-cap">
      <figcaption class="wfx-cap" id="${id}-cap"><span class="wfx-title">Span waterfall</span> <span class="wfx-crit"></span></figcaption>
      <div class="wfx-axis" aria-hidden="true"></div>
      <ol class="wfx-rows"></ol>
      <div class="wfx-detail" id="${id}-detail" hidden></div>
      <p class="sr-only wfx-sr"></p>
      ${otlp ? html`<div class="wfx-foot"><button type="button" class="btn soft sm wfx-otlp" disabled>Download OTLP</button><span class="wfx-note">OpenTelemetry trace (JSON) built in your browser from this trace only: timings, models, tokens and verdicts, no message text.</span></div>` : ''}
    </figure>`;
  const $ = s => host.querySelector(s);

  const draw = ({ pending = null, pendingMs = 0, total = null, waiting = false } = {}) => {
    const evs = pending ? [...st.events, pending] : st.events;
    const m = buildSpans(evs);
    st.model = m;
    const span0 = m.origin;
    const full = Math.max(total ?? 0, m.total, 1);
    const pct = x => Math.max(0, Math.min(100, (100 * x) / full));
    const pendingKey = pending ? m.spans.find(s => s.ev === pending && s.kind !== 'agent')?.key : null;
    const rows = m.spans.map(s => {
      const isNew = !st.seen.has(s.key);
      st.seen.add(s.key);
      const growing = s.key === pendingKey || (pending?.type === 'judge' && s.parent?.key === 'judge');
      const cls = `wfx-row d-${Math.min(s.depth, 3)} k-${s.kind} t-${s.tone}${st.done && s.critical ? ' crit' : ''}${growing ? ' pending' : ''}${isNew && !st.done ? ' new' : ''}`;
      return html`<li class="${cls}"><button type="button" class="wfx-hit" data-span="${s.key}" aria-expanded="${String(st.selected === s.key)}" aria-controls="${id}-detail"><span class="wfx-name">${s.label}</span><span class="wfx-track"><span class="wfx-bar" data-left="${pct(s.start - span0)}" data-width="${pct(s.ms)}"${growing && pendingMs ? html` data-dur="${Math.round(pendingMs)}"` : ''}></span></span><span class="wfx-ms">${growing ? '…' : fmtSpanMs(s.ms)}</span></button></li>`;
    });
    if (waiting && !st.done) {
      const end = pct(m.root.end - span0);
      rows.push(html`<li class="wfx-row d-1 k-wait t-grey pending"><span class="wfx-hit is-static"><span class="wfx-name">waiting…</span><span class="wfx-track"><span class="wfx-bar wfx-indet" data-left="${end}" data-width="${Math.max(2, 100 - end)}"></span></span><span class="wfx-ms">…</span></span></li>`);
    }
    $('.wfx-rows').innerHTML = html`${rows}`;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => html`<span class="wfx-tick" data-left="${f * 100}">${f ? fmtSpanMs(f * full) : '0'}</span>`);
    $('.wfx-axis').innerHTML = html`${ticks}`;
    geometry(host);
    const crit = $('.wfx-crit');
    if (st.done && m.caption) crit.textContent = `· critical path: ${m.caption.text}`;
    else crit.textContent = st.done ? '' : replay ? '· replaying…' : '· running…';
    if (st.done) {
      $('.wfx-sr').textContent = `Spans: ${m.spans.map(s => `${s.label} ${fmtSpanMs(s.ms)}${s.critical ? ' (critical path)' : ''}`).join(', ')}.`;
    }
    if (st.selected) showDetail(st.selected, false);
  };

  const showDetail = (key, toggle = true) => {
    const box = $('.wfx-detail');
    if (toggle && st.selected === key) { st.selected = null; box.hidden = true; host.querySelectorAll('.wfx-hit[aria-expanded="true"]').forEach(b => b.setAttribute('aria-expanded', 'false')); return; }
    const span = st.model?.spans.find(s => s.key === key);
    if (!span) { box.hidden = true; st.selected = null; return; }
    st.selected = key;
    host.querySelectorAll('.wfx-hit').forEach(b => b.setAttribute('aria-expanded', String(b.dataset.span === key)));
    const d = spanDetail({ ...span, origin: st.model.origin }, st.events);
    box.innerHTML = html`<p class="wfx-d-title">${d.title}</p>
      <dl class="wfx-d-facts">${d.facts.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
      ${d.input ? html`<p class="wfx-d-io"><span class="wfx-d-k">Input</span> <code>${d.input}</code></p>` : ''}
      ${d.output ? html`<p class="wfx-d-io"><span class="wfx-d-k">Output</span> <code>${d.output}</code></p>` : ''}`;
    box.hidden = false;
  };

  host.addEventListener('click', e => {
    const hit = e.target.closest('.wfx-hit[data-span]');
    if (hit) { showDetail(hit.dataset.span); return; }
    if (e.target.closest('.wfx-otlp')) download();
  });

  const download = () => {
    const doc = toOtlpJson(st.events, { runId });
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = `${runId}-otlp.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return {
    update(events, opts = {}) { if (st.done) return; st.events = [...events]; draw(opts); },
    finish(events) {
      st.events = [...events];
      st.done = true;
      draw();
      const b = $('.wfx-otlp');
      if (b) b.disabled = !st.events.some(e => e?.type === 'meta');
    },
    get model() { return st.model; },
  };
}

/** A finished waterfall from a stored event list (read-only pages). */
export function renderWaterfall(host, events, opts) {
  const w = mountWaterfall(host, opts);
  w.finish(events);
  return w;
}
