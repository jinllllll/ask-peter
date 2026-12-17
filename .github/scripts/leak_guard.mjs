#!/usr/bin/env node
// Leak guard: fails if any denylisted term appears in the tracked tree or in the commits being added (their file
// contents, file names, commit messages and author/committer names), or if a new commit's author or committer email
// isn't a GitHub noreply address. The denylist is never stored in plaintext:
// CI holds only an HMAC key (LEAK_GUARD_KEY) and the HMACs of the normalized terms (LEAK_GUARD_HASHES, one
// "<length>:<hex>" per line), both as secrets. Findings name only the file (and commit): never the term, which term,
// or the line, so the public log can't be used to test whether a word is on the list.
//
//   LEAK_GUARD_KEY=... LEAK_GUARD_HASHES=... node leak_guard.mjs [--rev <sha>] [<base>..<head>]   # scan the repo
//   LEAK_GUARD_KEY=... node leak_guard.mjs --hash < terms.txt                       # terms -> LEAK_GUARD_HASHES
//   node leak_guard.mjs --new-key                                                    # a random LEAK_GUARD_KEY
//
// Normalization (terms and text alike): NFKC, lowercase, and spaces, hyphens and underscores removed, so
// "Widget Hub", "widget-hub", "widget_hub", "WidgetHub" and "widgethub" are one term. The text is matched by
// hashing every window of each term's normalized length that starts and ends at a word edge in the original text.
// For terms of 5+ characters a camelCase hump also counts as an edge ("newWidgetHubClient" matches); shorter terms
// (acronyms) need a real boundary, so they never match inside an unrelated word or in encoded data.
// Without the key and hashes (e.g. a fork PR without secrets) it fails: an unchecked run is not a pass.
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const gh = process.env.GITHUB_ACTIONS === 'true';
const error = (m, file, line) => console.log(gh
  ? `::error title=Leak guard${file ? `,file=${file}` : ''}${line ? `,line=${line}` : ''}::${m}`
  : `error: ${file ? `${file}${line ? `:${line}` : ''} ` : ''}${m}`);

const SEP = /^[\s_-]+$/u;
/** Normalized characters of a string, each with the index of the original character it came from. */
function normalize(s) {
  const chars = [], from = [];
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    if (c >= '\ud800' && c <= '\udbff' && i + 1 < s.length) c += s[i + 1];   // keep surrogate pairs together
    const n = c.normalize('NFKC').toLowerCase();
    if (!SEP.test(n)) for (const ch of n) { if (!SEP.test(ch)) { chars.push(ch); from.push(i); } }
    if (c.length === 2) i++;
  }
  return { chars, from };
}
export const normalizeTerm = t => normalize(t.trim()).chars.join('');
const hmac = (key, s) => createHmac('sha256', key).update(s, 'utf8').digest('hex');

const args = process.argv.slice(2);
const key = process.env.LEAK_GUARD_KEY || '';
if (args[0] === '--new-key') { console.log(randomBytes(32).toString('hex')); process.exit(0); }
if (args[0] === '--hash') {
  if (!key) { console.error('set LEAK_GUARD_KEY'); process.exit(2); }
  const terms = readFileSync(0, 'utf8').split(/\r?\n/).map(t => t.trim()).filter(t => t && !t.startsWith('#'));
  const out = new Set(terms.map(normalizeTerm).filter(Boolean).map(t => `${[...t].length}:${hmac(key, t)}`));
  console.log([...out].sort().join('\n'));
  process.exit(0);
}

const hashes = (process.env.LEAK_GUARD_HASHES || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  .map(l => l.match(/^(\d+):([0-9a-f]{64})$/i)).filter(Boolean).map(m => ({ len: Number(m[1]), hex: m[2].toLowerCase() }));
if (!key || !hashes.length) {
  error('LEAK_GUARD_KEY or LEAK_GUARD_HASHES is not available, so nothing was checked. They live in the leak-guard environment (main only) and the Dependabot secrets.');
  process.exit(1);
}
const byLen = new Map();
hashes.forEach(({ len, hex }, i) => { if (!byLen.has(len)) byLen.set(len, new Map()); byLen.get(len).set(hex, i + 1); });
const lens = [...byLen.keys()].sort((a, b) => a - b);

const isAlnum = c => /[\p{L}\p{N}]/u.test(c || '');
const hump = (a, b) => /[\p{Ll}\p{N}]/u.test(a || '') && /\p{Lu}/u.test(b || '');
// Edge before original index i / after original index j (exclusive end): not between two letters/digits, except
// a camelCase hump when humps are allowed.
const edgeBefore = (s, i, humps) => !isAlnum(s[i - 1]) || !isAlnum(s[i]) || (humps && hump(s[i - 1], s[i]));
const edgeAfter = (s, j, humps) => !isAlnum(s[j]) || !isAlnum(s[j - 1]) || (humps && hump(s[j - 1], s[j]));

/** Indexes (1-based, into LEAK_GUARD_HASHES) of the terms found in one line of text. */
export function hits(text) {
  const found = new Set();
  if (!text) return [];
  const { chars, from } = normalize(text);
  const n = chars.length;
  for (let p = 0; p < n; p++) {
    const o = from[p];
    if (p > 0 && from[p - 1] === o) continue;   // only start at the first character of an original character
    const strict = edgeBefore(text, o, false);
    const soft = strict || edgeBefore(text, o, true);
    if (!soft) continue;
    for (const len of lens) {
      if (p + len > n) break;
      const humps = len >= 5;
      if (!strict && !humps) continue;
      const lastOrig = from[p + len - 1];
      if (p + len < n && from[p + len] === lastOrig) continue;   // the window ends inside an expanded character
      const end = lastOrig + (text.codePointAt(lastOrig) > 0xffff ? 2 : 1);
      if (!edgeAfter(text, end, humps)) continue;
      const k = byLen.get(len).get(hmac(key, chars.slice(p, p + len).join('')));
      if (k) found.add(k);
    }
  }
  return [...found].sort((a, b) => a - b);
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 30 });
const gitBuf = (...a) => execFileSync('git', a, { maxBuffer: 1 << 30 });
let found = 0;
const seen = new Set();
const report = (where, file) => {
  const k = `${where}\0${file ?? ''}`;
  if (seen.has(k)) return;
  seen.add(k); found++; error(`denylisted term found in ${where}`, file);
};
const checkName = (where, file) => { if (hits(file).length) report(`${where} (file name)`, file); };
const isBinary = buf => buf.subarray(0, 8000).includes(0);

// 1. The tree: every tracked file as it is now.
// --rev <commit>: scan that commit's tree from the object store (e.g. a bare clone), with no working tree at all.
const revAt = args.indexOf('--rev');
const rev = revAt >= 0 ? args.splice(revAt, 2)[1] : null;
if (revAt >= 0 && !/^[0-9a-f]{7,64}$/i.test(rev || '')) { error('--rev needs a commit sha'); process.exit(2); }
const files = (rev ? git('ls-tree', '-r', '-z', '--name-only', rev) : git('ls-files', '-z')).split('\0').filter(Boolean);
for (const f of files) {
  let buf;
  try { buf = gitBuf('show', `${rev ?? ''}:${f}`); } catch { continue; }   // e.g. a submodule
  checkName('tree', f);
  if (isBinary(buf)) continue;
  if (buf.toString('utf8').split('\n').some(l => hits(l).length)) report('tree', f);
}

// 2. The commits being added: content that was added and later removed still lands in history.
// GitHub noreply identities: <id>+<login>@users.noreply.github.com (users and bots) and noreply@github.com (web-flow).
const NOREPLY = /^(?:\d+\+)?[^@\s]+@users\.noreply\.github\.com$|^noreply@github\.com$/i;
const range = args[0];
let commits = [];
if (range) {
  const [base, head = 'HEAD'] = range.split('..');
  const validBase = base && !/^0+$/.test(base) && (() => { try { git('cat-file', '-e', `${base}^{commit}`); return true; } catch { return false; } })();
  commits = git('rev-list', ...(validBase ? [`${base}..${head}`] : ['-1', head])).split('\n').filter(Boolean);
  for (const c of commits) {
    const short = c.slice(0, 12);
    const meta = git('show', '-s', '--format=%an%n%ae%n%cn%n%ce%n%B', c);
    const mh = [...new Set(meta.split('\n').flatMap(hits))];
    if (mh.length) report(`commit ${short} (message or author)`);
    // Identity: a public commit carries its author's and committer's email forever, so both must be GitHub
    // noreply addresses. The email itself is never printed.
    const [ae = '', ce = ''] = git('show', '-s', '--format=%ae%n%ce', c).split('\n');
    for (const [who, email] of [['author', ae], ['committer', ce]]) {
      if (!NOREPLY.test(email.trim())) { found++; error(`commit ${short}: the ${who} email is not a GitHub noreply address; set git config user.email to your ID+login@users.noreply.github.com and recommit`); }
    }
    // Added lines per file, numbered as in the commit's version of the file.
    const patch = git('show', '--format=', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', '--no-renames', '--text', c);
    // A file that is binary in this commit (a NUL in its first 8000 bytes, the tree scan's rule above) is skipped like
    // in the tree scan: --text renders its bytes as lines, and compressed data (a video, an image) can spell a short
    // term by chance. Its name is still checked.
    let file = null, line = 0, binary = false;
    for (const l of patch.split('\n')) {
      if (l.startsWith('+++ ')) {
        file = l.slice(4).replace(/^b\//, '');
        binary = false;
        if (file !== '/dev/null') {
          checkName(`commit ${short}`, file);
          try { binary = isBinary(gitBuf('show', `${c}:${file}`)); } catch { binary = false; }
        }
        continue;
      }
      const m = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) { line = Number(m[1]); continue; }
      if (l.startsWith('+') && file) { if (!binary && hits(l.slice(1)).length) report(`commit ${short}`, file); line++; }
    }
  }
}
console.log(`leak guard: scanned ${files.length} tracked files${range ? ` and ${commits.length} commit(s)` : ''} against ${hashes.length} hashed terms`);

if (found) {
  error(`${found} finding(s). Remove the term(s) and rewrite the commits that added them; matched text is not shown.`);
  process.exit(1);
}
