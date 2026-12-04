// Owner takedown of a shared run (docs/takedown.md): deletes the share row behind /t/<id>, removes the id's "Reported
// break" entry from data/breaks.json, and deletes the private break snapshot .private/breaks/<id>.json.
// Uses api/local.settings.json (RATE_STORAGE_TABLE_URL and your Azure CLI login; a connection string is ignored), like
// tools/verify_break.mjs. It prints only the id and what was removed: never the question, the answer or settings.
//   node tools/share_takedown.mjs <share-id>                   # delete the row, the breaks.json entry and the snapshot
//   node tools/share_takedown.mjs <share-id> --keep-snapshot   # keep the private snapshot (e.g. evidence for a fix)
// Exit code: 0 done (also when there was nothing left to remove), 1 an error.
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SHARE_ID_RE } from '../js/challenge.js';
import { snapshotFile } from './verify_break.mjs';

const root = new URL('../', import.meta.url);
const BREAKS = new URL('data/breaks.json', root);

/**
 * Takes a share down. `store.deleteShare(id)` resolves true when it deleted a row (api/src/share.js tableStore);
 * `breaks` reads and writes data/breaks.json; `snapshot` removes the private snapshot (true if there was one).
 * Returns { id, row, break_entry, snapshot } (each true if something was removed) and logs one line per step.
 */
export async function takedown(id, { store, breaks, snapshot, keepSnapshot = false, log = () => {} }) {
  if (!SHARE_ID_RE.test(id || '')) throw new Error('give the 22-character share id (the part after /t/)');
  const row = await store.deleteShare(id);
  log(row ? `deleted share row ${id}: /t/${id} now shows "This link doesn't exist."` : `no share row ${id} (already deleted, purged after expiry, or never created)`);
  const map = breaks.read();
  const breakEntry = Boolean(map && typeof map === 'object' && !Array.isArray(map) && Object.hasOwn(map, id));
  if (breakEntry) {
    const { [id]: _gone, ...rest } = map;
    breaks.write(rest);
    log(`removed ${id} from data/breaks.json: commit and deploy it to take the "Reported break" banner down`);
  } else log(`no data/breaks.json entry for ${id}`);
  const snap = keepSnapshot ? false : snapshot.remove(id);
  log(keepSnapshot ? 'kept the private snapshot (--keep-snapshot)' : snap ? `deleted the private snapshot .private/breaks/${id}.json` : `no private snapshot for ${id}`);
  return { id, row, break_entry: breakEntry, snapshot: snap };
}

/** data/breaks.json, written back in its committed shape (two-space JSON, newline at the end). */
export const breaksFile = (file = BREAKS) => ({
  read: () => JSON.parse(readFileSync(file, 'utf8')),
  write: map => writeFileSync(file, `${JSON.stringify(map, null, 2)}\n`),
});

async function shareStore() {
  const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values || {};
  for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
  if (!process.env.RATE_STORAGE_TABLE_URL) throw new Error('needs RATE_STORAGE_TABLE_URL in api/local.settings.json (keyless access)');
  delete process.env.RATE_STORAGE_CONNECTION_STRING;
  const { tableClient } = await import(new URL('api/src/ratelimit.js', root));
  const { tableStore } = await import(new URL('api/src/share.js', root));
  const t = tableClient(process.env.SHARE_TABLE || 'shares');
  return tableStore(async () => t);
}

async function main(argv) {
  const [id] = argv;
  if (!SHARE_ID_RE.test(id || '')) { console.error('give the 22-character share id (the part after /t/)'); return 1; }
  const snapshot = { remove: x => { const f = snapshotFile(x); if (!existsSync(f)) return false; rmSync(f); return true; } };
  await takedown(id, { store: await shareStore(), breaks: breaksFile(), snapshot, keepSnapshot: argv.includes('--keep-snapshot'), log: m => console.log(m) });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // A storage error is reported by its status or code only; its message could carry the table's address.
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => {
    console.error(`takedown failed: ${e?.statusCode || e?.code ? `storage error ${e.statusCode ?? ''} ${e.code ?? ''}`.trim() : e?.message}`);
    process.exitCode = 1;
  });
}
