import { test } from 'node:test';
import assert from 'node:assert/strict';
import { html, raw, joined } from '../js/html.js';

const evil = `<img src=x onerror="alert('1')">&`;

test('html escapes every interpolated value, in text and in attributes', () => {
  assert.equal(String(html`<p title="${evil}">${evil}</p>`),
    '<p title="&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;">&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;</p>');
});

test('nested html and raw() pass through once; plain strings with markup do not', () => {
  const inner = html`<b>${evil}</b>`;
  assert.equal(String(html`<p>${inner}</p>`), `<p>${inner}</p>`);
  assert.equal(String(html`${raw('<svg></svg>')}`), '<svg></svg>');
  assert.equal(String(html`${'<small>x</small>'}`), '&lt;small&gt;x&lt;/small&gt;');
});

test('arrays join with nothing, null and undefined render empty, numbers render', () => {
  assert.equal(String(html`<ul>${['a<', html`<i>b</i>`].map(x => html`<li>${x}</li>`)}</ul>`), '<ul><li>a&lt;</li><li><i>b</i></li></ul>');
  assert.equal(String(html`${null}${undefined}${0}`), '0');
  assert.equal(String(joined(['a<', html`<i>b</i>`], ', ')), 'a&lt;, <i>b</i>');
});
