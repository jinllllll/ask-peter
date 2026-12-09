#!/usr/bin/env node
// Redaction guard: text review removed from a published take never reappears on the site, checked by hashes only.
//
//   node tools/redaction_guard.mjs build --private-dir <dir> --out <file> [--allow <file>...]
//       For every take review.json marks with unsupported_turns, reads its pre-review original from
//       <dir>/<slug>-take<N>.original.json, finds the sentences review removed (in the original turn's answer, not in
//       the published one) and writes the sha256 of each 8-word shingle of them to <file>. Shingles that also appear in
//       an --allow file (the knowledge base: facts the site may state) are dropped. The list holds hashes only; keep it
//       with the private run log, never in the repo.
//   node tools/redaction_guard.mjs check <site-folder> [--hashes <file>] [--require]
//       Fails if any text file in the built site holds one of the listed shingles. Names files and counts, never text.
//       The list comes from --hashes or REDACTION_HASHES; without one it skips, unless --require.
//
// deploy/deploy-swa.ps1 runs `check` when REDACTION_HASHES is set (the deploy machine's private log).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const K = 8;
const TEXT = new Set(['.html', '.js', '.mjs', '.json', '.css', '.txt', '.xml', '.md', '.svg', '.webmanifest', '.map']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Lowercase words, whatever the quoting: JSON \uXXXX escapes and HTML entities decoded, punctuation dropped. */
export function words(s) {
  return String(s)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ENTITIES[e])
    .normalize('NFKD').toLowerCase()
    .replace(/[\u2018\u2019']/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean);
}

const sha = s => createHash('sha256').update(s).digest('hex');

/** The sha256 of every K-word run in the text (the whole text when it's shorter). */
export function shingles(text, k = K) {
  const w = words(text);
  if (!w.length) return [];
  if (w.length < k) return [sha(w.join(' '))];
  const out = [];
  for (let i = 0; i + k <= w.length; i++) out.push(sha(w.slice(i, i + k).join(' ')));
  return out;
}

const sentences = s => String(s).split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean);
const answerText = turn => (typeof turn?.answer === 'string' ? turn.answer : turn?.answer?.text) ?? '';

/** The sentences review removed from a take: in an unsupported turn's original answer, not in the published one. */
export function removedSentences(original, published, turns) {
  const out = [];
  for (const n of turns) {
    const o = original.turns?.find(t => t.turn === n), p = published.turns?.find(t => t.turn === n);
    if (!o) throw new Error(`turn ${n} is missing from the original`);
    const kept = words(answerText(p)).join(' ');
    out.push(...sentences(answerText(o)).filter(s => !kept.includes(words(s).join(' '))));
  }
  return out;
}

/** The hash list for every reviewed take with unsupported turns. */
export function buildList({ root = ROOT, privateDir, allow = [] }) {
  const review = JSON.parse(readFileSync(join(root, 'data', 'mock', 'review.json'), 'utf8'));
  const allowed = new Set(allow.flatMap(f => shingles(readFileSync(f, 'utf8'))));
  const hashes = new Set(), sources = [];
  let dropped = 0;
  for (const [key, entry] of Object.entries(review)) {
    const turns = Array.isArray(entry?.unsupported_turns) ? entry.unsupported_turns : [];
    const m = /^([a-z0-9-]+)\/take(\d+)$/.exec(key);
    if (!turns.length || !m) continue;
    const origFile = join(privateDir, `${m[1]}-take${m[2]}.original.json`);
    if (!existsSync(origFile)) throw new Error(`no private original for ${key} (${origFile})`);
    const original = JSON.parse(readFileSync(origFile, 'utf8'));
    const published = JSON.parse(readFileSync(join(root, 'data', 'mock', m[1], `take${m[2]}.json`), 'utf8'));
    const removed = removedSentences(original, published, turns);
    if (!removed.length) throw new Error(`${key}: review marks turns ${turns} unsupported but no removed sentence was found`);
    for (const s of removed) for (const h of shingles(s)) { if (allowed.has(h)) dropped++; else hashes.add(h); }
    sources.push({ take: key, turns, sentences: removed.length });
  }
  return { v: 1, k: K, sources, dropped_as_knowledge_base_text: dropped, hashes: [...hashes].sort() };
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else if (TEXT.has(extname(name).toLowerCase())) out.push(p);
  }
  return out;
}

/** Files in the folder holding a listed shingle: [{ file, hits }]. */
export function checkFolder(site, list) {
  const want = new Set(list.hashes);
  const out = [];
  for (const f of walk(site)) {
    const hits = shingles(readFileSync(f, 'utf8'), list.k ?? K).filter(h => want.has(h)).length;
    if (hits) out.push({ file: relative(site, f).replace(/\\/g, '/'), hits });
  }
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (name, many = false) => {
    const v = [];
    for (let i = 0; i < rest.length; i++) if (rest[i] === name) v.push(rest[++i]);
    return many ? v : v[0];
  };
  if (cmd === 'build') {
    const privateDir = opt('--private-dir'), out = opt('--out');
    if (!privateDir || !out) throw new Error('usage: redaction_guard.mjs build --private-dir <dir> --out <file> [--allow <file>...]');
    const list = buildList({ privateDir, allow: opt('--allow', true) });
    writeFileSync(out, JSON.stringify(list, null, 1) + '\n');
    console.log(`redaction_guard: ${list.hashes.length} shingle hashes from ${list.sources.map(s => `${s.take} (${s.sentences} sentences)`).join(', ')}; ${list.dropped_as_knowledge_base_text} dropped as knowledge-base text`);
    return 0;
  }
  if (cmd === 'check') {
    const site = rest.find(a => !a.startsWith('--') && rest[rest.indexOf(a) - 1] !== '--hashes');
    const file = opt('--hashes') || process.env.REDACTION_HASHES;
    if (!site || !existsSync(join(site, 'index.html'))) throw new Error('usage: redaction_guard.mjs check <site-folder> [--hashes <file>] [--require]');
    if (!file) {
      if (rest.includes('--require')) { console.error('redaction_guard: no hash list (--hashes or REDACTION_HASHES)'); return 1; }
      console.log('redaction_guard: skipped (no hash list)');
      return 0;
    }
    const list = JSON.parse(readFileSync(file, 'utf8'));
    const hits = checkFolder(site, list);
    if (hits.length) {
      console.error(`redaction_guard: text review removed is in ${hits.length} served file(s): ${hits.map(h => `${h.file} (${h.hits})`).join(', ')}`);
      return 1;
    }
    console.log(`redaction_guard: clean (${list.hashes.length} hashes; every text file in the site)`);
    return 0;
  }
  throw new Error('usage: redaction_guard.mjs build|check ...');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`redaction_guard: ${e.message}`); process.exit(1); }
}
