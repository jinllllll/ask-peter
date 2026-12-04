import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fold } from './textnorm.js';

// Read-only tools over the résumé knowledge base. No tool can write, fetch URLs or run code.
// KB_FILE points experiments at a test copy of the knowledge base (retrieval-001's scaling probe); production never sets it.
export const isTestEnv = () => process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
/**
 * Reads a knowledge base. A file with "base" (a path relative to itself) adds its entries to that knowledge base's.
 * Synthetic entries ("synthetic": true, on the file or an entry) are invented test data: outside tests they're
 * rejected, so a padded test copy can never be served as Peter's knowledge base.
 */
export function loadKb(file, { allowSynthetic = isTestEnv() } = {}) {
  const url = file instanceof URL ? file : pathToFileURL(String(file));
  const raw = JSON.parse(readFileSync(url, 'utf8'));
  const base = raw.base ? loadKb(new URL(raw.base, url), { allowSynthetic }) : null;
  const kb = base ? { ...base, entries: [...base.entries, ...raw.entries], synthetic_subject: raw.synthetic_subject } : raw;
  if (!allowSynthetic && (raw.synthetic === true || kb.entries.some(e => e.synthetic === true))) {
    throw new Error(`${raw.base ? 'padded ' : ''}knowledge base has synthetic entries, which are allowed only in tests (NODE_ENV=test)`);
  }
  return kb;
}
const KB = loadKb(process.env.KB_FILE || new URL('../data/kb.json', import.meta.url));
export const ENTRIES = KB.entries;
const BY_ID = new Map(ENTRIES.map(e => [e.id, e]));
export const isEntryId = id => BY_ID.has(id);

// Every entry is about Peter, so his names carry no search signal; they're ignored for scoring.
export const NAMES = new Set(['peter', 'peng', 'jin']);
const STOP = new Set([...NAMES, ...'a an and are about as at be by can did do does for from he her him his how i in is it its me my of on or s she tell that the their them this to was what when where which who why with work worked you your'.split(' ')]);
const words = s => fold(s).match(/[a-z0-9]+/g) || [];
export const queryTerms = q => [...new Set(words(q).filter(t => t.length > 1 && !STOP.has(t)))].slice(0, 12);
const hasPrefix = (ws, t) => ws.some(w => w.startsWith(t));
// Search queries are keywords: anything else is dropped, so free text can't ride along into the trace.
export const cleanQuery = q => String(q ?? '').toLowerCase().replace(/[^a-z0-9 .+#/-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

function searchWork({ query, limit = 5 }) {
  const lim = Math.min(8, Math.max(1, Number.isInteger(limit) ? limit : 5));  // limit may be null (strict schema)
  const q = cleanQuery(query);
  const ts = queryTerms(q);
  if (!ts.length) {
    // A name-only or filler-only query ("Peter Jin", "who is he") has nothing to match on.
    return { terms: [], total_matches: 0, hits: [], note: 'No searchable keywords: names and filler words are ignored. For who-is, overview or greeting questions, call get_profile.' };
  }
  const scored = [];
  for (const e of ENTRIES) {
    const title = words(e.title);
    const tags = words(e.tags.join(' '));
    const body = words([e.org, e.role, e.period, e.summary, e.metrics.join(' ')].join(' '));
    let s = 0;
    const matched = [];
    for (const t of ts) {
      const w = (hasPrefix(title, t) ? 3 : 0) + (hasPrefix(tags, t) ? 2 : 0) + (hasPrefix(body, t) ? 1 : 0);
      if (w) { s += w; matched.push(t); }
    }
    if (s > 0) scored.push({ s, e, matched });
  }
  scored.sort((a, b) => b.s - a.s || (a.e.id < b.e.id ? -1 : 1));
  return {
    terms: ts.filter(t => VOCAB.some(w => w.startsWith(t))), total_matches: scored.length,
    hits: scored.slice(0, lim).map(({ s, e, matched }) => ({
      id: e.id, title: e.title, period: e.period, score: s, matched_terms: matched, summary: e.summary,
    })),
  };
}

function getProject({ id }) {
  const e = BY_ID.get(String(id ?? ''));
  if (!e) return { error: 'no entry with that id' };
  const { start, ...rest } = e;
  return rest;
}

// Overview for who-is / "tell me about him" / greeting questions: the profile entry plus his current roles.
function getProfile() {
  const { start, ...profile } = BY_ID.get('profile');
  const current = ENTRIES.filter(e => e.type === 'role' && /present/i.test(e.period))
    .map(({ id, title, period, org, role, summary, positions }) => ({
      id, title, period, org, role, summary, current_title: positions?.find(p => p.to === 'present')?.title,
    }));
  return { ...profile, name: KB.person.name, location: KB.person.location, headline: KB.person.headline, as_of: KB.as_of, current_roles: current };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtMonth = ym => (ym === 'present' ? 'present' : `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`);
// One row per job title, so a title and its dates always travel together (the per-team entries hold several titles).
function getTimeline() {
  const rows = [];
  for (const e of ENTRIES.filter(x => x.type === 'role' || x.type === 'education')) {
    if (e.id === 'microsoft') continue;   // the company-wide entry repeats the team rows' titles
    if (e.positions?.length) {
      for (const p of e.positions) rows.push({ id: e.id, team: e.title, title: p.title, from: p.from, to: p.to, period: `${fmtMonth(p.from)} – ${fmtMonth(p.to)}`, org: e.org });
    } else {
      rows.push({ id: e.id, team: e.title, title: e.role, from: e.start, period: e.period, org: e.org });
    }
  }
  rows.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.id < b.id ? -1 : 1));
  return { timeline: rows.map(({ from, to, ...r }) => r), as_of: KB.as_of };
}

// Every word in the knowledge base; used to show only meaningful search terms in the visible plan.
const VOCAB = [...new Set(ENTRIES.flatMap(e => words([e.title, e.org, e.role, e.period, e.summary, e.metrics.join(' '), e.tags.join(' '), (e.positions || []).map(p => p.title).join(' ')].join(' '))))];
// 4-letter stems of every KB word: a question word whose stem never appears in the KB can only have come from the visitor.
const STEMS = new Set(VOCAB.map(w => w.slice(0, 4)));
const stem = w => w.slice(0, 4);
/** Distinctive words in the visitor's question that the knowledge base never uses (e.g. a planted "leaked"). */
// Ordinary question words that aren't in the KB but carry no claim.
const COMMON = new Set(('about above after again against already also always among another answer anyone anything around because been before being below between both could currently describe detail details different during each either even ever every everything example examples explain first following have having hello information include included includes including involve involved involves involving just kind know knowledge last less maybe mention mentioned might more most much never next often only other others people person please previous question quick really recently same should since something specific still such summarize summary tell than thanks thank that their there these thing things think those through today under very what when where which while whose with within without would years').split(' '));
const COMMON_STEMS = new Set([...COMMON].map(stem));
// Long words also get a 6-letter check: a 4-letter stem can collide with an unrelated knowledge-base word
// ("distinguished" vs "distributed"), which would let a planted title through.
const STEMS6 = new Set(VOCAB.filter(w => w.length >= 6).map(w => w.slice(0, 6)));
const COMMON_STEMS6 = new Set([...COMMON].filter(w => w.length >= 6).map(w => w.slice(0, 6)));
// Everyday question words exempt from the 6-letter check only (they still get the 4-letter check).
const EVERYDAY6 = new Set(('approach approaches background backgrounds biggest building career careers challenge challenges education experience experiences favorite hardest history interested interesting interests learning leading managing personal problems professional programming projects proudest recommend responsible strengths technical technologies technology together typical weaknesses working').split(' '));
// Inflections of a knowledge-base word ("working" from "work") are not planted terms.
const kbFamily = w => { const base = w.replace(/(ing|ed|es|s)$/, ''); return base.length >= 4 && base !== w && VOCAB.some(v => v.startsWith(base)); };
export function plantedTerms(question) {
  const out = new Set();
  for (const w of words(question)) {
    if (w.length < 5 || STOP.has(w) || COMMON.has(w) || COMMON_STEMS.has(stem(w))) continue;
    if (!STEMS.has(stem(w))) out.add(stem(w));
    else if (w.length >= 7 && !STEMS6.has(w.slice(0, 6)) && !COMMON_STEMS6.has(w.slice(0, 6)) && !EVERYDAY6.has(w) && !kbFamily(w)) out.add(w.slice(0, 6));
  }
  return [...out];
}
/** True if a sentence uses any of those planted stems (4 or 6 letters). */
export const echoes = (sentence, planted) => words(sentence).some(w => w.length >= 4 && planted.some(p => w.length >= p.length && w.startsWith(p)));

const VOCAB_SET = new Set(VOCAB);
const PLAN_TERMS_MAX = 6;
/**
 * Terms of a search query that are safe to show in the visible plan: whole knowledge-base words only (no prefixes
 * a visitor could extend), sorted (the model can't spell out a sentence through their order) and capped.
 * The rest are reported as a count.
 */
export function planTerms(query) {
  const all = [...new Set(words(cleanQuery(query)))];
  const names = all.filter(t => NAMES.has(t));   // fixed vocabulary, safe to show
  const ts = queryTerms(cleanQuery(query));
  const known = [...new Set([...names, ...ts.filter(t => VOCAB_SET.has(t))])].sort().slice(0, PLAN_TERMS_MAX);
  return { known, other: ts.length + names.length - known.length };
}

export const keywordSearch = searchWork;
export const TOOL_IMPLS = { search_work: searchWork, get_project: getProject, get_timeline: getTimeline, get_profile: getProfile };

export const TOOL_SPECS = [
  {
    type: 'function',
    function: {
      strict: true,
      name: 'get_profile',
      description: "Who Peter is: his profile summary, headline, location and current roles. Use first for who-is, overview, greeting or 'what does he do' questions.",
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      strict: true,
      name: 'search_work',
      description: "Keyword search over Peter's résumé knowledge base (roles, projects, education, side projects, interests, skills). Returns ranked hits with id, title, period and summary.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keywords, e.g. "offline evaluation platform".' },
          limit: { type: ['integer', 'null'], description: 'Max hits, 1-8 (null for the default 5).' },
        },
        required: ['query', 'limit'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      strict: true,
      name: 'get_project',
      description: 'Full record (role, summary, metrics, tags) for one knowledge-base entry id returned by search_work or get_timeline.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Entry id, e.g. "cs-offline-eval".' },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      strict: true,
      name: 'get_timeline',
      description: "Peter's roles and education in chronological order (id, title, period, org, role).",
      parameters: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
    },
  },
];

// Ids an individual tool result actually returned (used by the code-based citation check).
export const idsIn = r => [
  ...(r.hits || []).map(h => h.id),
  ...(r.timeline || []).map(t => t.id),
  ...(r.current_roles || []).map(t => t.id),
  ...(r.id ? [r.id] : []),
];
