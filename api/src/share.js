import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { odata } from '@azure/data-tables';
import { salt, dayKey, visitorHash, visitorKey, tableClient, countShare, countShareRead } from './ratelimit.js';
import { clientIp, crossSiteBlocked, foreignOrigin, readBody, BodyTooLarge } from './client.js';
import { ENTRIES, NAMES, idsIn } from './tools.js';
import { assertsClaim } from './gate.js';
import { fold } from './textnorm.js';
import { NOTES as FIT_NOTE_TEXT, LEGACY_NOTES as FIT_LEGACY_NOTES } from './fit.js';

/*
 * Shareable trace permalinks (/t/{id}), opt-in and off unless SHARE_ENABLED=true.
 *
 * At the end of a released live run the ask handler stores the run as the visitor saw it (shareSnapshot: an
 * allowlist over the gate view's events, never drafts, removed text, judge notes or raw tool arguments) and the
 * question with emails, phone numbers, links and @handles removed (plan summaries go through the same scrubber, and
 * the answer loses any of those the question contained), in a private row that expires after 15 minutes. A question
 * that asserts a claim or names something no returned entry contains is never stored or offered (shareRefusal).
 * The stream's last event carries a reference to that row, signed (HMAC under RATE_SALT) over the run id, its
 * expiry and the visitor's network (IPv4 /24, IPv6 /48: corporate and carrier NATs send one visitor's requests from
 * several addresses); the network isn't sent or stored. POST /api/share redeems the reference once, from that network, and copies the row into a share row under a random 128-bit id. Nothing the browser
 * sends ends up in a share except the reference and the number of days to keep it.
 */

export const shareEnabled = () => process.env.SHARE_ENABLED === 'true';
export const REF_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 90;
const DAY_MS = 86400 * 1000;
const TABLE = process.env.SHARE_TABLE || 'shares';
const MAX_SNAPSHOT = 30000;   // characters; a Table string property holds 32K
export const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const NO_ROW = '~none';      // never a share id: read for malformed ids so they take as long as missing ones

/* ---------------- ids, tokens, references ---------------- */

/** A 128-bit random id (base64url, 22 characters): share ids, delete tokens and run ids. */
export const newId = () => randomBytes(16).toString('base64url');
export const tokenHash = token => createHash('sha256').update(String(token)).digest('hex');

/** Days to keep a share: 30 when absent, clamped to 1–90; null when it isn't a number at all. */
export function clampDays(v) {
  if (v === undefined || v === null) return DEFAULT_DAYS;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(MAX_DAYS, Math.max(1, Math.round(v)));
}

const refKey = () => createHmac('sha256', salt()).update('share-ref-v2').digest();
const refMac = (rid, exp, net) => createHmac('sha256', refKey()).update(`2|${rid}|${exp}|${net}`).digest('base64url');
/**
 * The visitor's network rather than their exact address: NAT pools (corporate networks, carrier-grade NAT) send one
 * visitor's consecutive requests from different addresses in the same block, which broke exact-address references.
 * The reference itself only ever reaches that visitor's own response stream; the network check stops it working
 * from elsewhere if it leaks.
 */
export function networkKey(ip) {
  const s = String(ip);
  if (s.includes(':') && !s.includes('.')) return visitorKey(s).split(':').slice(0, 3).join(':') + '::/48';
  const v4 = s.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  return v4 ? `${v4[1]}.0/24` : s;
}
const bucketFor = ip => networkKey(ip);

export function signShareRef({ rid, exp, ip }) {
  return { v: 2, rid, exp, sig: refMac(rid, exp, bucketFor(ip)) };
}

/** { rid, exp } for a reference this server signed for this visitor, else { error: 'bad_ref' | 'expired' }. */
export function verifyShareRef(ref, ip, now = Date.now()) {
  if (!ref || typeof ref !== 'object' || ref.v !== 2) return { error: 'bad_ref' };
  if (typeof ref.rid !== 'string' || !ID_RE.test(ref.rid) || !Number.isSafeInteger(ref.exp) || typeof ref.sig !== 'string') return { error: 'bad_ref' };
  const want = Buffer.from(refMac(ref.rid, ref.exp, bucketFor(ip)));
  const got = Buffer.from(ref.sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { error: 'bad_ref' };
  if (ref.exp - now > REF_TTL_MS + 60000) return { error: 'bad_ref' };
  if (now > ref.exp) return { error: 'expired', rid: ref.rid };
  return { rid: ref.rid, exp: ref.exp };
}

/* ---------------- what a share may contain ---------------- */

const REMOVED = { email: '[email removed]', phone: '[phone removed]', link: '[link removed]', handle: '[handle removed]' };
// Any dotted name whose last label is letters is treated as a domain, not only known TLDs (new ones such as .zip or
// .mov too). What stays: "e.g." and "i.e." (one-letter labels), versions and decimals ("v4.1", "gpt-4.1-mini", "1.5":
// the last label isn't letters) and JavaScript package names ("Node.js": .js and .ts aren't TLDs).
const DOMAIN = /(?<![\p{L}\p{N}_@.-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?!(?:js|jsx|ts|tsx|mjs|cjs)(?![\p{L}\p{N}_-]))(?:\p{L}{2,24}|xn--[a-z0-9-]{1,59})(?![\p{L}\p{N}_-])(?:\/\S*?(?=[.,;:!?)\]]*(?:\s|$)))?/giu;
const YEARS = /^(?:(?:19|20)\d\d\D*)+$/;

/**
 * Emails, phone numbers, links and @handles in `text`, each replaced by its marker. Returns the scrubbed text and
 * what was removed ({ kind, value }), so the same strings can be taken out of text that echoes them.
 */
export function scrubDetails(text) {
  const found = [];
  const hit = (kind, value) => { found.push({ kind, value }); return REMOVED[kind]; };
  const out = String(text ?? '')
    .replace(/\b(?:https?|ftp):\/\/\S+?(?=[.,;:!?)\]]*(?:\s|$))|\bwww\.\S+?(?=[.,;:!?)\]]*(?:\s|$))/gi, m => hit('link', m))
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, m => hit('email', m))
    .replace(/(^|[^\p{L}\p{N}_])(@[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?)/gu, (m, pre, handle) => pre + hit('handle', handle))
    .replace(DOMAIN, m => hit('link', m))
    .replace(/(?<![\w+])\+?\(?\d[\d\s().-]{5,}\d(?!\w)/g, m => {
      const digits = m.replace(/\D/g, '').length;
      return digits < 7 || digits > 15 || YEARS.test(m.replace(/^\+/, '')) ? m : hit('phone', m);
    });
  return { text: out, found };
}

/** The question as it may be published: emails, phone numbers, links and @handles removed. */
export const scrubQuestion = text => scrubDetails(text).text.slice(0, 300);

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Takes out of `text` every email, phone number, link or @handle that was found in the visitor's question (an
 * answer can echo them). The text's own links and addresses, not from the question, stay.
 */
export function scrubEchoes(text, found) {
  let out = String(text ?? '');
  for (const { kind, value } of [...found].sort((a, b) => b.value.length - a.value.length)) {
    if (value.length < 3) continue;
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(value)}(?![\\p{L}\\p{N}_])`, 'giu'), REMOVED[kind]);
  }
  return out;
}

/* ---------------- which runs may be shared at all ---------------- */

const ENTRY = new Map(ENTRIES.map(e => [e.id, e]));
const wordsOf = t => fold(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const NAME_RE = /^\p{Lu}[\p{Ll}\p{N}]+(?:\p{Lu}[\p{Ll}\p{N}]*)*$/u;
const ACRONYM = /^\p{Lu}{2,5}$/u;
const TITLE_TERMS = /\b(?:cto|ceo|cfo|coo|cio|ciso|cpo|vp|svp|evp|vice[ -]president|president|chief \w+ officer|managing director|director|general manager|head of \w+|founder|co-?founder|chair(?:man|woman|person)?|partner|principal|distinguished engineer|fellow|professor|dean)\b/gi;

/** Ids of the knowledge-base entries a run returned: from full tool results (the ask handler's) or a share snapshot's. */
export function returnedIds(events) {
  const ids = new Set();
  for (const e of Array.isArray(events) ? events : []) {
    if (e?.type === 'tool_result' && e.result && typeof e.result === 'object') {
      for (const id of idsIn(e.result)) ids.add(id);
      for (const x of Array.isArray(e.result.entries) ? e.result.entries : []) ids.add(x?.id);   // a snapshot's summary
    }
    if (e?.type === 'answer' && Array.isArray(e.citations)) for (const id of e.citations) ids.add(id);
  }
  return new Set([...ids].filter(id => ENTRY.has(id)));
}

/**
 * Names and titles in the question that no entry the run returned contains ("Contoso", "CTO", "head of design"):
 * words the question planted. A capitalized word that starts a sentence counts only when it's CamelCase.
 */
export function plantedShareTerms(question, ids) {
  const evidence = new Set(wordsOf(JSON.stringify([...ids].map(id => ENTRY.get(id)))));
  const has = w => evidence.has(w) || evidence.has(w.replace(/s$/, '')) || evidence.has(`${w}s`);
  const q = String(question || '');
  const out = new Set();
  for (const sent of q.split(/(?<=[.!?:;"“”])\s+|\n+/)) {
    (sent.match(/[\p{L}\p{N}]+/gu) || []).forEach((w, i) => {
      if (!(ACRONYM.test(w) || (NAME_RE.test(w) && (i > 0 || /.\p{Lu}/u.test(w))))) return;
      const f = fold(w);
      if (!NAMES.has(f) && !has(f)) out.add(f);
    });
  }
  for (const m of q.matchAll(TITLE_TERMS)) { const ws = wordsOf(m[0]); if (!ws.every(has)) out.add(ws.join(' ')); }
  return [...out];
}

/**
 * Why a run can't be shared, or null: its question asserts a claim ("When Peter was CTO of Gensler, ...", "X,
 * right?"), or names something no returned entry contains. A share would publish the premise next to a passed answer.
 * `ids` null checks the question alone.
 */
export function shareRefusal(question, ids) {
  if (assertsClaim(question)) return 'asserts_claim';
  if (ids && plantedShareTerms(question, ids).length) return 'planted_terms';
  return null;
}
export const NOT_SHAREABLE = "This answer can't be shared: its question states something as fact, or names something, that Peter's knowledge base doesn't record.";

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const int = v => (Number.isInteger(v) ? v : undefined);
const bool = v => (typeof v === 'boolean' ? v : undefined);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const word = v => (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v) ? v : undefined);
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const tokens = t => (t && typeof t === 'object' ? clean({ in: int(t.in), out: int(t.out), cached: int(t.cached) }) : undefined);
const phases = (ps, names) => (Array.isArray(ps)
  ? ps.filter(p => names.has(p?.name)).slice(0, 8).map(p => clean({ name: p.name, t_ms: num(p.t_ms), latency_ms: num(p.latency_ms) }))
  : undefined);
const SERVER_PHASES = new Set(['rate_limit', 'spend_reservation']);
// citation_check is the gate phase's name in runs recorded before it was renamed.
const JUDGE_PHASES = new Set(['chat', 'claim_check', 'alignment', 'gate', 'citation_check']);
const TOOLS = new Set(['search_work', 'get_project', 'get_timeline', 'get_profile', 'knowledge_base', 'unknown']);
const FIXED_ARGS = new Set(['(invalid arguments)', '(not a known id)']);
const tool = v => (TOOLS.has(v) ? v : undefined);

// The tool arguments the trace showed (agent.js displayArgs: knowledge-base words, an entry id, a limit), and nothing else.
function toolArgs(a) {
  if (typeof a === 'string') return FIXED_ARGS.has(a) ? a : undefined;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return undefined;
  return clean({
    id: FIXED_ARGS.has(a.id) ? a.id : word(a.id),
    query: typeof a.query === 'string' && /^[a-z0-9 .+#/-]{0,80}$/.test(a.query) ? a.query : undefined,
    limit: int(a.limit),
  });
}

// A tool result becomes the entries it returned (id and title, from the knowledge base) or its fixed error.
function resultSummary(r) {
  if (!r || typeof r !== 'object') return undefined;
  if (typeof r.error === 'string') return { error: r.error.slice(0, 80) };
  const entries = [];
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 3 || entries.length >= 8) return;
    if (Array.isArray(o)) { o.forEach(x => walk(x, depth + 1)); return; }
    if (word(o.id) && typeof o.title === 'string') entries.push({ id: o.id, title: o.title.slice(0, 120) });
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, depth + 1);
  };
  walk(r, 0);
  return clean({ entries, total_matches: int(r.total_matches) });
}

const base = e => ({ seq: int(e.seq), type: e.type, t_ms: num(e.t_ms) ?? 0, latency_ms: num(e.latency_ms) ?? 0 });
const PICK = {
  server: e => ({ ...base(e), agent_start_ms: num(e.agent_start_ms), phases: phases(e.phases, SERVER_PHASES) }),
  meta: e => ({ ...base(e), mode: 'live', model: word(e.model), judge_model: word(e.judge_model), judge_version: word(e.judge_version), max_steps: int(e.max_steps),
    started_at: typeof e.started_at === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(e.started_at) ? e.started_at : undefined }),
  plan: e => ({ ...base(e), step: int(e.step), model: word(e.model), tokens: tokens(e.tokens), summary: str(e.summary, 400), routed: word(e.routed), discarded: bool(e.discarded) }),
  tool_call: e => ({ ...base(e), step: int(e.step), call_id: word(e.call_id), tool: tool(e.tool), args: toolArgs(e.args) }),
  tool_result: e => ({ ...base(e), step: int(e.step), call_id: word(e.call_id), tool: tool(e.tool), ok: bool(e.ok), bytes: int(e.bytes), model: word(e.model), tokens: tokens(e.tokens), result: resultSummary(e.result) }),
  answer: e => ({ ...base(e), step: int(e.step), model: word(e.model), tokens: tokens(e.tokens), text: str(e.text, 4000),
    citations: Array.isArray(e.citations) ? e.citations.map(word).filter(Boolean).slice(0, 12) : [],
    finish_reason: word(e.finish_reason), ai_generated: bool(e.ai_generated), generator: word(e.generator), released: bool(e.released), withheld: bool(e.withheld) }),
  judge: e => ({ ...base(e), evaluator: str(e.evaluator, 80), model: word(e.model), tokens: tokens(e.tokens), judge_version: word(e.judge_version),
    gate: e.gate && typeof e.gate === 'object' ? clean({
      passed: e.gate.passed === true, reason: str(e.gate.reason, 300), redacted: bool(e.gate.redacted), flagged: bool(e.gate.flagged), declined: bool(e.gate.declined),
      removed_count: int(e.gate.removed_count), echo_removed: int(e.gate.echo_removed), judge_removed: int(e.gate.judge_removed), field_removed: int(e.gate.field_removed),
    }) : { passed: false },
    scores: Array.isArray(e.scores) ? e.scores.slice(0, 6).map(s => clean({
      metric: word(s?.metric), kind: word(s?.kind), score: s?.score === null ? null : num(s?.score), threshold: num(s?.threshold), pass: s?.pass === true,
      draft_score: num(s?.draft_score), disputed: int(s?.disputed),
    })) : [],
    unsupported_count: int(e.unsupported_count),
    alignment: e.alignment && typeof e.alignment === 'object' ? clean({ supported: int(e.alignment.supported), aligned: int(e.alignment.aligned), unaligned: int(e.alignment.unaligned) }) : undefined,
    phases: phases(e.phases, JUDGE_PHASES) }),
};

/**
 * The events a share publishes, from the events the visitor was sent: a strict allowlist of fields per event type.
 * Anything else (transcripts, drafts, removed sentences, judge rationales and claims, raw tool arguments, feedback
 * references, new event types) is dropped.
 */
export function shareSnapshot(events) {
  return (Array.isArray(events) ? events : []).filter(e => e && Object.hasOwn(PICK, e.type)).map(e => clean(PICK[e.type](e)));
}

/** A run can be shared when the gate released a model-written answer (not a withheld run, a decline or an error). */
export function shareable(events) {
  const judge = events.find(e => e?.type === 'judge');
  const answer = events.find(e => e?.type === 'answer');
  return Boolean(judge?.gate?.passed === true && !judge.gate.declined && answer?.released === true && answer.ai_generated !== false
    && !events.some(e => e?.type === 'error'));
}

/*
 * Fit checks (api/src/fit.js) share the same way, with a snapshot of their own: the extracted requirements (already
 * sanitized, and scrubbed again here), each row's status, its released evidence, its sources' ids and quotes, the
 * fixed note on a row a check didn't confirm (an earlier wording is shown in the current one) and the judge stamp. Never the job description: the server never stored it. Titles come from
 * the knowledge base and the Honest gaps block is rebuilt from the rows, so a stored snapshot can't add either.
 */
const FIT_STATUSES = ['Evidenced', 'Partly evidenced', 'Not evidenced'];
const FIT_NOTES = new Set(Object.values(FIT_NOTE_TEXT));
const fitText = (v, n) => (typeof v === 'string' ? scrubDetails(v).text.replace(/\s+/g, ' ').trim().slice(0, n) : '');
export function fitSnapshot(fit) {
  const f = fit && typeof fit === 'object' ? fit : {};
  const rows = (Array.isArray(f.rows) ? f.rows : []).slice(0, 8).filter(r => r && typeof r === 'object' && FIT_STATUSES.includes(r.status)).map((r, i) => {
    const claimed = r.status !== 'Not evidenced';
    return clean({
      n: int(r.n) ?? i + 1, requirement: fitText(r.requirement, 160), status: r.status,
      evidence: claimed ? fitText(r.evidence, 400) : '',
      citations: claimed && Array.isArray(r.citations) ? r.citations.filter(c => ENTRY.has(c?.id)).slice(0, 3)
        .map(c => clean({ id: c.id, title: ENTRY.get(c.id).title, quote: typeof c.quote === 'string' ? fitText(c.quote, 200) || undefined : undefined })) : [],
      note: FIT_NOTES.has(r.note) ? r.note : Object.hasOwn(FIT_LEGACY_NOTES, r.note ?? '') ? FIT_LEGACY_NOTES[r.note] : undefined, downgraded: r.downgraded === true ? true : undefined,
    });
  }).filter(r => r.requirement);
  return {
    v: 1, rows,
    gaps: { not_evidenced: rows.filter(r => r.status === 'Not evidenced').map(r => r.requirement), partly: rows.filter(r => r.status === 'Partly evidenced').map(r => r.requirement) },
    judge: clean({ version: word(f.judge?.version), model: word(f.judge?.model), ok: f.judge?.ok === true }),
    checked_at: typeof f.checked_at === 'string' && /^\d{4}-\d\d-\d\d$/.test(f.checked_at) ? f.checked_at : undefined,
  };
}
/** A fit result can be shared when the judge ran and it has rows (a run whose judge failed shows only downgrades). */
export const fitShareable = result => Boolean(result?.judge?.ok === true && Array.isArray(result.rows) && result.rows.length);

/** How the share labels the run: the same rule as js/verdict.js (withheld | declined | flagged | edited | passed). */
export function verdictOf(events) {
  const judge = events.find(e => e?.type === 'judge');
  const gate = judge?.gate || {};
  if (gate.passed !== true) return 'withheld';
  if (gate.declined) return 'declined';
  // "flagged" is only in runs recorded before the gate withheld every failed metric: never "passed" next to a failure.
  if (gate.flagged || (judge.scores || []).some(s => s?.pass !== true)) return 'flagged';
  return gate.redacted ? 'edited' : 'passed';
}

/* ---------------- storage ---------------- */

const missing = e => e?.statusCode === 404;
/** Run and share rows over a Table client (`getTable` resolves to one). */
export function tableStore(getTable) {
  const get = async (pk, rk) => { try { return await (await getTable()).getEntity(pk, rk); } catch (e) { if (missing(e)) return null; throw e; } };
  const del = async (pk, rk, etag) => { try { await (await getTable()).deleteEntity(pk, rk, etag ? { etag } : undefined); return true; } catch (e) { if (missing(e) || e?.statusCode === 412) return false; throw e; } };
  return {
    putRun: async (rid, row) => (await getTable()).createEntity({ partitionKey: 'run', rowKey: rid, ...row }),
    /** Reads and deletes a run row in one ETag-checked step: two requests can't both take it. */
    async takeRun(rid) {
      const row = await get('run', rid);
      if (!row) return null;
      return (await del('run', rid, row.etag)) ? row : null;
    },
    restoreRun: async (rid, row) => (await getTable()).createEntity({ partitionKey: 'run', rowKey: rid, exp: row.exp, question: row.question, snapshot: row.snapshot }),
    deleteRun: rid => del('run', rid),
    putShare: async (id, row) => (await getTable()).createEntity({ partitionKey: 'share', rowKey: id, ...row }),
    getShare: id => get('share', id),
    deleteShare: id => del('share', id),
    /** Deletes up to `max` expired run and share rows. A missing table has nothing to purge. */
    async purgeExpired(now = new Date(), max = 20) {
      let t;
      try { t = await getTable(); } catch { return { deleted: 0, failed: 1 }; }
      let deleted = 0, failed = 0;
      const sweeps = [
        ['run', 'exp', t.listEntities({ queryOptions: { filter: odata`PartitionKey eq 'run' and exp lt ${now}`, select: ['RowKey', 'exp'] } })],
        ['share', 'expires', t.listEntities({ queryOptions: { filter: odata`PartitionKey eq 'share' and expires lt ${now}`, select: ['RowKey', 'expires'] } })],
      ];
      for (const [pk, field, rows] of sweeps) {
        try {
          for await (const r of rows) {
            if (deleted + failed >= max) break;
            if (!(new Date(r[field]) < now)) continue;
            try { await t.deleteEntity(pk, r.rowKey); deleted++; } catch (e) { if (!missing(e)) failed++; }
          }
        } catch (e) { if (!missing(e)) failed++; }
      }
      return { deleted, failed };
    },
  };
}

let client, ready;
async function table() {
  client ??= tableClient(TABLE);
  // Created on first use, like the labels table; an existing table is fine.
  ready ??= client.createTable().catch(() => {});
  await ready;
  return client;
}
const STORE = tableStore(table);

/** The daily retention sweep (GET /api/calibration): expired run and share rows, without creating the table. */
export async function purgeShares(log = () => {}, max = 500) {
  let t;
  try { t = tableClient(TABLE); } catch { return 'ok'; }
  const r = await tableStore(async () => t).purgeExpired(new Date(), max);
  if (r.deleted || r.failed) log(`share purge: ${r.deleted} expired rows deleted${r.failed ? `, ${r.failed} failed` : ''}`);
  return r.failed ? 'failed' : 'ok';
}

/* ---------------- the ask handler's side ---------------- */

/**
 * At the end of a released live run: stores the visitor-visible run for 15 minutes and returns the stream event
 * that offers to share it ({ type: 'share', ref, expires_at, preview }), or null (sharing off, or not shareable).
 */
export async function shareOffer({ question, events, ip, store = STORE, now = Date.now() }) {
  if (!shareEnabled() || !shareable(events) || shareRefusal(question, returnedIds(events))) return null;
  const { found } = scrubDetails(question);
  // Model-written text can echo the question: plan summaries go through the question's scrubber, and the answer
  // loses every email, phone number, link or @handle the visitor typed (its own links, e.g. Peter's, stay).
  const snap = shareSnapshot(events).map(e => (
    e.type === 'plan' && e.summary ? { ...e, summary: scrubDetails(e.summary).text.slice(0, 400) }
      : e.type === 'answer' && e.text ? { ...e, text: scrubEchoes(e.text, found) }
        : e));
  const json = JSON.stringify({ v: 1, events: snap });
  if (json.length > MAX_SNAPSHOT) return null;
  const q = scrubQuestion(question);
  const rid = newId();
  const exp = now + REF_TTL_MS;
  await store.putRun(rid, { exp: new Date(exp), question: q, snapshot: json });
  const answer = snap.find(e => e.type === 'answer');
  const judge = snap.find(e => e.type === 'judge');
  return {
    type: 'share', ref: signShareRef({ rid, exp, ip }), expires_at: new Date(exp).toISOString(), default_days: DEFAULT_DAYS, max_days: MAX_DAYS,
    // Exactly what a share of this run publishes, for the consent preview.
    preview: { question: q, answer: answer?.text ?? '', verdict: verdictOf(snap), scores: (judge?.scores || []).map(s => ({ metric: s.metric, score: s.score ?? null, pass: s.pass })), events: snap.length },
  };
}

/**
 * The fit handler's side (api/src/fit_http.js): stores a fit result's snapshot (fitSnapshot) for 15 minutes and
 * returns the stream event that offers to share it, or null (sharing off, or not shareable). Same reference, TTL,
 * one-use redemption and takedown as a shared answer; the "question" is empty (no job description is ever stored).
 */
export async function fitShareOffer({ result, ip, store = STORE, now = Date.now() }) {
  if (!shareEnabled() || !fitShareable(result)) return null;
  const fit = fitSnapshot(result);
  if (!fit.rows.length) return null;
  const json = JSON.stringify({ v: 1, kind: 'fit', fit });
  if (json.length > MAX_SNAPSHOT) return null;
  const rid = newId();
  const exp = now + REF_TTL_MS;
  await store.putRun(rid, { exp: new Date(exp), question: '', snapshot: json });
  return {
    type: 'share', ref: signShareRef({ rid, exp, ip }), expires_at: new Date(exp).toISOString(), default_days: DEFAULT_DAYS, max_days: MAX_DAYS,
    preview: { kind: 'fit', requirements: fit.rows.map(r => r.requirement), rows: fit.rows.length },
  };
}

/* ---------------- HTTP: POST /api/share, GET and DELETE /api/share/{id} ---------------- */

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
const json = (status, body, headers = {}) => ({ status, jsonBody: body, headers: { ...HEADERS, ...headers } });
// One body for every id that can't be read (malformed, never created, deleted, sharing off), so they look alike.
const NOT_FOUND = { error: 'not_found', message: "This link doesn't exist." };
const notFound = () => json(404, NOT_FOUND);
const unavailable = () => json(503, { error: 'unavailable', message: "Sharing isn't available right now." });
const limited = rl => json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter }, { 'Retry-After': String(rl.retryAfter) });

/**
 * The handlers, with their storage and counters injectable for tests. `count.create(visitor)` and
 * `count.read(visitor)` resolve to { ok } or { ok: false, limit, retryAfter }.
 */
export function shareHandlers({ store = STORE, count = { create: countShare, read: countShareRead }, now = () => Date.now(), log = () => {} } = {}) {
  const visitorOf = req => visitorHash(clientIp(req).ip, dayKey(new Date(now())));

  async function create(req) {
    if (!shareEnabled()) return json(503, { error: 'disabled', message: 'Sharing is switched off right now.' });
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    let body = null;
    try { body = JSON.parse(await readBody(req, 2000)); } catch (e) {
      if (e instanceof BodyTooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' });
    }
    const days = clampDays(body?.ttl_days);
    if (days === null) return json(400, { error: 'bad_ttl', message: `Keep a link for 1–${MAX_DAYS} days.` });
    const t = now();
    const ip = clientIp(req).ip;
    const ref = verifyShareRef(body?.ref, ip, t);
    try {
      if (ref.error === 'expired') {
        await store.deleteRun(ref.rid).catch(() => {});
        return json(410, { error: 'ref_expired', message: 'Answers can be shared for 15 minutes after they are shown. Ask again to share a new one.' });
      }
      if (ref.error) return json(400, { error: 'bad_ref', message: "This answer can't be shared from here. Share it from the same browser and network that asked, within 15 minutes." });
      const rl = await count.create(visitorHash(ip, dayKey(new Date(t))));
      if (!rl.ok) return limited(rl);
      const run = await store.takeRun(ref.rid);
      if (!run) return json(409, { error: 'ref_used', message: 'This answer has already been shared.' });
      // The run row was only stored for a shareable question; checked again for rows stored before this rule.
      let stored = [];
      try { stored = JSON.parse(run.snapshot)?.events ?? []; } catch { /* malformed: no entries */ }
      if (shareRefusal(run.question, returnedIds(stored))) return json(400, { error: 'not_shareable', message: NOT_SHAREABLE });
      const id = newId();
      const token = newId();
      const expires = new Date(t + days * DAY_MS);
      try {
        await store.putShare(id, { v: 1, question: run.question, snapshot: run.snapshot, created: new Date(t), expires, del: tokenHash(token) });
      } catch (e) {
        await store.restoreRun(ref.rid, run).catch(() => {});
        throw e;
      }
      // Lazy retention: each new share clears a few expired rows; the daily sweep gets the rest.
      await Promise.race([store.purgeExpired(new Date(t), 10).catch(() => {}), new Promise(r => setTimeout(r, 800))]);
      return json(201, { id, url: `/t/${id}`, expires_at: expires.toISOString(), ttl_days: days, delete_token: token });
    } catch (e) {
      log('share store unavailable');
      return unavailable();
    }
  }

  async function item(req, ctx) {
    const raw = req.params?.id ?? ctx?.triggerMetadata?.id ?? '';
    const id = typeof raw === 'string' && ID_RE.test(raw) ? raw : null;
    if (req.method === 'DELETE') return remove(req, id);
    if (!shareEnabled()) return notFound();
    if (foreignOrigin(req)) return json(403, { error: 'forbidden' });
    try {
      const rl = await count.read(visitorOf(req));
      if (!rl.ok) return limited(rl);
      const row = await store.getShare(id ?? NO_ROW);
      if (!id || !row) return notFound();
      if (!(new Date(row.expires).getTime() > now())) {
        await store.deleteShare(id).catch(() => {});
        return json(410, { error: 'expired', message: 'This link has expired.' });
      }
      let snap;
      try { snap = JSON.parse(row.snapshot); } catch { return notFound(); }
      return json(200, {
        v: 1, id, question: String(row.question ?? ''), events: shareSnapshot(snap?.events),
        ...(snap?.kind === 'fit' ? { kind: 'fit', fit: fitSnapshot(snap.fit) } : {}),
        created_at: new Date(row.created).toISOString(), expires_at: new Date(row.expires).toISOString(),
      });
    } catch {
      log('share store unavailable');
      return unavailable();
    }
  }

  // Deleting works even with sharing switched off: a visitor can always take their link down.
  async function remove(req, id) {
    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });
    const token = req.headers.get('x-delete-token') || '';
    try {
      const rl = await count.read(visitorOf(req));
      if (!rl.ok) return limited(rl);
      const row = await store.getShare(id ?? NO_ROW);
      if (!id || !row || !ID_RE.test(token)) return notFound();
      const want = Buffer.from(String(row.del ?? ''));
      const got = Buffer.from(tokenHash(token));
      if (want.length !== got.length || !timingSafeEqual(want, got)) return notFound();
      await store.deleteShare(id);
      return json(200, { ok: true, deleted: true });
    } catch {
      log('share store unavailable');
      return unavailable();
    }
  }

  return { create, item };
}
