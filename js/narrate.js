// "What just happened?": a plain-English account of a finished run, built only from the run's own events (no model
// call). Pure: no DOM, so tests/narrate.test.mjs runs it over every recorded trace in data/traces/. js/ask.js shows it
// under each finished answer (live and recorded) and js/fit.js under a fit check.

// Same sentence split as the gate (api/src/agent.js SENT_BREAK): "e.g." and "vs." don't end a sentence.
const SENT_SPLIT = /(?<!\b(?:e\.g|i\.e|etc|vs)\.)(?<=[.!?])\s+/i;
const KIND = new Set(['plan', 'tool_call', 'tool_result', 'answer', 'judge']);
const DECLINE = /^I can only answer questions about Peter's work and background|^That isn't in Peter's knowledge base|^I can't confirm that; it isn't in Peter's knowledge base/i;

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const times = n => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const andList = xs => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);
export const fmtSecs = ms => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.max(0, Math.round(ms))} ms`);
export const fmtCost = usd => (usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`);

/** Sentences in a released answer: one per sentence end, and one per bullet line; citation markers don't count. */
export function countSentences(text) {
  return String(text ?? '').split('\n')
    .flatMap(l => l.replace(/^\s*[-•]\s*/, '').split(SENT_SPLIT))
    .map(s => s.replace(/\[[a-z0-9 ,_-]+\]/gi, '').replace(/\*\*/g, '').trim())
    .filter(s => /[\p{L}\p{N}]/u.test(s)).length;
}

/** The run's model cost from its events' token counts and the meta event's prices (as js/ask.js estimates it). */
export function runCostOf(events, prices) {
  let total = 0, priced = false;
  for (const e of events) {
    const p = e.tokens && prices?.[e.model];
    if (!p) continue;
    priced = true;
    const cached = Math.min(e.tokens.cached || 0, e.tokens.in || 0);
    total += ((e.tokens.in - cached) * p.in + cached * (p.cached ?? p.in) + e.tokens.out * p.out) / 1e6;
  }
  return priced ? total : null;
}

const METRIC_PLAIN = { groundedness: "some of its claims aren't backed by the sources", relevance: "it didn't answer the question", citations: "it cited sources it didn't read" };
/** The gate's reason (api/src/gate.js REASONS) in plain words. */
export function plainGateReason(reason) {
  const s = String(reason || '').trim();
  let m = s.match(/^the (.+?) checks? failed$/i) || s.match(/^failed: (.+)$/i);
  if (m) return andList(m[1].split(/,\s*|\s+and\s+/).map(x => METRIC_PLAIN[x.trim()] || x.trim()));
  m = s.match(/^not judged \((.+)\)$/i);
  if (m) return `the judge couldn't check it (${m[1]})`;
  if (/couldn't be removed/i.test(s)) return "it had a claim the sources don't back that couldn't be cut out cleanly";
  if (/more than the third allowed/i.test(s)) return 'cutting its unsupported sentences would have removed more than a third of it';
  if (/left nothing to show/i.test(s)) return 'removing the sentences that failed the checks left nothing to show';
  return s || 'it failed a check';
}

/**
 * A finished Ask run's narration from its events (live: the visitor-facing stream; recorded: the trace file), or null
 * when the run didn't finish (no answer or no verdict).
 */
export function narrateRun(events) {
  const evs = (Array.isArray(events) ? events : []).filter(e => e && typeof e === 'object');
  const answer = evs.find(e => e.type === 'answer');
  const judge = evs.find(e => e.type === 'judge');
  if (!answer || !judge) return null;
  const meta = evs.find(e => e.type === 'meta');
  const gate = judge.gate || {};
  const calls = evs.filter(e => e.type === 'tool_call');
  const routed = calls.filter(c => c.step === 0).length;
  const own = t => calls.filter(c => c.step !== 0 && c.tool === t).length;
  const did = [];
  if (own('search_work')) did.push(`searched the knowledge base ${times(own('search_work'))}`);
  if (own('get_project')) did.push(`opened ${plural(own('get_project'), 'entry', 'entries')}`);
  if (own('get_profile')) did.push("read Peter's profile");
  if (own('get_timeline')) did.push('read the career timeline');
  const sent = [];
  if (routed) sent.push(`Code pre-fetched ${plural(routed, 'knowledge-base entry', 'knowledge-base entries')} for this kind of question (no model call).`);
  const sentBack = evs.filter(e => e.type === 'plan' && e.discarded).length;
  const released = gate.passed === true;
  const text = released ? (gate.released_text ?? answer.text) : '';

  if (answer.blocked_by) {
    sent.push("The platform's content filter blocked the question before the model saw it, so a fixed reply was shown.");
  } else if (released && gate.declined) {
    sent.push(`${cap1(andList([...did, 'wrote a draft']))}.`);
    sent.push('The draft repeated a claim only the question made, so the gate showed a fixed reply instead.');
  } else if (released && (answer.ai_generated === false || DECLINE.test(String(text).trim()))) {
    sent.push(`${cap1(andList([...did, 'gave a fixed reply']))}: the question isn't one its knowledge base answers.`);
    sent.push('A second model checked the reply and passed it.');
  } else if (released) {
    const n = countSentences(text);
    const wrote = `wrote ${plural(n, 'sentence')}`;
    sent.push(routed && !did.length ? `The agent ${wrote}.` : `${cap1(andList([...did, wrote]))}.`);
    // The judge's full claim list is the grounding map (judge v4+); `claims` holds only the flagged ones.
    const claims = (Array.isArray(judge.grounding) ? judge.grounding : []).filter(c => c && c.kind !== 'absence');
    const ok = claims.filter(c => c.supported === true).length;
    if (claims.length) sent.push(`A second model checked each claim against its source: ${ok === claims.length ? `${claims.length === 1 ? 'it' : `all ${claims.length}`} passed` : `${ok} of ${claims.length} passed`}.`);
    else sent.push('A second model checked the answer against its sources and passed it.');
    const removed = gate.removed?.length ?? gate.removed_count ?? 0;
    if (removed) sent.push(`The gate removed ${plural(removed, 'sentence')} the checks failed before showing the rest.`);
  } else {
    sent.push(`${cap1(andList([...did, 'wrote a draft']))}.`);
    sent.push(`A second model checked it and the gate withheld it: ${plainGateReason(gate.reason)}.`);
  }
  if (sentBack) sent.splice(routed ? 1 : 0, 0, `A code guard sent ${sentBack === 1 ? 'a draft' : `${sentBack} drafts`} back to the model for another try.`);
  const timed = evs.filter(e => KIND.has(e.type));
  const last = timed[timed.length - 1];
  const total = last ? (last.t_ms || 0) + (last.latency_ms || 0) : null;
  const cost = runCostOf(evs, meta?.prices);
  const tail = [total != null ? fmtSecs(total) : null, cost != null ? fmtCost(cost) : null].filter(Boolean);
  if (tail.length) sent.push(`${tail.join(', ')}.`);
  return sent.join(' ');
}

/**
 * A fit check's narration from its stream: the meta event, the step events, the result and the closing "done" event
 * (js/fit.js keeps them). Null without a result.
 */
export function narrateFit({ meta = null, steps = [], result = null, done = null } = {}) {
  if (!result) return null;
  const rows = Array.isArray(result.rows) ? result.rows : [];
  const last = name => [...steps].reverse().find(s => s.name === name && (s.state === 'done' || s.state === 'failed')) || {};
  const tail = done ? `${fmtSecs(done.total_ms ?? 0)}, ${fmtCost(done.cost_usd ?? 0)}.` : '';
  if (meta?.cached || done?.cached) {
    return [`This job description was checked earlier, so the saved result was shown: no model calls, no cost and no count against your hourly limit.`,
      `It has ${plural(rows.length, 'row')}: ${rows.filter(r => r.status !== 'Not evidenced').length} with evidence a second model verified.`].join(' ');
  }
  const ex = last('extract'), m = last('match'), j = last('judge');
  const reqs = ex.requirements ?? rows.length;
  const sent = [`Read the job description and pulled out ${plural(reqs, 'requirement')}${ex.dropped ? ` (code dropped ${plural(ex.dropped, 'line')} that read like an instruction or a claim about a person)` : ''}.`];
  if (m.entries != null) sent.push(`Matched them to ${plural(m.entries, 'knowledge-base entry', 'knowledge-base entries')} with the site's own search tool (code, no model call).`);
  const claimed = rows.filter(r => r.status !== 'Not evidenced' || r.downgraded).length;
  sent.push(`Drafted one row per requirement; ${claimed ? `${claimed} claimed evidence` : 'none claimed evidence'}.`);
  const byCode = rows.filter(r => r.downgraded && (r.reason === 'code' || r.reason === 'draft')).length;
  const byJudge = rows.filter(r => r.downgraded && r.reason === 'judge').length;
  if (byCode) sent.push(`${plural(byCode, 'row')} that claimed evidence didn't pass the code checks on ${byCode === 1 ? 'its' : 'their'} sources, so ${byCode === 1 ? 'it shows' : 'they show'} as Not evidenced.`);
  if (result.judge?.ok === false) sent.push("The judge couldn't check this run, so every row that depended on it shows as Not evidenced.");
  else if (j.rows) sent.push(`A second model checked ${j.rows === 1 ? 'the 1 remaining row' : `the ${j.rows} remaining rows`} against their sources: ${j.rows - byJudge} passed${byJudge ? `, ${byJudge} couldn't be verified and ${byJudge === 1 ? 'shows' : 'show'} as Not evidenced` : ''}.`);
  if (tail) sent.push(tail);
  return sent.join(' ');
}
