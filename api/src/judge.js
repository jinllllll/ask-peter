// The judge's prompt, versioned. Prompts live in api/judge/<version>.md; api/judge/judge.lock.json pins the
// production version (top level) and any candidates by sha256, with the model, API version, reasoning effort and the
// Beat-the-Judge items used as few-shot examples (by hash; they're excluded from agreement statistics).
// A prompt whose text no longer matches its lock is not used: the run gets no verdict and fails closed. Changing a
// prompt means a new version file and a new lock entry (tests/judge.test.mjs enforces it).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const DIR = new URL('../judge/', import.meta.url);
const sha256 = t => createHash('sha256').update(t, 'utf8').digest('hex');
export const JUDGE_LOCK = JSON.parse(readFileSync(new URL('judge.lock.json', DIR), 'utf8'));
/** Prompt text as sent: LF line ends, without the file's final newline (so a CRLF checkout hashes the same). */
export const normPrompt = t => String(t).replace(/\r\n/g, '\n').replace(/\n$/, '');
export const promptHash = t => sha256(normPrompt(t));
/** The lock entry for a version: the production one at the top level, or a candidate. */
export const lockFor = v => (v === JUDGE_LOCK.version ? JUDGE_LOCK : JUDGE_LOCK.candidates?.[v] ?? null);
export const judgeVersions = () => [JUDGE_LOCK.version, ...Object.keys(JUDGE_LOCK.candidates || {})];
/** Hash of a Beat-the-Judge item as a few-shot example: its id, question, draft, source ids and gold label. */
export const fewShotHash = (item, label) => sha256(JSON.stringify({ id: item.id, question: item.question, draft: item.draft, sources: (item.sources || []).map(s => s.id), label }));

const cache = new Map();
/** { version, text, lock } for a locked version whose file matches its hash; { version, error } otherwise. */
export function judgePrompt(version) {
  if (cache.has(version)) return cache.get(version);
  const lock = lockFor(version);
  let out;
  if (!lock || !/^v\d+$/.test(version)) out = { version, error: `judge prompt ${version} is not locked` };
  else {
    try {
      const text = normPrompt(readFileSync(new URL(`${version}.md`, DIR), 'utf8'));
      out = sha256(text) === lock.sha256 ? { version, text, lock } : { version, error: `judge prompt ${version} does not match its lock` };
    } catch { out = { version, error: `judge prompt ${version} is missing` }; }
  }
  cache.set(version, out);
  return out;
}
// JUDGE_VERSION selects a locked candidate for experiments; production uses the lock's version.
export const JUDGE_VERSION = process.env.JUDGE_VERSION && lockFor(process.env.JUDGE_VERSION) ? process.env.JUDGE_VERSION : JUDGE_LOCK.version;
