// Records real agent runs for the suggested-question chips.
//
//   node tools/record_runs.mjs            # run every suggested question 3x, keep the judge's pick, write data/traces/
//   node tools/record_runs.mjs --only id  # re-record one suggested question, keep the others
//   node tools/record_runs.mjs --ask "q"  # run one question and print its events (nothing written)
//
// Uses the same agent loop as /api/ask, against the model configured in api/local.settings.json
// (keyless: sign in with `az login --tenant <AZURE_TENANT_ID>`). Nothing here is synthetic.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { chipGaps, chipOverlaps } from './chip_bar.mjs';

const root = new URL('../', import.meta.url);
const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values;
for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
const { runAgent } = await import(new URL('api/src/agent.js', root));
const { quoteShown } = await import(new URL('api/src/gate_view.js', root));
const { alignmentSummary } = await import(new URL('api/src/claims.js', root));

// The suggested questions and their quality bar both live in evals/cases.json ("expect": "chip").
const CHIPS = JSON.parse(readFileSync(new URL('evals/cases.json', root), 'utf8')).cases.filter(c => c.expect === 'chip');
const SUGGESTED = CHIPS.map(c => ({ id: c.chip, label: c.question, question: c.question, bar: c }));

async function record(question) {
  const events = [];
  for await (const ev of runAgent(question, { mode: 'recorded' })) events.push(ev);
  return events;
}

const summarize = events => {
  const llm = events.filter(e => e.tokens);
  const last = events[events.length - 1];
  const judge = events.find(e => e.type === 'judge');
  return {
    seconds: ((last.t_ms + last.latency_ms) / 1000).toFixed(1),
    llm_calls: llm.length,
    tokens_in: llm.reduce((a, e) => a + e.tokens.in, 0),
    tokens_out: llm.reduce((a, e) => a + e.tokens.out, 0),
    scores: judge.scores.map(s => `${s.metric}=${s.score}`).join(' '),
  };
};

// Selection is by the judge, not by hand: unedited gate pass > pass after redaction > withheld,
// then groundedness + relevance, then faster. Each recorded run says how many it was chosen from.
const BEST_OF = 3;
const MAX_TRIES = 6;
// The deployments have low tokens-per-minute ceilings on purpose; pace recordings to stay under them.
const PAUSE_MS = Number(process.env.RECORD_PAUSE_MS ?? 35000);
const pause = () => new Promise(r => setTimeout(r, PAUSE_MS));
const shown = events => {
  const a = events.find(e => e.type === 'answer'); const j = events.find(e => e.type === 'judge');
  return j?.gate?.passed ? (j.gate.released_text ?? a.text) : '';
};
const rank = (events, bar) => {
  const j = events.find(e => e.type === 'judge');
  const gaps = bar ? chipGaps(bar, shown(events)).length : 0;
  const g = j.gate?.passed ? (j.gate.redacted ? 1 : 2) : 0;
  const q = j.scores.filter(s => s.kind === 'llm').reduce((a, s) => a + (s.score ?? 0), 0);
  const last = events[events.length - 1];
  return [g ? 1 : 0, -gaps, g, q, -(last.t_ms + last.latency_ms)];
};
const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };

const ask = process.argv.indexOf('--ask');
if (ask > -1) {
  const events = await record(process.argv[ask + 1]);
  console.log(JSON.stringify(events, null, 1));
  console.log(summarize(events));
} else {
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
  const idx = new URL('data/traces/index.json', root);
  const old = new URL('data/traces.json', root);
  const prev = !only ? [] : existsSync(idx)
    ? JSON.parse(readFileSync(idx, 'utf8')).runs.map(r => JSON.parse(readFileSync(new URL(`data/traces/${r.id}.json`, root), 'utf8')))
    : JSON.parse(readFileSync(old, 'utf8')).runs;
  const runs = [];
  for (const s of SUGGESTED) {
    const kept = only && !only.split(',').includes(s.id) && prev.find(r => r.id === s.id);
    if (kept) { runs.push(kept); continue; }
    // Best of BEST_OF; for chips keep trying (up to MAX_TRIES) until a run passes the judge and the completeness bar.
    let best = null, tries = 0;
    const done = () => best && rank(best, s.bar)[0] === 1 && rank(best, s.bar)[1] === 0;
    while (tries < BEST_OF || (s.bar && !done() && tries < MAX_TRIES)) {
      if (runs.length || tries) await pause();
      const events = await record(s.question);
      tries++;
      const gaps = s.bar ? chipGaps(s.bar, shown(events)) : [];
      console.log(s.id, `#${tries}`, summarize(events), gaps.length ? `gaps: ${gaps.join('; ')}` : 'complete');
      if (!best || better(rank(events, s.bar), rank(best, s.bar))) best = events;
    }
    if (s.bar && !done()) console.log(`WARNING ${s.id}: no complete run in ${tries} tries`);
    // Like a live answer, the recorded trace keeps only grounding quotes that are in the released text.
    const j = best.find(e => e.type === 'judge');
    if (j?.grounding) { j.grounding = j.grounding.filter(g => quoteShown(g.quote, shown(best))); j.alignment = alignmentSummary(j.grounding); }
    const meta = best.find(e => e.type === 'meta');
    runs.push({ id: s.id, label: s.label, question: s.question, mode: 'recorded', model: meta.model, recorded_at: meta.started_at, selected_from: tries, events: best });
  }
  // A small index loads with the page; each run's full trace (a few hundred KB) loads only when it's played.
  mkdirSync(new URL('data/traces/', root), { recursive: true });
  for (const r of runs) writeFileSync(new URL(`data/traces/${r.id}.json`, root), JSON.stringify(r) + '\n');
  const index = { schema_version: '3', event_types: ['meta', 'plan', 'tool_call', 'tool_result', 'answer', 'judge', 'transcript'],
    runs: runs.map(({ id, label, question, model, recorded_at, selected_from }) => ({ id, label, question, model, recorded_at, selected_from })) };
  writeFileSync(idx, JSON.stringify(index, null, 1) + '\n');
  if (existsSync(old)) rmSync(old);
  console.log(`wrote data/traces/index.json and ${runs.length} run files`);
  for (const o of chipOverlaps(runs.map(r => ({ id: r.id, text: shown(r.events) })))) console.log(`WARNING overlap: ${o}`);
}
