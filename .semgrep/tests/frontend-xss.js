// Test cases for .semgrep/rules/frontend-xss.yaml (semgrep --test).
async function render(el, url) {
  const data = await getJson('data/timeline.json');
  // ruleid: untrusted-data-in-innerhtml
  el.innerHTML = `<li>${data.title}</li>`;
  // ok: untrusted-data-in-innerhtml
  el.innerHTML = `<li>${esc(data.title)}</li>`;
  // ok: untrusted-data-in-innerhtml
  el.innerHTML = `<p>${md(data.text)}</p><span>${data.score.toFixed(2)}</span>`;
  // ruleid: untrusted-data-in-innerhtml
  el.insertAdjacentHTML('beforeend', `<p>${data.note}</p>`);
  // ruleid: untrusted-data-in-innerhtml
  el.innerHTML = decodeURIComponent(location.hash.slice(1));
  // ok: untrusted-data-in-innerhtml
  el.innerHTML = data.items.length ? '<p>items</p>' : '<p>none</p>';
  // ok: untrusted-data-in-innerhtml
  el.textContent = data.title;
  for await (const ev of liveEvents({ question: 'q' })) {
    // ruleid: untrusted-data-in-innerhtml, innerhtml-from-variable
    el.innerHTML = ev.text;
  }
  const q = document.querySelector('#q').value;
  // ruleid: untrusted-data-in-innerhtml
  el.innerHTML = `<p>${q}</p>`;
  // ok: untrusted-data-in-innerhtml
  el.innerHTML = html`<p>${q}</p><ul>${data.items.map(i => html`<li>${i.x}</li>`)}</ul>`;
}

function addMessage(m, html) {
  // ruleid: innerhtml-from-variable
  m.innerHTML = html;
  // ok: innerhtml-from-variable
  m.innerHTML = '<p>fixed</p>';
}
