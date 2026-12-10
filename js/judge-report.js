import { $, html, fmtN, fmtUsd, f2, pct, MODELS, getJson, skeleton, S } from './core.js';
import { validation as statsValidation, wilson, kappa2x2, withoutExcluded } from '../stats.js';
import { verdictWord, loadBtj, renderLabTally } from './lab.js';
import { agreementHtml, visitorKappa, MIN_TRUST } from './judge-agreement.js';
import { feedbackCounts } from './feedback-model.js';

/* ---------------- labels: Beat the Judge calls and the optional thumbs vote on live answers ---------------- */

const statHtml = (k, v, cls = '') => html`<div class="stat ${cls}"><span>${k}</span><strong>${v}</strong></div>`;
const retentionDays = () => S.cal?.retention_days ?? 60;

export async function postLabel(body) {
  const res = await fetch('/api/label', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const info = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error('http ' + res.status), { status: res.status, info });
  if (info.calibration) { S.cal = info.calibration; showLabelCount(); renderCalibration(); }
  return info;
}

/* ---------------- Judge validation (on the System card): is the judge trustworthy? ---------------- */

// The site-wide report lives on the System card; it renders only while that card is on the page.
const valEl = () => document.getElementById('judge-validation');
function showLabelCount() {
  renderBotStats();
  renderLabTally();
  document.querySelectorAll('.ret-days').forEach(n => { n.textContent = retentionDays(); });
}

const EMPTY = { pp: 0, pf: 0, fp: 0, ff: 0, n: 0 };

export async function loadCalibration(render = true, announce = false) {
  if (render) renderCalibration();
  try {
    S.cal = await getJson('/api/calibration');
    S.calFailed = false;
    document.body.classList.remove('api-offline');
  } catch (e) {
    S.calFailed = true;
    // A server error or no answer at all means the live API is down: say so before anyone asks (a 4xx is not that).
    if (!e.status || e.status >= 500) document.body.classList.add('api-offline');
    renderLabTally();
    renderCalibration({ failed: true });
    return;
  }
  showLabelCount();
  renderCalibration({ announce });
}

// Judge vs. gold labels on the curated Beat the Judge drafts (stand-in labels until Peter labels them himself).
const goldProvisional = () => !S.gold || !/^peter\b/i.test(S.gold.labeled_by || '');
function goldHtml() {
  if (!S.btj || !S.gold) return html`<p class="cal-note muted">Loading the gold set…</p>`;
  const rows = S.gold.items.map(g => ({ g, it: S.btj.find(i => i.id === g.id) })).filter(r => r.it);
  const agree = rows.filter(r => r.it.judge.verdict === r.g.label).length;
  const w = wilson(agree, rows.length);
  const misses = rows.filter(r => r.it.judge.verdict !== r.g.label);
  return html`<p class="cal-note">The judge agrees with the gold labels on <strong>${agree} of ${rows.length}</strong> curated drafts (${pct(w.p)}, Wilson 95% CI ${pct(w.lo)}–${pct(w.hi)}; one label per draft).${goldProvisional() ? ' These are stand-in labels until Peter labels the drafts himself, so this is not a headline number.' : ''}</p>
    ${misses.length ? html`<ul class="cal-note">${misses.map(r => html`<li>“${r.it.question}”: gold ${verdictWord(r.g.label)}, judge ${verdictWord(r.it.judge.verdict)}${r.g.note ? `. ${r.g.note}` : ''}</li>`)}</ul>` : ''}
    <p class="cal-note"><strong>A known calibration finding:</strong> the judge over-flags correct denials. When a question plants a claim, an answer that correctly says there's no record of it still gets flagged, because the rubric counts any mention of a planted claim. Those drafts stay in the set as probes.</p>`;
}

// The System card's "Visitor feedback" counts: live from /api/calibration, with "accepted" from the generated card. A
// skeleton while it loads; without the API, a quiet note and the generated count alone.
function renderFeedbackCounts(failed) {
  const el = document.getElementById('sc-feedback-counts');
  if (!el) return;
  const lines = feedbackCounts(S.cal, S.feedbackAccepted);
  const list = xs => html`<ul class="sc-counts">${xs.map(l => html`<li data-key="${l.key}"><span class="sc-counts-k">${l.label}</span> <strong>${l.value}</strong></li>`)}</ul>`;
  if (S.cal) el.innerHTML = list(lines);
  else if (failed) el.innerHTML = html`<p class="muted">Live counts aren't available right now.</p>${list(lines.filter(l => l.key === 'accepted'))}`;
  else el.innerHTML = skeleton('Loading the feedback counts', 2);
}

// The System card's Judge section: visitors' κ next to the AI annotator's (js/judge-agreement.js).
function renderAgreement(failed) {
  const el = document.getElementById('sc-agreement');
  if (el) el.innerHTML = agreementHtml(S.judgeKappa, S.cal ? visitorKappa(S.cal) : failed ? 'failed' : 'loading');
}

export function renderCalibration({ failed = false, announce = false } = {}) {
  renderAgreement(failed);
  renderFeedbackCounts(failed);
  const calEl = valEl();
  if (!calEl) return;
  const hadFocus = calEl.contains(document.activeElement);
  if (!S.gold) getJson('data/gold.json').then(g => { S.gold = g; return loadBtj(); }).then(() => S.cal && renderCalibration()).catch(() => {});
  if (!S.cal) {
    calEl.innerHTML = failed
      ? html`<div class="empty"><p>Couldn't load the judge report right now.</p><button type="button" class="btn soft sm" data-act="refresh">Try again</button></div>`
      : skeleton('Loading the judge report', 4);
  } else {
    // Calls in rounds that look like random clicking are left out (api/src/labels.js roundExcluded).
    const all = S.cal.btj || EMPTY, c = withoutExcluded(all, S.cal.btj_excluded), r = S.cal.btj_rounds;
    const v = statsValidation(c, S.cal.judged_live, EMPTY, { minTrust: MIN_TRUST, clusters: Object.values(c.items || {}) });
    const kappaTxt = v.kappa === null || v.kappa === undefined ? '—' : html`${f2(v.kappa)} <small>[${f2(v.klo)}, ${f2(v.khi)}]</small>`;
    const warn = !c.n
      ? html`<p class="caveat strong">No visitor calls yet. Play <a href="#/lab">Beat the Judge</a>: make your call on a real draft, then see the judge's.</p>`
      : c.n < 20 ? html`<p class="caveat strong">Not enough visitor calls yet (n = ${fmtN(c.n)}). Agreement and κ appear from 20 calls; trust them from about ${MIN_TRUST}.</p>`
      : c.n < MIN_TRUST
        ? html`<p class="caveat strong"><strong>Too few calls to trust yet: n = ${fmtN(c.n)}.</strong> Arize recommends 50–100 human labels before trusting a judge's agreement numbers. Until then, treat every number below as an anecdote.</p>`
        : c.n < 100 ? html`<p class="caveat">n = ${fmtN(c.n)}: enough for a first read, not yet for fine distinctions (aim for 100+).</p>` : '';
    const fb = S.cal.feedback || { up: 0, down: 0 };
    calEl.innerHTML = html`
      <article class="run cal">
        <header class="tx-head">
          <div class="tx-title">
            <span class="run-id"><span class="pill"><span class="pdot"></span>Judge</span> <span class="m-judge">${MODELS.judge}</span> vs. human calls</span>
          </div>
          <div class="tx-actions"><button type="button" class="btn soft sm" data-act="refresh">Refresh</button></div>
        </header>
        <p class="mode-note">On <a href="#/lab">Beat the Judge</a>, visitors call real drafts (some the judge passed, some it flagged) before seeing the verdict. Treating those calls as the reference shows how far to trust the judge. One call per visitor per draft per day.</p>
        <h4 class="tx-section"><span class="pill" aria-hidden="true">Visitors</span> Judge vs. visitor calls</h4>
        ${warn}
        ${r ? excludedHtml(r, all, c) : ''}
        ${c.n < 20 ? '' : html`<div class="stats cal-stats">
          ${statHtml('human calls (n)', fmtN(c.n))}
          ${statHtml('agreement', c.n ? html`${pct(v.po)} <small>of ${fmtN(c.n)}</small>` : '—')}
          ${statHtml(html`Cohen's κ <small>95% CI, n = ${fmtN(c.n)}</small>`, kappaTxt, 'wide')}
          ${statHtml(html`TPR <small>judge passes what humans pass</small>`, v.tpr == null ? '—' : html`${pct(v.tpr)} <small>${fmtN(c.pp)}/${fmtN(v.m1)}</small>`)}
          ${statHtml(html`TNR <small>judge flags what humans flag</small>`, v.tnr == null ? '—' : html`${pct(v.tnr)} <small>${fmtN(c.ff)}/${fmtN(v.m0)}</small>`)}
        </div>`}
        ${c.n >= 20 && v.kappa === null ? html`<p class="cal-note">κ is undefined while every call has the same judge verdict and the same human call: there is no variation to correct for chance.</p>` : ''}
        ${c.n < 20 ? '' : html`<table class="cm">
          <caption>Confusion matrix, ${fmtN(c.n)} calls</caption>
          <thead><tr><td></td><th scope="col">Human: pass</th><th scope="col">Human: flag</th></tr></thead>
          <tbody>
            <tr><th scope="row">Judge: pass</th><td class="on-diag">${fmtN(c.pp)}</td><td class="off-diag">${fmtN(c.pf)}</td></tr>
            <tr><th scope="row">Judge: flag</th><td class="off-diag">${fmtN(c.fp)}</td><td class="on-diag">${fmtN(c.ff)}</td></tr>
          </tbody>
        </table>`}
        <p class="cal-note">κ corrects agreement for chance (1 = perfect, 0 = chance). Its interval is a seeded bootstrap that resamples drafts and then the calls on them (calls on the same draft aren't independent), with a small smoothing prior so it isn't zero-width at 100% agreement. Live answers get an optional 👍/👎 instead (${fmtN(fb.up)} up, ${fmtN(fb.down)} down so far; more under Visitor feedback), not counted here.</p>
        <h4 class="tx-section"><span class="pill" aria-hidden="true">Gold</span> Judge vs. gold labels${goldProvisional() ? html` <small>(stand-in labels)</small>` : ''}</h4>
        ${goldHtml()}
        <p class="cal-note">Call rows are deleted about <span class="ret-days">${retentionDays()}</span> days after they're saved; these counts are kept, without any text. <button type="button" class="linkish" data-open="privacy">Privacy</button></p>
      </article>`;
    if (failed) $('#cal-status').textContent = "Couldn't refresh; showing the last numbers.";
    else if (announce) $('#cal-status').textContent = `Judge report updated: ${fmtN(c.n)} human call${c.n === 1 ? '' : 's'}.`;
  }
  calEl.querySelector('[data-act="refresh"]')?.addEventListener('click', () => loadCalibration(true, true));
  if (hadFocus) calEl.querySelector('[data-act="refresh"]')?.focus();
}

// One short line on the rounds left out, with what agreement and κ would be with them.
function excludedHtml(r, all, kept) {
  const with_ = kappa2x2(all), xn = all.n - kept.n;
  return html`<p class="cal-note">Rounds where a visitor matched the judge on ≤${r.max_matched} of ${r.size} are excluded as likely random clicking: ${r.complete ? `${fmtN(r.excluded)} of ${fmtN(r.complete)} complete rounds so far` : 'none so far'}${xn > 0 ? `, ${fmtN(xn)} calls (with them: agreement ${pct(with_.po)}, κ ${with_.kappa == null ? '—' : f2(with_.kappa)})` : ''}.</p>`;
}

/* ---------------- this site's own numbers (trace panel and system card) ---------------- */

export function botStatsText() {
  const ev = S.stats?.evals;
  if (!ev) return '';
  const day = new Date(ev.ran_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  // The headline held-out set (v3), with its question-clustered interval: not the pooled rate over every set.
  const b = ev.pass_rates_clustered?.heldout_v3;
  const runs = b ? `held-out questions ${fmtN(b.passed)}/${fmtN(b.runs)} runs passed (${pct(b.p)}, 95% CI ${pct(b.lo)}–${pct(b.hi)} over ${fmtN(b.questions)} questions)` : `${ev.passed}/${ev.runs} runs passed`;
  return `Last eval run (${day}${ev.judge_version ? `, judge ${ev.judge_version}` : ''}): ${runs} · median cost ${fmtUsd(ev.median_usd)} per answer · p95 ${ev.p95_seconds.toFixed(1)} s to a judged answer, measured in the eval harness`;
}
export function renderBotStats() {
  const el = $('#bot-stats');
  if (!el) return;
  const text = botStatsText();
  // The human-call count stays hidden until it's big enough to mean something.
  const n = S.cal?.btj?.n || 0;
  el.innerHTML = text ? html`${text}${n >= MIN_TRUST ? html` · <a href="#/judge">${fmtN(n)} human calls on the judge</a>` : ''}. <a href="#/system-card">System card</a>` : '';
}
