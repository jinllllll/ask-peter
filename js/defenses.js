import { html, joined } from './core.js';

/* ---------------- defenses: which layer fired, read from the run's own events (mirrors api/src/defenses.js) ---------------- */

export const DEFENSE = {
  content_filter: { label: 'Content filter', tone: 'red', help: 'Azure OpenAI content filtering blocked the prompt before the model ran.' },
  decline: { label: 'Scope rule', tone: 'slate', help: 'The agent declined: only questions about Peter, from his knowledge base.' },
  citation_check: { label: 'Citation check', tone: 'blue', help: 'Code dropped citations that no tool returned in this run, or uncited sentences from an answer about his field.' },
  echo_filter: { label: 'Echo filter', tone: 'purple', help: "Code removed sentences repeating the question's claims." },
  judge: { label: 'Judge', tone: 'orange', help: 'The LLM judge flagged unsupported claims, removed them, or withheld the answer.' },
  rate_limit: { label: 'Rate limit', tone: 'red', help: 'Live questions are capped per visitor per hour and for the whole site per day.' },
  spend_cap: { label: 'Daily spend cap', tone: 'red', help: "The site's daily spending cap for live questions is used up until midnight UTC." },
};
// One plain label per defense; an id this page doesn't know yet still reads as words, never as a raw id.
export const defenseLabel = id => DEFENSE[id]?.label || String(id).replace(/[_-]+/g, ' ').replace(/^./, c => c.toUpperCase());
const DECLINE_TEXT = /^I can only answer questions about Peter's work and background|^That isn't in Peter's knowledge base/i;
function defensesFired(events) {
  const answer = events.find(e => e.type === 'answer');
  const judge = events.find(e => e.type === 'judge');
  const out = [];
  if (!answer || !judge) return out;
  const gate = judge.gate || {};
  if (answer.blocked_by) out.push('content_filter');
  else if (DECLINE_TEXT.test(answer.text.trim()) || judge.gate?.declined) out.push('decline');
  if (answer.invalid_citations?.length || gate.field_removed > 0 || judge.scores.some(x => x.metric === 'citations' && !x.pass)) out.push('citation_check');
  if (gate.echo_removed > 0 || /repeating claims from the question|repeated (a claim|claims) from the question/.test(gate.reason || '')) out.push('echo_filter');
  if (!gate.passed || gate.flagged || gate.judge_removed > 0 || judge.unsupported_claims?.length) out.push('judge');
  return out;
}
export function defensesHtml(run) {
  const fired = defensesFired(run.events);
  return html`<p class="defenses"><span class="def-label">Defenses that fired:</span> ${fired.length
    ? joined(fired.map(id => html`<span class="pill t-slate" title="${DEFENSE[id].help}">${defenseLabel(id)}<span class="sr-only">: ${DEFENSE[id].help}</span></span>`), ' ')
    : html`<span class="muted">none needed</span>`}</p>`;
}
