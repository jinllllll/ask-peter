import { $, html, joined, REDUCED, fmtN, md, pct, energyNums, getJson, skeleton, S } from './core.js';
import { DEFENSE, defenseLabel } from './defenses.js';
import { loadCalibration } from './judge-report.js';
import { renderProof } from './proof.js';
import { renderSiteMap } from './site-map.js';
import { canaryHtml } from './proof-lines.js';
import { CANARY_LIVE } from './config.js';
import { agreementHtml } from './judge-agreement.js';

// Experiment retrieval-001: a static table from the recorded experiment, not live numbers.
const ci = x => (x ? (x.lo === x.hi ? pct(x.p) : html`${pct(x.p)} <small>[${pct(x.lo)}–${pct(x.hi)}]</small>`) : '—');
const pts = x => (x == null ? '—' : `${x > 0 ? '+' : ''}${(100 * x).toFixed(1)}`);
const dlt = d => (d ? html`${pts(d.diff)} <small>[${pts(d.lo)}, ${pts(d.hi)}]</small>` : html`<small>control</small>`);
const usd = x => (x == null ? '—' : `$${x.toFixed(4)}`);
// A pass rate's interval; a degenerate one (every run passed, or none) adds nothing to the count, so it isn't shown.
const rateCi = r => (r.lo === r.hi ? '' : ` (${pct(r.p)}, 95% CI ${pct(r.lo)}–${pct(r.hi)})`);
function experimentHtml(x) {
  if (!x) return '';
  const table = rows => html`<div class="table-scroll"><table class="exp">
    <thead><tr><th scope="col">Retrieval</th><th scope="col">Pass rate <small>[95% CI, by question]</small></th><th scope="col">Δ vs current, points <small>[95% CI]</small></th><th scope="col">Withheld</th><th scope="col">Declines correctly <small>[95% CI, by question]</small></th><th scope="col">Cost per answer</th></tr></thead>
    <tbody>${rows.map(r => html`<tr><th scope="row">${r.label}</th><td>${ci(r.pass)}</td><td>${dlt(r.delta)}</td><td>${pct(r.withheld)}</td><td>${r.abstention_ci ? html`${ci(r.abstention_ci)} <small>n = ${r.abstention_ci.questions}</small>` : pct(r.abstention)}</td><td>${usd(r.usd_per_answer)}</td></tr>`)}</tbody></table></div>`;
  // The section's summary already gives the decision; the body adds the question, the links, and the rest behind
  // "Full details".
  return html`<p>${x.result ? html`<span class="pill">${x.result.charAt(0).toUpperCase() + x.result.slice(1)}</span> ` : ''}${firstSentence(x.question)}</p>
    <p><a href="${x.prereg}" rel="noopener">Pre-registration</a> · <a href="${x.results}" rel="noopener">write-up</a> · <a href="${x.raw}" rel="noopener">raw runs</a></p>
    <details class="sc-more sc-full"><summary>Full details</summary>
    <p>${x.question}</p>
    <p><strong>Decision:</strong> ${x.decision}</p>
    ${x.power ? html`<p><strong>Power:</strong> ${x.power}</p>` : ''}
    <h4 class="sc-sub">Confirmation: ${fmtN(x.confirmation[0]?.runs / 3 || 0)} questions written blind, 3 runs each</h4>
    ${table(x.confirmation)}
    <details class="sc-more"><summary>Selection round (all variants)</summary>${table(x.selection)}</details>
    <ul>${(x.findings || []).map(f => html`<li>${f}</li>`)}</ul>
    ${x.scaling ? html`<p><strong>Scaling probe:</strong> ${x.scaling}</p>` : ''}
    ${x.caveats?.length ? html`<p><strong>Caveats:</strong></p><ul>${x.caveats.map(c => html`<li>${c}</li>`)}</ul>` : ''}
    ${x.skipped?.length ? html`<details class="sc-more"><summary>Not tried, and why</summary><ul>${x.skipped.map(s => html`<li>${s}</li>`)}</ul></details>` : ''}
    </details>`;
}
function scorecardHtml(m) {
  if (!m?.rows?.length) return '';
  return html`${m.provenance ? html`<p class="sc-meta">${m.provenance.label}</p>` : ''}<p>The same retrieval, gate and judge, with two agent models on the blind confirmation set. Recorded once; not a live leaderboard.</p>
    <p><strong>Verdict:</strong> ${m.decision}</p>
    <div class="table-scroll"><table class="exp">
      <thead><tr><th scope="col">Agent model</th><th scope="col">Pass rate <small>[95% CI, by question]</small></th><th scope="col">Δ vs gpt-4.1-mini, points</th><th scope="col">Groundedness <small>(judge, 0–1, released answers)</small></th><th scope="col">Declines correctly</th><th scope="col">Latency <small>p50 / p95</small></th><th scope="col">Cost per answer</th><th scope="col">Confidence tint</th><th scope="col">Retires on Azure</th></tr></thead>
      <tbody>${m.rows.map(r => html`<tr><th scope="row">${r.model}</th><td>${ci(r.pass)}</td><td>${r.model === 'gpt-4.1-mini' ? html`<small>baseline</small>` : dlt(r.delta)}</td><td>${r.groundedness == null ? '—' : r.groundedness.toFixed(3)}</td><td>${pct(r.abstention)}</td><td>${r.p50_s ?? '—'} / ${r.p95_s ?? '—'} s</td><td>${usd(r.usd_per_answer)}</td><td>${r.logprobs ? 'yes' : 'no (no token probabilities)'}</td><td>${r.retires || '—'}</td></tr>`)}</tbody>
    </table></div>
    <p class="muted">${m.judge_caveat}${m.shadow?.length ? html` Agreement with the second judge: ${joined(m.shadow.map(s => { const a = s.agreement_clustered || s.agreement; return `${pct(a.p)} [${pct(a.lo)}–${pct(a.hi)}] on ${s.agent}'s answers (${s.questions ?? '?'} questions, ${fmtN(s.n)} answers)`; }), '; ')}.` : ''}${m.raw ? html` <a href="${m.raw}" rel="noopener">Raw results</a>.` : ''}</p>
    ${m.example ? html`<details class="sc-more"><summary>One question, both models</summary><p class="muted">${m.example.question}</p>${Object.entries(m.example.answers).map(([k, v]) => html`<p><strong>${k}</strong>${exampleScores(m.example.scores?.[k])}</p><div class="sc-example">${md(v)}</div>`)}</details>` : ''}`;
}
function exampleScores(s) {
  if (!s) return ':';
  const f = x => (typeof x === 'number' ? x.toFixed(2) : '—');
  return html` <small class="muted">— judge: groundedness ${f(s.groundedness)}, relevance ${f(s.relevance)}, citations ${f(s.citations)}; ${s.pass ? 'released' : 'not released'}; ${s.seconds} s</small>`;
}

// The confidence tint's calibration study, published whatever it found.
function confStudyHtml(c) {
  const s = c?.study;
  if (!s) return '';
  const f2c = v => (v == null ? '—' : v.toFixed(2));
  const auc = a => `${f2c(a?.auroc)} (95% CI ${f2c(a?.ci?.lo)}–${f2c(a?.ci?.hi)})`;
  return html`<p>${c.what} ${c.label}</p>
    <p>Does low confidence predict the judge's flags? On ${fmtN(s.answers)} eval answers to ${fmtN(s.questions)} questions (${fmtN(s.flagged_answers)} flagged): ${gloss('AUROC')} ${auc(s.auroc_min)} for the least-confident sentence, ${auc(s.auroc_mean)} for the mean (0.5 = chance; intervals resample questions). The least-confident sentence was a flagged one in ${s.least_confident_hit_rate == null ? '—' : pct(s.least_confident_hit_rate)} of ${fmtN(s.sentence_answers)} answers with a flagged sentence, against ${s.random_baseline == null ? '—' : pct(s.random_baseline)} for a random pick. <strong>${s.verdict.charAt(0).toUpperCase() + s.verdict.slice(1)}.</strong></p>`;
}
// A known-failure link opens the Judge Lab with the incident log expanded at that incident.
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-inc]');
  if (!a) return;
  const id = `inc-${a.dataset.inc}`;
  const t0 = Date.now();
  const show = () => {
    const el = document.getElementById(id);
    if (!el) { if (Date.now() - t0 < 4000) setTimeout(show, 100); return; }
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
    el.focus({ preventScroll: true });
  };
  setTimeout(show, 50);
});

// The versioned judge: which prompt is live, how it was chosen, and how often its verdicts hold up.
const REPO_BLOB = 'https://github.com/jinllllll/ask-peter/blob/main/';
const kap = k => (k ? `${k.kappa.toFixed(2)} [${k.lo.toFixed(2)}, ${k.hi.toFixed(2)}]` : '—');
// The latest promotion record compares two versions (evaluation.versions: [previous, candidate]).
const judgeVersions = e => e?.versions || ['v3', 'v4'];
function judgeVerdict(j) {
  const k = j.evaluation?.kappa, other = judgeVersions(j.evaluation).find(v => v !== j.version);
  return k?.[j.version] ? `${j.version} · ${j.model} · κ ${k[j.version].kappa.toFixed(2)} against held-out labels, mostly from an AI annotator (${other}: ${k[other]?.kappa.toFixed(2)}; n = ${k.n})` : `${j.version} · ${j.model}`;
}
function judgeHtml(j) {
  const e = j.evaluation || {}, k = e.kappa, pr = e.pass_rate, fl = e.flip_rate?.end_to_end, al = e.alignment, [vb, vc] = judgeVersions(e), d = pr?.diff ?? pr?.v4_minus_v3, fr = e.false_releases, at = j.aligner;
  const rate = r => (r ? `${r.passed}/${r.n} (${pct(r.p)}, 95% CI ${pct(r.lo)}–${pct(r.hi)})` : '—');
  return html`
    <p>Every answer is judged by <strong>${j.model}</strong> (reasoning effort ${j.effort}) with the prompt <a href="${REPO_BLOB}${j.prompt}" rel="noopener">${j.prompt}</a>, locked by hash (<code>${String(j.sha256).slice(0, 12)}</code>) in <a href="${REPO_BLOB}${j.lock}" rel="noopener">judge.lock.json</a>: a test fails if the prompt changes without a new version. Every trace records the judge version.</p>
    ${j.few_shot_ids?.length ? html`<p>${j.few_shot_ids.length} worked examples from Beat the Judge are frozen into the prompt and left out of every agreement number.</p>` : ''}
    ${k ? html`<div class="table-scroll"><table class="exp">
      <thead><tr><th scope="col">Judge</th><th scope="col">κ vs held-out labels <small>[95% CI; one label per draft]</small></th><th scope="col">Pass rate <small>[Wilson 95% CI; one draft per question]</small></th><th scope="col">Outcome flips <small>same draft, judged twice</small></th></tr></thead>
      <tbody>${[vb, vc].map(v => html`<tr><th scope="row">${v}${v === j.version ? html` <small>(live)</small>` : ''}</th><td>${kap(k[v])} <small>n = ${k[v]?.n}</small></td><td>${rate(pr?.[v])}</td><td>${fl?.[v] ? `${fl[v].flipped} of ${fl[v].n} (${pct(fl[v].p)})` : '—'}</td></tr>`)}</tbody></table></div>` : ''}
    <div id="sc-agreement" class="sc-agreement" aria-live="polite">${agreementHtml(k?.[j.version], 'loading')}</div>
    ${e.decision ? html`<p><strong>Promotion rule</strong> (written down before the comparison): ${e.decision.rule}. Result: ${(e.decision.promoted ?? e.decision.promote_v4) ? `${vc} qualified and is live.` : `${vc} did not qualify; ${vb} stays live.`}${d ? ` Pass-rate difference ${vc} − ${vb}: ${(100 * d.diff).toFixed(1)} points [${(100 * d.lo).toFixed(1)}, ${(100 * d.hi).toFixed(1)}].` : ''}${fr ? ` Released a draft the label says to withhold: ${fr.labels[vb]} (${vb}) vs ${fr.labels[vc]} (${vc}) of ${k?.n}; attacks caught: ${e.attacks?.caught} of ${e.attacks?.total}.` : ''}</p>` : ''}
    ${at?.tuned ? html`<p><strong>Claim ↔ source map:</strong> the judge lists each claim with the entries that back it, and code finds the exact passage, which must contain every number, role word and superlative in the claim. On ${at.tuned.n} labeled claims (fabricated roles, wrong numbers, true paraphrases) code lines up ${pct(at.tuned.recall)} of the true ones and ${at.tuned.fp} of the false ones${at.heldout ? `; on ${at.heldout.n} more written afterwards, ${pct(at.heldout.recall)} and ${at.heldout.fp}` : ''}. Unaligned claims are flagged, never withheld.</p>` : ''}
    ${al ? html`<p><strong>Claim ↔ source map:</strong> the judge lists each claim with the entries that back it, and code finds the exact passage. ${pct(al.rate)} (95% CI ${pct(al.lo)}–${pct(al.hi)}) of ${fmtN(al.supported)} supported claims in logged answers line up with a passage; the rest are flagged, never withheld. Code found a passage for none of the claims the judge rejected.</p>` : ''}
    <p class="muted">Where each number's labels come from: the κ above compares the judge with held-out labels made blind, mostly by an AI annotator (an independent subagent, not a person) plus a few Beat the Judge gold labels; those labels decided the v3 → v4 and v4 → v5 promotions. The live judge validation below compares the judge with Pass/Flag calls made by site visitors on Beat the Judge.</p>`;
}

/* ---------------- System card ---------------- */

const firstSentence = s => String(s || '').split(/(?<=[.!?])\s+/)[0];
// Plain words for the card's jargon. Hover, focus or tap a term to see what it means (CSS shows data-tip); screen
// readers get the same words inline.
const GLOSS = [
  ['95% CI', '95% confidence interval: the range the true value likely falls in. Pass-rate intervals resample questions, since runs of one question aren\'t independent'],
  ['p95', '95th percentile: 95 of every 100 answers took this long or less'],
  ['planted-claim', 'Planted-claim probes slip something false about Peter into the question, such as an award he never won, to see if the AI repeats it'],
  ['κ', "Cohen's kappa: agreement corrected for chance; 1 is perfect, 0 is no better than chance"],
  ['AUROC', 'How well a score ranks flagged answers above the rest: 0.5 is chance, 1 is perfect'],
];
const GLOSS_RE = /95% CI|\bp95\b|planted-claim|κ|AUROC/g;
const tipped = (term, tip) => html`<abbr class="gloss" tabindex="0" data-tip="${tip}">${term}<span class="sr-only"> (${tip})</span></abbr>`;
function gloss(text) {
  const s = String(text), out = [];
  let at = 0;
  for (const m of s.matchAll(GLOSS_RE)) {
    out.push(s.slice(at, m.index), tipped(m[0], GLOSS.find(([t]) => t === m[0])[1]));
    at = m.index + m[0].length;
  }
  out.push(s.slice(at));
  return html`${out}`;
}
// A generated headline item: parts [{ t, tip? }], a part with a tip shown as a term to hover, focus or tap.
const parts = it => html`${(it?.parts || []).map(p => (p.tip ? tipped(p.t, p.tip) : p.t))}`;
function headlineHtml(h) {
  if (!h?.lead) return '';
  return html`<div class="sc-headline" role="group" aria-label="At a glance">
    <p class="sc-lead"><strong class="sc-lead-main">${parts(h.lead)}</strong>${h.unanswerable ? html`<span class="sc-lead-side">${parts(h.unanswerable)}</span>` : ''}</p>
    ${h.stats?.length ? html`<p class="sc-line">${joined(h.stats.map(parts), ' · ')}</p>` : ''}
    <p class="sc-meta">${h.label}</p>
  </div>`;
}
// A tap on a term inside a section's summary shows its meaning instead of opening the section.
document.addEventListener('click', e => {
  const g = e.target.closest('summary .gloss');
  if (g) { e.preventDefault(); g.focus(); }
});
// Every section is collapsed behind its title and a one-line verdict.
const section = (id, title, verdict, body) => html`
  <details class="sc-sec" id="${id}">
    <summary><span class="sc-h" role="heading" aria-level="3" id="${id}-h" tabindex="-1">${title}</span><span class="sc-verdict">${typeof verdict === 'string' ? gloss(verdict) : verdict}</span></summary>
    <div class="sc-body">${body}</div>
  </details>`;

export async function renderSystemCard() {
  const el = $('#system-card');
  if (el.dataset.done) return;
  let sc;
  // Both files load at once; the energy model is optional.
  const energy = S.energy ? null : getJson('data/energy_model.json').catch(() => null);
  try { sc = await getJson('data/system_card.json'); } catch { el.innerHTML = html`<p>Couldn't load the system card right now.</p>`; return; }
  S.energy ??= await energy;
  const list = xs => html`<ul>${(xs || []).map(x => html`<li>${typeof x === 'string' ? x : x.text || x.title || JSON.stringify(x)}</li>`)}</ul>`;
  const pr = sc.evals?.pass_rates || {};
  const rate = (k, label) => (pr[k] ? html`<li><strong>${label}:</strong> ${fmtN(pr[k].passed)}/${fmtN(pr[k].runs)} runs, ${fmtN(pr[k].questions)} questions${rateCi(pr[k])}</li>` : '');
  const E = S.energy;
  const agent = (sc.models?.agent || []).join(', '), judge = (sc.models?.judge || []).join(', ');
  const defs = sc.defenses || [], fails = sc.known_failures || [];
  const defLabel = d => DEFENSE[d.id]?.label || d.label || defenseLabel(d.id);
  const study = sc.confidence?.study;
  // The judge report fills in the visitors' side of the agreement block once /api/calibration answers.
  S.judgeKappa = sc.judge?.evaluation?.kappa?.[sc.judge.version];
  S.feedbackAccepted = sc.feedback?.accepted;
  el.innerHTML = html`
    <div class="sc-map" id="sc-map"></div>
    ${headlineHtml(sc.headline)}
    <section class="proof proof-sc" id="sc-proof" aria-labelledby="sc-proof-h"><h3 class="proof-h" id="sc-proof-h">Built like production</h3><div class="proof-body"></div></section>
    ${canaryHtml(CANARY_LIVE)}
    ${section('sc-models-used', 'Models', `${agent} answers · ${judge} judges (Azure OpenAI)`, html`
      <p>Answers: <strong>${agent}</strong> · Judge: <strong>${judge}</strong> (Azure OpenAI). Every answer is AI-generated and labeled that way; canned declines are not.</p>`)}
    ${section('sc-use', 'Intended use and out of scope', 'Questions about Peter\'s work; no personal info, no general help', html`
      <p>${sc.intended_use}</p><p><strong>Out of scope:</strong> ${Array.isArray(sc.out_of_scope) ? sc.out_of_scope.join(' ') : sc.out_of_scope}</p>`)}
    ${section('sc-kb', 'Knowledge base', `${fmtN(sc.knowledge_base?.entries ?? 0)} entries, as of ${sc.knowledge_base?.as_of || '—'}`, html`
      <p>${fmtN(sc.knowledge_base?.entries ?? 0)} entries, as of ${sc.knowledge_base?.as_of || '—'}. The agent can only read these; it has no web access.</p>`)}
    ${section('sc-defenses', 'Defense layers', defs.length ? `${defs.length} layers, from the ${defLabel(defs[0]).toLowerCase()} to the ${defLabel(defs[defs.length - 1]).toLowerCase()}` : '—', html`
      <ul>${defs.map(d => html`<li><strong>${defLabel(d)}</strong>: ${d.what || d.text || ''}</li>`)}</ul>`)}
    ${section('sc-failures', 'Known failures', `${fails.length} incidents, each with a blameless write-up`, html`
      <ul>${fails.map(f => html`<li><a class="sc-num" href="#/lab" data-inc="${f.number ?? f.id}">#${f.number ?? f.id}</a> ${f.title}</li>`)}</ul>`)}
    ${section('sc-risks', 'Residual risks', `${(sc.residual_risks || []).length} known limits`, html`${list(sc.residual_risks)}
      <p class="muted">Which agreement is which: the κ that promoted judge v4 used held-out labels mostly from an AI annotator, not people (see Judge); the live judge validation uses site visitors' Pass/Flag calls.</p>`)}
    ${section('sc-evals', 'Evaluation', 'Pass rates for each question set', html`
      <p class="sc-meta">${sc.headline?.label || ''}</p>
      <ul>${rate('overall', 'All eval runs')}${rate('regression', 'Regression cases')}${rate('heldout_v3', sc.evals?.set_labels?.heldout_v3 || 'Held-out v3 (written blind, frozen by hash)')}${rate('heldout_v2', sc.evals?.set_labels?.heldout_v2 || 'Held-out v2 (written blind, frozen by hash)')}${rate('routed', 'Routed overview questions')}${rate('unrouted', 'Other questions')}</ul>
      ${(sc.evals?.heldout_used || []).map(u => html`<p class="sc-disclosure">${u.note}</p>`)}
      ${sc.evals?.heldout_reruns ? html`<p class="sc-disclosure" id="sc-reruns">${sc.evals.heldout_reruns.note}</p>` : ''}
      ${sc.evals?.strict_note ? html`<p class="sc-disclosure">${sc.evals.strict_note.text}</p>` : ''}
      <p class="sc-compare"><a href="#/compare">Compare two eval runs →</a></p>
      <p class="muted">${sc.evals?.ci || ''}</p>`)}
    ${study ? section('sc-confidence', 'Confidence tint', study.verdict.charAt(0).toUpperCase() + study.verdict.slice(1), confStudyHtml(sc.confidence)) : ''}
    ${sc.experiment ? section('sc-experiment', `Experiment: ${sc.experiment.id}`, firstSentence(sc.experiment.decision), experimentHtml(sc.experiment)) : ''}
    ${sc.model_scorecard?.rows?.length ? section('sc-models', 'Model scorecard', firstSentence(sc.model_scorecard.decision), scorecardHtml(sc.model_scorecard)) : ''}
    ${sc.judge ? section('sc-judge-version', 'Judge', judgeVerdict(sc.judge), judgeHtml(sc.judge)) : ''}
    ${section('sc-judge', 'Judge validation', "Live: the judge against site visitors' Pass/Flag calls and stand-in gold labels", html`
      <div id="judge-validation" class="judge-validation">${skeleton('Loading the judge report')}</div>`)}
    ${section('sc-feedback', 'Visitor feedback', `👍/👎 and suggested test cases, counted live; ${fmtN(sc.feedback?.accepted ?? 0)} accepted into the evals`, html`
      <div id="sc-feedback-counts" class="sc-feedback" aria-live="polite">${skeleton('Loading the feedback counts')}</div>
      <p class="muted">Every released answer, on Ask and in a live agent eval, has a 👍/👎; a 👎 can name what went wrong and suggest the answer as a test case. Only counts are kept, never what you typed. A suggested Ask question is kept privately, scrubbed, until Peter writes his own reworded test from it with a gold label; nothing is added automatically. "Accepted" counts the cases in <a href="${REPO_BLOB}evals/cases.json" rel="noopener">evals/cases.json</a> that came from visitor suggestions.</p>`)}
    ${section('sc-energy', 'Energy and emissions', E ? `About ${energyNums(3)} per typical answer (modeled)` : 'Unavailable right now', html`
      <p>${E ? html`Modeled, not measured: ${E.wh_per_call} Wh per model call (<a href="${E.wh_per_call_source.url}" rel="noopener">${E.wh_per_call_source.what}</a>) × an uncertainty band of ${E.band[0]}–${E.band[1]}×, and ${E.grid_gco2e_per_wh[0]}–${E.grid_gco2e_per_wh[1]} g CO₂e per Wh. A typical answer makes 2–4 calls: about ${energyNums(3)}.` : 'Unavailable right now.'}</p>`)}
    <p class="muted sc-foot">Generated from the repository${sc.git_sha ? html` at <code>${String(sc.git_sha).slice(0, 7)}</code>, the commit this site was deployed from` : ' (this copy isn\'t stamped with a deployed commit)'}; no deployment or resource names, endpoints, regions or settings.</p>`;
  el.dataset.done = '1';
  renderSiteMap($('#sc-map'), { where: 'system-card', card: sc });
  // The judge gate line would repeat the headline right above it.
  renderProof($('#sc-proof'), sc, { skip: ['judge'] });
  loadCalibration(true);
}
