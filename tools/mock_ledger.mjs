// Reserves model spend a mock-interview build needs on a build ledger (tools/mock_lib.mjs buildLedger) before it runs,
// and settles it after with the spend the tool printed, so the whole build stays under its ceiling.
//   node tools/mock_ledger.mjs reserve <usd> <ref>      prints the ledger entry id; fails past the ceiling
//   node tools/mock_ledger.mjs settle <id> <usd>
//   node tools/mock_ledger.mjs total
//   --ledger <file> --ceiling <usd>   another build's ledger (default data/mock/spend.json, PR Q's $7); a new file
//                                     starts with that ceiling. PR T (the live mock interview): --ledger data/mock/spend-pr-t.json
//                                     --ceiling 1; its dev live runs reserve there call by call (MOCK_DEV_LEDGER, api/src/mock/live.js).
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedger, BUILD_CEILING_USD } from './mock_lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(`--${k}`); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const file = opt('ledger');
const ceiling = Number(opt('ceiling') ?? BUILD_CEILING_USD);
const ledger = buildLedger(file ? resolve(ROOT, file) : join(ROOT, 'data', 'mock', 'spend.json'), { tool: 'eval_rerun', ceiling });
const [cmd, a, b] = argv;
if (cmd === 'reserve' && Number(a) > 0 && b) console.log(ledger.reserve({ kind: 'eval', model: 'gpt-4.1-mini+gpt-5-mini', usd: Number(a), ref: b }));
else if (cmd === 'settle' && a && Number(b) >= 0) { ledger.settle(a, Number(b)); console.log(`settled ${a} at $${Number(b).toFixed(4)}; total $${ledger.total().toFixed(4)}`); }
else if (cmd === 'total') console.log(`$${ledger.total().toFixed(4)} of the ceiling; $${ledger.left().toFixed(4)} left`);
else { console.log('usage: node tools/mock_ledger.mjs [--ledger <file> --ceiling <usd>] reserve <usd> <ref> | settle <id> <usd> | total'); process.exitCode = 2; }
