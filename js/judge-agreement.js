// The judge's agreement on the System card, side by side: κ against the held-out labels that promoted it (mostly an AI
// annotator; from data/system_card.json) and κ against site visitors' Beat the Judge calls (live, from /api/calibration,
// computed exactly as the judge validation report computes it). Pure: no DOM, so it can be unit-tested in Node.
import { html } from './html.js';
import { validation, withoutExcluded } from '../stats.js';

export const MIN_TRUST = 50;   // Arize's guidance: 50-100 human labels before trusting a judge's agreement numbers.
export const MIN_SHOWN = 20;   // the validation report shows κ from 20 calls
const EMPTY = { pp: 0, pf: 0, fp: 0, ff: 0, n: 0 };

export const AGREEMENT_TEXT = {
  title: 'Who agrees with the judge',
  ai: 'Held-out labels, mostly from an AI annotator',
  visitors: "Site visitors' Pass/Flag calls (live)",
  loading: 'loading…',
  failed: "couldn't load right now",
  none: 'no calls yet',
  few: n => `not shown below ${MIN_SHOWN} calls (n = ${n})`,
  undefinedKappa: n => `undefined: every call has the same judge verdict and human call (n = ${n})`,
  notValidated: "Against visitors' calls the judge isn't validated yet (n is small).",
};

/** κ against visitors' calls from a /api/calibration payload: { n, kappa, lo, hi }, excluding random-clicking rounds. */
export function visitorKappa(cal) {
  const c = withoutExcluded(cal?.btj || EMPTY, cal?.btj_excluded);
  if (!c.n) return { n: 0, kappa: null, lo: null, hi: null };
  const v = validation(c, cal?.judged_live, EMPTY, { minTrust: MIN_TRUST, clusters: Object.values(c.items || {}) });
  return { n: c.n, kappa: v.kappa ?? null, lo: v.klo ?? null, hi: v.khi ?? null };
}

// A real minus sign, two decimals.
export const k2 = x => (x == null ? '—' : x.toFixed(2).replace(/^-/, '−'));
const kappaWithCi = k => html`κ ${k2(k.kappa)} <small>[95% CI ${k2(k.lo)}, ${k2(k.hi)}]</small> <small>n = ${k.n}</small>`;

/** Visitors' side as text: 'loading' | 'failed' | { n, kappa, lo, hi }. */
function visitorPart(v) {
  if (v === 'loading') return AGREEMENT_TEXT.loading;
  if (v === 'failed' || !v) return AGREEMENT_TEXT.failed;
  if (!v.n) return AGREEMENT_TEXT.none;
  if (v.n < MIN_SHOWN) return AGREEMENT_TEXT.few(v.n);
  if (v.kappa == null) return AGREEMENT_TEXT.undefinedKappa(v.n);
  return kappaWithCi(v);
}

/** `ai`: { kappa, lo, hi, n } from the card; `visitor`: 'loading' | 'failed' | visitorKappa(...). */
export function agreementHtml(ai, visitor) {
  const small = visitor && typeof visitor === 'object' && visitor.n < MIN_TRUST;
  return html`<p class="sc-agree-h"><strong>${AGREEMENT_TEXT.title}</strong></p>
    <ul class="sc-agree">
      <li><span>${AGREEMENT_TEXT.ai}:</span> ${ai?.kappa == null ? '—' : kappaWithCi(ai)}</li>
      <li><span>${AGREEMENT_TEXT.visitors}:</span> ${visitorPart(visitor)}</li>
    </ul>
    ${small ? html`<p class="sc-disclosure">${AGREEMENT_TEXT.notValidated}</p>` : ''}`;
}
