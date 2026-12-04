// Writes api/data/btj.json: the judge's verdict on each curated Beat the Judge item (data/btj.json), so the label
// API scores human calls without trusting the browser. Run after re-recording the items (record_btj.mjs runs it).
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const { items } = JSON.parse(readFileSync(new URL('data/btj.json', root), 'utf8'));
const out = Object.fromEntries(items.map(i => [i.id, { judge: i.judge.verdict, scores: Object.fromEntries(i.judge.scores.map(s => [s.metric, s.score])) }]));
writeFileSync(new URL('api/data/btj.json', root), JSON.stringify(out, null, 1) + '\n');
console.log(`wrote api/data/btj.json (${items.length} items)`);
