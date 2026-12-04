// Retrieval for the retrieval-001 experiment's variants (tools/variants.mjs; production uses the keyword search in
// api/src/tools.js): a compact knowledge-base index for the system prompt, the
// full knowledge base as a stable prompt prefix, and search over entries by keywords, embeddings, or a hybrid of
// BM25 and embeddings fused by reciprocal rank. Everything is in memory: 34 entries need no search service.
import { readFileSync, existsSync } from 'node:fs';
import { ENTRIES, keywordSearch, cleanQuery, queryTerms } from '../api/src/tools.js';
import { fold } from '../api/src/textnorm.js';

const words = s => fold(s).match(/[a-z0-9]+/g) || [];
const stem = w => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w);

/** One line per entry: id | title | period | the first words of its summary. Stable across requests. */
export function kbIndex(maxWords = 12) {
  return ENTRIES.map(e => {
    const s = String(e.short || e.summary || '').split(/\s+/).slice(0, maxWords).join(' ');
    return `${e.id} | ${e.title}${e.period ? ` | ${e.period}` : ''} | ${s}${s.split(/\s+/).length >= maxWords ? '…' : ''}`;
  }).join('\n');
}

/** The whole knowledge base as compact JSON lines (no internal sort keys). Stable across requests: a cacheable prefix. */
export function kbFull() {
  return ENTRIES.map(({ start, ...e }) => JSON.stringify(e)).join('\n');
}

/** The text an entry is searched and embedded by. */
export const entryText = e => [e.title, e.org, e.role, e.period, (e.positions || []).map(p => `${p.title} ${p.from} ${p.to}`).join('; '),
  e.status, e.summary, (e.metrics || []).join('; '), (e.tags || []).join(', ')].filter(Boolean).join('. ');

/* ---------------- BM25 (fields weighted by repetition: title x3, tags x2) ---------------- */
const docTokens = e => [...words(e.title), ...words(e.title), ...words(e.title), ...words((e.tags || []).join(' ')), ...words((e.tags || []).join(' ')),
  ...words([e.org, e.role, e.period, (e.positions || []).map(p => `${p.title} ${p.from} ${p.to}`).join(' '), e.summary, (e.metrics || []).join(' ')].join(' '))].map(stem);
let BM;
function bm25Index() {
  if (BM) return BM;
  const docs = ENTRIES.map(e => { const t = docTokens(e); const tf = new Map(); for (const w of t) tf.set(w, (tf.get(w) || 0) + 1); return { e, tf, len: t.length }; });
  const df = new Map();
  for (const d of docs) for (const w of d.tf.keys()) df.set(w, (df.get(w) || 0) + 1);
  BM = { docs, df, avg: docs.reduce((a, d) => a + d.len, 0) / docs.length, N: docs.length };
  return BM;
}
export function bm25(query, { k1 = 1.2, b = 0.75 } = {}) {
  const { docs, df, avg, N } = bm25Index();
  const q = [...new Set(queryTerms(cleanQuery(query)).filter(w => !/^(fun|like|kind|type|thing|things|stuff|much|many|some|any|also|just|really|very|more|most)$/.test(w)).map(stem))];
  return docs.map(d => {
    let s = 0; const matched = [];
    for (const w of q) {
      const f = d.tf.get(w); if (!f) continue;
      const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / avg));
      matched.push(w);
    }
    return { e: d.e, s, matched };
  }).filter(x => x.s > 0).sort((a, b2) => b2.s - a.s || (a.e.id < b2.e.id ? -1 : 1));
}

/* ---------------- embeddings ---------------- */
const EMB_FILE = process.env.KB_EMBEDDINGS_FILE || new URL('../api/data/kb_embeddings.json', import.meta.url);
let EMB;
function embIndex() {
  if (EMB !== undefined) return EMB;
  if (!existsSync(EMB_FILE)) return (EMB = null);
  const raw = JSON.parse(readFileSync(EMB_FILE, 'utf8'));
  const toVec = b64 => { const buf = Buffer.from(b64, 'base64'); return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)); };
  const vecs = new Map(Object.entries(raw.vectors).map(([id, b64]) => [id, toVec(b64)]));
  return (EMB = { model: raw.model, vecs });
}
const cosine = (a, b) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return d / Math.sqrt(na * nb); };
export const EMBEDDING_DEPLOYMENT = process.env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT || 'text-embedding-3-small';
export const EMBEDDING_MODEL = 'text-embedding-3-small';
/** Entries ranked by cosine similarity to the query. Returns { ranked, tokens } or null when unavailable. */
export async function embeddingRank(llm, query, opts) {
  const idx = embIndex();
  if (!idx || !llm?.embeddings) return null;
  const r = await llm.embeddings.create({ model: EMBEDDING_DEPLOYMENT, input: String(query).slice(0, 500) }, opts);
  const q = Float32Array.from(r.data[0].embedding);
  const ranked = ENTRIES.filter(e => idx.vecs.has(e.id)).map(e => ({ e, s: cosine(q, idx.vecs.get(e.id)) })).sort((a, b) => b.s - a.s);
  return { ranked, tokens: r.usage?.prompt_tokens ?? 0 };
}

const hit = (e, score, matched = []) => ({ id: e.id, title: e.title, period: e.period, score: +score.toFixed(4), matched_terms: matched, summary: e.summary });

/**
 * search_work for a retrieval mode: 'keyword' (the original), 'embedding' (cosine; keyword fallback if the
 * embedding call fails) or 'hybrid' (BM25 + embeddings, reciprocal-rank fusion with k = 60). Returns the tool result
 * plus the embedding tokens used.
 */
export async function searchFor(mode, llm, args, opts) {
  const lim = Math.min(8, Math.max(1, Number.isInteger(args?.limit) ? args.limit : 5));
  const base = keywordSearch(args);   // terms, total_matches, hits (also the fallback)
  if (mode === 'keyword' || !cleanQuery(args?.query)) return { result: base, tokens: 0 };
  let emb = null;
  try { emb = await embeddingRank(llm, args.query, opts); } catch { emb = null; }
  if (!emb) return { result: { ...base, note: 'semantic search unavailable; keyword results' }, tokens: 0 };
  if (mode === 'embedding') {
    return { result: { terms: base.terms, total_matches: emb.ranked.length, hits: emb.ranked.slice(0, lim).map(x => hit(x.e, x.s)) }, tokens: emb.tokens };
  }
  const fused = new Map();
  const add = (list, key) => list.forEach((x, i) => { const f = fused.get(x.e.id) || { e: x.e, s: 0, matched: [] }; f.s += 1 / (60 + i + 1); if (key === 'bm') f.matched = x.matched; fused.set(x.e.id, f); });
  add(bm25(args.query), 'bm');
  add(emb.ranked.slice(0, 20), 'emb');
  const out = [...fused.values()].sort((a, b) => b.s - a.s || (a.e.id < b.e.id ? -1 : 1));
  return { result: { terms: base.terms, total_matches: out.length, hits: out.slice(0, lim).map(x => hit(x.e, x.s, x.matched)) }, tokens: emb.tokens };
}
