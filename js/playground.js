// The Playground: a preview of Peter's game, A Little Off Center (the footer's "Playground" opens #playground, a
// <dialog> like Privacy). Nothing of the game loads with the page: this module, the poster and the clip load only when
// the dialog first opens, from this site (media/playground/), and only while PLAYGROUND_MEDIA says they're there; if
// they fail, the frame is a plain panel. "Play now" opens the game's own page in a new tab (never an embed); with
// PLAYGROUND_LIVE off it's a disabled button marked "Coming soon". The clip is muted and loops; it
// plays on open unless the visitor prefers reduced motion, has a Pause/Play button, and stops and rewinds on close.
import { $, html, REDUCED, WIDE } from './core.js';
import { PLAY } from './router.js';
import { PLAYGROUND_URL, PLAYGROUND_LIVE, PLAYGROUND_MEDIA, PLAYGROUND_POSTER, PLAYGROUND_VIDEO } from './config.js';

const dlg = $('#playground');
let opener = null, media = null, fromNav = false;

// The link in index.html, pointed at PLAYGROUND_URL (the one place the address is kept); switched off, a disabled button.
function wirePlay() {
  const go = dlg.querySelector('.play-go');
  if (PLAYGROUND_LIVE) { go.querySelector('#play-now')?.setAttribute('href', PLAYGROUND_URL); return; }
  go.innerHTML = html`<button type="button" class="btn primary" id="play-now" disabled aria-describedby="play-soon">Play now</button> <span class="play-soon" id="play-soon">Coming soon</span>`;
}

// The poster and the clip, layered over the plain panel; each shows only once it has loaded.
function mountMedia() {
  const frame = dlg.querySelector('.play-media');
  const img = new Image();
  img.className = 'play-poster';
  img.alt = '';
  img.hidden = true;
  frame.append(img);
  frame.insertAdjacentHTML('beforeend', html`<video class="play-video" muted playsinline loop preload="none" aria-hidden="true" hidden></video><button type="button" class="btn soft sm play-toggle" aria-pressed="false" hidden>Pause</button>`);
  const video = frame.querySelector('.play-video'), toggle = frame.querySelector('.play-toggle');
  video.muted = true;
  let posterOk = false, failed = false;
  img.addEventListener('load', () => { posterOk = true; img.hidden = false; if (REDUCED && !failed) toggle.hidden = false; });
  img.addEventListener('error', () => { img.remove(); });
  img.src = PLAYGROUND_POSTER;
  const fail = () => { failed = true; video.hidden = true; toggle.hidden = true; video.removeAttribute('src'); };
  video.addEventListener('error', fail);
  video.addEventListener('playing', () => { video.hidden = false; toggle.hidden = false; setLabel(); });
  video.addEventListener('pause', setLabel);
  function setLabel() {
    const playing = !video.paused;
    toggle.textContent = playing ? 'Pause' : 'Play';
    toggle.setAttribute('aria-pressed', String(!playing));
  }
  const play = () => {
    if (failed) return;
    if (!video.getAttribute('src')) video.src = PLAYGROUND_VIDEO;
    video.play().catch(() => { if (!video.error) setLabel(); });
  };
  toggle.addEventListener('click', () => (video.paused ? play() : video.pause()));
  return {
    open() { if (!REDUCED) play(); else setLabel(); },
    close() { video.pause(); try { video.currentTime = 0; } catch { /* not loaded */ } if (posterOk || failed) video.hidden = true; setLabel(); },
  };
}

/**
 * Opens the preview (js/router.js, on #/playground). Focus goes back on close to what opened it (the header's
 * Playground), or, opened straight from a link, to the Ask box (the heading on a phone). Closing it here (Esc, Close,
 * the backdrop) leaves #/playground: back to the page it was opened from, or, opened straight from a link, to #/ in
 * place (no extra history entry). Leaving the hash (Back) closes it through the router.
 */
export function openPlayground({ nav = false } = {}) {
  if (!dlg || dlg.open) return;
  const a = document.activeElement;
  // (a browser that doesn't focus a clicked link leaves focus on the page: the header's entry stands in for it)
  opener = a && a !== document.body && !a.closest('dialog') ? a : nav ? $('.head-r .btn-play') : null;
  fromNav = nav;
  if (!dlg.dataset.wired) {
    dlg.dataset.wired = '1';
    wirePlay();
    if (PLAYGROUND_MEDIA) media = mountMedia();
    dlg.addEventListener('close', () => {
      media?.close();
      const back = opener?.isConnected ? opener : WIDE.matches ? $('#q') : $('#ask-h');
      back?.focus({ preventScroll: true });
      if (location.hash !== PLAY) return;
      if (fromNav) { dlg.dataset.closing = '1'; history.back(); }
      else history.replaceState(history.state, '', `${location.pathname}${location.search}#/`);
    });
    // A click on the backdrop closes it, as Privacy's does.
    dlg.addEventListener('click', e => {
      const r = dlg.getBoundingClientRect();
      if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close();
    });
  }
  dlg.showModal();
  // The poster shows with the dialog; the clip starts after it has painted, so opening never waits on it.
  requestAnimationFrame(() => media?.open());
}
