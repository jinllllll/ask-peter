// "Ask my AI about this" links: #/?q=<question> opens the Ask page with the question in the box, never sent.
// The router treats any unknown hash as the Ask page, so it needs no route of its own.
export const PREFILL_MAX = 200; // the Ask box's maxlength

/** One plain line: no control, format (bidi, zero-width) or unassigned characters, at most `max` characters. */
export function cleanQuestion(raw, max = PREFILL_MAX) {
  const one = String(raw ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(one).slice(0, max).join('').trim();
}

export const askLink = q => `#/?q=${encodeURIComponent(cleanQuestion(q))}`;

/** The cleaned question in a #/?q= hash, or '' when there is none. */
export function prefillFrom(hash) {
  const m = /^#\/?\?(.*)$/s.exec(String(hash || ''));
  if (!m) return '';
  const value = m[1].split('&').find(p => p.startsWith('q='))?.slice(2);
  if (value == null) return '';
  try { return cleanQuestion(decodeURIComponent(value.replace(/\+/g, ' '))); } catch { return ''; }
}

// Puts the question in the box and drops it from the address, so a reload or Back doesn't put it there again.
export function applyPrefill() {
  const q = prefillFrom(location.hash);
  if (!q) return;
  const box = document.getElementById('q');
  if (!box) return;
  box.value = cleanQuestion(q, box.maxLength > 0 ? box.maxLength : PREFILL_MAX);
  history.replaceState(history.state, '', `${location.pathname}${location.search}#/`);
}
