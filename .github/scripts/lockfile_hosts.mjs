#!/usr/bin/env node
// Lockfile host allowlist: every package in every tracked lockfile must come from the public npm registry over
// HTTPS, with an integrity hash, and every tracked .npmrc may only point at that registry. A lockfile written
// while a private mirror was configured fails here before it can land. Offending URLs are reported as file:line
// only (the host itself may be private).
//
//   node .github/scripts/lockfile_hosts.mjs              # every tracked lockfile and .npmrc
//   node .github/scripts/lockfile_hosts.mjs --rev <sha>  # the same, read from a commit (works in a bare clone)
//   node .github/scripts/lockfile_hosts.mjs <file>...    # just these files
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_HOSTS = new Set(['registry.npmjs.org']);
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']);
const isChecked = f => LOCKFILES.has(basename(f)) || basename(f) === '.npmrc';

function urlProblem(u) {
  let url;
  try { url = new URL(u); } catch { return 'not a URL'; }
  if (url.protocol !== 'https:') return 'not https';
  if (!ALLOWED_HOSTS.has(url.hostname)) return 'host not on the allowlist';
  return null;
}

/** Problems in one file's text: [{ line, problem }]. */
export function checkText(file, text) {
  const out = [];
  const lines = text.split('\n');
  const name = basename(file);
  if (name === 'package-lock.json' || name === 'npm-shrinkwrap.json') {
    const lock = JSON.parse(text);
    const lineOf = needle => lines.findIndex(l => l.includes(needle)) + 1 || undefined;
    for (const [path, pkg] of Object.entries(lock.packages || {})) {
      if (!path || pkg.link || pkg.inBundle) continue;   // the root, workspace links and bundled deps have no tarball
      const where = lineOf(`"${path}"`);
      if (!pkg.resolved) { out.push({ line: where, problem: 'package has no resolved URL' }); continue; }
      const p = urlProblem(pkg.resolved);
      if (p) out.push({ line: lineOf(pkg.resolved) ?? where, problem: p });
      if (!pkg.integrity) out.push({ line: where, problem: 'package has no integrity hash' });
      else if (!/(^|\s)sha512-/.test(pkg.integrity)) out.push({ line: where, problem: 'integrity is not sha512', warning: true });
    }
    // lockfileVersion 1 nests dependencies instead of listing packages.
    const walk = deps => Object.values(deps || {}).forEach(d => {
      if (d.resolved) { const p = urlProblem(d.resolved); if (p) out.push({ line: lineOf(d.resolved), problem: p }); }
      walk(d.dependencies);
    });
    if (!lock.packages) walk(lock.dependencies);
    return out;
  }
  lines.forEach((l, i) => {
    const urls = name === '.npmrc'
      ? (l.match(/^\s*(?:@[^:]+:)?registry\s*=\s*(\S+)/) || []).slice(1)
      : l.match(/(?:resolved|tarball)[:"\s]+"?(\w+:\/\/[^"\s,}]+)/)?.slice(1) || [];
    for (const u of urls) { const p = urlProblem(u); if (p) out.push({ line: i + 1, problem: p }); }
  });
  return out;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  // --rev <commit>: check that commit's tree from the object store (e.g. a bare clone), with no working tree.
  const rev = args[0] === '--rev' ? args.splice(0, 2)[1] : null;
  if (rev !== null && !/^[0-9a-f]{7,64}$/i.test(rev)) { console.error('--rev needs a commit sha'); process.exit(2); }
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
  const files = args.length ? args : (rev ? git('ls-tree', '-r', '-z', '--name-only', rev) : git('ls-files', '-z')).split('\0').filter(f => f && isChecked(f));
  const read = f => (rev ? git('show', `${rev}:${f}`) : readFileSync(f, 'utf8'));
  const gh = process.env.GITHUB_ACTIONS === 'true';
  let bad = 0, warned = 0;
  for (const f of files) {
    let problems;
    try { problems = checkText(f, read(f)); } catch (e) { problems = [{ problem: `could not be parsed (${e.message.slice(0, 80)})` }]; }
    for (const { line, problem, warning } of problems) {
      if (warning) { warned++; if (gh) console.log(`::warning title=Lockfile integrity,file=${f}${line ? `,line=${line}` : ''}::${problem}`); continue; }
      bad++;
      console.log(gh ? `::error title=Lockfile hosts,file=${f}${line ? `,line=${line}` : ''}::${problem}` : `${f}${line ? `:${line}` : ''}: ${problem}`);
    }
  }
  console.log(`lockfile hosts: ${files.length} file(s) checked, ${bad} problem(s), ${warned} weak integrity hash(es) (warning only); allowed: ${[...ALLOWED_HOSTS].join(', ')} over https`);
  process.exit(bad ? 1 : 0);
}
