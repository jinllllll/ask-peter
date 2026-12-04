import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inertText, codeSpan, issueUrl, PREFILL_MAX } from '../js/issue-prefill.js';

const ZWJ = '\u200d';
const ctx = o => ({ page: '#/', run: 'live_m3x9k2', question: 'What has Peter built?', version: 'abc1234', viewport: '1440x900', browser: 'Chrome 148 on Windows', ...o });
const params = url => Object.fromEntries(new URL(url).searchParams);

test('inertText: @mentions, #refs, GH- refs and commit hashes are broken so GitHub neither notifies nor links', () => {
  const t = inertText('cc @peterjin and @github/security, mail a@b.example; see #12, jinllllll/ask-peter#3, GH-7 and a1b2c3d4', 300);
  for (const live of ['@peterjin', '@github', 'a@b', '#12', '#3', 'GH-7', 'a1b2c3d4']) assert.ok(!t.includes(live), `${live} survived: ${t}`);
  assert.ok(t.includes(`@${ZWJ}peterjin`) && t.includes(`#${ZWJ}12`) && t.includes(`GH${ZWJ}-7`));
  assert.equal(inertText('Rated 10/10 in 2025, C# and F# work', 300), 'Rated 10/10 in 2025, C# and F# work', 'ordinary text is unchanged');
  assert.equal(inertText('a deadbeef cafe', 300), 'a deadbeef cafe', 'hex-only words without a digit are left alone');
});

test('inertText: Markdown links and images keep only their text; HTML, comments and URLs are removed', () => {
  assert.equal(inertText('see [docs](https://evil.example) and ![x](https://evil.example/p.png) or [ref][1]', 300), 'see docs and x or ref');
  assert.equal(inertText('a <img src=x onerror=alert(1)> b <script>alert(1)</script> c <!-- hidden --> d', 300), 'a b alert(1) c d');
  assert.equal(inertText('go to https://evil.example/login, www.evil.example or javascript:alert(1)', 300), 'go to [link removed] [link removed] or [link removed]');
  assert.doesNotMatch(inertText('unclosed <a href="https://x', 300), /<|href/);
  assert.equal(inertText('line one\nline two\r\n\u2028three', 300), 'line one line two three', 'one line');
});

test('inertText: capped by characters, with an ellipsis', () => {
  const t = inertText('😀'.repeat(400), PREFILL_MAX.question);
  assert.equal([...t].length, PREFILL_MAX.question);
  assert.ok(t.endsWith('…'));
  assert.equal(inertText('short', 300), 'short');
});

test('codeSpan: wraps in backticks and replaces any inside, so nothing renders as Markdown', () => {
  assert.equal(codeSpan('a `b` c'), "`a 'b' c`");
  assert.equal(codeSpan(''), '');
});

test('issueUrl: the visitor question is inert in the title and the body field; context fields are whitelisted', () => {
  const evil = 'Hey @peterjin #1 <img src=x> [click](https://evil.example) `x`';
  const p = params(issueUrl('answer', ctx({ question: evil, run: 'bad run!', page: 'javascript:alert(1)', viewport: '1e9', version: '<x>' })));
  assert.equal(p.template, 'answer.yml');
  assert.ok(p.title.startsWith('Wrong or weak answer: ') && p.title.length <= 'Wrong or weak answer: '.length + PREFILL_MAX.title);
  for (const field of [p.title, p.question]) {
    assert.doesNotMatch(field, /@peterjin|#1|<|https?:|\]\(/, field);
  }
  assert.match(p.question, /^`.*`$/, 'the question is a code span');
  assert.equal(p.question.split('`').length, 3, 'no backticks inside the span');
  assert.equal(p.run_id, '', 'an invalid run id is dropped');
  assert.match(p.context, /^Page: https:\/\/peterjin\.dev\/#\/\nBrowser: Chrome 148 on Windows\nViewport: \nSite version: $/);
  const ok = params(issueUrl('answer', ctx()));
  assert.equal(ok.question, '`What has Peter built?`');
  assert.equal(ok.run_id, 'live_m3x9k2');
  assert.equal(params(issueUrl('bug', ctx({ question: '@peterjin' }))).question, undefined, 'only the answer form carries the question');
});
