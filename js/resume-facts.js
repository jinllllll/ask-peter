// Facts the pages show from data/resume.json, picked out of its metric lines rather than typed: the proof strip on
// Ask and the year range of the Timeline's "Earlier" section. Pure (no DOM), so tests/resume_view.test.mjs runs it.

// Each strip item quotes one metric line of one entry: `pick` matches the line, `show` turns the match into the big
// figure and its label. A line that stops matching drops its item (and fails the test), so a number can't go stale.
// `who` names Peter's part from the same entry's role or summary, so a number never reads as bigger than his share.
const founding = area => e => {
  const m = /^founding engineer \(one of (\d+)\b/i.exec(e.role || '');
  return m ? [area, `founding engineer (1 of ${m[1]})`] : null;
};
const ledTeam = e => {
  const m = /\bLed [^.]*?\b(\d+)-engineer core team\b/.exec(e.summary || '');
  return m ? [null, `led a core team of ${m[1]}`] : null;
};
const STRIP = [
  { id: 'cs-offline-eval', pick: /\bfrom (weeks) to (minutes)\b/i, show: m => [`${m[1]} → ${m[2]}`, 'change-to-eval'], who: founding('offline evals') },
  { id: 'cs-offline-eval', pick: /^(thousands) of evaluation runs a week$/i, show: m => [m[1].toLowerCase(), 'eval runs / week'] },
  { id: 'cs-online-eval', pick: /\b(millions) of production conversations a day\b/i, show: m => [m[1], 'conversations scored / day'], who: founding('online evals') },
  { id: 'cs-ai-native-team', pick: /\b(\d[\d,]*\+?) contributors across (many|\d[\d,]*\+?) teams\b/i, show: m => [m[1], `contributors across ${m[2]} teams`], who: ledTeam },
];

/** The proof strip: [{ big, label, who, area, part, source, quote }] from data/resume.json, in order. `who` is the
 *  whole line ("offline evals, founding engineer (1 of 3)"): `area` (null if none) and Peter's `part`; null if unstated. */
export function stripItems(resume) {
  const byId = new Map((resume?.entries || []).map(e => [e.id, e]));
  return STRIP.flatMap(({ id, pick, show, who }) => {
    const quote = (byId.get(id)?.metrics || []).find(x => pick.test(x));
    if (!quote) return [];
    const [big, label] = show(quote.match(pick));
    const [area, part] = (who && who(byId.get(id))) || [null, null];
    return [{ big, label, who: part ? [area, part].filter(Boolean).join(', ') : null, area, part, source: id, quote }];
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
