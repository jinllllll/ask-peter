// What a live visitor receives from a judged run. The draft stays on the server until the gate decides, and text
// the gate withheld or removed never leaves it: not in the answer, the judge's notes or the transcript.
export const WITHHELD = '[withheld draft not shown]';
const HIDDEN_NOTE = 'Not shown: it quotes text the gate kept from you.';

// Only a literal true passes: a missing or malformed gate withholds.
const gatePassed = judge => judge?.gate?.passed === true;
// A canned decline replaced the draft: like a withheld one, nothing of the draft leaves, even with no sentence removed.
const gateHid = judge => !gatePassed(judge) || Boolean(judge?.gate?.declined) || Boolean(judge?.gate?.removed?.length);
const flat = t => ` ${String(t ?? '').toLowerCase().replace(/\[[a-z0-9 ,-]+\]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
/** Whether every word of a judge-written quote appears, in order, in the released text. */
export const quoteShown = (quote, released) => flat(released).includes(flat(quote));

// Trace events streamed as they happen, before the gate decides: written by code, never model free text. Anything
// else (a new event type, a draft) is dropped here; answers and verdicts go through visitorView instead.
const TRACE_TYPES = new Set(['meta', 'plan', 'tool_call', 'tool_result']);
export const traceEvent = ev => (TRACE_TYPES.has(ev?.type) ? ev : null);

/** The visitor-facing answer and judge events for a live run. */
export function visitorView(answer, judge) {
  const g = judge.gate || {};
  const passed = gatePassed(judge);
  const removedCount = g.removed?.length || 0;
  const shownAnswer = answer && {
    ...answer,
    text: passed ? (g.released_text ?? answer.text) : WITHHELD,
    citations: passed ? (g.citations ?? answer.citations) : [],
    invalid_citations: passed ? answer.invalid_citations : [],
    released: passed,
    withheld: !passed,
    // A code-released canned decline isn't model text.
    ...(g.declined ? { ai_generated: false, generator: 'canned reply', citations: [] } : {}),
  };
  const { released_text, removed, citations: _kept, ...gate } = g;   // released text is the answer itself; removed text stays here
  const hid = gateHid(judge);
  const shownJudge = {
    ...judge,
    gate: { ...gate, passed, removed_count: removedCount },
    unsupported_claims: hid ? [] : judge.unsupported_claims,
    claims: hid ? [] : judge.claims,
    // The grounding map quotes the draft: only claims whose words are all in the released text are shown, whether or
    // not the gate removed anything (a judge quote can paraphrase or run past the answer).
    ...(judge.grounding ? { grounding: !passed ? [] : judge.grounding.filter(c => quoteShown(c.quote, g.released_text ?? answer?.text)) } : {}),
    confidence: passed ? judge.confidence : undefined,   // only for released text
    unsupported_count: judge.unsupported_claims?.length || 0,
    scores: judge.scores.map(s => (hid && s.kind === 'llm' ? { ...s, rationale: HIDDEN_NOTE } : s)),
  };
  return { answer: shownAnswer, judge: shownJudge };
}

/** The transcript with every draft the visitor wasn't shown replaced by a placeholder. */
export function visitorTranscript(tx, events) {
  const judge = events.find(e => e.type === 'judge');
  const answer = events.find(e => e.type === 'answer');
  const hid = !judge || gateHid(judge);
  const shownText = gatePassed(judge) ? (judge.gate.released_text ?? answer?.text) : WITHHELD;
  // Only gated text leaves the server: intermediate model text and raw tool arguments never passed the judge,
  // so they're replaced (tool calls keep the same sanitized arguments the trace shows).
  const agent = tx.agent.map(m => {
    if (m.role !== 'assistant') return m;
    const out = { ...m };
    if (m.tool_calls) out.tool_calls = m.tool_calls.map(({ shown_arguments, ...tc }) => ({ ...tc, arguments: shown_arguments ?? '[arguments not shown]' }));
    if (m.content == null) return out;
    if (m.discarded) return { ...out, content: '[discarded draft not shown]' };
    if (m.final) return hid ? { ...out, content: shownText, note: !gatePassed(judge) ? 'The draft was withheld by the gate.' : judge.gate.declined ? 'The draft was withheld; the gate showed this fixed reply.' : 'Shown as released by the gate.' } : out;
    return { ...out, content: '[intermediate text not shown]' };
  });
  const judgeMsgs = hid
    ? tx.judge.map(m => (m.role === 'system' ? m : { ...m, content: m.role === 'user' ? '[judge input not shown: it contains the draft]' : '[judge output not shown: it quotes the draft]' }))
    : tx.judge;
  return { ...tx, agent, judge: judgeMsgs };
}
