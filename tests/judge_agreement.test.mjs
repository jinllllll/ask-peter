import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agreementHtml, visitorKappa, k2, AGREEMENT_TEXT, MIN_TRUST } from '../js/judge-agreement.js';
import { validation, withoutExcluded } from '../stats.js';

const AI = { n: 43, kappa: 0.4451612903225806, lo: 0.09154929577464792, hi: 0.7579737335834896 };
// A /api/calibration payload: Beat the Judge calls as a 2x2 table with per-draft tables, and the excluded rounds.
const cal = (cells, excluded) => {
  const items = { a: { pp: cells.pp, pf: 0, fp: 0, ff: 0, n: cells.pp }, b: { pp: 0, pf: cells.pf, fp: cells.fp, ff: cells.ff, n: cells.pf + cells.fp + cells.ff } };
  return { btj: { ...cells, n: cells.pp + cells.pf + cells.fp + cells.ff, items }, btj_excluded: excluded, judged_live: { n: 0, pass: 0 } };
};
const stripTags = s => { let prev; do { prev = s; s = s.replace(/<[^>]*>/g, ''); } while (s !== prev); return s; };
const text = m => stripTags(String(m)).replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

test('visitorKappa: the judge validation report\'s κ and bootstrap CI, without the excluded rounds', () => {
  const c = cal({ pp: 8, pf: 9, fp: 9, ff: 4 });
  const v = visitorKappa(c);
  const want = validation(withoutExcluded(c.btj), c.judged_live, { pp: 0, pf: 0, fp: 0, ff: 0, n: 0 }, { minTrust: MIN_TRUST, clusters: Object.values(c.btj.items) });
  assert.deepEqual(v, { n: 30, kappa: want.kappa, lo: want.klo, hi: want.khi });
  assert.ok(v.kappa < 0 && v.lo < v.kappa && v.kappa < v.hi);
  assert.equal(visitorKappa(cal({ pp: 8, pf: 9, fp: 9, ff: 4 }, { pp: 0, pf: 5, fp: 5, ff: 0, n: 10 })).n, 20, 'excluded rounds are left out');
  assert.deepEqual(visitorKappa({}), { n: 0, kappa: null, lo: null, hi: null });
});

test('agreementHtml: both κ side by side, each with n and its CI, and the not-validated line while n is small', () => {
  const v = visitorKappa(cal({ pp: 8, pf: 9, fp: 9, ff: 4 }));
  const out = text(agreementHtml(AI, v));
  assert.ok(out.includes('Held-out labels, mostly from an AI annotator: κ 0.45 [95% CI 0.09, 0.76] n = 43'), out);
  assert.ok(out.includes(`Site visitors' Pass/Flag calls (live): κ ${k2(v.kappa)} [95% CI ${k2(v.lo)}, ${k2(v.hi)}] n = 30`), out);
  assert.match(k2(v.kappa), /^−0\.\d\d$/, 'a real minus sign');
  assert.ok(out.endsWith("Against visitors' calls the judge isn't validated yet (n is small)."), out);
});

test('agreementHtml: loading, unavailable, no calls, under 20 calls, undefined κ and enough calls', () => {
  const line = AGREEMENT_TEXT.notValidated;
  assert.ok(text(agreementHtml(AI, 'loading')).includes("Site visitors' Pass/Flag calls (live): loading…"));
  assert.ok(!text(agreementHtml(AI, 'loading')).includes(line), 'no claim about n before it is known');
  assert.ok(text(agreementHtml(AI, 'failed')).includes("calls (live): couldn't load right now"));
  assert.ok(text(agreementHtml(AI, { n: 0 })).includes('no calls yet'));
  const few = text(agreementHtml(AI, { n: 12, kappa: 0.1, lo: -0.5, hi: 0.6 }));
  assert.ok(few.includes('not shown below 20 calls (n = 12)') && few.includes(line), few);
  assert.ok(text(agreementHtml(AI, { n: 25, kappa: null })).includes('undefined: every call has the same judge verdict and human call (n = 25)'));
  const many = text(agreementHtml(AI, { n: 80, kappa: 0.5, lo: 0.3, hi: 0.7 }));
  assert.ok(many.includes('κ 0.50 [95% CI 0.30, 0.70] n = 80') && !many.includes(line), many);
  assert.ok(text(agreementHtml(undefined, 'loading')).includes('AI annotator: —'));
});
