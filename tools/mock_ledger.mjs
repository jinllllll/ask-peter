// Reserves an eval rerun the mock-interview build needs on the build ledger (data/mock/spend.json, tools/mock_lib.mjs)
// before it runs, and settles it after with the spend the eval tool printed, so the whole build stays under its ceiling.
//   node tools/mock_ledger.mjs reserve <usd> <ref>      prints the ledger entry id; fails past the ceiling
//   node tools/mock_ledger.mjs settle <id> <usd>
//   node tools/mock_ledger.mjs total
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedger } from './mock_lib.mjs';

const ledger = buildLedger(join(fileURLToPath(new URL('..', import.meta.url)), 'data', 'mock', 'spend.json'), { tool: 'eval_rerun' });
const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'reserve' && Number(a) > 0 && b) console.log(ledger.reserve({ kind: 'eval', model: 'gpt-4.1-mini+gpt-5-mini', usd: Number(a), ref: b }));
else if (cmd === 'settle' && a && Number(b) >= 0) { ledger.settle(a, Number(b)); console.log(`settled ${a} at $${Number(b).toFixed(4)}; total $${ledger.total().toFixed(4)}`); }
else if (cmd === 'total') console.log(`$${ledger.total().toFixed(4)} of the ceiling; $${ledger.left().toFixed(4)} left`);
else { console.log('usage: node tools/mock_ledger.mjs reserve <usd> <ref> | settle <id> <usd> | total'); process.exitCode = 2; }
