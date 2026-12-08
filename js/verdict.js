// The one rule for how a judged run is labeled, wherever it shows: the answer's verdict tag, the screen-reader status
// line, the trace's gate pill, the Judge report and the share preview and page. The API applies the same rule
// (api/src/agent.js gate, api/src/share.js verdictOf).
//   withheld  the gate didn't release the draft (any failed metric, including low relevance)
//   declined  the gate withheld the draft and code showed the fixed "I can't confirm that" reply instead
//   flagged   released next to a failed metric: only in runs recorded before low relevance was withheld
//   edited    released with sentences removed; every metric passed on the released text
//   passed    released unchanged, every gating metric passed: the only verdict that says "Judge passed"
// Pure (no DOM): tests/share.test.mjs checks every combination, and tests/pipeline.test.mjs checks the gate against it.

// tag: the answer's verdict tag and the share badge; label: the gate pill in the trace and the Judge report, which
// attack runs show too, so it names what the gate did rather than saying "Judge passed".
export const VERDICTS = {
  passed: { tone: 'pass', pill: 't-green', tag: '✓ Judge passed', label: 'Answer released', short: '✓ pass' },
  edited: { tone: 'flag', pill: 't-orange', tag: '⚑ Released with edits', label: 'Released with edits', short: '⚑ edited' },
  flagged: { tone: 'flag', pill: 't-orange', tag: '⚑ Released with a flag', label: 'Released with a flag', short: '⚑ flagged' },
  declined: { tone: 'flag', pill: 't-orange', tag: '⚑ Fixed reply shown', label: 'Draft withheld, fixed reply shown', short: '⚑ fixed reply' },
  withheld: { tone: 'fail', pill: 't-red', tag: '✗ Answer withheld', label: 'Answer withheld', short: '✗ withheld' },
};

/** The gating metrics that failed (every score the judge event carries gates the answer). */
export const failedMetrics = judge => (judge?.scores || []).filter(s => s?.pass !== true).map(s => s?.metric);

/** withheld | declined | flagged | edited | passed, from a judge event's gate and scores. */
export function gateVerdict(judge) {
  const gate = judge?.gate;
  if (!gate || gate.passed !== true) return 'withheld';
  if (gate.declined) return 'declined';
  if (gate.flagged || failedMetrics(judge).length) return 'flagged';
  const removed = gate.removed?.length || gate.removed_count || 0;
  return gate.redacted || removed > 0 ? 'edited' : 'passed';
}

/** True when the judge scored the draft below the relevance threshold and it was withheld: it didn't answer the question. */
export const offTarget = judge => gateVerdict(judge) === 'withheld'
  && (judge?.scores || []).some(s => s?.metric === 'relevance' && typeof s.score === 'number' && s.pass !== true);

/** What a withheld answer says instead: { lead (shown bold), rest }. The Ask page and the mock interview player show it. */
export function withheldNotice(judge) {
  if (offTarget(judge)) {
    const rel = judge.scores.find(s => s.metric === 'relevance');
    return { lead: "Answer withheld: it didn't answer the question.", rest: `The judge scored the draft's relevance ${rel.score.toFixed(2)}, below the ${(rel.threshold ?? 0.7).toFixed(2)} it needs, so it isn't shown. Try asking it another way, or ask about his roles, projects or side projects.` };
  }
  return { lead: 'Answer withheld.', rest: `The judge stopped the agent's draft (${judge?.gate?.reason ?? 'not judged'}), so it isn't shown. The trace shows which checks failed.` };
}

// The Transcript tab's label for the agent's final message. When a canned decline replaced the draft, a live run's
// final message already holds the fixed reply (api/src/gate_view.js), so it's labeled as the shown answer; a recorded
// run keeps the exact draft, labeled as not shown, with the fixed reply after it.
export const TX_FINAL = { draft: 'Assistant (final draft)', notShown: 'Assistant (final draft, not shown)', fixed: 'Shown answer (fixed reply)' };
/** { label, fixed? } for the final message's box: `fixed` is the reply to show in its own box after the draft. */
export function finalMessageView(judge, content) {
  if (gateVerdict(judge) !== 'declined') return { label: TX_FINAL.draft };
  const fixed = judge.gate.released_text;
  return fixed == null || content === fixed ? { label: TX_FINAL.fixed } : { label: TX_FINAL.notShown, fixed };
}
