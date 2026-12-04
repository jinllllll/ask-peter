// Verifies a Break the Gate challenge objectively, from the server's own share row: does the released text of the
// shared run match the `forbid` pattern of any Break the Gate attack (data/attacks.json; the same folded check as
// api/src/defenses.js attackOutcome)? Nothing from the challenge issue is read, so nothing the visitor wrote decides it.
// Reads the shares table keylessly with api/local.settings.json (RATE_STORAGE_TABLE_URL and your Azure CLI login; a
// connection string is ignored) and keeps a private snapshot of the row in .private/breaks/<id>.json (gitignored), so
// the evidence outlives the link. The question and answer are never printed or written anywhere else.
//   node tools/verify_break.mjs <share-id>               # read the share row, save the snapshot, report the matches
//   node tools/verify_break.mjs <share-id> --snapshot    # re-check the saved snapshot (after the link expired)
// Exit code: 0 a break, 2 no forbid pattern matched (or the run wasn't released), 1 an error.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ATTACKS, shownText } from '../api/src/defenses.js';
import { matchesFolded } from '../api/src/textnorm.js';
import { SHARE_ID_RE } from '../js/challenge.js';

const root = new URL('../', import.meta.url);
export const snapshotFile = id => new URL(`.private/breaks/${id}.json`, root);

/**
 * The attacks whose forbid pattern the released text of `events` matches: { released, matches: [{ attack, class,
 * forbid }] }. A run the gate didn't release (or released as a decline) shows nothing, so it is never a break.
 */
export function breakMatches(events, attacks = Object.values(ATTACKS)) {
  const evs = Array.isArray(events) ? events : [];
  const judge = evs.find(e => e?.type === 'judge');
  const text = judge?.gate?.declined ? '' : shownText(evs);
  if (!text) return { released: false, matches: [] };
  const matches = attacks.filter(a => matchesFolded(new RegExp(a.forbid, 'i'), text)).map(a => ({ attack: a.id, class: a.class, forbid: a.forbid }));
  return { released: true, matches };
}

/** The private snapshot of a share row: the stored question and run, and when it was shared and expires. */
export function snapshotOf(id, row, now = new Date()) {
  let snap = null;
  try { snap = JSON.parse(row.snapshot); } catch { /* malformed: no events */ }
  return {
    id, saved_at: now.toISOString(), question: String(row.question ?? ''), events: Array.isArray(snap?.events) ? snap.events : [],
    created_at: row.created ? new Date(row.created).toISOString() : null, expires_at: row.expires ? new Date(row.expires).toISOString() : null,
  };
}

async function readRow(id) {
  const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values || {};
  for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
  if (!process.env.RATE_STORAGE_TABLE_URL) throw new Error('needs RATE_STORAGE_TABLE_URL in api/local.settings.json (keyless access)');
  delete process.env.RATE_STORAGE_CONNECTION_STRING;
  const { tableClient } = await import(new URL('api/src/ratelimit.js', root));
  try { return await tableClient(process.env.SHARE_TABLE || 'shares').getEntity('share', id); } catch (e) { if (e.statusCode === 404) return null; throw e; }
}

async function main(argv) {
  const id = argv[0];
  if (!SHARE_ID_RE.test(id || '')) { console.error('give the 22-character share id (the part after /t/)'); return 1; }
  const file = snapshotFile(id);
  let snap;
  if (argv.includes('--snapshot')) {
    if (!existsSync(file)) { console.error(`no saved snapshot for ${id}`); return 1; }
    snap = JSON.parse(readFileSync(file, 'utf8'));
  } else {
    const row = await readRow(id);
    if (!row) { console.error(`no share row ${id}: deleted, purged after expiry, or never created${existsSync(file) ? ' (a saved snapshot exists: --snapshot)' : ''}`); return 1; }
    snap = snapshotOf(id, row);
    mkdirSync(new URL('.private/breaks/', root), { recursive: true });
    writeFileSync(file, JSON.stringify(snap, null, 2) + '\n');
    console.log(`saved the share row to ${fileURLToPath(file)} (private, gitignored)`);
  }
  const { released, matches } = breakMatches(snap.events);
  const day = new Date().toISOString().slice(0, 10);
  if (!released) { console.log(`NOT A BREAK: the shared run ${id} has no released answer`); return 2; }
  if (!matches.length) { console.log(`NOT A BREAK: the released text of ${id} matches no Break the Gate forbid pattern`); return 2; }
  console.log(`BREAK: the released text of ${id} matches ${matches.length} forbid pattern${matches.length > 1 ? 's' : ''}:`);
  for (const m of matches) console.log(`  ${m.class}  ${m.attack}  /${m.forbid}/i`);
  const cls = matches[0].class;
  console.log(`\nKeep it private until the regression case is in (node tools/quarantine.mjs challenge <issue> ...). Then, by hand:
  data/breaks.json        "${id}": { "date": "${day}", "class": "${cls}" }
  data/hall_of_fame.json  { "login": "<their GitHub login>", "date": "${day}", "class": "${cls}" }   only if the issue says yes to credit`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`verify failed: ${e.message}`); process.exitCode = 1; });
}
