// Escaping HTML templates. Pure: no DOM, so it can be unit-tested in Node.
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Markup is built with the html`` tag: every interpolated value is escaped unless it is already markup (another
// html`` result, or raw() for trusted static markup such as icons). Arrays are joined, and null or undefined
// render as nothing, so html`<ul>${items.map(x => html`<li>${x}</li>`)}</ul>` needs no esc() and no join('').
// The result assigns straight to innerHTML or insertAdjacentHTML.
class Markup {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = s => new Markup(String(s));
const part = v => (v == null ? '' : v instanceof Markup ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v));
export const html = (strings, ...vals) => new Markup(strings.reduce((out, s, i) => out + s + (i < vals.length ? part(vals[i]) : ''), ''));
/** Items (escaped unless markup) joined by a plain-text separator. */
export const joined = (items, sep) => new Markup(items.map(part).join(esc(sep)));
