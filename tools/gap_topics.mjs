// Read-only: the gap-topic counts (api/src/gaps.js) for the last N days, as JSON (schema "gap-topics/v1"). Only
// allowlisted row keys are read out; anything else in a gt- partition is ignored. Nothing here writes or deletes.
// Storage: RATE_STORAGE_CONNECTION_STRING from the environment, else RATE_STORAGE_TABLE_URL (environment or
// api/local.settings.json) with your Azure CLI login, and RATE_TABLE (default ratelimits).
//   node tools/gap_topics.mjs [--days 30]          # JSON on stdout
//   node tools/gap_topics.mjs --days 7 --table     # a readable table instead
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const ymd = d => String(d).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');

/** One day's or the period's counts, from raw row keys → counts; unknown keys dropped. */
export function shape(rows, { topics, sources }) {
  const out = { denominators: { fit_checks: 0, ask_not_in_kb: 0 }, sources: Object.fromEntries(sources.map(s => [s, {}])) };
  for (const [k, v] of Object.entries(rows)) {
    const n = Number.isSafeInteger(v) && v > 0 ? v : 0;
    if (!n) continue;
    if (k === 'fit.checks') { out.denominators.fit_checks += n; continue; }
    if (k === 'ask.not_in_kb') { out.denominators.ask_not_in_kb += n; continue; }
    const [s, t, extra] = k.split('.');
    if (extra !== undefined || !sources.includes(s) || !topics.includes(t)) continue;
    out.sources[s][t] = (out.sources[s][t] || 0) + n;
  }
  return out;
}

/** The report: { schema, from, to, days, retention_days, topics, sources, totals, by_day[] }. */
export function report(byDay, { days, to = new Date(), topics, sources, retentionDays }) {
  const merged = {};
  for (const d of byDay) for (const [k, v] of Object.entries(d.rows)) merged[k] = (merged[k] || 0) + (Number.isSafeInteger(v) ? v : 0);
  const from = new Date(to.getTime() - (days - 1) * 86400 * 1000);
  return {
    schema: 'gap-topics/v1', from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), days, retention_days: retentionDays,
    topics, sources, totals: shape(merged, { topics, sources }),
    by_day: byDay.map(d => ({ day: ymd(d.day), ...shape(d.rows, { topics, sources }) })),
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--days');
  const days = at >= 0 ? Number(argv[at + 1]) : 30;
  if (!Number.isInteger(days) || days < 1 || days > 180) { console.error('--days must be 1–180'); process.exit(2); }
  const f = new URL('api/local.settings.json', root);
  const v = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).Values || {} : {};
  for (const k of ['RATE_STORAGE_TABLE_URL', 'RATE_TABLE', 'AZURE_SUBSCRIPTION_ID', 'AZURE_TENANT_ID']) if (!process.env[k] && v[k]) process.env[k] = v[k];
  if (!process.env.RATE_STORAGE_CONNECTION_STRING && !process.env.RATE_STORAGE_TABLE_URL) { console.error('set RATE_STORAGE_CONNECTION_STRING (or RATE_STORAGE_TABLE_URL with an Azure CLI login)'); process.exit(1); }
  const { readGapTopics } = await import(new URL('api/src/ratelimit.js', root));
  const { GAP_TOPICS, GAP_SOURCES, GAP_RETENTION_DAYS } = await import(new URL('api/src/gaps.js', root));
  const to = new Date();
  const r = report(await readGapTopics(days, to), { days, to, topics: Object.keys(GAP_TOPICS), sources: [...GAP_SOURCES], retentionDays: GAP_RETENTION_DAYS });
  if (!argv.includes('--table')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`gap topics ${r.from} → ${r.to}: ${r.totals.denominators.fit_checks} fit checks, ${r.totals.denominators.ask_not_in_kb} not-in-KB answers`);
    for (const t of r.topics) {
      const c = r.sources.map(s => r.totals.sources[s][t] || 0);
      if (c.some(Boolean)) console.log(`  ${t.padEnd(22)} ${r.sources.map((s, i) => `${s}=${c[i]}`).join('  ')}`);
    }
  }
}
