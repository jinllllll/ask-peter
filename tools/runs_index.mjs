// The public index behind the "Compare two eval runs" page (#/compare, js/compare.js), built from the eval run logs.
//   node tools/runs_index.mjs           # writes data/runs_index.json and data/runs/<id>.json from evals/runs/*.jsonl
//   node tools/runs_index.mjs --check   # exit 1 if any of them is stale, missing or left over (CI)
// The logs are large and hold (redacted) answer text, claim quotes and hashes; the page only needs outcomes. Each
// per-run file keeps, per question set and question, every run's pass/fail and the judge's groundedness and relevance
// scores, nothing else: no question or answer text, no quotes, no rationales, no hashes.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const ORDER = ['regression', 'heldout-v1', 'heldout-v2', 'heldout-v3', 'quarantine'];
export const FORMAT = {
  index: 'runs: newest first; each set has the judge version that judged it (null: logged before judge versions), questions (n), scored runs, passed runs and infra errors (left out).',
  run: 'sets.<set>.q: one entry per question, in case-id order: c = case id, p = each run passed (1) or not (0), g / r = the judge\'s groundedness / relevance score for that run (null when the judge gave none). Runs are in run order.',
};

/** "2026-12-02T16-09-31-383Z-regression.jsonl" -> "2026-12-02T16-09-31-383Z" (the run's id) and its ISO time. */
export const runIdOf = file => String(file).split('/').pop().match(/^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)/)?.[1] ?? null;
export const isoOf = id => id.replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, '$1T$2:$3:$4.$5Z');

const metaOf = r => (r.events || []).find(e => e.type === 'meta') || {};
const judgeOf = r => (r.events || []).find(e => e.type === 'judge');
const one = xs => { const s = [...new Set(xs.filter(x => x != null))]; return s.length === 1 ? s[0] : s.length ? 'mixed' : null; };
const num = x => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const score = (r, metric) => num((judgeOf(r)?.scores || []).find(s => s.metric === metric)?.score);
const bySet = (a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b);

/** One run log's compact summary: { id, ran_at, sets: { set: { judge, q: [{ c, p, g, r }] } } }. */
export function compactRun(file, rows) {
  const id = runIdOf(file);
  if (!id) throw new Error(`${file}: not a run log name`);
  const sets = {}, info = {};
  for (const set of [...new Set(rows.map(r => r.set))].filter(Boolean).sort(bySet)) {
    const all = rows.filter(r => r.set === set), scored = all.filter(r => !r.infra);
    const byCase = new Map();
    for (const r of scored.sort((a, b) => (a.run ?? 0) - (b.run ?? 0))) {
      if (!byCase.has(r.case)) byCase.set(r.case, []);
      byCase.get(r.case).push(r);
    }
    const q = [...byCase.keys()].sort().map(c => {
      const rs = byCase.get(c);
      return { c: String(c), p: rs.map(r => (r.pass === true ? 1 : 0)), g: rs.map(r => score(r, 'groundedness')), r: rs.map(r => score(r, 'relevance')) };
    });
    const judge = one(all.map(r => r.judge_version ?? metaOf(r).judge_version ?? judgeOf(r)?.judge_version));
    sets[set] = { judge, q };
    info[set] = { judge, n: q.length, runs: scored.length, passed: scored.filter(r => r.pass === true).length, infra: all.length - scored.length };
  }
  return { run: { id, ran_at: isoOf(id), sets }, entry: { id, ran_at: isoOf(id), log: `evals/runs/${String(file).split('/').pop()}`, model: one(rows.map(r => metaOf(r).model)), judge_model: one(rows.map(r => metaOf(r).judge_model)), sets: info } };
}

/** The index and every per-run file from [{ file, rows }]: { index, runs: { id: run } }. */
export function buildRunsIndex(logs) {
  const built = logs.map(({ file, rows }) => compactRun(file, rows)).sort((a, b) => b.run.id.localeCompare(a.run.id));
  const ids = built.map(b => b.run.id);
  const dup = ids.find((x, i) => ids.indexOf(x) !== i);
  if (dup) throw new Error(`two run logs share the id ${dup}`);
  return {
    index: { _help: 'Built by tools/runs_index.mjs from evals/runs/*.jsonl; do not edit. Each run\'s per-question outcomes are in data/runs/<id>.json.', format: FORMAT, runs: built.map(b => b.entry) },
    runs: Object.fromEntries(built.map(b => [b.run.id, b.run])),
  };
}

const readLog = p => readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
// One question per line keeps the files small and their diffs readable.
const runJson = run => `{"id":${JSON.stringify(run.id)},"ran_at":${JSON.stringify(run.ran_at)},"sets":{\n${Object.entries(run.sets).map(([s, v]) =>
  `${JSON.stringify(s)}:{"judge":${JSON.stringify(v.judge)},"q":[\n${v.q.map(q => JSON.stringify(q)).join(',\n')}\n]}`).join(',\n')}\n}}\n`;

/** Every output file, repo-relative, with its content. */
export function outputs(root = ROOT) {
  const dir = new URL('evals/runs/', root);
  const logs = readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().map(f => ({ file: f, rows: readLog(new URL(f, dir)) }));
  const { index, runs } = buildRunsIndex(logs);
  return { 'data/runs_index.json': JSON.stringify(index, null, 1) + '\n', ...Object.fromEntries(Object.values(runs).map(r => [`data/runs/${r.id}.json`, runJson(r)])) };
}

const leftOver = (out, root) => {
  const dir = new URL('data/runs/', root);
  return existsSync(dir) ? readdirSync(dir).map(f => `data/runs/${f}`).filter(f => !(f in out)) : [];
};

/** Files that are stale, missing or left over (repo-relative); empty when the index matches the logs. */
export function staleFiles(root = ROOT) {
  const out = outputs(root);
  const stale = Object.entries(out).filter(([f, t]) => !existsSync(new URL(f, root)) || readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n') !== t).map(([f]) => f);
  return [...stale, ...leftOver(out, root)];
}

/** Rewrites the index and the per-run files (tools/run_evals.mjs calls this after every run). Returns { runs, bytes }. */
export function writeRunsIndex(root = ROOT) {
  const out = outputs(root);
  mkdirSync(new URL('data/runs/', root), { recursive: true });
  for (const f of leftOver(out, root)) rmSync(new URL(f, root));
  for (const [f, t] of Object.entries(out)) writeFileSync(new URL(f, root), t);
  return { runs: Object.keys(out).length - 1, bytes: Object.values(out).reduce((a, t) => a + Buffer.byteLength(t), 0) };
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain && process.argv.includes('--check')) {
  const bad = staleFiles();
  if (bad.length) { console.error(`stale or left over: ${bad.join(', ')}; run: node tools/runs_index.mjs`); process.exit(1); }
  console.log('runs index matches evals/runs');
} else if (isMain) {
  const { runs, bytes } = writeRunsIndex();
  console.log(`wrote data/runs_index.json and ${runs} files in data/runs/ (${(bytes / 1024).toFixed(1)} KB)`);
}
