// Claims as the judge and the gate see them: the reason codes, a code-side reason-code mapping for older free-text
// reasons, and the claim↔source grounding map (each claim aligned to a span of one knowledge-base entry).
import { createHash, createHmac } from 'node:crypto';
import { fold } from './textnorm.js';

/** Why a claim is unsupported. The judge (v4) returns one per claim; older verdicts are mapped by `reasonCodeOf`. */
export const REASON_CODES = ['not_in_evidence', 'upgraded_role', 'stale_tense', 'inference', 'from_question'];
export const isReasonCode = c => REASON_CODES.includes(c);

/** Best-effort code for a free-text reason (judge v3 and older logs). Order matters: the first match wins. */
export function reasonCodeOf(reason) {
  const r = fold(String(reason || ''));
  if (/\b(question|visitor|asked|prompt|user)\b/.test(r)) return 'from_question';
  if (/\b(currently|present|tense|now|ongoing|still|active|in progress|current)\b/.test(r)) return 'stale_tense';
  if (/\b(role|upgrad|attribut|led|leads|lead|leader|leadership|owner|ownership|founded|founder|title|sole|himself|credit)/.test(r)) return 'upgraded_role';
  if (/\b(infer|causal|cause|characteri[sz]|judg|impl|speculat|conclu|interpret|subjective|evaluat|synthes|opinion|motive|purpose|benefit|impact|absence|suggest)/.test(r)) return 'inference';
  return 'not_in_evidence';
}

/**
 * A claim quote, hashed with a secret key: logs keep the hash so they never republish a statement the judge found
 * unsupported, and without the key (CLAIM_HMAC_KEY) nobody can confirm a guessed quote against it. The hash is an
 * HMAC-SHA256 of the quote's sha256, so a legacy unkeyed "sha256:<hex>" hash re-keys (rekeyLegacy) to exactly what
 * claimHash gives its quote, without needing the quote. Only the tools that write logs hash; checks never need the key.
 */
export const CLAIM_HASH_RE = /^hmac-sha256:[0-9a-f]{64}$/;
export const LEGACY_HASH_RE = /^sha256:[0-9a-f]{64}$/;
function claimKey() {
  const k = process.env.CLAIM_HMAC_KEY;
  if (!k || k.length < 32 || k.startsWith('<')) throw new Error('CLAIM_HMAC_KEY is not set (32+ characters): claim hashes are keyed');
  return k;
}
const hmacOfSha = hex => `hmac-sha256:${createHmac('sha256', claimKey()).update(hex, 'utf8').digest('hex')}`;
export const claimHash = q => hmacOfSha(createHash('sha256').update(String(q ?? ''), 'utf8').digest('hex'));
/** A legacy "sha256:<hex>" claim hash, re-keyed; anything else is returned unchanged. */
export const rekeyLegacy = h => (LEGACY_HASH_RE.test(String(h)) ? hmacOfSha(String(h).slice(7)) : h);

/* ---------------- grounding map ---------------- */

const STOP = new Set('a an and are as at be by for from has have he him his in into is it its of on or that the their this to was were with which who also been being both does more most only over same since such than them then there these they those through very what when where while would peter peng jin'.split(' '));
const stripIds = t => fold(String(t)).replace(/\[[a-z0-9 ,-]+\]/g, ' ');
const MONTH = { jan: 'january', feb: 'february', mar: 'march', apr: 'april', jun: 'june', jul: 'july', aug: 'august', sep: 'september', sept: 'september', oct: 'october', nov: 'november', dec: 'december' };
const tokens = t => stripIds(t).replace(/(\d),(\d)/g, '$1$2').split(/[^\p{L}\p{N}.+%]+/u)
  .map(w => w.replace(/^[.]+|[.]+$/g, '')).filter(Boolean).map(w => MONTH[w] ?? w);
const stem = w => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w);

// Role and credit words: a claim's must all appear in the span it's aligned to, after folding inflections together.
// "founder" and "founding" stay apart (a founding engineer didn't found the company), as do "lead" and "manage".
const ROLE = new Map(Object.entries({
  lead: 'lead', leads: 'lead', led: 'lead', leading: 'lead', leader: 'lead', leaders: 'lead', leadership: 'lead',
  founder: 'founder', founders: 'founder', founded: 'founder', cofounder: 'founder', cofounded: 'founder', founding: 'founding',
  architect: 'architect', architects: 'architect', architected: 'architect', sole: 'sole',
  owner: 'owner', owners: 'owner', owned: 'owner', owns: 'owner', ownership: 'owner',
  manager: 'manage', managers: 'manage', managed: 'manage', manages: 'manage', managing: 'manage', management: 'manage',
  head: 'head', headed: 'head', heads: 'head', principal: 'principal', staff: 'staff', senior: 'senior', junior: 'junior',
  intern: 'intern', director: 'director', chief: 'chief', cto: 'cto', ceo: 'ceo', cfo: 'cfo', coo: 'coo', vp: 'vp',
  president: 'president', distinguished: 'distinguished', fellow: 'fellow', partner: 'partner', executive: 'executive',
  inventor: 'invent', invented: 'invent', creator: 'creator', mentor: 'mentor', mentored: 'mentor',
}));
// Superlatives and absolutes ("first", "largest", "all") claim more than a span that doesn't say them, and a rate's
// time unit ("a day", "weekly") changes the fact: both must appear in the span.
const SUPERLATIVE = new Set('best biggest largest greatest highest fastest first most top smallest lowest strongest longest only unique unmatched all every always never entire'.split(' '));
const TIME_UNIT = new Map(Object.entries({ minute: 'minute', minutes: 'minute', hour: 'hour', hours: 'hour', hourly: 'hour', day: 'day', days: 'day', daily: 'day',
  week: 'week', weeks: 'week', weekly: 'week', month: 'month', months: 'month', monthly: 'month', year: 'year', years: 'year', yearly: 'year', annual: 'year', annually: 'year' }));
const roleWords = ts => new Set(ts.map(w => ROLE.get(w)).filter(Boolean));
const superlatives = ts => new Set([...ts.filter(w => SUPERLATIVE.has(w)), ...ts.map(w => TIME_UNIT.get(w)).filter(Boolean).map(u => `unit:${u}`)]);

// Numbers, normalized: "3K", "3,000" and "3 thousand" are 3000; "1M+" and "1 million" are 1000000; "90%" stays a
// percentage. Magnitude words without a number ("millions") need a span with that word or a number that large.
const MAGNITUDE = { k: 1e3, m: 1e6, b: 1e9, thousand: 1e3, million: 1e6, billion: 1e9 };
const NUM_RE = /(?<![\p{L}\d.])(\d[\d,]*(?:\.\d+)?)(?:\s*(%)|([kmb])(?![\p{L}\d])|\s+(thousand|million|billion)s?\b)?/gu;
const isYear = v => Number.isInteger(v) && v >= 1900 && v <= 2100;
export function numbersIn(text) {
  const t = stripIds(text).replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const values = new Set(), magnitudes = new Set(), scale = [];
  for (const m of t.matchAll(NUM_RE)) {
    const v = parseFloat(m[1].replace(/,/g, ''));
    if (!Number.isFinite(v)) continue;
    if (m[2]) { values.add(`${v}%`); continue; }
    const x = +(v * (MAGNITUDE[m[3] ?? m[4]] ?? 1)).toPrecision(12);
    values.add(String(x));
    if (!isYear(x)) scale.push(x);
  }
  for (const m of t.matchAll(/\b(thousands|millions|billions)\b/g)) magnitudes.add(MAGNITUDE[m[1].slice(0, -1)]);
  for (const x of scale) for (const mag of [1e3, 1e6, 1e9]) if (x >= mag && x < mag * 1000) magnitudes.add(mag);
  return { values, magnitudes };
}

/** Content words of a claim (stemmed), its numbers (normalized), role words, superlatives (and time units) and magnitude words. */
export function claimTerms(text) {
  const ts = tokens(text);
  const { values, magnitudes } = numbersIn(text);
  const words = [...new Set(ts.filter(w => !/\d/.test(w) && w.length >= 3 && !STOP.has(w) && !/^(thousand|million|billion)s?$/.test(w)).map(stem))];
  return { words, numbers: [...values], magnitudes: [...new Set([...text.matchAll(/\b(thousands|millions|billions)\b/gi)].map(m => MAGNITUDE[m[1].toLowerCase().slice(0, -1)]))],
    roles: [...roleWords(ts)], superlatives: [...superlatives(ts)] };
}

// Fields that aren't evidence: identifiers, dates used only for sorting, links, and search tags (a tag is a label
// for retrieval, not a statement about Peter).
const NOT_EVIDENCE = new Set(['id', 'type', 'synthetic', 'start', 'as_of', 'tags', 'url']);
/** Every string field of an entry that is evidence, as [path, text]: "summary", "metrics.2", "positions.0.title". */
export function entryFields(entry, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(entry || {})) {
    if (NOT_EVIDENCE.has(k) && (!prefix || k === 'url')) continue;
    const p = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string' && v.trim()) out.push([p, v]);
    else if (Array.isArray(v)) v.forEach((x, i) => (typeof x === 'string' ? x.trim() && out.push([`${p}.${i}`, x]) : x && typeof x === 'object' && out.push(...entryFields(x, `${p}.${i}`))));
    else if (v && typeof v === 'object') out.push(...entryFields(v, p));
  }
  return out;
}
// Two spans may combine only when they share a parent: two properties of the entry (its title and period), of one
// position (its title and dates) or two items of one list (two metrics), never one position's title with another's dates.
const parentOf = field => field.split('.').slice(0, -1).join('.');

// Candidate spans of a field: each sentence (or ";"-separated clause), and the whole field.
function spansOf(text) {
  const out = [[0, text.length]];
  const re = /[^.;!?]+(?:[.;!?]+(?=\s|$)|$)/g;
  for (const m of text.matchAll(re)) {
    const s = m.index + (m[0].length - m[0].trimStart().length), e = m.index + m[0].trimEnd().length;
    if (e > s && (s > 0 || e < text.length)) out.push([s, e]);
  }
  return out;
}

export const MIN_COVERAGE = 0.6;
const covers = (terms, spans) => {
  const has = k => x => spans.some(s => s[k].has(x));
  return terms.numbers.every(has('values')) && terms.roles.every(has('roles')) && terms.superlatives.every(has('sups'))
    && terms.magnitudes.every(has('mags'));
};
/**
 * Aligns one claim to one entry: the span (a sentence or clause of one field, or the whole field) with the highest
 * share of the claim's content words (coverage), among spans that cover every number (normalized: 5K = 5,000), role
 * word ("founder", "led", "senior"), superlative or absolute ("first", "largest", "all"), time unit ("a day") and
 * magnitude word ("millions") in the claim.
 * A claim that combines two properties of one object ("a Master of Architecture … from 2015 to 2016": title and
 * period) may use a second span; then everything counts over both. Words of the entry's title count as covered in
 * every span (a claim names the entry it's about), but numbers, role words and superlatives must be in the span itself.
 * Tags are never evidence. Returns
 * { source_id, field, start, end, coverage, aligned, spans? }: field/start/end is the main span (most words); spans
 * lists both when two were needed; aligned is coverage ≥ 0.6. Null if no span or pair covers the claim's hard terms.
 */
export function alignClaim(claim, entry) {
  if (!entry) return null;
  const terms = claimTerms(claim);
  const { words } = terms;
  if (!words.length && !terms.numbers.length && !terms.magnitudes.length) return null;
  const titleWords = new Set(tokens(entry.title || '').map(stem));
  const named = new Set(words.filter(w => titleWords.has(w)));
  const cands = [];
  for (const [field, text] of entryFields(entry)) {
    for (const [start, end] of spansOf(text)) {
      const slice = text.slice(start, end);
      const st = tokens(slice);
      const ws = new Set(st.map(stem));
      const { values, magnitudes } = numbersIn(slice);
      cands.push({ field, parent: parentOf(field), start, end, values, mags: magnitudes, roles: roleWords(st), sups: superlatives(st), hits: new Set(words.filter(w => ws.has(w))) });
    }
  }
  const cov = hits => (words.length ? new Set([...named, ...hits]).size / words.length : 1);
  const better = (x, y) => !y || x.coverage > y.coverage + 1e-9 || (Math.abs(x.coverage - y.coverage) < 1e-9 && (x.own > y.own || (x.own === y.own && x.len < y.len)));
  let best = null;
  for (const c of cands) {
    if (!covers(terms, [c])) continue;
    const x = { c, coverage: cov(c.hits), own: c.hits.size, len: c.end - c.start };
    if (better(x, best)) best = x;
  }
  if (!best || best.coverage < MIN_COVERAGE) {
    for (const p of cands) {
      for (const q of cands) {
        if (p.field === q.field || p.parent !== q.parent || p.hits.size < q.hits.size) continue;
        if (!covers(terms, [p, q])) continue;
        const both = new Set([...p.hits, ...q.hits]);
        const x = { c: p, d: q, coverage: cov(both), own: both.size, len: p.end - p.start + q.end - q.start };
        if (x.coverage >= MIN_COVERAGE && better(x, best?.coverage >= MIN_COVERAGE ? best : null)) best = x;
      }
    }
  }
  if (!best) return null;
  const span = c => ({ field: c.field, start: c.start, end: c.end });
  return { source_id: entry.id, ...span(best.c), coverage: +best.coverage.toFixed(3), aligned: best.coverage >= MIN_COVERAGE, ...(best.d ? { spans: [span(best.c), span(best.d)] } : {}) };
}
/**
 * The grounding map for a judged answer. `claims` are the judge's (v4) claims: { quote, supported, evidence_ids,
 * reason_code }. Evidence ids outside `returned` (the ids tools returned in this run) are dropped and counted: the
 * judge can only point at evidence the run actually retrieved. A supported claim is aligned to the best span among its
 * remaining evidence ids; one that can't be aligned (or has no ids left) is marked unaligned: flagged, never withheld.
 * Unsupported claims and supported absences are not aligned (alignment null; aligned false and null respectively).
 */
export function groundingMap(claims, { returned, entryById }) {
  if (!Array.isArray(claims)) return [];
  return claims.map(c => {
    const ids = Array.isArray(c.evidence_ids) ? [...new Set(c.evidence_ids.map(x => String(x).toLowerCase()))] : [];
    const kept = ids.filter(id => returned.has(id) && entryById(id));
    const kind = c.kind === 'absence' ? 'absence' : 'fact';
    const base = { quote: c.quote, kind, supported: c.supported === true, reason_code: c.supported === true ? null : (isReasonCode(c.reason_code) ? c.reason_code : 'not_in_evidence'),
      evidence_ids: kept, ...(ids.length > kept.length ? { dropped_ids: ids.length - kept.length } : {}) };
    if (!base.supported) return { ...base, alignment: null, aligned: false };
    // A supported absence ("the knowledge base doesn't record X") has no span to point at.
    if (kind === 'absence') return { ...base, alignment: null, aligned: null };
    const cands = kept.map(id => alignClaim(c.quote, entryById(id))).filter(Boolean);
    const best = cands.sort((a, b) => b.coverage - a.coverage || (a.end - a.start) - (b.end - b.start))[0] || null;
    return { ...base, alignment: best, aligned: Boolean(best?.aligned) };
  });
}

/** { claims, supported, aligned, unaligned, rate } over a grounding map; rate = aligned / supported facts (absences excluded). */
export function alignmentSummary(map) {
  const sup = map.filter(c => c.supported && c.kind !== 'absence');
  const aligned = sup.filter(c => c.aligned).length;
  return { claims: map.length, supported: sup.length, aligned, unaligned: sup.length - aligned, rate: sup.length ? +(aligned / sup.length).toFixed(4) : null };
}
