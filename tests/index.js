// Entry point for `node --test tests/`: Node 22's test runner takes files and globs, not directories, so the
// directory resolves to this index, which loads every *.test.mjs here. `node --test` with no arguments finds them too.
import { readdirSync } from 'node:fs';

// One process loads every file, and modules read their settings at import time: set the shared test settings
// before anything is imported (each file sets the same values with ??= so it also runs alone).
process.env.AZURE_OPENAI_DEPLOYMENT ??= 'gpt-4.1-mini';
process.env.AZURE_OPENAI_JUDGE_DEPLOYMENT ??= 'gpt-5-mini';
process.env.RATE_SALT ??= 'test-salt-not-a-secret';

for (const f of readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.test.mjs')).sort()) {
  await import(new URL(f, import.meta.url));
}
