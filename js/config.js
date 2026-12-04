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
