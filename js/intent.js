// The intent chips in Email Peter (contact.js): "I'm hiring", "Fellow engineer", "Collaborate / speak", "Just saying hi".
// A chip puts a starter template in the Message field, but never over anything the visitor typed. The chosen intent is
// sent as a fixed word (api/src/contact.js has the same list). Pure: no DOM, so it can be unit-tested in Node.

// Every visitor-facing string of the chips, in one place.
export const INTENT_COPY = { legend: "What's it about?", optional: '(optional)' };
export const INTENTS = {
  hiring: { label: "I'm hiring", template: "Hi Peter, I'm hiring for [role] at [company]. Would you be open to a quick chat?" },
  engineer: { label: 'Fellow engineer', template: "Hi Peter, I work on [what you work on]. I'd love to compare notes on [topic]." },
  collab: { label: 'Collaborate / speak', template: "Hi Peter, I'm organizing [event / project] and wondered if you'd [speak / collaborate] on [topic]." },
  hello: { label: 'Just saying hi', template: '' },
};
export const isIntent = v => typeof v === 'string' && Object.hasOwn(INTENTS, v);

/** [start, end] of the first [bracketed] placeholder, brackets included, or null. */
export function firstPlaceholder(text) {
  const m = /\[[^\]\n]*\]/.exec(String(text ?? ''));
  return m ? [m.index, m.index + m[0].length] : null;
}

/**
 * Choosing `intent` (or null, for none) with `current` in the Message field, where `lastTemplate` is the template the
 * chips last put there. The message changes only when it's empty or still exactly that untouched template; then it
 * becomes the new intent's template (empty for "Just saying hi" or none), with its first placeholder selected.
 * Returns { message, template, select: [start, end] | null }.
 */
export function applyIntent(current, lastTemplate, intent) {
  const now = String(current ?? '');
  const untouched = !now.trim() || (Boolean(lastTemplate) && now === lastTemplate);
  if (!untouched) return { message: now, template: lastTemplate || '', select: null };
  const template = isIntent(intent) ? INTENTS[intent].template : '';
  return { message: template || (now.trim() ? '' : now), template, select: firstPlaceholder(template) };
}
