// Offline checks: no model calls, no secrets. Run in CI after the unit tests; exit 1 on any failure.
//   node tools/offline_checks.mjs
// 1. the router's routing table (evals/cases.json router_checks) against routeQuestion
// 2. the recorded suggested answers don't repeat each other (chip_bar.mjs chipOverlaps)
// 3. data/system_card.json is fresh: its input hash matches the current inputs
import { readFileSync } from 'node:fs';
import { chipOverlaps } from './chip_bar.mjs';
import { readRecordedRuns, shownAnswer } from './traces.mjs';
import { inputHash } from './system_card.mjs';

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
    const now = inputHash(root);
    return card.generated_from?.sha256 === now ? 'data/system_card.json matches its inputs'
      : [`data/system_card.json is stale (inputs changed); run: node tools/system_card.mjs`];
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
