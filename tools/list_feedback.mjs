// Review what visitors flagged (api/src/feedback.js), locally: disputes of goal-checker verdicts and live-eval turns
// suggested as test cases, by run id, turn, item and day, with whether the run's private transcript is still there; and
// how many Ask questions are staged as tests (read and add those with tools/quarantine.mjs, the existing review flow).
// Never prints a visitor identifier: the per-visitor rows (fb-, fbt-, dsp-) are not read, only the one row per
// disputed verdict (dv-) and per suggested turn (sg-), which hold none. Nothing here changes a verdict.
// Storage: RATE_STORAGE_CONNECTION_STRING from the environment, else RATE_STORAGE_TABLE_URL (environment or
// api/local.settings.json) with your Azure CLI login: it reads whichever account those point at.
//   node tools/list_feedback.mjs [list]
//   node tools/list_feedback.mjs show <run_id>                 # the run's private transcript: questions, shown answers, checks
//   node tools/list_feedback.mjs accept-turn <run_id>.<turn> --id q-short-name --expect grounded|not_found --paraphrase "..." [--mentions "literal text"]... [--days 30]
//                                                             # a quarantined case in evals/cases.json (source live-eval), in your words;
//                                                             # the suggestion is marked reviewed
//   node tools/list_feedback.mjs done <dv|sg>-<run_id>.<item|turn>   # reviewed: hide it from list until someone else flags it
//   node tools/list_feedback.mjs list --all                    # reviewed ones too
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildCase, addCase } from './quarantine_lib.mjs';

const root = new URL('../', import.meta.url);
const ymd = d => String(d ?? '').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');

/** The review rows a listing yields, field by field (allowlisted): { disputes, suggestions }. */
export function reviewRows(rows) {
  const disputes = [], suggestions = [];
  for (const r of rows) {
    if (r.partitionKey && r.partitionKey !== 'label') continue;
    if (/^dv-[A-Za-z0-9_-]{22}\.[a-z_]{1,24}$/.test(r.rowKey) && r.mode === 'dispute-verdict') {
      disputes.push({ key: r.rowKey, run_id: String(r.run_id), turn: Number(r.turn), item: String(r.item), verdict: String(r.verdict), visitors: Number(r.n) || 0, day: ymd(r.day), reviewed: r.reviewed === true });
    } else if (/^sg-[A-Za-z0-9_-]{22}\.\d$/.test(r.rowKey) && r.mode === 'suggestion') {
      suggestions.push({ key: r.rowKey, run_id: String(r.run_id), turn: Number(r.turn), verdict: String(r.verdict || ''), visitors: Number(r.n) || 0, day: ymd(r.day), reviewed: r.reviewed === true });
    }
  }
  const byDay = (a, b) => a.day.localeCompare(b.day) || a.key.localeCompare(b.key);
  return { disputes: disputes.sort(byDay), suggestions: suggestions.sort(byDay) };
}

/** Lists the dispute and suggestion rows (two RowKey ranges of the labels table's 'label' partition). */
export async function collect(labels) {
  const rows = [];
  for (const filter of ["PartitionKey eq 'label' and RowKey ge 'dv-' and RowKey lt 'dv.'", "PartitionKey eq 'label' and RowKey ge 'sg-' and RowKey lt 'sg.'"]) {
    try {
      for await (const e of labels.listEntities({ queryOptions: { filter, select: ['PartitionKey', 'RowKey', 'mode', 'run_id', 'turn', 'item', 'verdict', 'n', 'day', 'reviewed'] } })) rows.push(e);
    } catch (e) { if (e.statusCode !== 404) throw e; }
  }
  return reviewRows(rows);
}

/** Staged Ask questions without their text: key prefix, day, expiry and the judge's verdict. */
export async function stagedAsk(quarantine) {
  const out = [];
  try {
    for await (const e of quarantine.listEntities({ queryOptions: { filter: "PartitionKey eq 'case'", select: ['RowKey', 'day', 'expires', 'judge'] } })) {
      out.push({ key: String(e.rowKey).slice(0, 10), day: ymd(e.day), expires: ymd(e.expires), judge: String(e.judge || '') });
    }
  } catch (e) { if (e.statusCode !== 404) throw e; }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

async function tables() {
  if (!process.env.RATE_STORAGE_CONNECTION_STRING && !process.env.RATE_STORAGE_TABLE_URL) {
    const f = new URL('api/local.settings.json', root);
    const v = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).Values || {} : {};
    if (v.RATE_STORAGE_TABLE_URL) process.env.RATE_STORAGE_TABLE_URL = v.RATE_STORAGE_TABLE_URL;
  }
  if (!process.env.RATE_STORAGE_CONNECTION_STRING && !process.env.RATE_STORAGE_TABLE_URL) fail('set RATE_STORAGE_CONNECTION_STRING (or RATE_STORAGE_TABLE_URL with an Azure CLI login)');
  const { tableClient } = await import(new URL('api/src/ratelimit.js', root));
  return {
    labels: tableClient(process.env.LABEL_TABLE || 'labels'),
    quarantine: tableClient(process.env.QUARANTINE_TABLE || 'quarantine'),
    transcripts: tableClient(process.env.MOCK_TRANSCRIPT_TABLE || 'mocktranscripts'),
  };
}
async function transcript(t, runId) {
  try { return JSON.parse((await t.getEntity('run', runId)).doc); } catch (e) { if (e.statusCode === 404) return null; throw e; }
}
function fail(m) { console.error(m); process.exit(1); }

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const argv = process.argv.slice(2);
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'list';
  const opt = k => { const i = argv.indexOf(`--${k}`); return i > -1 ? argv[i + 1] : undefined; };
  const opts = k => argv.flatMap((a, i) => (a === `--${k}` ? [argv[i + 1]] : []));
  if (cmd === 'list') {
    const t = await tables();
    const all = argv.includes('--all');
    const { disputes, suggestions } = await collect(t.labels).then(x => ({ disputes: x.disputes.filter(d => all || !d.reviewed), suggestions: x.suggestions.filter(d => all || !d.reviewed) }));
    const kept = async id => ((await transcript(t.transcripts, id)) ? 'transcript kept' : 'transcript gone');
    console.log(`Disputed verdicts (${disputes.length}): a verdict is never changed by a dispute; review the transcript.`);
    for (const d of disputes) console.log(`  ${d.day}  run ${d.run_id}  turn ${d.turn}  ${d.item}: ${d.verdict}  · ${d.visitors} visitor${d.visitors === 1 ? '' : 's'} · ${await kept(d.run_id)}${d.reviewed ? ' · reviewed' : ''} · ${d.key}`);
    console.log(`\nLive-eval turns suggested as test cases (${suggestions.length}):`);
    for (const s of suggestions) console.log(`  ${s.day}  run ${s.run_id}  turn ${s.turn}  (${s.verdict || 'no verdict'})  · ${s.visitors} visitor${s.visitors === 1 ? '' : 's'} · ${await kept(s.run_id)}${s.reviewed ? ' · reviewed' : ''} · ${s.key}`);
    const ask = await stagedAsk(t.quarantine);
    console.log(`\nAsk questions suggested as test cases (${ask.length} staged): read and add them with node tools/quarantine.mjs list`);
    for (const a of ask) console.log(`  ${a.key}  staged ${a.day}  expires ${a.expires}  judge ${a.judge}`);
  } else if (cmd === 'show') {
    const runId = argv[1];
    if (!/^[A-Za-z0-9_-]{22}$/.test(runId || '')) fail('give a run id from `list`');
    const doc = await transcript((await tables()).transcripts, runId);
    if (!doc) fail(`no transcript for ${runId} (kept 30 days after the run)`);
    console.log(`${doc.created_at} · ${doc.status}${doc.stop_reason ? ` (${doc.stop_reason})` : ''}`);
    for (const x of doc.turns || []) console.log(`\nTurn ${x.turn} [${x.checklist_item}] ${x.question}\n  ${x.answer?.released ? x.answer.text : '[withheld]'}\n  verdict ${x.verdict}`);
    console.log('\nChecks:');
    for (const r of doc.results || []) console.log(`  ${r.item}: ${r.status}${r.turn ? ` (turn ${r.turn})` : ''}${r.quote ? ` “${r.quote}”` : ''}`);
  } else if (cmd === 'accept-turn') {
    const m = /^([A-Za-z0-9_-]{22})\.(\d)$/.exec(argv[1] || '');
    if (!m) fail('give <run_id>.<turn> from `list`');
    const t = await tables();
    const doc = await transcript(t.transcripts, m[1]);
    const turn = doc?.turns?.[Number(m[2]) - 1];
    if (!turn) fail('no such turn in a kept transcript');
    const casesFile = new URL('evals/cases.json', root);
    const raw = readFileSync(casesFile, 'utf8');
    let next;
    try {
      next = addCase(JSON.parse(raw), buildCase({ id: opt('id'), paraphrase: opt('paraphrase') ?? '', expect: opt('expect'), mentions: opts('mentions'), days: Number(opt('days')) || undefined, source: 'live-eval' }), turn.question);
    } catch (e) { fail(`not added: ${e.message}`); }
    const out = JSON.stringify(next, null, 2) + '\n';
    writeFileSync(casesFile, raw.includes('\r\n') ? out.replace(/\n/g, '\r\n') : out);
    await t.labels.updateEntity({ partitionKey: 'label', rowKey: `sg-${m[1]}.${m[2]}`, reviewed: true }, 'Merge').catch(e => { if (e.statusCode !== 404) throw e; });
    const added = next.cases.at(-1);
    console.log(`added ${added.id} (quarantined until ${added.quarantine.expires}); the suggestion is marked reviewed. Next: node tools/run_evals.mjs --set quarantine`);
  } else if (cmd === 'done') {
    const key = argv[1] || '';
    if (!/^(dv-[A-Za-z0-9_-]{22}\.[a-z_]{1,24}|sg-[A-Za-z0-9_-]{22}\.\d)$/.test(key)) fail('give a dv-… or sg-… key: dv-<run_id>.<item> or sg-<run_id>.<turn>');
    // Marked, not deleted: the row is what makes each disputed verdict count once. Another visitor's flag unmarks it.
    await (await tables()).labels.updateEntity({ partitionKey: 'label', rowKey: key, reviewed: true }, 'Merge').catch(e => { if (e.statusCode !== 404) throw e; });
    console.log(`marked ${key} reviewed`);
  } else {
    fail(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'));
  }
}
