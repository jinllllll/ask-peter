// The static site's local reference graph: the pages' src/href (index.html and t.html), ES-module imports (static, side-effect,
// re-export and dynamic with a string literal) and CSS url()s. Used to build and stamp the deploy folder.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/api\/)/i;
const local = ref => ref && !EXTERNAL.test(ref) && !ref.startsWith('${');
const clean = ref => ref.split(/[?#]/)[0].replace(/^\.\//, '').replace(/^\//, '');

export function refsOf(file, text) {
  const out = [];
  const add = (r, base) => { if (local(r)) out.push(posix.normalize(r.startsWith('/') ? clean(r) : posix.join(base, clean(r)))); };
  const dir = posix.dirname(file);
  if (file.endsWith('.html')) {
    for (const m of text.matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/g)) add(m[1], dir);
  } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
    for (const m of text.matchAll(/\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g)) add(m[1], dir);
    for (const m of text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) add(m[1], dir);
    for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1], dir);
  } else if (file.endsWith('.css')) {
    for (const m of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(m[1], dir);
  }
  return out;
}

/** Walks the graph from the site's pages (every top-level .html file under root, index.html first). Returns every reached file and the ones that don't exist. */
export function siteGraph(root, entry = pages(root)) {
  const seen = new Set(), missing = [], edges = [];
  const visit = (f, from) => {
    if (seen.has(f)) return;
    seen.add(f);
    const p = posix.join(root.replace(/\\/g, '/'), f);
    if (!existsSync(p)) { missing.push({ file: f, from }); return; }
    if (!/\.(html|m?js|css)$/.test(f)) return;
    for (const r of refsOf(f, readFileSync(p, 'utf8'))) { edges.push([f, r]); visit(r, f); }
  };
  for (const e of [entry].flat()) visit(e, null);
  return { files: [...seen], missing, edges };
}

/** The site's pages: index.html and any other top-level .html file (t.html, the shared-run page). */
export function pages(root) {
  const extra = existsSync(root) ? readdirSync(root).filter(f => f.endsWith('.html') && f !== 'index.html').sort() : [];
  return ['index.html', ...extra];
}

/** ES modules reachable from a module (default app.js; the module itself excluded): they resolve relative to it, so they're versioned with it. */
export function appModules(root, start = 'app.js') {
  const { edges } = siteGraph(root);
  const mods = new Set(), stack = [start];
  while (stack.length) {
    const f = stack.pop();
    for (const [a, b] of edges) if (a === f && /\.m?js$/.test(b) && !mods.has(b)) { mods.add(b); stack.push(b); }
  }
  mods.delete(start);
  return [...mods].sort();
}
