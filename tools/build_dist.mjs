// Builds the folder Azure Static Web Apps serves: copies the files deploy/public-files.txt lists, then checks
// that everything index.html, the ES modules and the CSS reference made it in. Fails on a missing reference or
// a list entry that matches nothing, so a stale list stops the deploy instead of shipping a broken site.
// Entries marked "(generated)" are written into the folder by a later build step (resume.pdf: tools/resume_pdf.py);
// references to them pass here, and --verify, run once the generators have, fails if one is missing.
//
//   node tools/build_dist.mjs <dist-folder> [--src <repo-folder>]
//   node tools/build_dist.mjs --verify <dist-folder> [--src <repo-folder>]
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { siteGraph } from './site_graph.mjs';

const GENERATED = /^(\S+)\s+\(generated\)$/;
const lines = src => readFileSync(join(src, 'deploy', 'public-files.txt'), 'utf8').split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
export function readAllowlist(src) {
  return lines(src).filter(l => !GENERATED.test(l));
}
/** Files a build step writes into the deploy folder after the copy (public-files.txt entries marked "(generated)"). */
export function generatedFiles(src) {
  return lines(src).map(l => l.match(GENERATED)?.[1]).filter(Boolean).map(f => {
    if (f.includes('..') || f.startsWith('/') || f.endsWith('/') || f.includes('*')) throw new Error(`public-files.txt: generated "${f}" must be one plain repo-relative file`);
    return f;
  });
}

function walk(dir, rel = '') {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap(e => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? walk(dir, r) : [r];
  });
}

export function expand(src, entry) {
  if (entry.includes('..') || entry.startsWith('/')) throw new Error(`public-files.txt: "${entry}" must be a plain repo-relative path`);
  if (entry.endsWith('/')) {
    const d = entry.slice(0, -1);
    return existsSync(join(src, d)) && statSync(join(src, d)).isDirectory() ? walk(src, d) : [];
  }
  const glob = entry.match(/^(.*\/)?\*(\.[\w]+)$/);
  if (glob) {
    const d = (glob[1] || '').replace(/\/$/, '');
    if (!existsSync(join(src, d || '.'))) return [];
    return readdirSync(join(src, d || '.'), { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith(glob[2])).map(e => (d ? `${d}/${e.name}` : e.name));
  }
  return existsSync(join(src, entry)) && statSync(join(src, entry)).isFile() ? [entry] : [];
}

const missingRefs = (dist, allow = []) => siteGraph(dist).missing.filter(m => !allow.includes(m.file))
  .map(m => `${m.from} references ${m.file}, which isn't in the deploy folder: add it to deploy/public-files.txt`);

/**
 * Points the built site at an API on another origin (the fallback in deploy/FALLBACK.md): sets index.html's
 * <meta name="api-base"> and adds that origin to the CSP's connect-src, so fetches to it are allowed and nothing else is.
 */
export function setApiBase(dist, base) {
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(base)) throw new Error(`--api-base must be a bare https origin, got "${base}"`);
  const ix = join(dist, 'index.html');
  const page = readFileSync(ix, 'utf8');
  if (!page.includes('<meta name="api-base" content="">')) throw new Error('index.html has no empty api-base meta tag');
  writeFileSync(ix, page.replace('<meta name="api-base" content="">', `<meta name="api-base" content="${base}">`));
  const cf = join(dist, 'staticwebapp.config.json');
  const cfg = JSON.parse(readFileSync(cf, 'utf8'));
  const csp = cfg.globalHeaders?.['Content-Security-Policy'];
  if (!csp || !/connect-src 'self'/.test(csp)) throw new Error("staticwebapp.config.json's CSP has no connect-src 'self'");
  cfg.globalHeaders['Content-Security-Policy'] = csp.replace("connect-src 'self'", `connect-src 'self' ${base}`);
  writeFileSync(cf, JSON.stringify(cfg, null, 2) + '\n');
}

export function buildDist(src, dist) {
  const errors = [], files = new Set();
  const generated = generatedFiles(src);
  for (const entry of readAllowlist(src)) {
    const hit = expand(src, entry);
    if (!hit.length) errors.push(`public-files.txt: "${entry}" matches no file`);
    hit.forEach(f => files.add(f));
  }
  if (errors.length) return { errors, files: [] };
  rmSync(dist, { recursive: true, force: true });
  for (const f of files) { mkdirSync(dirname(join(dist, f)), { recursive: true }); copyFileSync(join(src, f), join(dist, f)); }
  errors.push(...missingRefs(dist, generated));
  return { errors, files: [...files].sort(), generated };
}

/** A finished deploy folder: every generated file is there, and nothing references a file that isn't. */
export function verifyDist(src, dist) {
  const absent = generatedFiles(src).filter(f => !existsSync(join(dist, f)));
  return [...absent.map(f => `${f} (generated) is missing from the deploy folder: run its build step`), ...missingRefs(dist, absent)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--src');
  const src = resolve(i >= 0 ? args.splice(i, 2)[1] : join(dirname(fileURLToPath(import.meta.url)), '..'));
  const v = args.indexOf('--verify');
  if (v >= 0) args.splice(v, 1);
  const j = args.indexOf('--api-base');
  const apiBase = j >= 0 ? args.splice(j, 2)[1] : '';
  const dist = args[0];
  if (!dist) { console.error('usage: build_dist.mjs [--verify] <dist> [--src <repo>] [--api-base https://<host>]'); process.exit(2); }
  if (v >= 0) {
    const errors = verifyDist(src, resolve(dist));
    if (errors.length) { errors.forEach(e => console.error(e)); process.exit(1); }
    console.log(`verified ${dist}: generated files present, every reference resolves`);
  } else {
    const { errors, files, generated } = buildDist(src, resolve(dist));
    if (errors.length) { errors.forEach(e => console.error(e)); process.exit(1); }
    if (apiBase) { setApiBase(resolve(dist), apiBase); console.log(`api base: ${apiBase}`); }
    console.log(`built ${dist}: ${files.length} files${generated.length ? ` (still to generate: ${generated.join(', ')})` : ''}`);
  }
}
