// Recorded suggested-question runs. Current layout: data/traces/index.json ({schema_version, runs: [{id, ...}]})
// plus one data/traces/<id>.json per run with its events. Falls back to the older single data/traces.json.
import { existsSync, readFileSync } from 'node:fs';

const readJson = u => JSON.parse(readFileSync(u, 'utf8'));
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The recorded run files that exist, relative to the repo root: the index and per-run files, or the legacy file. */
export function recordedRunFiles(rootUrl) {
  const index = new URL('data/traces/index.json', rootUrl);
  if (existsSync(index)) {
    const ids = readJson(index).runs.map(r => (typeof r === 'string' ? r : r.id));
    for (const id of ids) if (!SAFE_ID.test(id)) throw new Error(`bad recorded run id ${JSON.stringify(id)}`);
    return ['data/traces/index.json', ...ids.map(id => `data/traces/${id}.json`)];
  }
  return ['data/traces.json'];
}

/** Full run objects {id, label, question, mode, model, recorded_at, selected_from, events}, in index order. */
export function readRecordedRuns(rootUrl) {
  const files = recordedRunFiles(rootUrl);
  if (files[0] === 'data/traces.json') return readJson(new URL(files[0], rootUrl)).runs;
  return files.slice(1).map(f => readJson(new URL(f, rootUrl)));
}

/** What a visitor sees as a run's answer: the gate's released text, or null if withheld. */
export function shownAnswer(run) {
  const answer = run.events.find(e => e.type === 'answer');
  const judge = run.events.find(e => e.type === 'judge');
  if (!answer || !judge?.gate?.passed) return null;
  return judge.gate.released_text ?? answer.text;
}
