// Phones: on a page's first view (scrolled to the top), no row of the footer is cut by the tab bar's top edge. A row
// that would straddle it starts just under the bar instead, so it's either whole above it or out of view until the
// page scrolls. Measured again whenever what's above the footer changes size, and on a width change.
import { WIDE } from './core.js';

const foot = document.querySelector('.foot'), rail = document.querySelector('.rail');
const ROWS = '.judge-line, .foot-fine, .foot-c, .foot-m';

export function clearRail() {
  let rows = [...foot.querySelectorAll(ROWS)];
  rows.forEach(r => r.style.removeProperty('margin-top'));
  if (WIDE.matches) return;
  rows = rows.filter(r => r.getClientRects().length).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);   // as shown
  const bar = rail.getBoundingClientRect().top, y = scrollY, g = document.createRange();
  for (const row of rows) {
    g.selectNodeContents(row);
    // its boxes (the links' 44 px targets and its text) that reach below the bar's top at scrollY 0
    const low = [...g.getClientRects()].filter(r => r.width > 0 && r.height > 0 && r.bottom + y > bar + 0.5);
    if (!low.length) continue;
    const top = Math.min(...low.map(r => r.top + y));
    if (top < bar - 0.5) row.style.marginTop = `${parseFloat(getComputedStyle(row).marginTop) + bar - top}px`;
    return;
  }
}

let width = innerWidth;
const ro = window.ResizeObserver ? new ResizeObserver(() => clearRail()) : null;
for (const el of document.querySelectorAll('.main-col .head, #main')) ro?.observe(el);
addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; clearRail(); } });
document.fonts?.ready.then(() => clearRail());
WIDE.addEventListener('change', () => clearRail());
