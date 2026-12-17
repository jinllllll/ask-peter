// Peter's direct email address, the one place it lives. It's kept in pieces and joined at runtime, so the address
// never appears in the page's HTML or as one string a scraper would match (tests/e2e/recruiter.py and
// tests/build_dist.test.mjs grep the built site for it).
//
// DIRECT_EMAIL_LIVE stays false until mail to the address is confirmed to arrive. While false, "Email Peter" opens the
// message form, as before. Set it to true to have "Email Peter" show the address (with Copy and a mailto link) first,
// and to put it on the PDF résumé the next deploy builds.
export const DIRECT_EMAIL_LIVE = false;

// CANARY_LIVE: the daily canary (docs/canary.md) runs in production, so the System card shows its strip, which links to
// the public "Canary status" issue. Set it back to false if the canary is turned off.
export const CANARY_LIVE = true;

const EMAIL_PARTS = ['peter', 'peterjin.dev'];
export const directEmail = () => EMAIL_PARTS.join('@');

// The Playground (js/playground.js): a preview of Peter's game, A Little Off Center, from the footer. With PLAYGROUND_LIVE
// on, "Play now" links to the game's own page (a standalone page in a new tab, never embedded); switched off (if that page
// is ever down), it's a disabled button marked "Coming soon". PLAYGROUND_MEDIA says the poster and the clip are in
// media/playground/ (listed in deploy/public-files.txt); off, the preview is a plain panel and loads nothing.
export const PLAYGROUND_URL = 'https://play.peterjin.dev/';
export const PLAYGROUND_LIVE = true;
export const PLAYGROUND_MEDIA = true;
export const PLAYGROUND_POSTER = 'media/playground/poster.webp';
export const PLAYGROUND_VIDEO = 'media/playground/gameplay.mp4';
