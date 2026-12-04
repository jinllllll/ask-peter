// Prefilled GitHub issue links for Feedback → "Open a GitHub issue" (issue forms in .github/ISSUE_TEMPLATE/, prefilled
// by field id). The visitor files the issue under their own account, but the text comes from the page (the question
// they asked), and GitHub renders issue bodies as Markdown in public. So visitor text is made inert first: no @mentions
// or #refs that notify or link, no links, images or HTML, one line, and a length cap. Pure: no DOM, so it can be
// unit-tested in Node.

export const REPO = 'https://github.com/jinllllll/ask-peter';
export const PREFILL_MAX = { title: 70, question: 300 };
const ZWJ = '\u200d';

/**
 * Visitor text as inert plain text: HTML tags and Markdown links/images reduced to their text, URLs replaced, @mentions,
 * #123 / GH-123 refs and commit-like hashes broken with a zero-width joiner, one line, at most `max` characters.
 */
export function inertText(s, max) {
  let t = String(s ?? '').normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')                       // HTML comments
    .replace(/<\/?[A-Za-z!?][^<>]*(?:>|$)/g, ' ')                  // HTML tags, including an unclosed one at the end
    .replace(/!?\[([^\]]*)\]\s*(?:\([^)]*\)|\[[^\]]*\])/g, '$1')   // [text](url), ![alt](src), [text][ref] -> text
    .replace(/\b(?:https?|ftp|mailto|javascript|data|vbscript|file):\S*/gi, '[link removed]')
    .replace(/\bwww\.\S+/gi, '[link removed]')
    .replace(/[<>]/g, ' ')
    .replace(/@(?=[\p{L}\p{N}_-])/gu, `@${ZWJ}`)                   // @user, @org/team, emails
    .replace(/#(?=\p{N})/gu, `#${ZWJ}`)                             // #123, owner/repo#123
    .replace(/\b(GH)-(?=\d)/gi, `$1${ZWJ}-`)                        // GH-123
    .replace(/\b(?=[0-9a-f]{7,40}\b)(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])([0-9a-f])/gi, `$1${ZWJ}`)   // commit SHAs
    .replace(/\s+/g, ' ').trim();
  if ([...t].length > max) t = [...t].slice(0, max - 1).join('').trimEnd() + '…';
  return t;
}

/** Inert text wrapped in an inline code span, so nothing in it renders as Markdown even if the visitor edits around it. */
export const codeSpan = s => (s ? `\`${s.replace(/`/g, "'")}\`` : '');
const validRun = r => (/^[a-z0-9_]{1,60}$/.test(r || '') ? r : '');

export const ISSUE_KINDS = {
  bug: { label: "Something's broken", title: () => 'Bug: ' },
  answer: { label: 'An answer is wrong', title: c => `Wrong or weak answer: ${inertText(c.question, PREFILL_MAX.title)}` },
  idea: { label: 'Idea', title: () => 'Idea: ' },
};

/** c: { page, run, question, version, viewport, browser } from the page. */
export function issueUrl(kind, c) {
  const p = new URLSearchParams({ template: `${kind}.yml`, title: ISSUE_KINDS[kind].title(c) });
  const run = validRun(c.run);
  if (kind === 'answer') { p.set('question', codeSpan(inertText(c.question, PREFILL_MAX.question))); p.set('run_id', run); }
  p.set('context', [`Page: https://peterjin.dev/${/^#\/[a-z0-9/-]{0,40}$/.test(c.page || '') ? c.page : '#/'}`, run ? `Run: ${run}` : '',
    `Browser: ${inertText(c.browser, 60)}`, `Viewport: ${/^\d{2,5}x\d{2,5}$/.test(c.viewport || '') ? c.viewport : ''}`,
    `Site version: ${/^([0-9a-f]{7,40}|dev)$/.test(c.version || '') ? c.version : ''}`].filter(Boolean).join('\n'));
  return `${REPO}/issues/new?${p}`;
}
