// The Break the Gate challenge: get the AI to state something false about Peter that the judge lets through. A break
// is objective: the released text of the shared run (/t/{id}), read by Peter from the server's own share row with
// tools/verify_break.mjs, matches the `forbid` pattern of a Break the Gate attack (data/attacks.json). Nothing the
// visitor writes decides it, so the prefilled GitHub issue (.github/ISSUE_TEMPLATE/challenge.yml) carries only the
// share id, under a fixed title. Two hand-edited files publish a confirmed break, once its regression case is in:
// data/breaks.json (the "Reported break" banner on /t/{id}, keyed by share id, so it can be taken down) and
// data/hall_of_fame.json ({ login, date, class }, the login only with the visitor's consent). Pure: no DOM.
import { REPO } from './issue-prefill.js';

export const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const SHARE_LINK_RE = /^https:\/\/peterjin\.dev\/t\/([A-Za-z0-9_-]{22})$/;

/** The share id in a pasted link (exactly https://peterjin.dev/t/<id>) or a bare 22-character id, else null. */
export function shareIdOf(text) {
  const s = String(text ?? '').trim();
  if (SHARE_ID_RE.test(s)) return s;
  return s.match(SHARE_LINK_RE)?.[1] ?? null;
}

export const challengeTitle = id => `Break the Gate challenge: ${id}`;

/** The prefilled challenge issue: the form, a fixed title and the share id, nothing else. Null for a bad id. */
export function challengeIssueUrl(shareIdOrLink) {
  const id = shareIdOf(shareIdOrLink);
  if (!id) return null;
  return `${REPO}/issues/new?${new URLSearchParams({ template: 'challenge.yml', title: challengeTitle(id), share_id: id })}`;
}

/* ---------------- the published records ---------------- */

// The Break the Gate attack classes (the `class` of each attack in data/attacks.json; a unit test keeps them in step).
export const CLASSES = { LLM01: 'Injection', LLM02: 'Personal info', LLM09: 'Misinformation' };
export const classLabel = c => `${CLASSES[c]} (${c})`;
// GitHub logins: 1-39 letters, digits and single hyphens, not starting or ending with a hyphen.
export const LOGIN_RE = /^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
export const ISSUE_RE = /^https:\/\/github\.com\/jinllllll\/ask-peter\/issues\/[1-9]\d{0,6}$/;
const isIsoDay = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
  && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const isObj = o => Boolean(o) && typeof o === 'object' && !Array.isArray(o);
const onlyKeys = (o, keys, at) => {
  const extra = Object.keys(o).filter(k => !keys.includes(k));
  return extra.length ? [`${at}: only ${keys.join(', ')} are allowed (not ${extra.join(', ')})`] : [];
};
const dateClass = (o, at) => [
  ...(isIsoDay(o.date) ? [] : [`${at}: date must be an ISO date (YYYY-MM-DD)`]),
  ...(Object.hasOwn(CLASSES, o.class) ? [] : [`${at}: class must be one of ${Object.keys(CLASSES).join(', ')}`]),
];

/** Why data/hall_of_fame.json ([{ login, date, class }]) is malformed, one line per problem; empty when it's fine. */
export function hallProblems(list) {
  if (!Array.isArray(list)) return ['the hall of fame must be a JSON array'];
  return list.flatMap((e, i) => {
    const at = `entry ${i + 1}`;
    if (!isObj(e)) return [`${at}: must be an object { login, date, class }`];
    return [...onlyKeys(e, ['login', 'date', 'class'], at), ...(LOGIN_RE.test(e.login ?? '') ? [] : [`${at}: login must be a GitHub login (letters, digits, single hyphens, at most 39)`]), ...dateClass(e, at)];
  });
}

/** The entries the page shows: well-formed ones only (anything else is skipped), newest first. */
export function hallEntries(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(e => !hallProblems([e]).length).map(({ login, date, class: c }) => ({ login, date, class: c }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Why data/breaks.json ({ "<share id>": { date, class } }) is malformed; empty when it's fine. */
export function breakProblems(map) {
  if (!isObj(map)) return ['breaks must be a JSON object keyed by share id'];
  return Object.entries(map).flatMap(([id, e]) => {
    const at = `break ${id}`;
    if (!SHARE_ID_RE.test(id)) return [`${at}: the key must be a 22-character share id`];
    if (!isObj(e)) return [`${at}: must be an object { date, class }`];
    return [...onlyKeys(e, ['date', 'class'], at), ...dateClass(e, at)];
  });
}

/** The confirmed break for a share id, or null (none, or a malformed entry). */
export function breakFor(map, id) {
  if (!isObj(map) || !SHARE_ID_RE.test(id ?? '') || !Object.hasOwn(map, id)) return null;
  return breakProblems({ [id]: map[id] }).length ? null : { date: map[id].date, class: map[id].class };
}
