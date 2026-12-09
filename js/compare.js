// Compare two eval runs (#/compare): pick two logged runs of one question set and see, per question, whether it
// passed in each, which flipped, and how the judge's scores moved, with a paired bootstrap CI on the pass-rate
// difference. Static: everything comes from data/runs_index.json and data/runs/<id>.json (tools/runs_index.mjs).
import { $, html, getJson, skeleton, pct } from './core.js';
import { slices, sliceLabel, defaultPair, pairRuns, summarize, verdict, setLabel, points } from './ab.js';

const REPO = 'https://github.com/jinllllll/ask-peter/blob/main/';
const runs = new Map();
// Each run file loads once, when a pick first needs it; a failed load can be retried.
const loadRun = id => {
  if (!runs.has(id)) {
    const p = getJson(`data/runs/${id}.json`);
    runs.set(id, p);
    p.catch(() => runs.delete(id));
  }
  return runs.get(id);
};
let all = [], seq = 0, only = false, current = null;
const byKey = k => all.find(s => s.key === k);

const options = picked => {
  const sets = [...new Set(all.map(s => s.set))];
  return sets.map(set => html`<optgroup label="${setLabel(set)}">${all.filter(s => s.set === set).map(s => html`<option value="${s.key}"${s.key === picked ? html` selected` : ''}>${sliceLabel(s)}</option>`)}</optgroup>`);
};

const delta = x => (x == null ? '—' : Math.abs(x) < 0.005 ? '0.00' : `${x > 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}`);
const tone = x => (x == null || Math.abs(x) < 0.005 ? 'ab-same' : x > 0 ? 'ab-up' : 'ab-down');
const outcome = s => html`<span class="${s.pass ? 'ab-pass' : 'ab-fail'}">${s.k}/${s.n}</span>`;
const FLIP = { down: html`<span class="pill t-red">pass → fail</span>`, up: html`<span class="pill t-green">fail → pass</span>` };
const changed = r => r.flip || r.a.k / r.a.n !== r.b.k / r.b.n || tone(r.dg) !== 'ab-same' || tone(r.dr) !== 'ab-same';
// Flips first (regressions before fixes), then the biggest score moves.
const order = (x, y) => ((x.flip === 'down' ? 0 : x.flip === 'up' ? 1 : 2) - (y.flip === 'down' ? 0 : y.flip === 'up' ? 1 : 2))
  || (Math.abs(y.dg ?? 0) + Math.abs(y.dr ?? 0)) - (Math.abs(x.dg ?? 0) + Math.abs(x.dr ?? 0)) || x.c.localeCompare(y.c);

const rowsHtml = (rows, only) => {
  const shown = rows.filter(r => !only || changed(r));
  return shown.length ? shown.map(r => html`<tr data-c="${r.c}"${r.flip ? html` data-flip="${r.flip}"` : ''}>
    <th scope="row"><span class="ab-c">${r.c}</span>${r.flip ? html` ${FLIP[r.flip]}` : ''}</th>
    <td>${outcome(r.a)}</td><td>${outcome(r.b)}</td>
    <td class="${tone(r.dg)}">${delta(r.dg)}</td><td class="${tone(r.dr)}">${delta(r.dr)}</td></tr>`)
    : html`<tr><td colspan="5" class="muted">No question changed between these runs.</td></tr>`;
};

const runLine = (tag, s) => html`<li><strong>${tag}</strong> ${sliceLabel(s)} · ${s.passed}/${s.runs} runs passed · <a href="${REPO + s.log}" rel="noopener">raw log</a></li>`;

function result(a, b, p, s) {
  const notes = [];
  if (p.onlyA.length || p.onlyB.length) {
    notes.push(html`<p class="ab-caveat" id="ab-subset">The question set changed between these runs, so this compares only the ${p.rows.length} questions both have.
      ${p.onlyA.length ? html`Only in A: ${p.onlyA.join(', ')}.` : ''} ${p.onlyB.length ? html`Only in B: ${p.onlyB.join(', ')}.` : ''}</p>`);
  }
  if (p.judgeDiffers) notes.push(html`<p class="ab-caveat" id="ab-judges">Different judges scored these runs, so a change can come from the judge as well as the agent.</p>`);
  return html`
    <p class="ab-verdict" id="ab-verdict">${verdict(s)}</p>
    <ul class="ab-runs">${runLine('A', a)}${runLine('B', b)}</ul>
    ${notes}
    <dl class="ab-stats">
      <div><dt>Pass rate, A</dt><dd>${pct(s.a.rate)} <small>${s.a.k}/${s.a.n} runs</small></dd></div>
      <div><dt>Pass rate, B</dt><dd>${pct(s.b.rate)} <small>${s.b.k}/${s.b.n} runs</small></dd></div>
      <div><dt>B − A</dt><dd>${s.diff == null ? '—' : `${points(s.diff)} point${Math.abs(Math.round(s.diff * 100)) === 1 ? '' : 's'}`} <small>${s.lo == null ? '' : `95% CI ${points(s.lo)} to ${points(s.hi)}`}</small></dd></div>
      <div><dt>Flips</dt><dd id="ab-flips"><span>${s.down} pass → fail</span> <span>${s.up} fail → pass</span></dd></div>
      <div><dt>Groundedness</dt><dd>${delta(s.dg)} <small>mean change</small></dd></div>
      <div><dt>Relevance</dt><dd>${delta(s.dr)} <small>mean change</small></dd></div>
    </dl>
    <p class="ab-how muted">The interval resamples questions 2,000 times (seeded), keeping each question's runs in A and B together, because repeated runs of one question aren't independent. A question passes when all of its runs passed. Scores are the judge's 0–1 groundedness and relevance, averaged over a question's runs.</p>
    <label class="ab-only"><input type="checkbox" id="ab-changed"${only ? html` checked` : ''}> Only questions that changed</label>
    <div class="table-scroll ab-scroll"><table class="ab-table">
      <caption class="sr-only">Each question in A and B: runs passed, and the change in the judge's scores</caption>
      <thead><tr><th scope="col">Question</th><th scope="col">A</th><th scope="col">B</th><th scope="col">Δ ground.</th><th scope="col">Δ relev.</th></tr></thead>
      <tbody id="ab-rows">${rowsHtml(p.rows, only)}</tbody>
    </table></div>`;
}

async function update() {
  const my = ++seq;
  const a = byKey($('#ab-a').value), b = byKey($('#ab-b').value), out = $('#ab-out');
  if (!a || !b) return;
  if (a.set !== b.set) {
    // A different question set is never paired: offer the nearest run of B's set instead.
    const fix = all.find(s => s.set === b.set && s.key !== b.key && s.ran_at <= b.ran_at) || all.find(s => s.set === b.set && s.key !== b.key);
    out.innerHTML = html`<div class="ab-refuse" id="ab-refuse" role="status"><p><strong>These runs use different question sets</strong> (A: ${setLabel(a.set)}, B: ${setLabel(b.set)}), so their pass rates can't be compared. Pick two runs of the same set.</p>
      ${fix ? html`<button type="button" class="btn soft sm" data-pick-a="${fix.key}">Compare B with ${sliceLabel(fix)}</button>` : ''}</div>`;
    current = null;
    return;
  }
  if (a.key === b.key) { out.innerHTML = html`<p class="ab-refuse" id="ab-refuse" role="status">A and B are the same run. Pick two different runs of this set.</p>`; current = null; return; }
  out.setAttribute('aria-busy', 'true');
  if (!current) out.innerHTML = skeleton('Loading the two runs', 4);
  let ra, rb;
  try { [ra, rb] = await Promise.all([loadRun(a.id), loadRun(b.id)]); } catch {
    if (my === seq) { out.removeAttribute('aria-busy'); out.innerHTML = html`<p>Couldn't load these runs right now. Check your connection and try again.</p>`; current = null; }
    return;
  }
  if (my !== seq) return;
  const p = pairRuns({ set: a.set, ...ra.sets[a.set] }, { set: b.set, ...rb.sets[b.set] });
  p.rows.sort(order);
  current = p;
  out.innerHTML = result(a, b, p, summarize(p.rows));
  out.removeAttribute('aria-busy');
}

export async function renderCompare() {
  const el = $('#ab');
  if (el.dataset.done) return;
  let index;
  try { index = await getJson('data/runs_index.json'); } catch { el.innerHTML = html`<p>Couldn't load the eval runs right now. Check your connection and reload.</p>`; return; }
  all = slices(index);
  if (all.length < 2) { el.innerHTML = html`<p>There aren't two eval runs to compare yet.</p>`; return; }
  const d = defaultPair(index) || { a: all[1].key, b: all[0].key };
  // The controls first, then what they do.
  el.innerHTML = html`
    <div class="ab-pick">
      <label class="ab-field"><span>Run A (before)</span><select id="ab-a">${options(d.a)}</select></label>
      <label class="ab-field"><span>Run B (after)</span><select id="ab-b">${options(d.b)}</select></label>
      <button type="button" class="btn soft sm ab-swap" id="ab-swap">Swap A and B</button>
    </div>
    <p class="ab-note">See which questions flipped between two runs of the same question set and how the judge's scores moved. From the committed run logs; nothing runs live. Runs of different sets are never paired, and when a set gained or lost questions between runs, only the questions both have are compared. <a href="#/system-card">Back to the System card</a></p>
    <div id="ab-out" class="ab-out" aria-live="polite">${skeleton('Loading the two runs', 4)}</div>`;
  el.dataset.done = '1';
  $('#ab-a').addEventListener('change', update);
  $('#ab-b').addEventListener('change', update);
  $('#ab-swap').addEventListener('click', () => {
    const a = $('#ab-a').value;
    $('#ab-a').value = $('#ab-b').value;
    $('#ab-b').value = a;
    update();
  });
  el.addEventListener('click', e => {
    const k = e.target.closest('[data-pick-a]')?.dataset.pickA;
    if (k) { $('#ab-a').value = k; update(); }
  });
  el.addEventListener('change', e => {
    if (e.target.id !== 'ab-changed' || !current) return;
    only = e.target.checked;
    $('#ab-rows').innerHTML = rowsHtml(current.rows, only);
  });
  await update();
}
