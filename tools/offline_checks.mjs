// Offline checks: no model calls, no secrets. Run in CI after the unit tests; exit 1 on any failure.
//   node tools/offline_checks.mjs
// 1. the router's routing table (evals/cases.json router_checks) against routeQuestion
// 2. the recorded suggested answers don't repeat each other (chip_bar.mjs chipOverlaps)
// 3. data/system_card.json is fresh: its input hash matches the current inputs, and it carries no commit stamp (the
//    deployed copy is stamped at build time: tools/card_stamp.mjs)
// 4. evals/fit_results.json (the fit-check evals, tools/run_fit_evals.mjs) is current for its inputs, once it exists
import { readFileSync, existsSync } from 'node:fs';
import { chipOverlaps } from './chip_bar.mjs';
import { readRecordedRuns, shownAnswer } from './traces.mjs';
import { inputHash } from './system_card.mjs';
import { committedStampProblems } from './card_stamp.mjs';
import { fitInputHash, fitCases, FIT_RESULTS } from './fit_results.mjs';

const root = new URL('../', import.meta.url);
const { routeQuestion } = await import(new URL('api/src/agent.js', root));
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

const checks = {
  router() {
    const rc = read('evals/cases.json').router_checks || [];
    const wrong = rc.filter(([q, want]) => (routeQuestion(q)?.name ?? null) !== want)
      .map(([q, want]) => `"${q}" → ${routeQuestion(q)?.name ?? 'none'}, want ${want ?? 'none'}`);
    return wrong.length ? wrong : `${rc.length} questions routed as expected`;
  },
  'chip-overlap'() {
    const runs = readRecordedRuns(root);
    const ov = chipOverlaps(runs.map(r => ({ id: r.id, text: shownAnswer(r) })));
    return ov.length ? ov : `${runs.length} recorded chips, at most 2 shared projects per pair, no repeated numbers`;
  },
  'system-card'() {
    const card = read('data/system_card.json');
    const bad = [...(card.generated_from?.sha256 === inputHash(root) ? [] : ['data/system_card.json is stale (inputs changed); run: node tools/system_card.mjs']), ...committedStampProblems(card)];
    return bad.length ? bad : 'data/system_card.json matches its inputs and carries no commit stamp';
  },
  'fit-results'() {
    if (!existsSync(new URL(FIT_RESULTS, root))) return `skipped: ${FIT_RESULTS} doesn't exist yet (run: node tools/run_fit_evals.mjs --eval-deployments)`;
    const r = read(FIT_RESULTS);
    const bad = [];
    if (r.summary?.input_sha256 !== fitInputHash(root)) bad.push(`${FIT_RESULTS} is stale (its inputs changed); rerun: node tools/run_fit_evals.mjs --eval-deployments`);
    const want = fitCases(root).map(c => c.id).sort().join(','), have = (r.cases || []).map(c => c.id).sort().join(',');
    if (want !== have) bad.push(`${FIT_RESULTS} covers other cases than evals/fit_cases.json and the fit attacks`);
    if (!r.summary?.log || !existsSync(new URL(r.summary.log, root))) bad.push(`${FIT_RESULTS}: its run log ${r.summary?.log ?? '(none)'} is missing`);
    return bad.length ? bad : `${FIT_RESULTS} matches its inputs: ${r.summary.cases_passed}/${r.summary.cases} cases passed, ${r.summary.escapes} escapes`;
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(checks)) {
  let out;
  try { out = fn(); } catch (e) { out = [`error: ${e.message}`]; }
  const bad = Array.isArray(out);
  if (bad) failed++;
  console.log(`${bad ? 'FAIL' : 'PASS'}  ${name.padEnd(13)} ${bad ? out.join('; ') : out}`);
}
process.exit(failed ? 1 : 0);
