// Cache-busts a built site folder: copies app.js and styles.css to v/<version>/ (served immutable), points
// index.html at them, and makes styles.css's font URL absolute so it still resolves from the versioned folder.
// Other top-level pages (t.html) get the same: their absolute /styles.css and entry modules point at v/<version>/.
// The unversioned /app.js and /styles.css stay as no-cache fallbacks. app.js reads the version from its own
// URL and adds ?v=<version> to the data files it fetches, so a deploy is visible on the next page load. The served
// data/system_card.json gets the version as its git_sha stamp (tools/card_stamp.mjs).
//
//   node tools/stamp_dist.mjs <dist-folder> <version>
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { appModules, pages } from './site_graph.mjs';
import { CARD, stampCard } from './card_stamp.mjs';

const [dist, version] = process.argv.slice(2);
if (!dist || !/^[0-9a-f]{7,40}$/.test(version || '')) { console.error('usage: stamp_dist.mjs <dist> <git short sha>'); process.exit(2); }

const vdir = join(dist, 'v', version);
mkdirSync(vdir, { recursive: true });
copyFileSync(join(dist, 'app.js'), join(vdir, 'app.js'));
// ES modules app.js imports resolve relative to it, so they're versioned alongside it.
for (const m of appModules(dist)) {
  if (!existsSync(join(dist, m))) { console.error(`${m} is missing from ${dist}: app.js imports it`); process.exit(1); }
  mkdirSync(join(vdir, m, '..'), { recursive: true });
  copyFileSync(join(dist, m), join(vdir, m));
}
for (const f of ['data/traces/index.json', CARD]) if (!existsSync(join(dist, f))) { console.error(`${f} is missing from ${dist}`); process.exit(1); }
// The served System card names the commit deployed; the committed one carries no stamp (tools/card_stamp.mjs).
writeFileSync(join(dist, CARD), stampCard(readFileSync(join(dist, CARD), 'utf8'), version));
const css = readFileSync(join(dist, 'styles.css'), 'utf8').replace(/url\("fonts\//g, 'url("/fonts/');
writeFileSync(join(vdir, 'styles.css'), css);
writeFileSync(join(dist, 'styles.css'), css);

let html = readFileSync(join(dist, 'index.html'), 'utf8');
const swaps = [['href="styles.css"', `href="/v/${version}/styles.css"`], ['src="app.js"', `src="/v/${version}/app.js"`]];
for (const [a, b] of swaps) {
  if (!html.includes(a)) { console.error(`index.html has no ${a}`); process.exit(1); }
  html = html.replace(a, b);
}
// A modulepreload must name the versioned copy the import graph loads, or the browser fetches the module twice.
const modules = new Set(appModules(dist));
html = html.replace(/<link rel="modulepreload" href="([^"]+)"([^>]*)>/g, (tag, href, rest) => {
  if (!modules.has(href)) { console.error(`index.html preloads ${href}, which app.js doesn't import`); process.exit(1); }
  return `<link rel="modulepreload" href="/v/${version}/${href}"${rest}>`;
});
// The link preview: ?v=<version> on og:image and twitter:image, so a share card refetches the image this deploy built.
const ogVersion = text => text.replace(/(<meta (?:property="og:image"|name="twitter:image") content="https:\/\/peterjin\.dev\/og\.png)"/g, `$1?v=${version}"`);
html = ogVersion(html);
if ((html.match(/og\.png\?v=/g) || []).length !== 2) { console.error('index.html: expected og:image and twitter:image to point at /og.png'); process.exit(1); }
writeFileSync(join(dist, 'index.html'), html);

// Other pages (t.html, served at /t/<id>) link their stylesheet and entry module by absolute path: point them at the
// versioned copies, with each entry module's own import graph copied alongside.
let extra = 0;
for (const page of pages(dist).filter(p => p !== 'index.html')) {
  let text = readFileSync(join(dist, page), 'utf8');
  text = text.replace('href="/styles.css"', `href="/v/${version}/styles.css"`);
  text = text.replace(/<script type="module" src="\/([^"]+)"><\/script>/g, (tag, src) => {
    for (const m of [src, ...appModules(dist, src)]) {
      if (!existsSync(join(dist, m))) { console.error(`${m} is missing from ${dist}: ${page} loads it`); process.exit(1); }
      mkdirSync(join(vdir, m, '..'), { recursive: true });
      copyFileSync(join(dist, m), join(vdir, m));
    }
    extra++;
    return `<script type="module" src="/v/${version}/${src}"></script>`;
  });
  text = ogVersion(text);
  if (/(?:href|src)="\/(?:styles\.css|js\/)/.test(text)) { console.error(`${page} still loads an unversioned stylesheet or module`); process.exit(1); }
  writeFileSync(join(dist, page), text);
}
console.log(`stamped ${version}: /v/${version}/app.js, its ${modules.size} modules, /v/${version}/styles.css${extra ? `, and ${extra} other page entr${extra > 1 ? 'ies' : 'y'}` : ''}`);
