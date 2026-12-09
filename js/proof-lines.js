// "Built like production": five one-line proof points for a recruiter's first 30 seconds, each linking to its evidence.
// Pure (no DOM), so tests/proof.test.mjs can check it. Everything on the card comes from committed, generated data
// (data/system_card.json's `proof` section, written by tools/proof.mjs): no live API call, and no number in this file.
import { html, joined } from './html.js';

export const REPO = 'https://github.com/jinllllll/ask-peter/blob/main/';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = iso => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const n = x => x.toLocaleString('en-US');
const repo = (label, path) => ({ label, href: REPO + path, repo: path });
// A site link: a hash route, optionally with the id of the element to open and scroll to once that page renders.
const site = (label, href, target) => ({ label, href, ...(target ? { target } : {}) });

/** The card's lines: { id, text, links: [{ label, href, repo?, target? }] }. */
export function proofLines(p) {
  const pl = p.judge.planted, un = p.judge.unanswerable, o = p.incidents.outage, ci = p.ci;
  return [
    { id: 'judge', text: `Judge gate: ${[pl.text, un?.text].filter(Boolean).join(' · ')}.`, links: [site('judge report', '#/judge')] },
    ...(o ? [{ id: 'incidents', text: `Public postmortems: ${day(o.date)} outage confirmed in ${o.detected}, recovered ${o.recovered}.`,
      links: [site('incident log', '#/lab', `inc-${o.number}`)] }] : []),
    { id: 'leak-guard', text: 'Leak guard: HMAC-hashed denylist, base-branch workflow, required on every PR.', links: [repo('leak-guard.yml', p.leak_guard.workflow)] },
    { id: 'ci', text: `CI: ${n(ci.chaos_tests)} chaos tests, ${n(ci.attacks)} attacks; judge ${ci.judge_version} ${ci.promoted ? 'promoted by pre-registered rule' : 'locked by hash'}.`,
      links: [repo('ci.yml', ci.workflow), ...(ci.prereg ? [repo('pre-registration', ci.prereg)] : []), ...(ci.results ? [repo('promotion record', ci.results)] : [])] },
    { id: 'uptime', text: `Uptime probe every ${n(p.uptime.every_min)} min; deploys must pass a health check.`, links: [repo('uptime.yml', p.uptime.workflow)] },
  ];
}

const linkHtml = l => html`<a href="${l.href}"${l.repo ? html` rel="noopener"` : ''}${l.target ? html` data-proof-goto="${l.target}"` : ''}>${l.label}</a>`;
/** The card's list markup (escaped by the html tag), without the lines in `skip` (ids). */
export const proofHtml = (p, { skip = [] } = {}) => html`<ul class="proof-list">${proofLines(p).filter(l => !skip.includes(l.id)).map(l => html`<li class="proof-item" data-proof="${l.id}"><span class="proof-text">${l.text}</span> <span class="proof-links">${joined(l.links.map(linkHtml), ' · ')}</span></li>`)}</ul>`;

// The daily canary (docs/canary.md) publishes to one open GitHub issue; the site only links to it, so the System card
// makes no call to GitHub. Shown once js/config.js's CANARY_LIVE says the canary runs in production.
export const CANARY_STATUS_URL = 'https://github.com/jinllllll/ask-peter/issues?q=is%3Aissue+is%3Aopen+in%3Atitle+%22Canary+status%22';
export const canaryHtml = live => (live
  ? html`<p class="sc-canary" id="sc-canary"><strong>Daily canary:</strong> once a day a scheduled job asks the live agent the suggested questions, a planted claim and an off-topic question, and posts pass/fail for each (never the answer text). ${joined([
    linkHtml({ label: 'Canary status', href: CANARY_STATUS_URL, repo: true }), linkHtml(repo('canary.yml', '.github/workflows/canary.yml'))], ' · ')}</p>`
  : '');
