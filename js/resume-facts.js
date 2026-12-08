// Facts the pages show from data/resume.json, picked out of its lines rather than typed: the outcome lines on Ask (and
// og.png) and the year range of the Timeline's "Earlier" section. Pure (no DOM), so tests/resume_view.test.mjs runs it.

// Each outcome quotes one line of one entry: `pick` matches a metric (or, with `from: 'summary'`, the summary), `show`
// turns the match into the bold line, keeping any figure from the quote, and `role` names Peter's part from the same
// entry's role field. A line that stops matching, or a role that changes, drops its item (and fails the test), so an
// outcome can't go stale or read as bigger than his share.
const roleIs = (re, text) => e => (re.test(e.role || '') ? text : null);
const STRIP = [
  { id: 'cs-offline-eval', pick: /\bfrom (weeks) to (minutes)\b/i, show: m => `Cut model-release evaluation from ${m[1]} to ${m[2]}`,
    role: roleIs(/^founding engineer\b/i, 'founding engineer, offline eval platform') },
  { id: 'cs-online-eval', pick: /^Scores (millions) of production conversations a day$/i, show: m => `Built evaluation that scores ${m[1]} of production conversations a day`,
    role: roleIs(/^founding engineer\b/i, 'founding engineer, online eval platform') },
  { id: 'cs-config-control-plane', from: 'summary', pick: /\ba shadow experiment launches with an API call instead of a code deploy\b/, show: () => 'Replaced code deploys with an API call for shadow experiments',
    role: roleIs(/^sole architect$/i, 'sole architect, agent config control plane') },
  { id: 'cs-ai-native-team', pick: /^The platform grew to (\d[\d,]*\+?) contributors\b/i, show: m => `Led an internal AI quality hub that grew to ${m[1]} contributors`,
    role: roleIs(/^tech lead$/i, 'tech lead') },
];

/** The outcome lines: [{ line, role, source, quote }] from data/resume.json, in order. `quote` is the metric or summary
 *  the line stands on; `role` is Peter's part, from the entry's role field. */
export function stripItems(resume) {
  const byId = new Map((resume?.entries || []).map(e => [e.id, e]));
  return STRIP.flatMap(({ id, from, pick, show, role }) => {
    const e = byId.get(id);
    const quote = from === 'summary' ? (pick.test(e?.summary || '') ? e.summary : null) : (e?.metrics || []).find(x => pick.test(x));
    const part = quote && role(e);
    return part ? [{ line: show(quote.match(pick)), role: part, source: id, quote }] : [];
  });
}

/** Every year a period string names ("Aug 2016 – May 2021" -> [2016, 2021]); "present" is this year. */
export const periodYears = (period, now = new Date()) =>
  [...String(period || '').matchAll(/\b(\d{4})\b|\bpresent\b/gi)].map(m => (m[1] ? Number(m[1]) : now.getFullYear()));

/** "2007–2021": from the earliest to the latest year of the milestones, counting how long each entry behind them ran
 *  (its data/resume.json period), not only the year it started. */
export function yearSpan(milestones, resume, now = new Date()) {
  const byId = new Map((resume?.entries || []).map(e => [e.id, e]));
  const ys = milestones.flatMap(m => [Number(m.year), ...periodYears(byId.get(m.kb)?.period, now)]).filter(Number.isFinite);
  if (!ys.length) return '';
  const lo = Math.min(...ys), hi = Math.max(...ys);
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}
