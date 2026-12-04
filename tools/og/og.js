// Fills tools/og/og.html from the built site, then sets data-ready (or data-error) on <body> for tools/og_image.py.
import { stripItems } from '/js/resume-facts.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
try {
  const [resume, index] = await Promise.all([
    fetch('/data/resume.json').then(r => { if (!r.ok) throw new Error('data/resume.json'); return r.json(); }),
    fetch('/index.html').then(r => { if (!r.ok) throw new Error('index.html'); return r.text(); }),
  ]);
  const doc = new DOMParser().parseFromString(index, 'text/html');
  const name = doc.querySelector('.head .name-main')?.textContent.trim();
  // The header's role line without its trailing parenthetical (the organizations count): a shorter line reads at thumbnail size.
  const role = doc.querySelector('.head .role')?.textContent.trim().replace(/\s*\([^)]*\)$/, '');
  const tiles = stripItems(resume);
  if (!name || !role || tiles.length !== 4) throw new Error(`name ${JSON.stringify(name)}, role ${JSON.stringify(role)}, ${tiles.length} tiles`);
  document.querySelector('.og-name').textContent = name;
  document.querySelector('.og-role').textContent = role;
  document.querySelector('.og-tiles').innerHTML = tiles.map(t => `<li><span class="og-big">${esc(t.big)}</span><span class="og-label">${esc(t.label)}</span></li>`).join('');
  await document.fonts.ready;
  if (!document.fonts.check('66px "Bebas Neue"')) throw new Error('Bebas Neue did not load');
  // Fonts differ by machine (the deploy machine vs CI's Linux): shrink a line a pixel at a time until it fits its box
  // (the frame for the role line, its tile for a figure or label), down to 80% of its size.
  const frame = document.querySelector('.og').getBoundingClientRect();
  const inner = frame.right - parseFloat(getComputedStyle(document.querySelector('.og')).paddingRight);
  const fit = (el, limit) => {
    const start = parseFloat(getComputedStyle(el).fontSize);
    for (let px = start; el.getBoundingClientRect().right > limit() + 0.5 && px > start * 0.8; px -= 1) el.style.fontSize = `${px - 1}px`;
  };
  fit(document.querySelector('.og-role'), () => inner);
  for (const li of document.querySelectorAll('.og-tiles li')) for (const el of li.children) fit(el, () => li.getBoundingClientRect().right);
  document.body.dataset.ready = '1';
} catch (e) {
  document.body.dataset.error = String(e.message || e);
}
