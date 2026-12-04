// Code check for job titles and dates: every "title + date" pair in an answer must match a position in the
// knowledge base (e.g. "Senior Software Engineer from Aug 2022" fails: that title starts in Sep 2024).
import { ENTRIES } from './tools.js';

const MONTH = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_RE = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DATE_RE = `(?:${MONTH_RE}\\s+)?(?:19|20)\\d\\d`;
const END_RE = `(?:${DATE_RE}|present|now|today)`;
const RANGE = new RegExp(`(${DATE_RE})\\s*(?:–|—|-|to|until)\\s*(${END_RE})`, 'i');
const SINGLE = new RegExp(DATE_RE, 'i');
const toKey = ym => +ym.slice(0, 4) * 12 + (+ym.slice(5, 7) - 1);
const PRESENT = Infinity;

/** "Sep 2024" -> { lo, hi } in months; "2024" -> the whole year; "present" -> open end. */
function parseDate(s) {
  const t = s.trim().toLowerCase();
  if (/^(present|now|today)$/.test(t)) return { lo: PRESENT, hi: PRESENT };
  const y = +t.match(/(19|20)\d\d/)[0];
  const m = MONTH[t.match(/^([a-z]+)/)?.[1].slice(0, 3)];
  if (m) return { lo: y * 12 + m - 1, hi: y * 12 + m - 1 };
  return { lo: y * 12, hi: y * 12 + 11 };
}

// Each title's time spans, merged across teams (Software Engineer II ran across two teams without a break).
function buildIntervals() {
  const by = new Map();
  for (const e of ENTRIES) for (const p of e.positions || []) {
    const names = [p.title, ...(p.title.includes(' / ') ? p.title.split(' / ') : [])];
    for (const n of names) {
      const k = n.toLowerCase();
      if (!by.has(k)) by.set(k, []);
      by.get(k).push({ from: toKey(p.from), to: p.to === 'present' ? PRESENT : toKey(p.to) });
    }
  }
  for (const [k, list] of by) {
    list.sort((a, b) => a.from - b.from);
    const merged = [];
    for (const iv of list) {
      const last = merged[merged.length - 1];
      if (last && iv.from <= last.to + 1) last.to = Math.max(last.to, iv.to); else merged.push({ ...iv });
    }
    by.set(k, merged);
  }
  return by;
}
const INTERVALS = buildIntervals();
// Longest first, so "Senior Software Engineer" wins over "Software Engineer" and "Software Engineer II" over both.
const TITLES = [...INTERVALS.keys()].sort((a, b) => b.length - a.length);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TITLE_RE = new RegExp(`\\b(${TITLES.map(esc).join('|')})(?![\\w])`, 'gi');

// A date (or year) fits a title when it overlaps one of the title's spans; a range needs both ends to fit one span.
const overlaps = (d, iv) => d.lo <= iv.to && d.hi >= iv.from;
function valid(title, text) {
  const ivs = INTERVALS.get(title.toLowerCase());
  const r = text.match(RANGE);
  if (r) {
    const a = parseDate(r[1]), b = parseDate(r[2]);
    return ivs.some(iv => overlaps(a, iv) && (b.lo === PRESENT ? iv.to === PRESENT : overlaps(b, iv)));
  }
  return ivs.some(iv => overlaps(parseDate(text.match(SINGLE)[0]), iv));
}

/** Sentences that pair a job title with a date no position supports. Returns [{ sentence, title, date }]. */
export function positionCheck(text) {
  const issues = [];
  const sentences = String(text).split('\n').flatMap(l => l.split(/(?<=[.!?;])\s+/)).filter(Boolean);
  for (const sentence of sentences) {
    const plain = sentence.replace(/\[[a-z0-9 ,-]+\]/g, '').replace(/\*\*/g, '');
    const hits = [...plain.matchAll(TITLE_RE)];
    hits.forEach((h, i) => {
      const end = h.index + h[0].length;
      const nextStart = hits[i + 1]?.index ?? plain.length;
      // The date that belongs to a title follows it closely ("X since Sep 2024", "X (May 2021 – Sep 2024)") or,
      // failing that, comes just before it ("Since Sep 2024, he has been X").
      // Only within the title's own clause: "X at Microsoft, which he joined in May 2021" dates Microsoft, not X.
      let win = plain.slice(end, Math.min(nextStart, end + 45)).split(/,\s|;|\b(?:which|where|who|that|and|but)\b/)[0];
      if (!SINGLE.test(win)) win = plain.slice(Math.max(hits[i - 1] ? hits[i - 1].index + hits[i - 1][0].length : 0, h.index - 40), h.index).split(/;|\b(?:which|where|who|that|and|but)\b/).pop();
      if (!SINGLE.test(win)) return;
      const date = (win.match(RANGE) || win.match(SINGLE))[0];
      if (!valid(h[0], win)) issues.push({ sentence: sentence.trim(), title: h[0], date });
    });
  }
  return issues;
}
