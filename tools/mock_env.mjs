// Loads api/local.settings.json into process.env (never overriding what is set) when a mock-interview tool runs as a
// script, before anything from api/ is imported: api modules read their settings at import time. Imported first by
// tools/record_mock.mjs and tools/run_mock_checker.mjs; a no-op when they're imported by tests.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const entry = process.argv[1] ? resolve(process.argv[1]) : '';
const tool = entry.match(/[\\/]tools[\\/](record_mock|run_mock_checker)\.mjs$/)?.[1];
if (tool) {
  // The checker test runner may use the eval-only deployments (same models), like tools/run_fit_evals.mjs.
  if (tool === 'run_mock_checker' && process.argv.includes('--eval-deployments')) {
    Object.assign(process.env, { AZURE_OPENAI_DEPLOYMENT: 'gpt-41-mini-eval', AZURE_OPENAI_MODEL: 'gpt-4.1-mini', AZURE_OPENAI_JUDGE_DEPLOYMENT: 'gpt-5-mini-eval', AZURE_OPENAI_JUDGE_MODEL: 'gpt-5-mini' });
  }
  const settings = new URL('../api/local.settings.json', import.meta.url);
  if (existsSync(settings)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(settings, 'utf8')).Values || {})) process.env[k] ??= v;
}
