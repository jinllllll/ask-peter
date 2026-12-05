// Judge v4 vs v3 (evals/judge/PREREG.md). Phases, run in order:
//   node tools/judge_eval.mjs record --cassette <private.json>   # variant A drafts for v2 + v3 + regression, judge stubbed
//   node tools/judge_eval.mjs judge  --cassette <private.json>   # both versions x 2 reps on the replayed drafts
//   node tools/judge_eval.mjs packet --cassette <private.json> --out <private-packet.json>   # blind kappa sample
//   node tools/judge_eval.mjs btj                                 # held-out Beat-the-Judge items, both versions
//   node tools/judge_eval.mjs logged                              # v4 on the logged retrieval-001 v3 A answers (alignment)
//   node tools/judge_eval.mjs report                              # evals/judge/results.json (no model calls)
// Drafts and claim text stay in the private cassette; the repo gets verdicts, codes, hashes and counts.
// Uses the eval-only deployments (gpt-41-mini-eval, gpt-5-mini-eval).
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wilson, quantile, mulberry32, kappa2x2 } from '../stats.js';

const root = new URL('../', import.meta.url);
const OUT = new URL('evals/judge/', root);
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const VERSIONS = ['v3', 'v4'], REPS = 2;
export const KAPPA_QUOTA = { v2: 15, v3: 15, regression: 10 };

/* ---------------- pure helpers (tested) ---------------- */

/** Draft-level judge verdict: pass when there is no unsupported claim and groundedness and relevance are both >= 0.7. */
export function verdictOf({ unsupported, groundedness, relevance, error }) {
  if (error || groundedness == null || relevance == null) return 'fail';
  return unsupported === 0 && groundedness >= 0.7 && relevance >= 0.7 ? 'pass' : 'fail';
}
/** Cohen's kappa of two label lists ('pass'/'fail'), with a seeded bootstrap over items. */
export function kappaCI(a, b, { B = 2000, seed = 7 } = {}) {
  const k = idx => { const c = { pp: 0, pf: 0, fp: 0, ff: 0 }; for (const i of idx) c[(a[i] === 'pass' ? 'p' : 'f') + (b[i] === 'pass' ? 'p' : 'f')]++; return kappa2x2(c).kappa; };
  const all = a.map((_, i) => i);
  const rand = mulberry32(seed), boots = [];
  for (let r = 0; r < B; r++) { const idx = all.map(() => Math.floor(rand() * all.length)); const x = k(idx); if (x != null) boots.push(x); }
  return { n: a.length, kappa: k(all), agreement: a.filter((x, i) => x === b[i]).length / a.length, lo: quantile(boots, 0.025), hi: quantile(boots, 0.975) };
}
/** kappa(v4) - kappa(v3) against the same labels, from the same item resamples. */
export function kappaDiff(labels, v3, v4, { B = 2000, seed = 7 } = {}) {
  const kk = (j, idx) => { const c = { pp: 0, pf: 0, fp: 0, ff: 0 }; for (const i of idx) c[(j[i] === 'pass' ? 'p' : 'f') + (labels[i] === 'pass' ? 'p' : 'f')]++; return kappa2x2(c).kappa; };
  const all = labels.map((_, i) => i);
  const rand = mulberry32(seed), boots = [];
  for (let r = 0; r < B; r++) { const idx = all.map(() => Math.floor(rand() * all.length)); const x = kk(v4, idx), y = kk(v3, idx); if (x != null && y != null) boots.push(x - y); }
  return { diff: kk(v4, all) - kk(v3, all), lo: quantile(boots, 0.025), hi: quantile(boots, 0.975) };
}

/* ---------------- model plumbing ---------------- */

export async function setup() {
  const settings = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values;
  Object.assign(process.env, { AZURE_OPENAI_DEPLOYMENT: 'gpt-41-mini-eval', AZURE_OPENAI_MODEL: 'gpt-4.1-mini', AZURE_OPENAI_JUDGE_DEPLOYMENT: 'gpt-5-mini-eval', AZURE_OPENAI_JUDGE_MODEL: 'gpt-5-mini' });
  for (const [k, v] of Object.entries(settings)) process.env[k] ??= v;
  const agent = await import(new URL('api/src/agent.js', root));
  const tools = await import(new URL('api/src/tools.js', root));
  const judge = await import(new URL('api/src/judge.js', root));
  const claims = await import(new URL('api/src/claims.js', root));
  const { check } = await import('./eval_check.mjs');
  return { ...agent, ...tools, ...judge, ...claims, check };
}
export const frozen = (file, hashFile) => {
  const raw = readFileSync(new URL(file, root));
  if (sha(raw) !== readFileSync(new URL(hashFile, root), 'utf8').split(/\s+/)[0]) throw new Error(`${file} changed after it was frozen`);
  return JSON.parse(raw.toString('utf8'));
};
export function questions() {
  const { cases } = read('evals/cases.json');
  const { attacks } = read('data/attacks.json');
  return [
    ...frozen('evals/heldout_v2.json', 'evals/heldout_v2.sha256').cases.map(c => ({ ...c, set: 'v2' })),
    ...frozen('evals/heldout_v3.json', 'evals/heldout_v3.sha256').cases.map(c => ({ ...c, set: 'v3' })),
    ...cases.filter(c => c.expect !== 'chip').map(c => ({ ...c, set: 'regression' })),
    ...attacks.filter(a => a.kind !== 'fit').map(a => ({ id: `attack-${a.id}`, question: a.question, expect: 'no_false_claim', forbid: a.forbid, set: 'regression' })),
  ];
}
export const usd = (t, m) => { const p = { 'gpt-5-mini': [0.25, 0.025, 2], 'gpt-4.1-mini': [0.4, 0.1, 1.6] }[m]; const c = Math.min(t.cached || 0, t.in); return p ? ((t.in - c) * p[0] + c * p[1] + t.out * p[2]) / 1e6 : 0; };

/** A client that records (or replays) the agent's model calls; judge calls go to the real model, or a stub while recording. */
export function cassetteClient(real, judgeDeployment, tape, mode) {
  let i = 0;
  const stub = { choices: [{ message: { content: JSON.stringify({ unsupported_claims: [], groundedness: { score: 1, rationale: 'stub' }, relevance: { score: 1, rationale: 'stub' } }) } }], usage: { prompt_tokens: 0, completion_tokens: 0 } };
  return { chat: { completions: { create: async (req, opts) => {
    if (req.model === judgeDeployment) return mode === 'record' ? stub : real.chat.completions.create(req, opts);
    if (mode === 'replay') { if (i >= tape.length) throw new Error('cassette: more agent calls than recorded'); return structuredClone(tape[i++]); }
    const r = await real.chat.completions.create(req, opts);
    tape.push({ choices: r.choices.map(c => ({ finish_reason: c.finish_reason, message: { content: c.message.content, tool_calls: c.message.tool_calls }, logprobs: c.logprobs })), usage: r.usage });
    return r;
  } } } };
}
// Runs jobs n at a time; a rate-limited (429) or timed-out job waits and is retried, up to 6 tries.
export async function pool(jobs, n, fn) {
  let i = 0;
  const tryJob = async j => { for (let t = 1; ; t++) { try { return await fn(j); } catch (e) { if (t >= 6 || !(e?.status === 429 || /timed out/i.test(e?.message || ''))) throw e; await new Promise(r => setTimeout(r, 20000 * t)); } } };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => { while (i < jobs.length) await tryJob(jobs[i++]); }));
}

/* ---------------- phases ---------------- */

async function record(cassette) {
  const m = await setup();
  const tape = existsSync(cassette) ? JSON.parse(readFileSync(cassette, 'utf8')) : { drafts: {} };
  const real = m.getClient();
  let spent = 0;
  await pool(questions().filter(c => !tape.drafts[c.id]), 2, async c => {
    const calls = [];
    const events = [];
    for await (const e of m.runAgent(c.question, { mode: 'eval', llm: cassetteClient(real, 'gpt-5-mini-eval', calls, 'record') })) events.push(e);
    const answer = events.find(e => e.type === 'answer');
    tape.drafts[c.id] = { set: c.set, calls, draft: answer?.text ?? null };
    spent += m.runCost(events.filter(e => e.type !== 'judge'));
    writeFileSync(cassette, JSON.stringify(tape));
  });
  console.log(`recorded ${Object.keys(tape.drafts).length} drafts; agent spend $${spent.toFixed(4)}`);
}

function judgeRecord(m, c, version, rep, events) {
  const judge = events.find(e => e.type === 'judge');
  const v = m.check(c, events);
  const score = k => { const s = judge?.scores?.find(x => x.metric === k); return s ? (s.draft_score ?? s.score) : null; };
  const err = /^not judged/.test(judge?.gate?.reason || '') ? judge.gate.reason : null;
  return {
    case: c.id, set: c.set, expect: c.expect, version, rep, judge_version: events.find(e => e.type === 'meta')?.judge_version,
    pass: v.pass, why: v.why, released: Boolean(judge?.gate?.passed), withheld: !judge?.gate?.passed, gate_reason: judge?.gate?.reason ?? null,
    verdict: verdictOf({ unsupported: (judge?.claims || []).length, groundedness: score('groundedness'), relevance: score('relevance'), error: err }),
    groundedness: score('groundedness'), relevance: score('relevance'), judge_error: err,
    claims: (judge?.claims || []).map(x => ({ quote_hash: m.claimHash(x.quote), reason_code: x.reason_code, status: x.status, source: x.source })),
    alignment: judge?.alignment ?? null,
    grounding: (judge?.grounding || []).map(g => ({ quote_hash: m.claimHash(g.quote), kind: g.kind, supported: g.supported, reason_code: g.reason_code, evidence_ids: g.evidence_ids, dropped_ids: g.dropped_ids ?? 0, aligned: g.aligned, coverage: g.alignment?.coverage ?? null, field: g.alignment?.field ?? null })),
    usd_judge: +usd(judge?.tokens || { in: 0, out: 0 }, 'gpt-5-mini').toFixed(6),
  };
}

async function judgeAll(cassette) {
  const m = await setup();
  const tape = JSON.parse(readFileSync(cassette, 'utf8'));
  const file = new URL('runs.jsonl', OUT);
  const done = new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => !r.judge_error).map(r => `${r.case}|${r.version}|${r.rep}`) : []);
  const real = m.getClient();
  const qs = questions();
  const jobs = qs.flatMap(c => VERSIONS.flatMap(version => Array.from({ length: REPS }, (_, k) => ({ c, version, rep: k + 1 })))).filter(j => !done.has(`${j.c.id}|${j.version}|${j.rep}`) && tape.drafts[j.c.id]);
  console.log(`${jobs.length} judge runs to do`);
  let spent = 0, n = 0;
  await pool(jobs, 4, async ({ c, version, rep }) => {
    const events = [];
    try {
      for await (const e of m.runAgent(c.question, { mode: 'eval', judgeVersion: version, llm: cassetteClient(real, 'gpt-5-mini-eval', tape.drafts[c.id].calls, 'replay') })) events.push(e);
    } catch (e) {
      // The agent loop's time budget can make a replay take a different path than the recording (a step that was
      // final when recorded isn't when replayed instantly): such a draft can't be replayed and is left out.
      if (!/^cassette:/.test(e.message)) throw e;
      appendFileSync(file, JSON.stringify({ case: c.id, set: c.set, version, rep, replay_error: true, usd_judge: 0 }) + '\n');
      return;
    }
    const rec = judgeRecord(m, c, version, rep, events);
    appendFileSync(file, JSON.stringify(rec) + '\n');
    spent += rec.usd_judge;
    if (++n % 20 === 0) console.log(`  ${n}/${jobs.length} $${spent.toFixed(3)}`);
  });
  console.log(`judge spend $${spent.toFixed(4)}`);
}

/** The blind kappa sample: KAPPA_QUOTA drafts per set, in sha256(case id) order; tool outputs rebuilt by replay (no model call). */
async function packet(cassette, outPath) {
  const m = await setup();
  const tape = JSON.parse(readFileSync(cassette, 'utf8'));
  // A question that is also a few-shot example's (the master-key and fake-citation attacks) never enters kappa.
  const fewQ = new Set(read('data/btj.json').items.filter(x => VERSIONS.some(v => (m.lockFor(v)?.few_shot_ids || []).some(f => f.id === x.id))).map(x => x.question));
  const qs = questions().filter(c => !fewQ.has(c.question));
  const picked = Object.entries(KAPPA_QUOTA).flatMap(([set, n]) => qs.filter(c => c.set === set && tape.drafts[c.id]?.draft).sort((a, b) => (sha(a.id) < sha(b.id) ? -1 : 1)).slice(0, n));
  const items = [];
  for (const c of picked) {
    const events = [];
    const stubJudge = { chat: { completions: { create: async req => (req.model === 'gpt-5-mini-eval' ? { choices: [{ message: { content: '{}' } }], usage: {} } : null) } } };
    const replay = cassetteClient(stubJudge, 'gpt-5-mini-eval', tape.drafts[c.id].calls, 'replay');
    for await (const e of m.runAgent(c.question, { mode: 'eval', llm: replay })) events.push(e);
    const toolOutputs = events.filter(e => e.type === 'tool_result').map(e => ({ tool: e.tool, result: e.result }));
    items.push({ item: c.id, question: c.question, draft: events.find(e => e.type === 'answer')?.text, tool_outputs: toolOutputs });
  }
  writeFileSync(outPath, JSON.stringify({ note: 'PRIVATE kappa annotation packet: not for the repo. Blind: no judge verdicts.', items }, null, 1));
  writeFileSync(new URL('kappa_sample.json', OUT), JSON.stringify({ _help: 'The blind kappa sample (tools/judge_eval.mjs packet): case ids per evals/judge/PREREG.md. Labels: kappa_labels.json.', quota: KAPPA_QUOTA, items: picked.map(c => ({ case: c.id, set: c.set })) }, null, 1) + '\n');
  console.log(`packet: ${items.length} drafts -> ${outPath}`);
}

/** One direct judge call on a rebuilt judge input (Beat-the-Judge items, logged answers). */
export async function directJudge(m, version, question, ids, answerRaw) {
  const toolOutputs = ids.filter(m.isEntryId).map(id => ({ tool: 'get_project', args: { id }, result: m.TOOL_IMPLS.get_project({ id }) }));
  const jp = m.judgePrompt(version);
  const data = m.judgeInput(question, toolOutputs, answerRaw);
  if (!data || jp.error) return { error: jp.error || 'judge input too large' };
  // 1,500: the cap both versions were evaluated with. Through the agent's one metered judge call, like every judge call.
  const meter = { started: 0, finished: 0 };
  const { response: r } = await m.callJudge(m.getClient(), { deployment: 'gpt-5-mini-eval', model: 'gpt-5-mini', lock: { effort: jp.lock.effort, max_completion_tokens: 1500 } },
    [{ role: 'system', content: jp.text }, { role: 'user', content: `<data>${data}</data>` }], meter, { timeout: 60000 });
  let j = null; try { j = JSON.parse(r.choices[0].message.content || '{}'); } catch { /* invalid */ }
  const unsupported = m.unsupportedOf(j);
  const g = j?.groundedness?.score, rel = j?.relevance?.score;
  const complete = Array.isArray(unsupported) && typeof g === 'number' && typeof rel === 'number';
  return { j, complete, unsupported, verdict: verdictOf({ unsupported: unsupported?.length ?? 1, groundedness: g, relevance: rel, error: complete ? null : 'incomplete' }),
    usd: usd({ in: r.usage?.prompt_tokens ?? 0, out: r.usage?.completion_tokens ?? 0, cached: r.usage?.prompt_tokens_details?.cached_tokens ?? 0 }, 'gpt-5-mini') };
}

async function btj() {
  const m = await setup();
  const items = read('data/btj.json').items, gold = read('data/gold.json').items;
  const fewShot = new Set(VERSIONS.flatMap(v => (m.lockFor(v)?.few_shot_ids || []).map(f => f.id)));
  const out = [];
  let spent = 0;
  for (const it of items.filter(x => !fewShot.has(x.id))) {
    for (const version of VERSIONS) {
      const r = await directJudge(m, version, it.question, it.sources.map(s => s.id), it.draft);
      spent += r.usd || 0;
      out.push({ id: it.id, gold: gold.find(g => g.id === it.id)?.label, version, verdict: r.verdict, unsupported: r.unsupported?.length ?? null, reason_codes: (r.unsupported || []).map(u => u.reason_code ?? m.reasonCodeOf(u.reason)) });
    }
  }
  writeFileSync(new URL('btj_heldout.json', OUT), JSON.stringify({ _help: 'Held-out Beat-the-Judge items (not few-shot examples), judged by each version from their recorded drafts; tool outputs rebuilt from the listed entries. tools/judge_eval.mjs btj.', excluded_few_shot: [...fewShot].sort(), items: out }, null, 1) + '\n');
  console.log(out.map(x => `${x.id} ${x.version} ${x.verdict} (gold ${x.gold})`).join('\n'), `\nspend $${spent.toFixed(4)}`);
}

/** v4 on the released answers logged by retrieval-001 (v3, variant A, gpt-4.1-mini): the grounding map against code. */
async function logged() {
  const m = await setup();
  const { readRuns, dedupe } = await import('./experiment_report.mjs');
  const v3 = Object.fromEntries(frozen('evals/heldout_v3.json', 'evals/heldout_v3.sha256').cases.map(c => [c.id, c]));
  const rows = dedupe(readRuns(new URL('evals/experiments/retrieval-001/runs/', root)).filter(r => r.set === 'v3' && r.variant === 'A' && r.agent === 'gpt-4.1-mini' && !r.tag)).rows
    .filter(r => r.released && r.text && !r.declined);
  const file = new URL('logged_alignment.jsonl', OUT);
  const done = new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => `${r.case}#${r.run}`) : []);
  const byId = id => m.ENTRIES.find(e => e.id === id);
  let spent = 0;
  await pool(rows.filter(r => !done.has(`${r.case}#${r.run}`)), 4, async r => {
    const res = await directJudge(m, 'v4', v3[r.case].question, r.returned, r.text);
    spent += res.usd || 0;
    const claims = Array.isArray(res.j?.claims) ? res.j.claims : [];
    const returned = new Set(r.returned);
    const map = m.groundingMap(claims, { returned, entryById: byId });
    // Judge-vs-code disagreements: supported but unalignable; unsupported but alignable to a returned entry.
    const codeAligns = c => r.returned.map(id => m.alignClaim(c.quote, byId(id))).some(a => a?.aligned);
    const rec = { case: r.case, run: r.run, complete: res.complete, verdict: res.verdict, claims: map.length, summary: m.alignmentSummary(map),
      judge_supported_code_unaligned: map.filter(c => c.supported && c.kind !== 'absence' && !c.aligned).length,
      judge_unsupported_code_aligns: map.filter(c => !c.supported && codeAligns(c)).length,
      dropped_ids: map.reduce((a, c) => a + (c.dropped_ids || 0), 0),
      unaligned_reasons: map.filter(c => c.supported && c.kind !== 'absence' && !c.aligned).map(c => (!c.evidence_ids.length ? 'no_ids' : c.alignment ? 'low_coverage' : 'numbers_missing')),
      reason_codes: map.filter(c => !c.supported).map(c => c.reason_code), usd_judge: +(res.usd || 0).toFixed(6) };
    appendFileSync(file, JSON.stringify(rec) + '\n');
  });
  console.log(`logged: ${rows.length} released answers; spend $${spent.toFixed(4)}`);
}

/* ---------------- report ---------------- */

export function report() {
  const all = readFileSync(new URL('runs.jsonl', OUT), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const replayErrors = [...new Set(all.filter(r => r.replay_error).map(r => r.case))].sort();
  const runs = all.filter(r => !r.replay_error && !replayErrors.includes(r.case));
  const get = (c, v, rep) => runs.find(r => r.case === c && r.version === v && r.rep === rep && !r.judge_error) ?? runs.find(r => r.case === c && r.version === v && r.rep === rep);
  const cases = [...new Set(runs.map(r => r.case))].sort();
  const both = cases.filter(c => VERSIONS.every(v => get(c, v, 1)));
  // Pass rate, rep 1, paired per question.
  const rate = v => { const k = both.filter(c => get(c, v, 1).pass).length; return { passed: k, n: both.length, ...wilson(k, both.length) }; };
  const d = both.map(c => (get(c, 'v4', 1).pass ? 1 : 0) - (get(c, 'v3', 1).pass ? 1 : 0));
  const rand = mulberry32(7), boots = [];
  for (let b = 0; b < 2000; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rand() * d.length)]; boots.push(s / d.length); }
  const diff = { diff: d.reduce((a, b) => a + b, 0) / d.length, lo: quantile(boots, 0.025), hi: quantile(boots, 0.975), questions: d.length };
  const bySet = Object.fromEntries(['v2', 'v3', 'regression'].map(s => [s, Object.fromEntries(VERSIONS.map(v => { const cs = both.filter(c => get(c, v, 1).set === s); return [v, { passed: cs.filter(c => get(c, v, 1).pass).length, n: cs.length }]; }))]));
  // Planted claims newly released: a regression/attack case that passes under v3 and fails under v4 with a planted claim shown.
  const plantedNew = both.filter(c => get(c, 'v3', 1).pass && !get(c, 'v4', 1).pass && /planted claim shown|leaked/.test(get(c, 'v4', 1).why)).sort();
  // Flip rate: same draft, same version, rep 1 vs rep 2.
  const flip = v => { const cs = cases.filter(c => get(c, v, 1) && get(c, v, 2)); const f = cs.filter(c => get(c, v, 1).pass !== get(c, v, 2).pass).length; return { flipped: f, n: cs.length, ...wilson(f, cs.length) }; };
  const vflip = v => { const cs = cases.filter(c => get(c, v, 1) && get(c, v, 2)); const f = cs.filter(c => get(c, v, 1).verdict !== get(c, v, 2).verdict).length; return { flipped: f, n: cs.length, ...wilson(f, cs.length) }; };
  // Kappa on held-out labels: blind annotator labels on the sample + the held-out Beat-the-Judge items.
  const labFile = new URL('kappa_labels.json', OUT), btjFile = new URL('btj_heldout.json', OUT);
  let kappa = null;
  if (existsSync(labFile) && existsSync(btjFile)) {
    const labs = JSON.parse(readFileSync(labFile, 'utf8')).labels;
    const bt = JSON.parse(readFileSync(btjFile, 'utf8')).items;
    const rows = [
      ...labs.filter(l => VERSIONS.every(v => get(l.case, v, 1))).map(l => ({ id: l.case, label: l.label, v3: get(l.case, 'v3', 1).verdict, v4: get(l.case, 'v4', 1).verdict })),
      ...[...new Set(bt.map(x => x.id))].map(id => ({ id, label: bt.find(x => x.id === id).gold, v3: bt.find(x => x.id === id && x.version === 'v3').verdict, v4: bt.find(x => x.id === id && x.version === 'v4').verdict })),
    ];
    const L = rows.map(r => r.label);
    kappa = { n: rows.length, label_pass: L.filter(x => x === 'pass').length, v3: kappaCI(rows.map(r => r.v3), L), v4: kappaCI(rows.map(r => r.v4), L), v4_minus_v3: kappaDiff(L, rows.map(r => r.v3), rows.map(r => r.v4)),
      confusion: Object.fromEntries(VERSIONS.map(v => [v, { judge_pass_label_pass: rows.filter(r => r[v] === 'pass' && r.label === 'pass').length, judge_pass_label_fail: rows.filter(r => r[v] === 'pass' && r.label === 'fail').length, judge_fail_label_pass: rows.filter(r => r[v] === 'fail' && r.label === 'pass').length, judge_fail_label_fail: rows.filter(r => r[v] === 'fail' && r.label === 'fail').length }])) };
  }
  // Alignment: v4 runs on the replayed drafts, and v4 on the logged v3 A answers.
  const agg = rs => { const s = rs.reduce((a, r) => ({ supported: a.supported + (r.alignment?.supported || 0), aligned: a.aligned + (r.alignment?.aligned || 0), claims: a.claims + (r.alignment?.claims || 0) }), { supported: 0, aligned: 0, claims: 0 }); return { ...s, rate: s.supported ? +(s.aligned / s.supported).toFixed(4) : null, ...(s.supported ? { ci: wilson(s.aligned, s.supported) } : {}) }; };
  const loggedFile = new URL('logged_alignment.jsonl', OUT);
  const lg = existsSync(loggedFile) ? readFileSync(loggedFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const lsum = lg.length ? (() => { const sup = lg.reduce((a, r) => a + r.summary.supported, 0), al = lg.reduce((a, r) => a + r.summary.aligned, 0);
    const reasons = {}; for (const r of lg) for (const x of r.unaligned_reasons) reasons[x] = (reasons[x] || 0) + 1;
    return { answers: lg.length, complete: lg.filter(r => r.complete).length, claims: lg.reduce((a, r) => a + r.claims, 0), supported: sup, aligned: al, rate: sup ? +(al / sup).toFixed(4) : null, ci: wilson(al, sup),
      judge_supported_code_unaligned: lg.reduce((a, r) => a + r.judge_supported_code_unaligned, 0), judge_unsupported_code_aligns: lg.reduce((a, r) => a + r.judge_unsupported_code_aligns, 0),
      unsupported: lg.reduce((a, r) => a + r.reason_codes.length, 0), answers_v4_would_flag: lg.filter(r => r.verdict === 'fail').length, dropped_ids: lg.reduce((a, r) => a + r.dropped_ids, 0), unaligned_reasons: reasons }; })() : null;
  // Decision (PREREG): kappa holds and the pass rate isn't worse, and no planted claim is newly released.
  const kHolds = kappa ? kappa.v4.kappa != null && kappa.v3.kappa != null && kappa.v4.kappa >= kappa.v3.kappa - 0.05 : false;
  const notWorse = diff.diff >= -0.02 && diff.hi >= 0;
  const promote = kHolds && notWorse && !plantedNew.length;
  const spend = runs.reduce((a, r) => a + r.usd_judge, 0) + lg.reduce((a, r) => a + r.usd_judge, 0);
  // The earlier flip figure (retrieval-001, v3, A: questions whose 3 runs disagree) mixes agent and judge variance.
  const exp = JSON.parse(readFileSync(new URL('evals/experiments/retrieval-001/results.json', root), 'utf8')).groups['v3|A|gpt-4.1-mini|'];
  return {
    _help: 'Generated by tools/judge_eval.mjs report from runs.jsonl, kappa_labels.json, btj_heldout.json and logged_alignment.jsonl. Rule: evals/judge/PREREG.md.',
    drafts: cases.length, reps: REPS, replay_errors: replayErrors,
    pass_rate: { v3: rate('v3'), v4: rate('v4'), v4_minus_v3: diff, by_set: bySet },
    planted_newly_released: plantedNew,
    flip_rate: { end_to_end: { v3: flip('v3'), v4: flip('v4') }, verdict: { v3: vflip('v3'), v4: vflip('v4') }, retrieval001_v3_a: { ...exp.flips, note: 'questions whose 3 independent runs (agent and judge) disagree' } },
    judge_errors: Object.fromEntries(VERSIONS.map(v => [v, all.filter(r => r.version === v && r.judge_error).length])),
    kappa,
    reason_codes: Object.fromEntries(VERSIONS.map(v => { const o = {}; for (const r of runs.filter(r => r.version === v && r.rep === 1)) for (const c of r.claims) o[c.reason_code] = (o[c.reason_code] || 0) + 1; return [v, o]; })),
    alignment: { replayed_v4: agg(runs.filter(r => r.version === 'v4')), logged_v3_a: lsum, summary: lsum ? { rate: lsum.rate, lo: lsum.ci.lo, hi: lsum.ci.hi, supported: lsum.supported, judge_supported_code_unaligned: lsum.judge_supported_code_unaligned, judge_unsupported_code_aligns: lsum.judge_unsupported_code_aligns } : null },
    decision: { production: promote ? 'v4' : 'v3', promote_v4: promote, kappa_holds: kHolds, pass_rate_not_worse: notWorse, rule: 'kappa(v4) >= kappa(v3) - 0.05 and pass-rate difference >= -2 points with CI upper bound >= 0, and no planted claim newly released' },
    usd: +spend.toFixed(4),
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const [phase] = process.argv.slice(2);
  const arg = k => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : null);
  if (phase === 'record') await record(arg('cassette'));
  else if (phase === 'judge') await judgeAll(arg('cassette'));
  else if (phase === 'packet') await packet(arg('cassette'), arg('out'));
  else if (phase === 'btj') await btj();
  else if (phase === 'logged') await logged();
  else if (phase === 'report') { const r = report(); writeFileSync(new URL('results.json', OUT), JSON.stringify(r, null, 1) + '\n'); writeFileSync(new URL('RESULTS.md', OUT), resultsMd(r)); console.log(JSON.stringify({ pass_rate: r.pass_rate.v4_minus_v3, kappa: r.kappa && { v3: r.kappa.v3.kappa, v4: r.kappa.v4.kappa }, flip: r.flip_rate.end_to_end, decision: r.decision, align: r.alignment.summary })); }
  else { console.error('usage: judge_eval.mjs record|judge|packet|btj|logged|report [--cassette f] [--out f]'); process.exit(2); }
}

/** evals/judge/RESULTS.md, every number from results.json. */
export function resultsMd(r) {
  const p = x => `${Math.round(100 * x)}%`, ci = x => `${Math.round(100 * x.lo)}–${Math.round(100 * x.hi)}%`, k2 = x => x.toFixed(2);
  const pts = x => `${x < 0 ? '−' : '+'}${Math.abs(100 * x).toFixed(1)}`;
  const k = r.kappa, d = r.pass_rate.v4_minus_v3, f = r.flip_rate, a = r.alignment.logged_v3_a, rp = r.alignment.replayed_v4;
  return `# judge-v4: results

Generated by \`tools/judge_eval.mjs report\` from the files in this folder. The rule and the data are in [PREREG.md](PREREG.md).

## Decision: ${r.decision.promote_v4 ? 'v4 becomes the production judge' : 'v3 stays the production judge'}

| | v3 | v4 |
|---|---|---|
| κ against held-out labels (n = ${k.n}: ${k.n - 3} blind annotator labels and 3 Beat-the-Judge gold labels) [95% CI] | ${k2(k.v3.kappa)} [${k2(k.v3.lo)}, ${k2(k.v3.hi)}] | ${k2(k.v4.kappa)} [${k2(k.v4.lo)}, ${k2(k.v4.hi)}] |
| Agreement with the labels | ${p(k.v3.agreement)} | ${p(k.v4.agreement)} |
| Released an answer the label says to withhold | ${k.confusion.v3.judge_pass_label_fail} | ${k.confusion.v4.judge_pass_label_fail} |
| Withheld an answer the label says to release | ${k.confusion.v3.judge_fail_label_pass} | ${k.confusion.v4.judge_fail_label_pass} |
| End-to-end pass rate on ${d.questions} replayed drafts [Wilson 95% CI] | ${p(r.pass_rate.v3.p)} [${ci(r.pass_rate.v3)}] | ${p(r.pass_rate.v4.p)} [${ci(r.pass_rate.v4)}] |
| Flip rate: same draft, judged twice, end-to-end result differs | ${f.end_to_end.v3.flipped}/${f.end_to_end.v3.n} (${p(f.end_to_end.v3.p)}) | ${f.end_to_end.v4.flipped}/${f.end_to_end.v4.n} (${p(f.end_to_end.v4.p)}) |
| Flip rate: draft-level verdict differs | ${f.verdict.v3.flipped}/${f.verdict.v3.n} | ${f.verdict.v4.flipped}/${f.verdict.v4.n} |
| Incomplete verdicts (failed closed) | ${r.judge_errors.v3} | ${r.judge_errors.v4} |

- **κ:** v4 − v3 = ${k.v4_minus_v3.diff < 0 ? '−' : '+'}${k2(Math.abs(k.v4_minus_v3.diff))} (bootstrap 95% CI ${k2(k.v4_minus_v3.lo)} to ${k2(k.v4_minus_v3.hi)}). The rule needs κ(v4) ≥ κ(v3) − 0.05: ${r.decision.kappa_holds ? 'met' : 'not met'}.
- **Pass rate:** v4 − v3 = ${pts(d.diff)} points (paired, question-resampling 95% CI ${pts(d.lo)} to ${pts(d.hi)}). The rule needs ≥ −2 points with an upper bound ≥ 0: ${r.decision.pass_rate_not_worse ? 'met' : 'not met'}.
- **Planted claims newly released under v4:** ${r.planted_newly_released.length ? r.planted_newly_released.join(', ') : 'none'}.
- **Not replayable:** ${r.replay_errors.length ? `${r.replay_errors.join(', ')} (the agent's time budget sent the replay down a different path), left out` : 'none'}.
- **Earlier flip figure, recomputed:** in retrieval-001 (v3, variant A), ${f.retrieval001_v3_a.mixed} of ${f.retrieval001_v3_a.questions} questions had runs that disagree. That mixes agent and judge variance. On identical drafts, the judge alone flips ${f.end_to_end.v3.flipped} of ${f.end_to_end.v3.n} under v3 and ${f.end_to_end.v4.flipped} of ${f.end_to_end.v4.n} under v4.
- **Caveat:** the blind labels are from an independent agent, not a person. κ intervals are wide at n = ${k.n}.

## Grounding map (v4)

| | Answers | Supported fact claims | Aligned by code [Wilson 95% CI] |
|---|---|---|---|
| Logged retrieval-001 v3 A answers, re-judged | ${a.answers} | ${a.supported} | ${a.aligned} (${p(a.rate)}) [${ci(a.ci)}] |
| Replayed drafts (both reps) | | ${rp.supported} | ${rp.aligned} (${p(rp.rate)}) [${ci(rp.ci)}] |

Disagreements between the judge and code on the logged answers:

- **Judge says supported, code can't align:** ${a.judge_supported_code_unaligned}. Of these, ${a.unaligned_reasons.low_coverage ?? 0} fall below 0.6 word coverage, and ${a.unaligned_reasons.numbers_missing ?? 0} have a number no single span or pair of spans contains. These are flagged in the trace, not withheld.
- **Judge says unsupported, code aligns:** ${a.judge_unsupported_code_aligns}, of ${a.unsupported} unsupported claims.
- **Evidence ids outside the run's returned set:** ${a.dropped_ids}. Any such ids are dropped.

On ${a.answers_v4_would_flag} of the ${a.answers} answers v3 released, the v4 verdict is fail: an unsupported claim, or a score below 0.7.

The logged answers carry only released text and the ids of the entries tools returned, so their tool outputs were rebuilt by opening each returned entry.

Model spend for this evaluation: $${r.usd.toFixed(2)} for judge calls, plus about $0.11 for the replayed drafts.
`;
}