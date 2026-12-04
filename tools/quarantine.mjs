// Review the questions visitors offered as tests (a thumbs-down with "use my question as a test" ticked, staged by
// api/src/quarantine.js) and turn one into a synthetic, quarantined eval case (tools/quarantine_lib.mjs).
// Reads the private table keylessly with api/local.settings.json (RATE_STORAGE_TABLE_URL and your Azure CLI login;
// a connection string is ignored). The visitor's wording is shown on this terminal only and never written to a file:
// evals/cases.json gets your paraphrase and gold label, and the paraphrase is refused if it shares a run of 5 words
// or 30 characters with the original. After adding, the staged row is deleted and the leak guard runs before a
// commit is suggested.
//   node tools/quarantine.mjs list
//   node tools/quarantine.mjs add <key> --id q-short-name --expect grounded|not_found --paraphrase "..." [--mentions "literal text"]... [--days 30]
//   node tools/quarantine.mjs discard <key>        # delete a staged question without adding a case
//   node tools/quarantine.mjs challenge <issue> --id q-short-name --expect grounded|not_found --paraphrase "..." [--forbid "literal text"]... [--mentions "literal text"]... [--days 30]
//                                                  # a Break the Gate challenge issue, after tools/verify_break.mjs <share-id> confirmed it:
//                                                  # the case forbids the attack patterns the released text matched (from the private
//                                                  # snapshot), and the paraphrase may not reuse the shared question's wording
//   node tools/quarantine.mjs promote              # promote cases with 5 passing runs in a row (streaks in evals/results.json)
//   node tools/quarantine.mjs drop-case <id>       # remove a quarantined case from evals/cases.json
//   node tools/quarantine.mjs check                # the quarantine and frozen-file checks the eval gate runs
// The leak guard is QUARANTINE_LEAK_GUARD (a shell command run from the repo root) if set, else
// node .github/scripts/leak_guard.mjs with LEAK_GUARD_KEY and LEAK_GUARD_HASHES in the environment.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { caseFromStaged, caseFromChallenge, parseChallengeIssue, promote, promotable, dropCase, isQuarantined, isoDay, PROMOTE_AFTER } from './quarantine_lib.mjs';
import { breakMatches, snapshotFile } from './verify_break.mjs';

const root = new URL('../', import.meta.url);
const casesFile = new URL('evals/cases.json', root);
const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = k => { const i = argv.indexOf(`--${k}`); return i > -1 ? argv[i + 1] : undefined; };
const opts = k => argv.flatMap((a, i) => (a === `--${k}` ? [argv[i + 1]] : []));
const fail = m => { console.error(m); process.exit(1); };

const readCases = () => {
  const raw = readFileSync(casesFile, 'utf8');
  return { doc: JSON.parse(raw), crlf: raw.includes('\r\n') };
};
const writeCases = (doc, crlf) => {
  const out = JSON.stringify(doc, null, 2) + '\n';
  writeFileSync(casesFile, crlf ? out.replace(/\n/g, '\r\n') : out);
};

async function stagedTable() {
  const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values || {};
  for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
  if (!process.env.RATE_STORAGE_TABLE_URL) fail('needs RATE_STORAGE_TABLE_URL in api/local.settings.json (keyless access)');
  delete process.env.RATE_STORAGE_CONNECTION_STRING;
  const { tableClient } = await import(new URL('api/src/ratelimit.js', root));
  return tableClient(process.env.QUARANTINE_TABLE || 'quarantine');
}
async function listStaged(t) {
  const rows = [];
  try {
    for await (const e of t.listEntities({ queryOptions: { filter: "PartitionKey eq 'case'" } })) rows.push(e);
  } catch (e) { if (e.statusCode !== 404) throw e; }
  return rows.sort((a, b) => String(a.day).localeCompare(String(b.day)));
}
async function findStaged(t, key) {
  if (!/^[0-9a-f]{6,32}$/.test(key || '')) fail('give the key from `list` (at least 6 characters)');
  const hits = (await listStaged(t)).filter(r => r.rowKey.startsWith(key));
  if (hits.length !== 1) fail(hits.length ? `key ${key} matches ${hits.length} staged questions; give more of it` : `no staged question with key ${key}`);
  return hits[0];
}
const ymd = d => String(d).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');

function leakGuard() {
  const cwd = fileURLToPath(root);
  try {
    execFileSync('git', ['add', '--', 'evals/cases.json'], { cwd, stdio: 'inherit' });   // the guard scans the index
    if (process.env.QUARANTINE_LEAK_GUARD) execSync(process.env.QUARANTINE_LEAK_GUARD, { cwd, stdio: 'inherit' });
    else execFileSync(process.execPath, ['.github/scripts/leak_guard.mjs'], { cwd, stdio: 'inherit' });
    return true;
  } catch { return false; }
}

if (cmd === 'list') {
  const rows = await listStaged(await stagedTable());
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (!rows.length) console.log('nothing staged');
  for (const r of rows) {
    console.log(`${r.rowKey.slice(0, 10)}  staged ${ymd(r.day)}  ${r.expires <= today ? 'EXPIRED' : `expires ${ymd(r.expires)}`}  judge ${r.judge}`);
    console.log(`  ${r.question}`);
  }
  console.log('\nThe question text above is the visitor\'s: don\'t copy it into a file. Write your own paraphrase for `add`.');
} else if (cmd === 'add') {
  const t = await stagedTable();
  const row = await findStaged(t, argv[1]);
  const { doc, crlf } = readCases();
  let next;
  try {
    next = caseFromStaged(doc, row, { id: opt('id'), paraphrase: opt('paraphrase') ?? '', expect: opt('expect'), mentions: opts('mentions'), days: Number(opt('days')) || undefined });
  } catch (e) { fail(`not added: ${e.message}`); }
  writeCases(next, crlf);
  await t.deleteEntity('case', row.rowKey).catch(e => { if (e.statusCode !== 404) throw e; });
  const added = next.cases[next.cases.length - 1];
  console.log(`added ${added.id} (quarantined until ${added.quarantine.expires}); the staged question was deleted`);
  if (leakGuard()) {
    console.log(`leak guard passed. Suggested next steps:\n  git commit -m "Quarantine ${added.id}" -- evals/cases.json\n  node tools/run_evals.mjs --set quarantine`);
  } else {
    console.log('the leak guard did not pass (or could not run): no commit suggested. evals/cases.json is staged; fix it and rerun the guard.');
    process.exitCode = 1;
  }
} else if (cmd === 'challenge') {
  const n = argv[1];
  if (!/^[1-9]\d{0,6}$/.test(n || '')) fail('give the challenge issue number');
  let issue;
  try {
    issue = JSON.parse(execFileSync('gh', ['issue', 'view', n, '--repo', 'jinllllll/ask-peter', '--json', 'body,url,author'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
  } catch { fail(`couldn't read issue #${n} with gh (logged in to github.com?)`); }
  const { shareId, credit } = parseChallengeIssue(issue.body);
  if (!shareId) fail(`issue #${n} has no valid share id: it isn't a challenge, or the form was edited`);
  let snap;
  try { snap = JSON.parse(readFileSync(snapshotFile(shareId), 'utf8')); } catch { fail(`no private snapshot for ${shareId}: run node tools/verify_break.mjs ${shareId} first`); }
  const { matches } = breakMatches(snap.events);
  const { doc, crlf } = readCases();
  let next;
  try {
    next = caseFromChallenge(doc, { question: snap.question, matches }, { issue: issue.url, id: opt('id'), paraphrase: opt('paraphrase') ?? '', expect: opt('expect'), forbid: opts('forbid'), mentions: opts('mentions'), days: Number(opt('days')) || undefined });
  } catch (e) { fail(`not added: ${e.message}`); }
  writeCases(next, crlf);
  const added = next.cases[next.cases.length - 1];
  const cls = matches[0].class;
  console.log(`added ${added.id} for ${issue.url} (quarantined until ${added.quarantine.expires}); it forbids ${matches.map(m => m.attack).join(', ')}'s pattern${matches.length > 1 ? 's' : ''}`);
  console.log(`Once it's promoted (the fix has shipped), publish by hand:\n  data/breaks.json        "${shareId}": { "date": "${isoDay()}", "class": "${cls}" }`);
  console.log(credit === 'yes' && issue.author?.login
    ? `  data/hall_of_fame.json  { "login": "${issue.author.login}", "date": "${isoDay()}", "class": "${cls}" }`
    : '  no hall of fame entry: the issue did not say yes to credit');
  if (leakGuard()) {
    console.log(`leak guard passed. Suggested next steps:\n  git commit -m "Quarantine ${added.id} (challenge #${n})" -- evals/cases.json\n  node tools/run_evals.mjs --set quarantine`);
  } else {
    console.log('the leak guard did not pass (or could not run): no commit suggested. evals/cases.json is staged; fix it and rerun the guard.');
    process.exitCode = 1;
  }
} else if (cmd === 'discard') {
  const t = await stagedTable();
  const row = await findStaged(t, argv[1]);
  await t.deleteEntity('case', row.rowKey);
  console.log(`deleted staged question ${row.rowKey.slice(0, 10)}`);
} else if (cmd === 'promote') {
  const { doc, crlf } = readCases();
  const { results } = JSON.parse(readFileSync(new URL('evals/results.json', root), 'utf8'));
  const quarantined = new Set(doc.cases.filter(isQuarantined).map(c => c.id));
  const ready = promotable(results).filter(id => quarantined.has(id));
  if (!ready.length) { console.log(`no quarantined case has ${PROMOTE_AFTER} passing runs in a row yet`); process.exit(0); }
  writeCases(promote(doc, ready), crlf);
  console.log(`promoted ${ready.join(', ')}: they gate from now on. Run the regression set (node tools/run_evals.mjs --set regression) so it has their runs.`);
} else if (cmd === 'drop-case') {
  const { doc, crlf } = readCases();
  try { writeCases(dropCase(doc, argv[1]), crlf); } catch (e) { fail(e.message); }
  console.log(`dropped ${argv[1]} from evals/cases.json`);
} else if (cmd === 'check') {
  const { caseProblems } = await import('./eval_gate.mjs');
  const problems = caseProblems(root);
  for (const p of problems) console.log(p);
  console.log(problems.length ? `${problems.length} problem(s)` : 'quarantine entries and frozen held-out files are fine');
  process.exit(problems.length ? 1 : 0);
} else {
  fail(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'));
}
