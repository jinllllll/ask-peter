// The fit check's view (js/fit-render.js): the table, the Honest gaps block (always there), the stamp, the plain-text
// copy and the print layout, rendered in Node. No score or percentage can appear in any of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc } from '../js/html.js';
import { fitTableHtml, gapsHtml, fitPlainText, fitPrintHtml, stampText, fmtDay, tidyJd, gapsOf, GAPS_NONE, GAPS_H, NOT_EVIDENCED_TEXT, DISCLAIMER, JD_MAX } from '../js/fit-render.js';

const RESULT = {
  rows: [
    { n: 1, requirement: 'Experience building offline evaluation platforms', status: 'Evidenced', evidence: 'Peter was a founding engineer of an offline evaluation platform.', citations: [{ id: 'cs-offline-eval', title: 'Offline evaluation platform', quote: 'gates every model and orchestration release' }] },
    { n: 2, requirement: 'Experience with CI/CD and release engineering', status: 'Partly evidenced', evidence: 'Peter built staged releases with approval gates.', citations: [{ id: 'cs-release-engineering', title: 'Release engineering' }] },
    { n: 3, requirement: 'Experience with Kubernetes operators', status: 'Not evidenced', evidence: '', citations: [], note: "Not shown: it names something the knowledge base doesn't mention.", downgraded: true },
    { n: 4, requirement: 'Strong <b>written</b> communication', status: 'Not evidenced', evidence: '', citations: [] },
  ],
  judge: { version: 'v5', model: 'gpt-5-mini', ok: true }, checked_at: '2026-12-04',
};
const all = r => [fitTableHtml(r), gapsHtml(r), fitPrintHtml(r)].map(String).join('\n') + fitPlainText(r);

test('the table: one row per requirement with its status, evidence and source pills; downgrades keep their note; text is escaped', () => {
  const t = String(fitTableHtml(RESULT));
  assert.equal((t.match(/<tr class=/g) || []).length, 4);
  assert.match(t, /<th scope="col">Requirement<\/th><th scope="col">Status<\/th><th scope="col">Evidence<\/th>/);
  assert.match(t, /fit-status is-ev">Evidenced/);
  assert.match(t, /fit-status is-partly">Partly evidenced/);
  assert.match(t, /data-row="0" data-cite="0"[^>]*>Offline evaluation platform<\/button>/);
  assert.match(t, /class="fit-note">Not shown: it names something the knowledge base doesn&#39;t mention\./);
  assert.ok(t.includes(NOT_EVIDENCED_TEXT));
  assert.ok(t.includes('Strong &lt;b&gt;written&lt;/b&gt; communication') && !t.includes('<b>written'));
  assert.match(t, /data-label="Requirement"/, 'cells carry labels for the stacked phone layout');
});

test('the Honest gaps block is always there: the Not evidenced list, the Partly list, or a plain "none" line', () => {
  const g = String(gapsHtml(RESULT));
  assert.ok(g.includes(GAPS_H));
  assert.match(g, /<li>Experience with Kubernetes operators<\/li>/);
  assert.match(g, /Only partly evidenced:<\/p><ul><li>Experience with CI\/CD and release engineering<\/li>/);
  const allEv = { ...RESULT, rows: [RESULT.rows[0], RESULT.rows[1]] };
  const none = String(gapsHtml(allEv));
  assert.ok(none.includes(GAPS_H) && none.includes(GAPS_NONE), 'with nothing missing it says so plainly');
  assert.ok(none.includes('Release engineering') === false && none.includes('Experience with CI/CD'), 'and still lists the partly evidenced ones');
  for (const empty of [{}, { rows: [] }, null]) assert.ok(String(gapsHtml(empty)).includes(GAPS_H));
  assert.deepEqual(gapsOf(RESULT), { not: ['Experience with Kubernetes operators', 'Strong <b>written</b> communication'], partly: ['Experience with CI/CD and release engineering'] });
});

test('no percentage or score anywhere in the rendered view, the copy or the print layout', () => {
  const out = all(RESULT);
  assert.ok(!out.includes('%'));
  assert.ok(!/\bscore\b|\bmatch(?:es|ed)?\b|\b\d+\s*\/\s*\d+\b/i.test(out.split(esc(DISCLAIMER)).join('').split(DISCLAIMER).join('')), 'no score, match or "n/m" tally (the disclaimer says there is none)');
});

test('the stamp and the disclaimer', () => {
  assert.equal(stampText(RESULT), 'Checked by judge v5 · Dec 4, 2026');
  assert.equal(stampText({ judge: { version: 'v6' } }), 'Checked by judge v6');
  assert.equal(fmtDay('2027-01-09'), 'Jan 9, 2027');
  assert.equal(fmtDay('soon'), '');
  assert.ok(String(fitPrintHtml(RESULT)).includes(esc(DISCLAIMER)) && fitPlainText(RESULT).includes(DISCLAIMER));
});

test('Copy as text: every row, its status, evidence and sources, the gaps and the stamp; no markup', () => {
  const t = fitPlainText(RESULT);
  assert.ok(t.startsWith('Fit check: Peter Jin (Peng Jin)'));
  assert.match(t, /1\. Experience building offline evaluation platforms\n {3}Status: Evidenced\n {3}Evidence: Peter was a founding engineer of an offline evaluation platform\.\n {3}Sources: Offline evaluation platform \("gates every model and orchestration release"\)/);
  assert.match(t, /3\. Experience with Kubernetes operators\n {3}Status: Not evidenced\n {3}Not shown: it names something/);
  assert.match(t, /Honest gaps\nNot evidenced in Peter's knowledge base:\n- Experience with Kubernetes operators\n- Strong <b>written<\/b> communication\nOnly partly evidenced:\n- Experience with CI\/CD and release engineering/);
  assert.match(t, /Checked by judge v5 · Dec 4, 2026\nhttps:\/\/peterjin\.dev\/#\/fit$/);
});

test('the print layout: the rows, the gaps and the stamp, nothing interactive', () => {
  const p = String(fitPrintHtml(RESULT));
  assert.equal((p.match(/<tr>/g) || []).length, 5, 'a header and four rows');
  assert.ok(!/<button|<details|<a /.test(p));
  assert.match(p, /class="fp-stamp">Checked by judge v5 · Dec 4, 2026 · peterjin\.dev\/#\/fit/);
});

test('tidyJd: links, emails and phone numbers out before sending; salaries stay; capped at 6,000 characters', () => {
  const t = tidyJd('See https://x.example.com or www.y.com, email a.b@c.org, call (425) 555-0100 ext 12345. Pay $150,000 - $190,000.');
  assert.equal(t.removed, 4);
  assert.ok(!/example|www|@|555/.test(t.text));
  assert.match(t.text, /\$150,000 - \$190,000/);
  const long = tidyJd('a'.repeat(JD_MAX + 50));
  assert.equal([...long.text].length, JD_MAX);
  assert.equal(long.cut, true);
});
