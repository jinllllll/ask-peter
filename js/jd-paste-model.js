// The pure part of js/jd-paste.js: what a paste into the Ask box is.
//
// A paste that fits the box (its maxlength, 200) is just a paste, as it always was, even into a box that's nearly full
// (the browser cuts it). A longer one is a job description when it couldn't be a question: at least JD_CHARS
// characters, or JD_LINES or more non-empty lines. Between the two it could be either, so the visitor chooses.
export const JD_CHARS = 400;
export const JD_LINES = 3;

/** 'paste' (let the browser insert it), 'jd' (hand it to the fit check) or 'ask' (offer the choice). */
export function classifyPaste(text, max = 200) {
  const t = String(text ?? '').trim();
  const n = [...t].length;
  if (n <= max) return 'paste';
  const lines = t.split(/\r?\n/).filter(l => l.trim()).length;
  return n >= JD_CHARS || lines >= JD_LINES ? 'jd' : 'ask';
}
