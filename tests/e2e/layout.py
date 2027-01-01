"""Layout checks: the header on every route, and Beat the Judge's card height.

Header: at phone widths (390 px, the width the bug was reported at, and 360 px) and at 1280 px, on Ask, Judge Lab,
Résumé, Timeline, the System card and Compare: "PETER JIN" is one line, no header button overlaps the logo, the name or
"(Peng Jin)", every header button is fully on screen, and the page doesn't scroll sideways. On phones every route has
the same compact header (one row, no taller than 64 px), the name is the hero (Bebas at 32 px) and Email Peter beside
it is the outline button, not solid black.

Tap targets (390 and 360 px): on every route, every visible link and button has a hit box at least 44 px tall (a link in
running text gets there with vertical padding that doesn't change the line height). Nothing is exempt.
On the header, "(Peng Jin)" stays on the name's line.

Beat the Judge (1280, 390 and 360 px): the card keeps one height through a whole round (draft, verdict, next draft,
end screen).

Suggested-question chips (390 and 360 px): before the first question they wrap, every chip fully on screen; once the
thread opens they're one row, and a chip past the screen edge is only allowed with a scroll cue (edge fade and
scroll-snap). In that row the first chip in view always starts inside the screen: after the first answer, after
picking chips further along, and after a swipe.

System card (390 px): the headline is a lead (planted claims, unanswerable questions answered), one stat line and the
judge version and run date; the pass rate isn't repeated as a section verdict; a tap on a headline value shows its
question-clustered interval, and a tap on a jargon term (κ) shows what it means without opening the section whose
title holds it.

Ask before a thread (1440×900, 1280×720, 2560×1440, 1920×1080, 390×844, 360×740, 375×667): one centered column, at most 720 px
wide: the column's "Peter Jin" is the only visible name (the header's is only read out), the role line "AI evaluation
tech lead at Microsoft Copilot Studio", the composer (one white surface, "Ask about Peter or paste a job description to
check fit", or "Ask about Peter or paste a JD" where that wouldn't fit unclipped, named for both, 56 px or taller,
its submit an inset 44 px button named "Ask"), no privacy line under it (Privacy is a footer link), the caption "Recorded
answers · See how they're checked →" right over three suggested questions (muted 13 px; the suggestions a group named
"Recorded answers"; its See how the only one on the page, none in the footer, a target a tap reaches, 44 px on phones,
its box clear of Privacy's) and "More questions", and the full-width Watch card under them, all on one axis (the name's
ink, the role line, the composer, the privacy line, the caption, the chips' column and the Watch card within 2 px);
"Check fit for a role" in the footer (at its right edge on desktop, in flow under the Watch card on phones), one
Privacy and one fit link; no
judge pane, tabs, map or outcome lines; on desktop all of it in view with the page unscrolled; on phones all of it above
the tab bar on load, the whole Watch card at least 12 px above it. "More questions" (390) shows all five, focusing
the first new one, still the intro.

The composer (1440, 390): its arrow is quiet at rest and near-black once there's a question; Tab reaches it with a focus
ring; Enter and a click or tap both send (/api/ask held); in the thread it's the input and "Ask" pill as before.

"See how" (1440×900, 1280×720, 390×844, 360×740): Enter on it (in the suggestions' caption) opens the judge's map at the end of the column, focus moving into it (on desktop the whole panel scrolls into view, the page unscrolled) ("Every answer is
fact-checked", four boxes on one row inside the panel, the 4 checks from data/system_card.json, the proof line "N of M
planted lies got through · System card →"), in view, with no second Watch control and 44 px targets on phones; Esc
(from the button, from inside, or while typing in the Ask box) and ✕ close it, focus going back to "See how" (or staying
in the Ask box); the draft is kept and nothing is sent (no POST). Its "You" box focuses the Ask box and "Answer" replays
a recorded run in the thread. With reduced motion it opens without an animation. Back on Ask from the Judge Lab the
caption and its See how work as on load; in the thread no caption or See how shows (the chips keep the name "Recorded
answers", the panel still exists); a fresh load is the intro again.

The thread (1440×900, 1280×720, 390×844, 360×740): a chip switches at once to the chat and the judge/trace panes: at the
answer's first paint, while the recording still replays, the chips are one row with the Watch pill at its end, the
intro is gone, and on desktop the answer area is at least 450 px at 1440×900 (on phones the answer is on screen). After
the replay the tabs show, the panes fill the view, the answer area is still at least 450 px, a chip row that runs past
its end fades there (and at its left once scrolled), and at 1280×720 the answer card and its meta line sit inside the
pane's padding. Back from the Judge Lab the thread is as it was. A typed question opens the thread before any answer;
#/?q= fills the box and keeps the intro; #/mock/<slug> opens in the thread.

Header (desktop, every route, 1280 and 1440 px): Playground (tests/e2e/playground.py), GitHub and LinkedIn as 44 px logo
buttons (aria-label and title), then Résumé and Email Peter, all one height and on the name's row (one row on Ask
before a thread), nothing under them. Phones keep name + Email Peter (and Playground), and GitHub, LinkedIn and the
résumé are in the footer.

Wide screens (1920×1080, 2560×1440): the frame is at most 1600 px wide, centered (equal margins ±2 px), and the page
doesn't scroll.

The rail's current item (1440 and 390 px) is marked by a straight 3 px bar clear of its rounded corners (left on
desktop, bottom on phones), never an inset border that curves into a bracket.

Pages (Judge Lab, Résumé, Timeline, System card) at 1440, 1280 and 2560 px: the page card's left edge is Ask's content
edge in the thread (±2 px), and it keeps its 880 px max width.

Claim popups on phones: a tap on another part of the page, or a scroll, closes a claim's source popup.

The footer on phones (360×740, 375×667, 390×844, 412×915, 430×932, on Ask's intro and the System card): its links in
rows (the judge's line, Check fit, Feedback · Email Peter, the résumé · GitHub · LinkedIn kept together), every
link a 44 px target, no two overlapping (at least 4 px apart), each one hit by a tap at its center and inset corners;
scrolled to the bottom, the last row at least 8 px above the tab bar. Unscrolled, no footer text line is cut by the
tab bar's top edge (each is whole above it or under it). Privacy, "See how" and Feedback open and close with
the Ask draft kept. On desktop (1440, 1280) the footer stays one line.

An answer's meta line on a phone (390×844): its items shown in their DOM order (the Tab order), at most three rows and
shorter than the 141 px before, every item present, its targets 44 px and hit by a tap, no "·" left at a row's end.

    pip install playwright && python -m playwright install chromium
    BASE=http://127.0.0.1:4280/ python tests/e2e/layout.py
"""
import json, os, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:4280/')
SHOTS = os.environ.get('SHOTS')
ROUTES = ['#/', '#/lab', '#/resume', '#/timeline', '#/system-card', '#/compare']
TAP_ROUTES = ROUTES + ['#/fit']
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

MEASURE = """() => {
  const vis = e => e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const box = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
  const hit = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  const name = document.querySelector('.name-main'), shown = document.querySelector('.head .name').getBoundingClientRect().width > 2;
  const left = ['.head-l .logo-sm', '.name-main', '.name .aka'].map(s => document.querySelector(s)).filter(e => vis(e) && (shown || !e.closest('.name')));
  const btns = [...document.querySelectorAll('.head-r > *')].filter(vis);
  const lines = !shown || name.getClientRects().length === 1 && name.getBoundingClientRect().height < 1.5 * parseFloat(getComputedStyle(name).fontSize);
  const overlaps = [];
  for (const b of btns) for (const l of left) if (hit(box(b), box(l))) overlaps.push(`${b.textContent.trim().slice(0, 12)} over ${l.className}`);
  const off = btns.filter(b => { const r = box(b); return r.l < 0 || r.r > innerWidth; }).map(b => b.textContent.trim().slice(0, 12));
  return { lines, shown, overlaps, off, buttons: btns.length, wide: document.documentElement.scrollWidth, head: Math.round(document.querySelector('.head').getBoundingClientRect().height) };
}"""

# Every visible link and button whose hit box (its border box: padding counts, as it does for taps) is under 44 px tall.
TAPS = """() => {
  const vis = e => e.checkVisibility({ visibilityProperty: true }) && !e.closest('[hidden], dialog:not([open])');
  return [...document.querySelectorAll('a[href], button')].filter(vis)
    .map(e => { const r = e.getBoundingClientRect(); return { h: Math.round(r.height * 10) / 10, w: Math.round(r.width), what: `${e.tagName.toLowerCase()}.${[...e.classList].join('.')} "${(e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 30)}"` }; })
    .filter(x => x.w > 1 && x.h < 43.5);
}"""
# "(Peng Jin)" sits on the name's line: its top within a few px of the name's, not wrapped under it.
AKA = """() => { const n = document.querySelector('.name-main').getBoundingClientRect(), a = document.querySelector('.name .aka').getBoundingClientRect();
  return { same: document.querySelector('.head .name').getBoundingClientRect().width <= 2 || a.top < n.bottom - 4 && a.left >= n.right - 1, n: Math.round(n.top), a: Math.round(a.top) }; }"""

# The first chip in view (the leftmost one that shows at all) starts inside the screen and the row: none is cut off
# on the left.
# (Once the row is scrolled its left end fades; a chip peeking out under that fade is the scroll cue, not a cut chip.)
FIRST_IN_VIEW = """() => {
  const row = document.querySelector('#chips'), r = row.getBoundingClientRect(), fl = parseFloat(getComputedStyle(row).getPropertyValue('--fl')) || 0;
  const start = Math.max(0, r.left) + fl;
  const first = [...row.querySelectorAll('.chip')].map(c => c.getBoundingClientRect()).find(b => b.right > start + 0.5);
  return { left: first ? Math.round(first.left * 10) / 10 : null, row: Math.round(r.left * 10) / 10, fade: fl, ok: !!first && first.left >= -0.5 && first.left >= start - 0.5 };
}"""

CHIPS = """() => {
  const row = document.querySelector('#chips'), cs = getComputedStyle(row), chips = [...row.querySelectorAll('.chip')];
  const clipped = chips.filter(c => { const b = c.getBoundingClientRect(); return b.left < -0.5 || b.right > innerWidth + 0.5; }).length;
  return { n: chips.length, clipped, rows: new Set(chips.map(c => Math.round(c.getBoundingClientRect().top))).size,
           scrolls: row.scrollWidth > row.clientWidth + 1, snap: cs.scrollSnapType, mask: cs.maskImage || cs.webkitMaskImage || '',
           fade: row.classList.contains('fade-r') || row.classList.contains('fade-l') };
}"""

# The rail's labels on desktop: the room between each label and its item's edge, left and right (px).
RAIL_PADS = """() => [...document.querySelectorAll('.rail-item')].filter(e => e.offsetParent).map(e => {
  const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });
  const t = w.nextNode(), r = document.createRange(); r.selectNodeContents(t);
  const tb = r.getBoundingClientRect(), eb = e.getBoundingClientRect();
  return { label: t.textContent.trim(), left: Math.round(tb.left - eb.left), right: Math.round(eb.right - tb.right) };
})"""
# The map's links row ("Fit check → · Incidents → · System card →"): a "·" shows only between links on one line.
SEP = """() => {
  const p = document.querySelector('#how-map .sm-links');
  if (!p || !p.offsetParent) return { ok: false, missing: true };
  const bad = [...p.querySelectorAll('.sm-dot')].filter(s => {
    const wrapped = s.nextElementSibling.getBoundingClientRect().top > s.previousElementSibling.getBoundingClientRect().top + 2;
    return (getComputedStyle(s).visibility === 'hidden') !== wrapped;
  });
  return { ok: !bad.length, bad: bad.length };
}"""

# Ask before a thread (styles.css body:not(.in-thread), js/ask.js syncThread): one centered column, its parts in view,
# the column's width and margins, and the room left under its last part (the no-scroll margin).
# The Ask box's placeholder: its text's width against the box's text area (both forms), so neither is clipped.
PH_JS = """() => { const b = document.getElementById('q'), s = getComputedStyle(b), p = getComputedStyle(b, '::placeholder'), c = document.createElement('canvas').getContext('2d');
  c.font = `${p.fontStyle} ${p.fontWeight} ${p.fontSize} ${p.fontFamily}`;
  const room = b.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
  return { text: b.placeholder, w: Math.round(c.measureText(b.placeholder).width), room: Math.round(room), longW: Math.round(c.measureText(b.getAttribute('placeholder') === b.placeholder ? b.placeholder : '').width) }; }"""
INTRO = """() => {
  const PH = """ + PH_JS + """;
  const vis = e => !!e && e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 2;
  const q = s => document.querySelector(s), r = s => q(s)?.getBoundingClientRect();
  const v = r('#view-ask'), port = innerWidth < 900 ? Math.min(innerHeight, r('.rail').top) : v.bottom;
  const inView = b => !!b && b.height > 0 && b.top >= Math.max(0, v.top) - 0.5 && b.bottom <= port + 0.5;
  const col = r('.view-ask > .panes'), cta = q('#eval-cta'), cr = cta.getBoundingClientRect();
  const parts = { name: r('.intro-name'), role: r('.intro-role'), input: r('#q'), chips: r('#chips'), more: r('#more-q'), watch: cr };
  // The optical axis: the name's ink (its text box less the trailing letter-spacing), the role line's text, the
  // composer's one surface, the visible chips' column and the Watch card.
  const ink = el => { const g = document.createRange(); g.selectNodeContents(el); const b = g.getBoundingClientRect(), ls = parseFloat(getComputedStyle(el).letterSpacing) || 0; return (b.left + b.right - ls) / 2; };
  const mid = b => (b.left + b.right) / 2, vc = [...document.querySelectorAll('#chips .chip')].filter(vis).map(c => c.getBoundingClientRect());
  const axis = { name: ink(q('.intro-name')), role: ink(q('.intro-role')), composer: mid(r('#q')), caption: ink(q('.try-cap')), chips: (Math.min(...vc.map(b => b.left)) + Math.max(...vc.map(b => b.right))) / 2, watch: mid(cr) };
  // No "No personal info · Privacy" line under the composer any more (Privacy is in the footer).
  const fn = q('#fine-note');
  const cue = { shown: vis(fn), said: document.body.innerText.includes('No personal info'), privUnder: [...q('.ask-top').querySelectorAll('[data-open="privacy"]')].filter(vis).length };
  // The suggestions' caption, "Recorded answers · See how they're checked →": right over the chips, its See how the only
  // one on the page (none in the footer), a tap reaching it, its box clear of the composer.
  const tc = q('.try-cap'), tg = document.createRange(); tg.selectNodeContents(tc.firstChild);
  const tt = tg.getBoundingClientRect(), sh = q('#see-how'), sb = sh.getBoundingClientRect(), chr = r('#chips');
  const caption = { shown: vis(tc), text: tc.innerText.replace(/\\s+/g, ' ').trim(), first: tc.parentElement === q('.ask-top > .try') && tc.nextElementSibling === q('#chips'),
                    above: Math.max(tt.bottom, sb.bottom) <= chr.top + 0.5, gap: Math.round((chr.top - tt.bottom) * 10) / 10, inCap: tc.contains(sh),
                    size: parseFloat(getComputedStyle(tc).fontSize), color: getComputedStyle(tc).color, h: Math.round(sb.height), clear: Math.round((sb.top - r('#ask').bottom) * 10) / 10,
                    hows: [...document.querySelectorAll('#see-how, .see-how, [aria-controls="how-panel"]')].filter(vis).length, ids: document.querySelectorAll('#see-how').length,
                    foot: !!q('.foot :is(#see-how, .see-how, .judge-line)'), exp: sh.getAttribute('aria-expanded'), controls: !!document.getElementById(sh.getAttribute('aria-controls')),
                    hit: [[sb.left + 2, sb.top + 2], [sb.right - 2, sb.top + 2], [sb.left + 2, sb.bottom - 2], [sb.right - 2, sb.bottom - 2], [(sb.left + sb.right) / 2, (sb.top + sb.bottom) / 2]].every(([x, y]) => sh.contains(document.elementFromPoint(x, y))) };
  const go = q('#ask .ask-go'), gb = go.getBoundingClientRect(), field = r('#q'), gs = getComputedStyle(go);
  const fa = q('.foot-ask'), foot = r('.foot');
  return { names: [...document.querySelectorAll('.name-main, .intro-name')].filter(e => vis(e) && (e.closest('.head .name')?.getBoundingClientRect().width ?? 3) > 2).map(e => e.className),
           role: q('.intro-role').innerText.trim(), placeholder: q('#q').placeholder, label: q('#q').labels[0]?.textContent.trim(), inputH: Math.round(r('#q').height), ph: PH(),
           caption, body: Math.round(r('.ask-top').width),
           axis: Object.fromEntries(Object.entries(axis).map(([k, x]) => [k, Math.round(x * 10) / 10])),
           go: { w: Math.round(gb.width), h: Math.round(gb.height), inset: gb.left >= field.left && gb.right <= field.right && gb.top >= field.top && gb.bottom <= field.bottom,
                 label: go.getAttribute('aria-label'), name: go.textContent.trim(), bg: gs.backgroundColor, pad: parseFloat(getComputedStyle(q('#q')).paddingRight), clear: field.right - gb.left },
           formW: Math.round(r('#ask').width), fieldW: Math.round(field.width),
           cue,
           util: { shown: vis(fa), inFoot: !!fa?.closest('.foot'), right: vis(fa) && innerWidth >= 900 ? Math.round(foot.right - fa.getBoundingClientRect().right) : null,
                   leftOf: vis(fa) && innerWidth >= 900 ? fa.getBoundingClientRect().left > q('.foot-l').getBoundingClientRect().right : null,
                   top: vis(fa) ? Math.round(fa.getBoundingClientRect().top + scrollY) : null, watchEnd: Math.round(cr.bottom + scrollY),
                   privacy: [...document.querySelectorAll('[data-open="privacy"]')].filter(vis).length, fit: [...document.querySelectorAll('a.fit-entry')].filter(vis).length,
                   fine: fa ? fa.querySelector('.foot-fine').textContent.replace(/\\s+/g, ' ').trim() : null },
           trace: vis(q('.pane.trace')), tabs: vis(q('.pane.trace .pane-head')), map: vis(q('#site-map')), how: vis(q('#how-panel')), thread: document.body.classList.contains('in-thread'),
           wins: document.querySelectorAll('.pstrip, .pstrip-m, .pstrip-items').length,
           chips: [...document.querySelectorAll('#chips .chip')].filter(vis).map(c => c.dataset.chip), more: vis(q('#more-q')), moreText: q('#more-q').textContent.trim(),
           cta: { w: Math.round(cr.width), h: Math.round(cr.height), home: !!cta.closest('#eval-cta-home'), pill: cta.classList.contains('is-pill'), below: cr.top >= r('#more-q').bottom - 0.5 },
           seen: Object.fromEntries(Object.entries(parts).map(([k, b]) => [k, inView(b)])), watchTop: Math.round(cr.top), watchBottom: Math.round(cr.bottom), port: Math.round(port),
           // the slack: the room under the column's last part and over its first (the column is centered)
           room: Math.round(port - Math.max(...Object.values(parts).map(b => b.bottom)) + Math.min(...Object.values(parts).map(b => b.top)) - Math.max(0, v.top)),
           col: { w: Math.round(col.width), l: Math.round(col.left - v.left), r: Math.round(v.right - col.right) },
           page: document.scrollingElement.scrollHeight - innerHeight, wide: document.documentElement.scrollWidth };
}"""
# "See how" opened: the judge's map in the column (js/site-map.js in #how-map): its four boxes on one row inside the
# panel, what shows in view, the checks and the proof line, the targets, and no Watch card inside.
HOWMAP = """() => {
  const p = document.getElementById('how-panel'), pr = p.getBoundingClientRect(), map = p.querySelector('.site-map');
  if (!map) return null;
  const v = document.getElementById('view-ask').getBoundingClientRect(), port = innerWidth < 900 ? Math.min(innerHeight, document.querySelector('.rail').getBoundingClientRect().top) : v.bottom;
  const boxes = [...map.querySelectorAll('.sm-box')].map(b => b.getBoundingClientRect()), flow = map.querySelector('.sm-flow').getBoundingClientRect();
  return { n: boxes.length, rows: new Set(boxes.map(b => Math.round(b.top))).size, inside: boxes.every(b => b.left >= pr.left - 0.5 && b.right <= pr.right + 0.5),
           h: map.querySelector('.sm-h').textContent.trim(), checks: [...map.querySelectorAll('.sm-checks li')].map(li => li.innerText.replace(/^✓\\s*/, '').trim()),
           proof: map.querySelector('.sm-proof')?.innerText.trim(), watch: p.querySelectorAll('.eval-cta, #eval-cta').length,
           flowInView: flow.top >= Math.max(0, v.top) - 0.5 && flow.bottom <= port + 0.5,
           targets: [...p.querySelectorAll('a[href], button')].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height * 10) / 10),
           page: document.scrollingElement.scrollHeight - innerHeight, wide: document.documentElement.scrollWidth };
}"""
# In the thread (desktop): the Ask panes and the view they sit in (the panes fill the rest of the view), and whether
# the tabs show.
PANES = """() => { const p = document.querySelector('.view-ask > .panes').getBoundingClientRect(), v = document.getElementById('view-ask').getBoundingClientRect();
  return { bottom: Math.round(p.bottom), view: Math.round(v.bottom), top: Math.round(p.top), vtop: Math.round(v.top),
           tabs: !!document.querySelector('.pane.trace .pane-head')?.getClientRects().length, page: document.scrollingElement.scrollHeight - innerHeight }; }"""
# The answer's first paint (while the recorded run still replays): the thread's state, the answer area and where the
# answer sits.
FIRST_PAINT = """() => { const m = document.getElementById('messages'), a = [...m.querySelectorAll('.msg.agent')].pop(), ar = a.getBoundingClientRect();
  const port = innerWidth < 900 ? Math.min(innerHeight, document.querySelector('.rail').getBoundingClientRect().top) : innerHeight;
  return { busy: document.body.classList.contains('is-busy'), thread: document.body.classList.contains('in-thread'), compact: document.body.classList.contains('chips-compact'),
           trace: document.querySelector('.pane.trace').checkVisibility(), area: Math.round(m.getBoundingClientRect().height), text: a.innerText.trim().length,
           pill: document.getElementById('eval-cta').classList.contains('is-pill'), answerTop: Math.round(ar.top), port: Math.round(port),
           hidden: [...document.querySelectorAll('.intro-id, .try-how, #more-q')].some(e => e.checkVisibility()) }; }"""
# Desktop header: the actions on the name's row, each one height, nothing under them; the logo buttons' names.
HEADER = """() => { const r = e => e.getBoundingClientRect();
  // On Ask before a thread the header's name is only read out (the column carries it): the actions keep one row then.
  const acts = [...document.querySelectorAll('.head-r > *')].filter(e => e.getClientRects().length);
  const name = r(r(document.querySelector('.head .name')).width > 2 ? document.querySelector('.name-main') : acts[0]);
  const bs = acts.map(r), icons = [...document.querySelectorAll('.head-r .btn-icon')];
  return { labels: acts.map(e => e.getAttribute('aria-label') || e.innerText.trim()), text: acts.map(e => e.innerText.trim()).join(''), tips: acts.map(e => e.dataset.tip || null),
           widths: [...new Set(bs.map(b => Math.round(b.width)))], heights: [...new Set(bs.map(b => Math.round(b.height)))],
           row: Math.max(...bs.map(b => Math.abs((b.top + b.bottom) / 2 - (name.top + name.bottom) / 2))) <= 4,
           under: [...document.querySelectorAll('.head *')].some(e => e.getClientRects().length && e.matches('a, button') && r(e).top >= Math.max(...bs.map(b => b.bottom)) - 0.5),
           icons: icons.map(e => [e.getAttribute('aria-label'), Math.round(r(e).width), Math.round(r(e).height), !!e.querySelector('svg :is(path, rect)'), e.target, e.href]) }; }"""
HEAD_LABELS = ['Playground: A Little Off Center, a 3D physics toy', 'GitHub', 'LinkedIn', 'Download résumé (PDF)', 'Email Peter']
HEAD_TIPS = ['Playground', 'GitHub', 'LinkedIn', 'Résumé (PDF)', 'Email Peter']
# A header icon's label (its ::after, from data-tip): shown, its text, and its box inside the viewport.
TIP = """e => { const s = getComputedStyle(e, '::after'), b = e.getBoundingClientRect(), probe = document.createElement('span');
  probe.textContent = e.dataset.tip; probe.style.cssText = `position:fixed;visibility:hidden;white-space:nowrap;font:${s.font};padding:${s.padding}`; document.body.append(probe);
  const w = probe.getBoundingClientRect().width; probe.remove();
  const last = e === e.parentElement.lastElementChild, left = last ? b.right - w : (b.left + b.right) / 2 - w / 2;
  return { on: s.opacity === '1' && s.visibility === 'visible', text: s.content.replace(/^"|"$/g, ''), inside: left >= 0 && left + w <= innerWidth }; }"""
# After a chip: the answer area (the messages region's visible height), and whether the answer card and its meta line
# sit inside the pane's padding (scrolled to the end of the chat).
ANSWER = """() => { const m = document.getElementById('messages'), mr = m.getBoundingClientRect(), ms = getComputedStyle(m);
  const pane = document.querySelector('.pane.chat').getBoundingClientRect(), a = [...m.querySelectorAll('.msg.agent')].pop();
  m.scrollTop = m.scrollHeight;
  const ar = a.getBoundingClientRect(), meta = a.querySelector('.msg-meta').getBoundingClientRect();
  const inner = { left: mr.left + parseFloat(ms.paddingLeft), right: mr.right - parseFloat(ms.paddingRight) };
  const pill = document.getElementById('eval-cta'), row = document.getElementById('chips'), rc = getComputedStyle(row);
  return { area: Math.round(mr.height), cardRight: Math.round(ar.right), innerRight: Math.round(inner.right), cardLeft: Math.round(ar.left), innerLeft: Math.round(inner.left),
           metaRight: Math.round(meta.right), metaBottom: Math.round(meta.bottom), visBottom: Math.round(Math.min(mr.bottom, pane.bottom) - parseFloat(ms.paddingBottom)),
           pill: pill.classList.contains('is-pill') && pill.parentElement === document.querySelector('.ask-top > .try') && pill.previousElementSibling === row,
           overflow: row.scrollWidth > row.clientWidth + 1, fadeR: row.classList.contains('fade-r'), mask: rc.maskImage || rc.webkitMaskImage || '' }; }"""
# The rail's current item: its ::before bar (size, place) against the item's rounded corners, and no inset box-shadow.
NAVBAR = """() => { const e = document.querySelector('.rail-item[aria-current="page"]'), s = getComputedStyle(e), b = getComputedStyle(e, '::before');
  const r = e.getBoundingClientRect(), rad = parseFloat(s.borderTopLeftRadius);
  return { content: b.content, w: parseFloat(b.width), h: parseFloat(b.height), top: parseFloat(b.top), left: parseFloat(b.left), rad, itemH: Math.round(r.height), itemW: Math.round(r.width),
           inset: /inset/.test(s.boxShadow), bg: b.backgroundColor, pos: b.position }; }"""
# A page card's left edge and width against Ask's content edge.
PAGE_EDGE = """() => { const c = [...document.querySelectorAll('.view-page:not([hidden]) > .card.page')][0].getBoundingClientRect();
  return { left: Math.round(c.left), width: Math.round(c.width) }; }"""
# Wide screens: the frame's width, its margins and whether the page scrolls.
FRAME = """() => { const f = document.querySelector('.frame').getBoundingClientRect();
  return { width: Math.round(f.width), left: Math.round(f.left), right: Math.round(innerWidth - f.right), page: document.scrollingElement.scrollHeight - innerHeight,
           wide: document.documentElement.scrollWidth - innerWidth }; }"""
CAL = json.dumps({'btj': {'pp': 0, 'pf': 0, 'fp': 0, 'ff': 0, 'n': 0}, 'judged_live': {'pp': 0, 'pf': 0, 'fp': 0, 'ff': 0, 'n': 0}, 'feedback': {'up': 0, 'down': 0}})
# The live API as it usually is on load: the calibration counts answer (so no offline note), everything else 503.
def api_up(r):
    if '/api/calibration' in r.request.url: return r.fulfill(status=200, content_type='application/json', body=CAL)
    return r.fulfill(status=503, content_type='application/json', body='{}')
# Phones: the name is the hero (Bebas at 32 px) and Email Peter beside it is the outline button, not solid black.
HERO = """() => { const n = getComputedStyle(document.querySelector('.name-main')), m = document.querySelector('.head-r .btn-mail'), s = getComputedStyle(m);
  return { size: n.fontSize, bg: s.backgroundColor, border: s.borderTopWidth !== '0px' && s.borderTopStyle !== 'none', color: s.color }; }"""

INTRO_CHIPS = ['run_building_now', 'run_eval_agents', 'run_built_zero']
ALL_CHIPS = ['run_building_now', 'run_eval_agents', 'run_built_zero', 'run_leadership']   # run_impact is retired (js/ask.js RETIRED_CHIPS)
PH_LONG, PH_SHORT, PH_TINY = 'Ask about Peter or paste a job description to check fit', 'Ask about Peter or paste a JD', 'Ask, or paste a JD'
PH_LABEL = 'Ask about Peter, or paste a job description to check fit'
axes = {}
ROLE_LINE = 'AI evaluation tech lead at Microsoft Copilot Studio'
margins = {}
cap_gaps = {}
CAPTION = 'Recorded answers · See how they’re checked →'

def page(b, w, h, **extra):
    kw = dict(viewport={'width': w, 'height': h}, **extra)
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    return b.new_page(**kw)

def ready(pg, route='#/'):
    pg.goto(BASE + route); pg.wait_for_selector('#chips .chip'); pg.wait_for_selector('#eval-cta[data-slug]')
    pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(500)

def intro(b):
    """Ask before a thread: one centered column, at desktop and phone sizes."""
    for w, h in [(1440, 900), (1280, 720), (2560, 1440), (1920, 1080), (390, 844), (360, 740), (375, 667)]:
        pg = page(b, w, h)
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', api_up)
        ready(pg)
        m = pg.evaluate(INTRO)
        tag = f'{w}×{h} Ask intro'
        check(m['names'] == ['intro-name'] and m['role'] == ROLE_LINE, f'{tag}: one identity, the column\'s "Peter Jin" and its role line (the header\'s name is only read out) {m["names"]} {m["role"]!r}')
        ph = m['ph']
        # desktop: the full form; phones: the longest short form that fits the fonts at hand
        want = (PH_LONG,) if w >= 900 else (PH_SHORT, PH_TINY)
        check(m['placeholder'] in want and ph['w'] <= ph['room'] and m['label'] == PH_LABEL and m['inputH'] >= 56,
              f'{tag}: the Ask box says {m["placeholder"]!r}, unclipped ({ph["w"]} of {ph["room"]} px), named {PH_LABEL!r}, {m["inputH"]} px tall')
        g = m['go']
        check(m['fieldW'] == m['formW'] and g['inset'] and g['w'] >= 44 and g['h'] >= 44 and g['label'] == 'Ask' and g['pad'] >= g['clear'] - 0.5 and g['bg'] != 'rgb(17, 18, 23)',
              f'{tag}: the composer is one white surface the form\'s width ({m["fieldW"]} of {m["formW"]} px), its submit an inset {g["w"]}×{g["h"]} px button named "Ask", quiet at rest, the text kept clear of it {g}')
        ax = m['axis']
        off = round(max(ax.values()) - min(ax.values()), 1)
        axes[f'{w}×{h}'] = off
        check(off <= 2, f'{tag}: the name, role line, composer, suggestions and Watch card share one axis (spread {off} px) {ax}')
        u = m['util']
        check(u['shown'] and u['inFoot'] and u['privacy'] == 1 and u['fit'] == 1 and u['fine'] == 'Privacy · Check fit for a role',
              f'{tag}: Privacy and Check fit are in the footer; one Privacy, one fit link {u}')
        ca = m['caption']
        check(ca['shown'] and ca['text'] == CAPTION and ca['first'] and ca['above'] and 0 < ca['gap'] <= 24 and ca['size'] >= 13 and ca['color'] == 'rgb(97, 102, 111)',
              f'{tag}: "{CAPTION}" right over the suggestions ({ca["gap"]} px from its text to them), in the muted 13 px fine print {ca}')
        check(ca['inCap'] and ca['hows'] == 1 and ca['ids'] == 1 and not ca['foot'] and ca['exp'] == 'false' and ca['controls'],
              f'{tag}: its See how is the one on the page (none in the footer), collapsed, controlling #how-panel')
        check(ca['hit'] and ca['h'] >= (44 if w < 900 else 24) and ca['clear'] >= 0, f'{tag}: See how is a {ca["h"]} px target a tap reaches, its box clear of the composer ({ca["clear"]} px)')
        check(pg.get_by_role('group', name='Recorded answers', exact=True).count() == 1 and pg.get_by_role('group', name='Recorded answers', exact=True).locator('.chip').count() >= 3,
              f'{tag}: the suggestions are a group named "Recorded answers"')
        cap_gaps[f'{w}×{h}'] = ca['gap']
        cu = m['cue']
        check(not cu['shown'] and not cu['said'] and cu['privUnder'] == 0, f'{tag}: no "No personal info · Privacy" line under the composer (Privacy is in the footer) {cu}')
        if w >= 900: check(u['right'] is not None and abs(u['right']) <= 1 and u['leftOf'], f'{tag}: on desktop at the footer\'s right edge, right of its links {u}')
        else: check(u['top'] >= u['watchEnd'], f'{tag}: on a phone, in flow below the Watch card {u}')
        check(not m['trace'] and not m['tabs'] and not m['map'] and not m['how'] and not m['thread'], f'{tag}: no judge pane, no tabs and no map until a question or "See how"')
        check(m['wins'] == 0, f'{tag}: no outcome lines (wins) on Ask')
        check(m['chips'] == INTRO_CHIPS and m['more'] and m['moreText'] == 'More questions', f'{tag}: three suggested questions, then "More questions" {m["chips"]}')
        c = m['cta']
        check(c['home'] and not c['pill'] and c['below'] and c['w'] >= m['body'] - 1 and c['h'] >= 60, f'{tag}: the full Watch card right under the suggestions, the column\'s width ({c["w"]} of {m["body"]} px), {c["h"]} px tall')
        if w >= 900:
            check(m['page'] <= 0 and all(m['seen'].values()), f'{tag}: everything in view, the page unscrolled ({m["room"]} px to spare) {m["seen"]}')
            check(m['col']['w'] <= 720 and abs(m['col']['l'] - m['col']['r']) <= 2, f'{tag}: the column is centered, at most 720 px wide {m["col"]}')
            margins[f'{w}×{h}'] = m['room']
        else:
            # The whole Watch card on screen on load, with room above the tab bar: at least 12 px.
            gap = m['port'] - m['watchBottom']
            check(all(m['seen'].values()) and gap >= 12 and m['wide'] <= w, f'{tag}: the column in view above the tab bar, the whole Watch card {gap} px above it (page {m["wide"]} px) {m["seen"]}')
            margins[f'{w}×{h} Watch card above the tab bar'] = gap
        check(not errors, f'{tag}: no page errors {errors[:2]}')
        pg.close()
    # More questions (390): all four, the first new one focused, still the intro, nothing past the screen.
    pg = page(b, 390, 844)
    pg.route('**/api/**', api_up)
    ready(pg)
    pg.locator('#more-q').click(); pg.wait_for_timeout(300)
    mo = pg.evaluate("""() => ({ chips: [...document.querySelectorAll('#chips .chip')].filter(e => e.checkVisibility()).length, ids: [...document.querySelectorAll('#chips .chip')].map(e => e.dataset.chip), more: document.getElementById('more-q').checkVisibility(),
      focus: document.activeElement?.dataset.chip ?? null, first: document.querySelector('#chips .chip-extra')?.dataset.chip, thread: document.body.classList.contains('in-thread'),
      clipped: [...document.querySelectorAll('#chips .chip')].filter(c => { const b = c.getBoundingClientRect(); return b.left < -0.5 || b.right > innerWidth + 0.5; }).length })""")
    check(mo['chips'] == len(ALL_CHIPS) and mo['ids'] == ALL_CHIPS and not mo['more'] and mo['focus'] == mo['first'] and not mo['thread'] and mo['clipped'] == 0, f'390 "More questions": all four questions (no "biggest impact"), the first new one focused, still the intro {mo}')
    pg.close()

COMPOSER = """() => { const go = document.querySelector('#ask .ask-go'), s = getComputedStyle(go), rgb = s.backgroundColor.match(/\\d+/g).slice(0, 3).map(Number);
  return { bg: rgb.reduce((a, b) => a + b, 0), color: s.color, focus: document.activeElement === go, ring: [s.outlineStyle, s.outlineWidth, go.matches(':focus-visible')] }; }"""

def composer(b):
    """The intro's composer: its inset submit is light at rest and near-black once there's a question, shows the focus
    ring from the keyboard, and Enter and a click on it both send (/api/ask held, no model call)."""
    for w, h in [(1440, 900), (390, 844)]:
        pg = page(b, w, h)
        asks = []
        pg.route('**/api/**', api_up)
        pg.route('**/api/ask', lambda r: asks.append(r.request.post_data))
        ready(pg)
        tag = f'{w}×{h} composer'
        rest = pg.evaluate(COMPOSER)
        pg.locator('#q').fill('What does Peter own end to end?'); pg.wait_for_timeout(250)
        typed = pg.evaluate(COMPOSER)
        check(rest['bg'] > 600 and typed['bg'] < 120, f'{tag}: the arrow button is quiet at rest and near-black once there\'s a question (rgb sums {rest["bg"]} → {typed["bg"]})')
        if w >= 900:
            pg.locator('#q').focus(); pg.keyboard.press('Tab'); pg.wait_for_timeout(100)
            k = pg.evaluate(COMPOSER)
            check(k['focus'] and k['ring'][0] == 'solid' and k['ring'][1] != '0px' and k['ring'][2], f'{tag}: Tab from the box reaches the button, with a focus ring {k["ring"]}')
        pg.locator('#q').press('Enter'); pg.wait_for_timeout(500)
        check(len(asks) == 1 and pg.evaluate("document.body.classList.contains('in-thread')"), f'{tag}: Enter sends the question ({len(asks)} /api/ask)')
        pg.close()
        pg = page(b, w, h)
        asks = []
        pg.route('**/api/**', api_up)
        pg.route('**/api/ask', lambda r: asks.append(r.request.post_data))
        ready(pg)
        pg.locator('#q').fill('What does Peter own end to end?')
        go = pg.locator('#ask .ask-go')
        go.tap() if w < 900 else go.click()
        pg.wait_for_timeout(500)
        check(len(asks) == 1, f'{tag}: a {"tap" if w < 900 else "click"} on the arrow sends it ({len(asks)} /api/ask)')
        check(pg.locator('#ask .ask-go').inner_text().strip() == 'Ask' and pg.evaluate("getComputedStyle(document.querySelector('#ask .ask-go')).position") == 'static',
              f'{tag}: in the thread the composer is the input and the "Ask" pill as before')
        pg.close()

def see_how(b):
    """"See how": the judge's map in the column, opened and closed from the keyboard or a tap, starting nothing."""
    card = None
    for w, h in [(1440, 900), (1280, 720), (390, 844), (360, 740)]:
        pg = page(b, w, h)
        errors, asks = [], []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('request', lambda r: ('/api/ask' in r.url or r.method == 'POST') and asks.append(r.url))
        pg.route('**/api/**', api_up)
        ready(pg)
        card = card or pg.evaluate("fetch('data/system_card.json').then(r => r.json())")
        lead = card['headline']['lead']
        tag = f'{w}×{h} See how'
        pg.locator('#q').fill('What does Peter own end to end?')
        pg.locator('#see-how').focus(); pg.keyboard.press('Enter')
        pg.wait_for_selector('#how-map .sm-proof'); pg.wait_for_timeout(500)
        m = pg.evaluate(HOWMAP)
        check(pg.locator('#see-how').get_attribute('aria-expanded') == 'true' and pg.evaluate("document.activeElement.id") == 'how-panel', f'{tag}: Enter on "See how they\'re checked" (in the suggestions\' caption) opens it (aria-expanded), focus moving into it')
        if w >= 900:
            # (a smooth scroll: give it time to land)
            try: pg.wait_for_function("() => { const p = document.getElementById('how-panel').getBoundingClientRect(), v = document.getElementById('view-ask').getBoundingClientRect(); return p.bottom <= v.bottom + 1; }", timeout=4000)
            except Exception: pass
            pv = pg.evaluate("() => { const p = document.getElementById('how-panel').getBoundingClientRect(), v = document.getElementById('view-ask').getBoundingClientRect(); return [Math.round(p.top - v.top), Math.round(v.bottom - p.bottom), document.scrollingElement.scrollHeight - innerHeight]; }")
            check(pv[0] >= -1 and pv[1] >= -1 and pv[2] <= 0, f'{tag}: the whole panel scrolls into view in the column, the page itself unscrolled {pv}')
        check(m['h'] == 'Every answer is fact-checked' and m['n'] == 4 and m['rows'] == 1 and m['inside'] and m['wide'] <= w, f'{tag}: "Every answer is fact-checked" and the four boxes on one row, inside the panel ({m["rows"]} rows)')
        check(m['checks'] == [c['text'] for c in card['judge']['checks']] and len(m['checks']) == 4, f'{tag}: the judge\'s 4 checks, from the card {m["checks"]}')
        check(m['proof'] == f'{lead["escaped"]} of {lead["runs"]} planted lies got through · System card →', f'{tag}: the proof line, its numbers from data/system_card.json ({m["proof"]!r})')
        check(m['watch'] == 0, f'{tag}: no second Watch control inside it')
        check(m['flowInView'] and (w < 900 or m['page'] <= 0), f'{tag}: the map is in view, the page unscrolled ({m["page"]} px)')
        if w < 900: check(min(m['targets']) >= 43.5, f'{tag}: every target in it is 44 px tall {m["targets"]}')
        sep = pg.evaluate(SEP)
        check(sep['ok'], f'{tag}: a "·" in the links row shows only between links on one line {sep}')
        if SHOTS and w in (1440, 390): pg.screenshot(path=os.path.join(SHOTS, f'see-how-{w}.png'))
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        st = lambda: pg.evaluate("() => ({ open: !document.getElementById('how-panel').hidden, exp: document.getElementById('see-how').getAttribute('aria-expanded'), focus: document.activeElement?.id, q: document.getElementById('q').value, thread: document.body.classList.contains('in-thread'), msgs: document.getElementById('messages').childElementCount })")
        s1 = st()
        check(not s1['open'] and s1['exp'] == 'false' and s1['focus'] == 'see-how', f'{tag}: Esc closes it, focus on "See how" {s1}')
        pg.locator('#see-how').click(); pg.wait_for_timeout(200)
        pg.locator('#how-close').focus(); pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        s2 = st()
        check(not s2['open'] and s2['focus'] == 'see-how', f'{tag}: Esc from inside it closes it and focus goes back to "See how" {s2}')
        pg.locator('#see-how').click(); pg.wait_for_timeout(200)
        pg.locator('#how-close').click(); pg.wait_for_timeout(200)
        s3 = st()
        check(not s3['open'] and s3['exp'] == 'false' and s3['focus'] == 'see-how', f'{tag}: ✕ closes it, focus back on "See how" {s3}')
        pg.locator('#see-how').click(); pg.wait_for_timeout(200)
        pg.locator('#q').focus(); pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        s4 = st()
        check(not s4['open'] and s4['focus'] == 'q', f'{tag}: Esc while typing closes it and leaves the focus in the Ask box {s4}')
        check(s4['q'] == 'What does Peter own end to end?' and not s4['thread'] and s4['msgs'] == 0 and not asks, f'{tag}: the draft is kept and nothing ran ({len(asks)} /api/ask calls or POSTs)')
        if w == 1440:
            # The map's boxes still act: "You" focuses the Ask box; "Answer" replays a recorded run, which opens the thread.
            pg.locator('#see-how').click(); pg.wait_for_selector('#how-map .sm-box'); pg.wait_for_timeout(300)
            pg.locator('#how-map .sm-node[data-node="you"] .sm-box').click(); pg.wait_for_timeout(300)
            check(pg.evaluate("document.activeElement.id") == 'q' and not pg.evaluate("document.body.classList.contains('in-thread')"), f'{tag}: the map\'s "You" box focuses the Ask box')
            pg.locator('#see-how').click() if pg.locator('#how-panel').is_hidden() else None
            pg.locator('#how-map .sm-node').last.locator('.sm-box').click()
            pg.wait_for_function("() => document.body.classList.contains('in-thread')", timeout=10000); pg.wait_for_timeout(300)
            check(pg.locator('#how-panel').is_hidden() and pg.locator('.pane.trace').is_visible() and not asks, f'{tag}: the map\'s "Answer" box replays a recorded run in the thread, with no /api/ask call')
        check(not errors, f'{tag}: no page errors {errors[:2]}')
        pg.close()
    # Reduced motion: it opens without an animation.
    pg = page(b, 1440, 900, reduced_motion='reduce')
    pg.route('**/api/**', api_up)
    ready(pg)
    pg.locator('#see-how').click(); pg.wait_for_selector('#how-map .sm-box')
    anim = pg.evaluate("() => [getComputedStyle(document.getElementById('how-panel')).animationName, document.getAnimations().filter(a => a.effect?.target?.closest?.('.ask-top')).length]")
    check(anim == ['none', 0], f'1440 reduced motion: "See how" opens with no animation {anim}')
    pg.close()

CAP_STATE = """() => { const sh = document.getElementById('see-how'), tc = document.querySelector('.try-cap');
  return { ids: document.querySelectorAll('#see-how').length, shown: [...document.querySelectorAll('#see-how, .see-how, [aria-controls="how-panel"]')].filter(e => e.checkVisibility()).length,
           cap: tc.checkVisibility() && tc.getBoundingClientRect().width > 2, controls: !!document.getElementById(sh.getAttribute('aria-controls')), exp: sh.getAttribute('aria-expanded'),
           thread: document.body.classList.contains('in-thread'), foot: !!document.querySelector('.foot :is(#see-how, .see-how, .judge-line)') }; }"""

def caption_states(b):
    """The caption on the way in and out: back on Ask from another page it's there with a working See how; in the thread
    it's only the suggestions' name (no See how shows, its panel still exists); a fresh load is the intro again."""
    for w, h in [(1440, 900), (390, 844)]:
        pg = page(b, w, h)
        posts = []
        pg.on('request', lambda r: r.method == 'POST' and posts.append(r.url))
        pg.route('**/api/**', api_up)
        pg.goto(BASE + '#/lab'); pg.wait_for_selector('#btj .btj-card'); pg.wait_for_timeout(300)
        pg.goto(BASE + '#/'); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(400)
        home = pg.evaluate(CAP_STATE)
        pg.locator('#q').fill('Synthetic draft')
        pg.locator('#see-how').click(); pg.wait_for_selector('#how-map .sm-box'); pg.wait_for_timeout(300)
        opened = pg.evaluate(CAP_STATE)['exp']
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        back = pg.evaluate("() => [document.getElementById('how-panel').hidden, document.activeElement?.id, document.getElementById('q').value]")
        check(home['cap'] and home['shown'] == 1 and home['ids'] == 1 and not home['foot'] and opened == 'true' and back == [True, 'see-how', 'Synthetic draft'],
              f'{w}×{h}: back on Ask from the Judge Lab, the caption and its one See how, which opens and closes the map, focus back on it, the draft kept {home} {back}')
        pg.locator('#q').fill('')
        pg.locator('#chips .chip').first.click()
        pg.wait_for_function("() => document.body.classList.contains('in-thread')", timeout=15000); pg.wait_for_timeout(400)
        th = pg.evaluate(CAP_STATE)
        named = pg.get_by_role('group', name='Recorded answers', exact=True).count()
        check(th['thread'] and not th['cap'] and th['shown'] == 0 and th['ids'] == 1 and th['controls'] and th['exp'] == 'false' and not th['foot'] and named == 1,
              f'{w}×{h} thread: no caption or See how shows (as before), the chips still a group named "Recorded answers", no dangling control {th}')
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
        pg.reload(); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(500)
        again = pg.evaluate(CAP_STATE)
        check(not again['thread'] and again['cap'] and again['shown'] == 1 and not posts, f'{w}×{h}: a fresh load is the intro again, with the caption; no POST anywhere {again} {posts[:2]}')
        pg.close()

def thread(b):
    """The first question switches at once to the chat and the judge/trace panes: the answer has its room from its first
    paint, while the recorded run still replays."""
    for w, h in [(1440, 900), (1280, 720), (390, 844), (360, 740)]:
        pg = page(b, w, h)
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', api_up)
        ready(pg)
        tag = f'{w}×{h} thread'
        pg.locator('#chips .chip').first.click()
        pg.wait_for_function("() => [...document.querySelectorAll('#messages .msg.agent')].some(a => a.innerText.trim().length > 40)", timeout=20000, polling='raf')
        fp = pg.evaluate(FIRST_PAINT)
        pg.wait_for_timeout(100)
        ph = pg.evaluate(PH_JS)
        check(ph['text'] in (PH_LONG, PH_SHORT, PH_TINY) and ph['w'] <= ph['room'], f'{tag}: the thread\'s Ask box placeholder fits unclipped ({ph["text"]!r}, {ph["w"]} of {ph["room"]} px)')
        check(fp['thread'] and fp['compact'] and fp['pill'] and fp['trace'] and not fp['hidden'], f'{tag}: at the answer\'s first paint the thread is on (judge/trace pane, one-row chips, the Watch pill, no intro) {fp}')
        if w >= 900:
            check(fp['busy'], f'{tag}: measured while the run still replays')
            margins[f'{w}×{h} first paint'] = fp['area']
            if (w, h) == (1440, 900): check(fp['area'] >= 450, f'{tag}: at its first paint the answer gets at least 450 px ({fp["area"]} px)')
        else:
            check(0 <= fp['answerTop'] < fp['port'] - 60, f'{tag}: the answer shows on screen at its first paint (top {fp["answerTop"]}, tab bar {fp["port"]})')
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(800)
        if (w, h) == (1440, 900):
            a = pg.evaluate(PANES)
            check(a['tabs'] and abs(a['bottom'] - a['view']) <= 1 and a['page'] <= 0, f'{tag}: after the answer the tabs show and the panes fill the view {a}')
            check(pg.locator('#tab-trace').get_attribute('aria-selected') == 'true' and pg.locator('#runs .run').count() >= 1, f'{tag}: the Trace tab shows the run')
            an = pg.evaluate(ANSWER)
            margins[f'{w}×{h} after'] = an['area']
            check(an['area'] >= 450, f'{tag}: after it the answer still gets at least 450 px ({an["area"]} px)')
            check(an['pill'], f'{tag}: the Watch card is a pill at the end of the chips\' row')
            check(not an['overflow'] or (an['fadeR'] and 'gradient' in an['mask']), f'{tag}: a chip row that runs past its end fades there {an}')
            pg.evaluate("() => document.querySelector('#chips').scrollBy({ left: 400 })"); pg.wait_for_timeout(700)
            fl = pg.evaluate("() => document.querySelector('#chips').classList.contains('fade-l')")
            check(not an['overflow'] or fl, f'{tag}: scrolled, the row fades at its left end too')
            # Back navigation: another page and back keeps the thread as it was.
            n = pg.locator('#messages > *').count()
            pg.goto(BASE + '#/lab'); pg.wait_for_selector('#btj .btj-card'); pg.go_back(); pg.wait_for_timeout(500)
            bk = pg.evaluate("() => ({ route: document.body.dataset.route, thread: document.body.classList.contains('in-thread'), n: document.querySelectorAll('#messages > *').length, page: document.scrollingElement.scrollHeight - innerHeight })")
            check(bk['route'] == 'ask' and bk['thread'] and bk['n'] == n and bk['page'] <= 0, f'{tag}: back from the Judge Lab, the thread is as it was {bk}')
        if (w, h) == (1280, 720):
            an = pg.evaluate(ANSWER)
            margins[f'{w}×{h} after'] = an['area']
            check(an['cardRight'] <= an['innerRight'] + 0.5 and an['cardLeft'] >= an['innerLeft'] - 0.5 and an['metaRight'] <= an['cardRight'] and an['metaBottom'] <= an['visBottom'] + 0.5,
                  f'{tag}: the answer card and, scrolled to the end, its meta line sit inside the pane\'s padding {an}')
        if w < 900:
            ar = pg.evaluate("() => { const a = [...document.querySelectorAll('#messages .msg.agent')].pop().getBoundingClientRect(); return [Math.round(a.top), Math.round(Math.min(innerHeight, document.querySelector('.rail').getBoundingClientRect().top))]; }")
            check(0 <= ar[0] < ar[1] - 60, f'{tag}: after the replay the answer is still on screen {ar}')
        check(not errors, f'{tag}: no page errors {errors[:2]}')
        pg.close()
    # A typed question (the API held) switches at once too.
    pg = page(b, 1440, 900)
    held = []
    pg.route('**/api/ask*', lambda r: held.append(r))
    pg.route('**/api/calibration*', api_up)
    ready(pg)
    pg.locator('#q').fill('What does Peter own end to end?'); pg.keyboard.press('Enter'); pg.wait_for_timeout(250)
    ty = pg.evaluate(FIRST_PAINT.replace("a = [...m.querySelectorAll('.msg.agent')].pop(), ar = a.getBoundingClientRect()", "a = m.lastElementChild, ar = a.getBoundingClientRect()"))
    check(ty['thread'] and ty['trace'] and ty['compact'] and ty['area'] >= 450, f'1440 typed question: the thread opens at once, before any answer {ty}')
    pg.unroute_all(behavior='ignoreErrors'); pg.close()
    # Deep links: #/?q= fills the box and keeps the intro (never sent); #/mock/<slug> opens its interview in the thread.
    pg = page(b, 1440, 900)
    asks = []
    pg.on('request', lambda r: '/api/ask' in r.url and asks.append(r.url))
    pg.route('**/api/**', api_up)
    ready(pg, '#/?q=' + 'How%20does%20Peter%20evaluate%20AI%20agents%3F')
    dl = pg.evaluate("() => ({ q: document.getElementById('q').value, thread: document.body.classList.contains('in-thread'), name: document.querySelector('.intro-name').checkVisibility() })")
    check(dl['q'] == 'How does Peter evaluate AI agents?' and not dl['thread'] and dl['name'] and not asks, f'1440 #/?q=: the question in the box, the intro kept, nothing sent {dl}')
    pg.close()
    pg = page(b, 1440, 900)
    pg.route('**/api/**', api_up)
    pg.goto(BASE + '#/mock/hero'); pg.wait_for_function("() => document.body.classList.contains('in-thread')", timeout=15000); pg.wait_for_timeout(600)
    mk = pg.evaluate("() => ({ pill: document.getElementById('eval-cta').classList.contains('is-pill'), trace: document.querySelector('.pane.trace').checkVisibility(), page: document.scrollingElement.scrollHeight - innerHeight })")
    check(mk['pill'] and mk['trace'] and mk['page'] <= 0, f'1440 #/mock/hero: the interview opens in the thread, the Watch card a pill {mk}')
    pg.close()

def pages(b):
    # The page cards start where Ask's content starts (no jump between tabs) and keep their readable max width.
    for w, h in [(1440, 900), (1280, 720), (2560, 1440)]:
        pg = b.new_page(viewport={'width': w, 'height': h})
        pg.route('**/api/**', api_up)
        # Ask's content edge: the thread's panes (before a thread Ask is a centered column).
        ready(pg); pg.locator('#chips .chip').first.click(); pg.wait_for_function("() => document.body.classList.contains('in-thread')"); pg.wait_for_timeout(300)
        ask = round(pg.evaluate("document.querySelector('.view-ask > .panes').getBoundingClientRect().left"))
        for route in ['#/lab', '#/resume', '#/timeline', '#/system-card']:
            pg.goto(BASE + route); pg.wait_for_timeout(500)
            e = pg.evaluate(PAGE_EDGE)
            check(abs(e['left'] - ask) <= 2 and e['width'] <= 880, f'{w}px {route}: the page card starts at Ask\'s content edge ({e["left"]} vs {ask} px), {e["width"]} px wide')
        pg.close()

def nav(b):
    for w, h in [(1440, 900), (390, 844)]:
        kw = dict(viewport={'width': w, 'height': h})
        if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = b.new_page(**kw)
        pg.route('**/api/**', api_up)
        for route in ['#/', '#/lab']:
            pg.goto(BASE + route); pg.wait_for_timeout(400)
            n = pg.evaluate(NAVBAR)
            if w >= 900: ok = n['w'] == 3 and n['top'] >= n['rad'] and n['h'] >= 12 and n['left'] >= 0
            else: ok = n['h'] == 3 and n['left'] >= n['rad'] and n['itemH'] >= 44
            check(ok and not n['inset'] and n['pos'] == 'absolute' and n['content'] == '""', f'{w}px {route}: the current rail item has a straight 3 px bar clear of its rounded corners {n}')
        pg.close()

def wide(b):
    for w, h in [(1920, 1080), (2560, 1440)]:
        pg = b.new_page(viewport={'width': w, 'height': h})
        pg.route('**/api/**', api_up)
        for route in ['#/', '#/system-card']:
            pg.goto(BASE + route); pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(500)
            fr = pg.evaluate(FRAME)
            check(fr['width'] <= 1600 and abs(fr['left'] - fr['right']) <= 2 and fr['page'] <= 0 and fr['wide'] <= 0,
                  f'{w}×{h} {route}: the frame is at most 1600 px wide, centered, and the page doesn\'t scroll {fr}')
        pg.close()

# The footer's targets: overlaps, the closest pair, taps that miss (center and corners 2 px in), the clearance over the
# tab bar, and its text lines (and links) the tab bar's top edge would cut with the page unscrolled.
FOOT = """() => {
  const nav = document.querySelector('.rail').getBoundingClientRect().top;
  const r = [...document.querySelectorAll('.foot a, .foot button')].filter(e => e.checkVisibility()).map(e => {
    const b = e.getBoundingClientRect(); return { e, t: e.textContent.trim(), l: b.left, r: b.right, top: b.top, bot: b.bottom }; });
  const over = [], gaps = [];
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
    const a = r[i], c = r[j], ix = Math.min(a.r, c.r) - Math.max(a.l, c.l), iy = Math.min(a.bot, c.bot) - Math.max(a.top, c.top);
    if (ix > 0 && iy > 0) over.push(`${a.t}/${c.t} ${ix.toFixed(1)}×${iy.toFixed(1)}`); else gaps.push(Math.max(-ix, -iy));
  }
  const miss = r.filter(a => a.top >= 0 && a.bot <= nav).filter(a => [[(a.l + a.r) / 2, (a.top + a.bot) / 2], [a.l + 2, a.top + 2], [a.r - 2, a.top + 2], [a.l + 2, a.bot - 2], [a.r - 2, a.bot - 2]]
    .some(([x, y]) => { const h = document.elementFromPoint(x, y); return !h || !a.e.contains(h); })).map(a => a.t);
  const cut = [], w = document.createTreeWalker(document.querySelector('.foot'), NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { if (!n.textContent.trim() || !n.parentElement.checkVisibility()) continue;
    const g = document.createRange(); g.selectNodeContents(n);
    for (const q of g.getClientRects()) if (q.top < nav - 0.5 && q.bottom > nav + 0.5) cut.push(n.textContent.trim()); }
  for (const a of r) if (a.top < nav - 0.5 && a.bot > nav + 0.5) cut.push(`[${a.t}]`);
  return { n: r.length, h: Math.min(...r.map(a => a.bot - a.top)), over, gap: gaps.length ? Math.round(Math.min(...gaps) * 10) / 10 : null, miss, cut,
           clear: Math.round((nav - Math.max(...r.map(a => a.bot))) * 10) / 10, texts: r.map(a => a.t) };
}"""
# No Feedback, no second Email Peter and no See how (it's in the suggestions' caption) (the header's is the one); Playground shows in the footer only where the header
# has no room for it (under 375 px off Ask's intro).
FOOT_LINKS = {'#/': ['Privacy', 'Check fit for a role'],   # Ask's intro: the header has the résumé, GitHub and LinkedIn (phone_header)
              '#/system-card': ['Privacy', 'Download résumé (PDF)', 'GitHub', 'LinkedIn']}
FOOT_LINKS_NARROW = {**FOOT_LINKS, '#/system-card': ['Privacy', 'Playground', 'Download résumé (PDF)', 'GitHub', 'LinkedIn']}
foot_gaps = {}

def footer(b):
    """The phone footer's link rows: separate 44 px targets, each tappable, clear of the tab bar."""
    for w, h in [(360, 740), (375, 667), (390, 844), (412, 915), (430, 932)]:
        pg = page(b, w, h)
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', api_up)
        ready(pg)
        f0 = pg.evaluate(FOOT)
        check(not f0['cut'], f'{w}×{h} Ask, unscrolled: no footer line is cut by the tab bar {f0["cut"]}')
        for route in ['#/', '#/system-card']:
            if route != '#/': pg.goto(BASE + route); pg.wait_for_selector('.sc-headline'); pg.wait_for_timeout(400)
            pg.evaluate('() => window.scrollTo(0, document.scrollingElement.scrollHeight)'); pg.wait_for_timeout(300)
            f = pg.evaluate(FOOT)
            tag = f'{w}×{h} {route} footer, scrolled to the end'
            foot_gaps[f'{w} {route}'] = f['gap']
            want = (FOOT_LINKS_NARROW if w < 375 else FOOT_LINKS)[route]
            check(f['texts'] == want and f['h'] >= 44 and not f['over'] and f['gap'] >= 4,
                  f'{tag}: {f["n"]} links {f["texts"]}, each 44 px tall ({f["h"]:.1f}), none overlapping, the closest two {f["gap"]} px apart {f["over"]}')
            check(not f['miss'] and f['clear'] >= 8, f'{tag}: a tap at each link\'s center and corners reaches it {f["miss"]}, the last row {f["clear"]} px above the tab bar')
        check(not errors, f'{w}×{h} footer: no page errors {errors[:2]}')
        pg.close()
    # The draft stays through the footer's dialogs and "See how".
    pg = page(b, 390, 844)
    pg.route('**/api/**', api_up)
    ready(pg)
    draft = 'What does Peter own end to end?'
    pg.locator('#q').fill(draft)
    pg.evaluate('() => window.scrollTo(0, document.scrollingElement.scrollHeight)'); pg.wait_for_timeout(300)
    seen = []
    for sel, dlg in [('.foot-ask [data-open="privacy"]', '#privacy'), ('.head-r .btn-mail', '#contact')]:
        pg.locator(sel).click(); pg.wait_for_selector(f'{dlg}[open]'); pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        seen.append(pg.evaluate(f"() => !document.querySelector('{dlg}').open && document.activeElement === document.querySelector('{sel}')"))
    pg.locator('#see-how').click(); pg.wait_for_timeout(500)
    seen.append(pg.locator('#how-panel').is_visible())
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    seen.append(not pg.locator('#how-panel').is_visible())
    q = pg.locator('#q').input_value()
    check(all(seen) and q == draft and not pg.evaluate("document.body.classList.contains('in-thread')"), f'390: Privacy (in the footer), Email Peter (header) and "See how" open and close, focus back on each, the draft kept ({q!r}) {seen}')
    pg.close()
    # Desktop: the footer is one line, its links side by side.
    for w, h in [(1440, 900), (1280, 720)]:
        pg = page(b, w, h)
        pg.route('**/api/**', api_up)
        ready(pg)
        d = pg.evaluate("""() => { const f = document.querySelector('.foot').getBoundingClientRect(), r = [...document.querySelectorAll('.foot a, .foot button')].filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect());
          const mids = r.map(b => (b.top + b.bottom) / 2);
          return { h: Math.round(f.height), spread: Math.round(Math.max(...mids) - Math.min(...mids)), n: r.length, rows: getComputedStyle(document.querySelector('.foot-c')).display }; }""")
        check(d['spread'] <= 4 and d['h'] <= 30 and d['rows'] in ('inline', 'none'),   # Ask's intro: no left group (no Feedback or second Email Peter)
               f'{w}×{h}: the footer is one line ({d["n"]} links, {d["h"]} px tall) {d}')
        pg.close()

META = """() => { const m = [...document.querySelectorAll('#messages .msg.agent')].pop().querySelector('.msg-meta'), mid = b => (b.top + b.bottom) / 2;
  const items = [...m.querySelectorAll(':scope > .mi')].map((i, dom) => ({ i, dom, b: i.getClientRects()[0] }));
  // the order shown: by row (centers within 10 px), then left to right
  const shown = [...items].sort((a, c) => Math.abs(mid(a.b) - mid(c.b)) > 10 ? mid(a.b) - mid(c.b) : a.b.left - c.b.left);
  const rows = []; for (const x of shown) { const row = rows.find(r => Math.abs(mid(r[0].b) - mid(x.b)) <= 10); if (row) row.push(x); else rows.push([x]); }
  const text = row => row.map(x => [...x.i.childNodes].filter(n => !(n.classList?.contains('md') && n.classList.contains('is-wrapped'))).map(n => n.textContent).join('')).join(' ').replace(/\\s+/g, ' ').trim();
  const t = [...m.querySelectorAll('button, a')].map(e => { const b = e.getBoundingClientRect(), x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2, h = document.elementFromPoint(x, y);
    return { t: e.textContent.trim(), h: Math.round(b.height), hit: !!h && e.contains(h) }; });
  return { rows: rows.map(text), order: shown.map(x => x.dom), n: items.length, h: Math.round(m.getBoundingClientRect().height), targets: t }; }"""
META_BEFORE = 141   # px: the meta line at 390×844 before PR NN (three rows)

def meta_rows(b):
    """An answer's meta line on a phone: shown in its own (Tab) order, tighter than before, nothing hidden or smaller."""
    pg = page(b, 390, 844)
    pg.route('**/api/**', api_up)
    ready(pg)
    pg.locator('#chips .chip').first.click()
    pg.wait_for_selector('.msg.agent .msg-meta .to-trace', timeout=20000)
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(600)
    pg.evaluate("() => { const m = [...document.querySelectorAll('.msg.agent .msg-meta')].pop(); window.scrollBy(0, m.getBoundingClientRect().top - 300); }"); pg.wait_for_timeout(300)
    m = pg.evaluate(META)
    import re
    whole = ' · '.join(m['rows'])   # a row's last "·" hides
    check(m['n'] == 5 and m['order'] == list(range(m['n'])) and re.fullmatch(r"\d+ sources? · [\d.]+ m?s · trace → · AI-generated · how it's checked · What just happened", whole),
          f'390×844: the answer\'s meta line shows its items in their DOM (Tab) order {m["order"]} {m["rows"]}')
    check(len(m['rows']) <= 3 and m['h'] < META_BEFORE and not any(r.endswith('·') for r in m['rows']),
          f'390×844: the meta line is {len(m["rows"])} rows, {m["h"]} px (under the {META_BEFORE} px before), no "·" ending a row')
    check([x['t'] for x in m['targets']] == ['5 sources', 'trace →', "how it's checked", 'What just happened'] and all(x['h'] >= 44 and x['hit'] for x in m['targets']),
          f'390×844: its sources, trace, "how it\'s checked" and What just happened are 44 px targets a tap reaches {m["targets"]}')
    print(f'meta line at 390×844: {len(m["rows"])} rows, {m["h"]} px')
    pg.close()

# Color restraint: a color's saturation (HSL, 0-1) and whether it's blue-ish; neutral text links and icons, a calm Ask box.
PALETTE = """() => { const sat = c => { const m = c.match(/[\\d.]+/g); if (!m) return 0; if (m.length > 3 && +m[3] < 0.2) return 0;   // a faint tint (a soft shadow) reads as gray
    const [r, g, b] = m.slice(0, 3).map(x => x / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    return mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1)); };
  const vis = e => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0;
  const links = [...document.querySelectorAll('a, .linkish, .more-q, .head-r .btn-icon')].filter(vis).filter(e => !e.closest('.chip, #eval-cta, .rail, .btn.primary'));
  const loud = links.map(e => [e.textContent.trim().slice(0, 24) || e.getAttribute('aria-label'), getComputedStyle(e).color]).filter(([, c]) => sat(c) > 0.25);
  const q = document.getElementById('q'), s = getComputedStyle(q);
  return { n: links.length, loud, focused: document.activeElement === q, border: s.borderTopColor, borderSat: Math.round(sat(s.borderTopColor) * 100) / 100,
           shadowSat: Math.max(0, ...(s.boxShadow.match(/rgba?\\([^)]*\\)/g) || []).map(sat)), outline: s.outlineStyle,
           pass: getComputedStyle(document.documentElement).getPropertyValue('--pass-ink').trim() }; }"""

def palette(b):
    """Near-white, charcoal and gray: links and header icons aren't blue, the autofocused Ask box has no blue ring or glow,
    and Tab still shows a clear (near-black) focus ring on it."""
    for w, h in [(1440, 900), (390, 844)]:
        pg = page(b, w, h)
        pg.route('**/api/**', api_up)
        ready(pg)
        if w >= 900: pg.locator('#q').focus()   # as on load (autofocus), no keyboard
        m = pg.evaluate(PALETTE)
        check(not m['loud'] and m['n'] >= 5, f'{w}px Ask: its {m["n"]} links and header icons are neutral, none blue {m["loud"]}')
        check(m['borderSat'] <= 0.25 and m['shadowSat'] <= 0.25 and m['outline'] == 'none', f'{w}px Ask: the Ask box at rest{" and focused on load" if m["focused"] else ""} has no blue border, ring or glow {m}')
        for route, sel in [('#/fit', '#fit-priv'), ('#/resume', '#resume a')]:
            pg.goto(BASE + route); pg.wait_for_selector(sel); pg.wait_for_timeout(300)
            r = pg.evaluate(PALETTE)
            check(not r['loud'], f'{w}px {route}: links neutral, none blue {r["loud"]}')
        pg.close()
    pg = page(b, 1440, 900)
    pg.route('**/api/**', api_up)
    ready(pg)
    pg.locator('.head-r > *').last.focus(); pg.keyboard.press('Tab')
    pg.wait_for_function("() => document.activeElement && document.activeElement.id === 'q'", timeout=3000)
    ring = pg.evaluate("() => { const s = getComputedStyle(document.getElementById('q')); return [s.outlineStyle, s.outlineWidth, s.outlineColor]; }")
    check(ring[0] == 'solid' and ring[1] != '0px' and ring[2] in ('rgb(22, 24, 29)',), f'1440px: Tab to the Ask box shows the near-black focus ring {ring}')
    pg.close()

# Ask's intro on phones and tablets: the header's icons beside the PJ mark, one row, and what the footer still lists.
PHONE_HEAD = """() => { const vis = e => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0;
  const icons = [...document.querySelectorAll('.head-r > *')].filter(vis), b = icons.map(e => e.getBoundingClientRect()), logo = document.querySelector('.head-l').getBoundingClientRect();
  const foot = [...document.querySelectorAll('.foot a, .foot button')].filter(vis);
  return { names: icons.map(e => e.getAttribute('aria-label')), sizes: b.map(x => [Math.round(x.width), Math.round(x.height)]), rows: new Set(b.map(x => Math.round(x.top))).size,
           logoGap: Math.round(b[0].left - logo.right), minGap: Math.min(...b.slice(1).map((x, i) => x.left - b[i].right)), right: Math.round(innerWidth - b[b.length - 1].right),
           wide: document.documentElement.scrollWidth - innerWidth, foot: foot.map(e => e.textContent.trim()),
           hrefs: [...icons, ...foot].map(e => e.getAttribute('href') || e.dataset.open || '').filter(Boolean) }; }"""
ALL_HEAD = ['Playground: A Little Off Center, a 3D physics toy', 'GitHub', 'LinkedIn', 'Download résumé (PDF)', 'Email Peter']
NARROW_HEAD = ['Playground: A Little Off Center, a 3D physics toy', 'Download résumé (PDF)', 'Email Peter']

def phone_header(b):
    """Ask's intro on phones: the résumé, GitHub and LinkedIn join Playground and Email Peter as icons beside PJ (under
    360 px the PDF and Email Peter, with Playground; GitHub and LinkedIn stay in the footer); one row, 44 px, no link in
    both the header and the footer, each label on keyboard focus inside the screen; other routes keep their header."""
    for w, h in [(320, 640), (360, 740), (375, 667), (390, 844), (430, 932), (768, 1024)]:
        pg = page(b, w, h)
        pg.route('**/api/**', api_up)
        ready(pg)
        m = pg.evaluate(PHONE_HEAD)
        tag = f'{w}×{h} Ask intro header'
        want = NARROW_HEAD if w < 360 else ALL_HEAD
        check(m['names'] == want and all(s == [44, 44] for s in m['sizes']) and m['rows'] == 1 and m['minGap'] >= 8 and m['logoGap'] >= 12 and m['right'] >= 0 and m['wide'] <= 0,
              f'{tag}: {len(want)} icons beside PJ on one row, 44 px, {m["minGap"]:.0f} px apart, {m["logoGap"]} px from PJ {m["names"]}')
        dup = [x for x in set(m['hrefs']) if m['hrefs'].count(x) > 1]
        check(not dup, f'{tag}: no destination both in the header and the footer {dup} (footer {m["foot"]})')
        if w < 360:
            check('GitHub' in m['foot'] and 'LinkedIn' in m['foot'], f'{tag}: GitHub and LinkedIn stay reachable in the footer {m["foot"]}')
        if w in (320, 390):
            icons = pg.locator('.head-r > [data-tip]:visible')
            icons.first.focus(); pg.keyboard.press('Shift+Tab')
            tips = []
            for i in range(icons.count()):
                pg.keyboard.press('Tab'); pg.wait_for_timeout(150); tips.append(icons.nth(i).evaluate(TIP))
            check(all(t['on'] and t['inside'] for t in tips), f'{tag}: each icon\'s label shows on keyboard focus, inside the screen {tips}')
        pg.goto(BASE + '#/resume'); pg.wait_for_selector('#resume .r-role'); pg.wait_for_timeout(400)
        r = pg.evaluate(PHONE_HEAD)
        if w < 640:
            keep = ['Email Peter'] if w < 375 else ['Playground: A Little Off Center, a 3D physics toy', 'Email Peter']
            check(r['names'] == keep and r['rows'] == 1, f'{w}×{h} #/resume: the header keeps the name with {r["names"]}')
        pg.close()

with sync_playwright() as p:
    b = p.chromium.launch()
    phone_header(b)
    palette(b)
    footer(b)
    meta_rows(b)
    wide(b)
    pages(b)
    nav(b)
    intro(b)
    composer(b)
    see_how(b)
    caption_states(b)
    thread(b)
    for w in [390, 360, 1280]:
        kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
        if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = b.new_page(**kw)
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
        heads = {}
        for h in ROUTES:
            pg.goto(BASE + h); pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(400)
            m = pg.evaluate(MEASURE)
            tag = f'{w}px {h}'
            heads[h] = m['head']
            check(m['lines'], f'{tag}: the name sits on one line')
            check(not m['overlaps'], f'{tag}: no header button covers the logo or the name {m["overlaps"]}')
            check(m['buttons'] >= 1 and not m['off'], f'{tag}: {m["buttons"]} header buttons, all on screen {m["off"]}')
            check(m['wide'] <= w, f'{tag}: no sideways scroll ({m["wide"]} px)')
            if w >= 900:
                tall = pg.evaluate('document.scrollingElement.scrollHeight - innerHeight')
                check(tall <= 0, f'{tag}: the page itself never scrolls on desktop, only its view inside the frame ({tall} px over)')
                hd = pg.evaluate(HEADER)
                gh = ['GitHub', 44, 44, True, '_blank', 'https://github.com/jinllllll']
                li = ['LinkedIn', 44, 44, True, '_blank', 'https://www.linkedin.com/in/peter-jin-410a00200/']
                check(hd['labels'] == HEAD_LABELS and hd['tips'] == HEAD_TIPS and hd['text'] == '' and hd['heights'] == [44] and hd['widths'] == [44] and hd['row'] and not hd['under']
                      and len(hd['icons']) == 5 and hd['icons'][1:3] == [gh, li] and all(i[1:4] == [44, 44, True] for i in hd['icons']),
                      f'{tag}: the header actions are five 44 px icons (Playground, GitHub, LinkedIn, the résumé, Email Peter), named and with labels, no visible text, on the name\'s row {hd}')
        pg.goto(BASE + '#/'); pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(400)
        if w >= 900:
            # A logo button focused from the keyboard shows the focus ring.
            pg.locator('.head-r .btn-social').first.focus(); pg.keyboard.press('Shift+Tab'); pg.keyboard.press('Tab')
            ring = pg.evaluate("() => { const e = document.activeElement, s = getComputedStyle(e); return [e.getAttribute('aria-label'), s.outlineStyle, s.outlineWidth, e.matches(':focus-visible')]; }")
            check(ring[0] == 'GitHub' and ring[1] == 'solid' and ring[2] != '0px' and ring[3], f'{w}px: the GitHub logo button shows a focus ring from the keyboard {ring}')
            # Each header icon shows its label on keyboard focus and on hover, inside the window; Esc hides it.
            icons = pg.locator('.head-r > [data-tip]')
            on_focus, on_hover = [], []
            pg.locator('.head-r > [data-tip]').first.focus(); pg.keyboard.press('Shift+Tab')
            for i in range(icons.count()):
                pg.keyboard.press('Tab'); pg.wait_for_timeout(180)
                on_focus.append(icons.nth(i).evaluate(TIP))
            pg.keyboard.press('Escape'); pg.wait_for_timeout(180)
            esc = icons.last.evaluate(TIP)['on']
            for i in range(icons.count()):
                icons.nth(i).hover(); pg.wait_for_timeout(180)
                on_hover.append(icons.nth(i).evaluate(TIP))
            check([t['text'] for t in on_focus] == HEAD_TIPS and all(t['on'] and t['inside'] for t in on_focus) and not esc,
                  f'{w}px: each header icon shows its label on keyboard focus, inside the window, and Esc hides it {on_focus}')
            check([t['text'] for t in on_hover] == HEAD_TIPS and all(t['on'] and t['inside'] for t in on_hover), f'{w}px: and on hover {on_hover}')
            pads = pg.evaluate(RAIL_PADS)
            check(len(pads) == 5 and all(min(x['left'], x['right']) >= 8 for x in pads), f'{w}px: every rail label has 8 px or more on each side inside its item {pads}')
        if w < 900:
            # GitHub, LinkedIn and the résumé stay reachable on a phone: in the footer, where the header hides them.
            reach = pg.evaluate("""() => ['a[href="https://github.com/jinllllll"]', 'a[href*="linkedin.com/in/"]', 'a[href="resume.pdf"]'].map(s =>
              [...document.querySelectorAll(s)].filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => Math.round(e.getBoundingClientRect().height)))""")
            check(all(len(x) >= 1 and min(x) >= 44 for x in reach), f'{w}px: GitHub, LinkedIn and the résumé are on the page, 44 px targets {reach}')
            hero = pg.evaluate(HERO)
            check(hero['size'] == '32px' and hero['border'] and hero['bg'] == 'rgb(255, 255, 255)',
                  f'{w}px: the name is the hero (Bebas at {hero["size"]}) and Email Peter beside it is the outline button {hero}')
            lines = pg.evaluate("""() => [...document.querySelectorAll('.rail-item')].filter(e => e.offsetParent).map(e => {
              const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() ? 1 : 3 }); const t = w.nextNode(), r = document.createRange();
              r.selectNodeContents(t); return [t.textContent.trim(), new Set([...r.getClientRects()].map(x => Math.round(x.top))).size]; })""")
            check(len(lines) == 5 and all(n == 1 for _, n in lines), f'{w}px: each bottom-nav label sits on one line {lines}')
            check(len(set(heads.values())) == 1 and max(heads.values()) <= 64, f'{w}px: one compact header on every route {heads}')
            for h in TAP_ROUTES:
                pg.goto(BASE + h); pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(1200)
                small = pg.evaluate(TAPS)
                check(not small, f'{w}px {h}: every visible link and button is a 44 px tall target ({len(small)} short: {small[:6]})')
                a = pg.evaluate(AKA)
                check(a['same'], f'{w}px {h}: "(Peng Jin)" stays on the name\'s line ({a})')
        if w == 390:
            pg.goto(BASE + '#/system-card'); pg.wait_for_selector('.sc-headline .sc-lead')
            # What sighted readers see: the tooltips' screen-reader words left out.
            heads = pg.evaluate("[...document.querySelectorAll('.sc-headline p')].map(p => { const c = p.cloneNode(true); c.querySelectorAll('.sr-only').forEach(s => s.remove()); return c.textContent.trim(); })")
            check(len(heads) == 3 and 'planted claims got through' in heads[0] and 'Unanswerable questions answered:' in heads[0]
                  and heads[2].startswith('Judge v'), f'{w}px: the System card opens on its lead, one stat line and the judge version and run date')
            check(pg.locator('#sc-evals .sc-verdict').inner_text().strip() not in [h.split('\n')[0] for h in heads],
                  f'{w}px: the System card states its pass-rate headline once')
            tip = lambda sel: pg.locator(sel).first.evaluate("e => getComputedStyle(e, '::after').display")
            marked = pg.locator('.sc-headline .gloss').count() >= 3 and pg.locator('#sc-judge-version summary .gloss').count() >= 1
            check(marked, f'{w}px: the System card puts its intervals and definitions in tooltips (headline values, κ)')
            if marked:
                g = pg.locator('.sc-line .gloss').first
                g.tap(); pg.wait_for_timeout(150)
                check(tip('.sc-line .gloss') == 'block' and '95% CI' in g.inner_text() and 'resampling questions' in g.inner_text(),
                      f'{w}px: tapping "{g.inner_text().split(chr(10))[0]}" shows its question-clustered interval, and screen readers get the words too')
                pg.locator('#sc-judge-version summary .gloss').first.tap(); pg.wait_for_timeout(150)
                check(not pg.evaluate("document.getElementById('sc-judge-version').open") and tip('#sc-judge-version summary .gloss') == 'block',
                      f'{w}px: tapping a term in a section title explains it without opening the section')
        if w < 900:
            # Suggested-question chips: before the first question they wrap, all fully on screen; after the first answer
            # they're one row, and if any chip runs past the edge the row scrolls with a fade and scroll-snap.
            pg.goto(BASE + '#/'); pg.wait_for_selector('.chip'); pg.wait_for_timeout(300)
            c = pg.evaluate(CHIPS)
            check(c['n'] >= 2 and c['clipped'] == 0 and not c['scrolls'], f'{w}px: before the first question all {c["n"]} chips are fully on screen (they wrap: {c["rows"]} rows)')
            pg.locator('.chip').first.click()
            pg.wait_for_function("() => document.body.classList.contains('chips-compact')", timeout=60000); pg.wait_for_timeout(600)
            c = pg.evaluate(CHIPS)
            afford = 'x' in c['snap'] and c['mask'] not in ('', 'none') and c['fade']
            check(c['rows'] == 1, f'{w}px: after the first answer the chips are one row')
            check((c['clipped'] == 0 and not c['scrolls']) or afford,
                  f'{w}px: no chip is cut off by the screen edge without a scroll cue ({c["clipped"]} past the edge; snap {c["snap"]!r}, fade {c["fade"]})')
            f = pg.evaluate(FIRST_IN_VIEW)
            check(f['ok'] and abs(f['left'] - pg.locator('.chip').first.bounding_box()['x']) < 0.1,
                  f'{w}px: in the one-row chips the first chip starts inside the screen ({f})')
            # Picking chips further along, then swiping: the row snaps so the first chip in view is never cut off.
            n = pg.locator('.chip').count()
            for i in [2, n - 1]:
                pg.locator('.chip').nth(i).click(); pg.wait_for_timeout(900)
                f = pg.evaluate(FIRST_IN_VIEW)
                check(f['ok'], f'{w}px: after picking chip {i + 1}, the first chip in view starts inside the screen ({f})')
            pg.evaluate("() => document.querySelector('#chips').scrollBy({ left: -95 })"); pg.wait_for_timeout(900)
            f = pg.evaluate(FIRST_IN_VIEW)
            check(f['ok'], f'{w}px: after a swipe the row snaps so the first chip in view isn\'t cut off ({f})')
            # A claim's source popup (tap a sentence in the answer): inside the screen with 12 px margins, full width.
            claims = pg.locator('.msg.agent').last.locator('.gq')
            for i in range(min(claims.count(), 4)):
                g = claims.nth(i)
                # Let the pane's scroll settle first: a scroll event hides the popup (it would detach from its sentence).
                g.scroll_into_view_if_needed(); pg.wait_for_timeout(400); g.tap(); pg.wait_for_timeout(200)
                if not pg.locator('#gq-pop').is_visible(): g.evaluate('e => e.blur()'); g.focus(); pg.wait_for_timeout(200)
                box = pg.locator('#gq-pop').bounding_box() if pg.locator('#gq-pop').is_visible() else None
                vw = pg.evaluate('document.documentElement.clientWidth')
                check(box is not None and box['x'] >= 11.5 and box['x'] + box['width'] <= vw - 11.5 and box['width'] >= vw - 25,
                      f'{w}px: claim {i + 1}\'s source popup spans the screen inside 12 px margins ({box}, viewport {vw})')
            # It never stays over the answer: a tap elsewhere on the page closes it, and so does a scroll of the page
            # (once the answers picked above have finished, so none re-renders under the taps).
            pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(1500)
            claims = pg.locator('.msg.agent').last.locator('.gq')
            if claims.count():
                g, pop = claims.first, pg.locator('#gq-pop')
                def opened():
                    # mid-screen, clear of the bottom tab bar
                    # on its widest line: a claim that wraps has the paragraph's own text at its box's centre
                    g.evaluate("e => e.scrollIntoView({ block: 'center' })"); pg.wait_for_timeout(400)
                    r = g.evaluate('e => { const r = [...e.getClientRects()].sort((a, b) => b.width - a.width)[0]; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }')
                    pg.touchscreen.tap(r['x'], r['y']); pg.wait_for_timeout(250)
                    return pop.is_visible()
                if opened():
                    hb = pg.locator('.msg.user').last.bounding_box()
                    pg.touchscreen.tap(hb['x'] + 8, hb['y'] + hb['height'] / 2); pg.wait_for_timeout(250)
                    check(pop.is_hidden(), f'{w}px: a tap elsewhere on the page closes a claim\'s source popup')
                    if opened():
                        pg.evaluate('() => window.scrollBy(0, scrollY > 100 ? -60 : 60)'); pg.wait_for_timeout(250)
                        check(pop.is_hidden(), f'{w}px: scrolling the page closes a claim\'s source popup')
                    else: check(False, f'{w}px: a tap on a claim opens its source popup again')
                else: check(False, f'{w}px: a tap on a claim opens its source popup')
        # Beat the Judge: one card height through a whole round (pass on every draft, then the end screen).
        pg.goto(BASE + '#/lab'); pg.wait_for_selector('.btj-card [data-call]'); pg.wait_for_timeout(300)
        card = lambda: round(pg.locator('.btj-card').bounding_box()['height'])
        hs = [card()]
        while pg.locator('.btj-card [data-call]').count():
            pg.locator('.btj-card [data-call="pass"]').click(); pg.wait_for_timeout(200); hs.append(card())
            pg.wait_for_timeout(1200); hs.append(card())
        check(len(hs) > 3 and len(set(hs)) == 1, f'{w}px: the Beat the Judge card keeps one height through a round {sorted(set(hs))}')
        check(not errors, f'{w}px: no page errors {errors[:2]}')
        pg.close()
    b.close()
print('margins (px): ' + ', '.join(f'{k}: {v}' for k, v in margins.items()))
print('caption over the suggestions (px from its text): ' + ', '.join(f'{k}: {v}' for k, v in cap_gaps.items()))
print('footer: closest targets (px): ' + ', '.join(f'{k}: {v}' for k, v in foot_gaps.items()))
print('axis spread (px): ' + ', '.join(f'{k}: {v}' for k, v in axes.items()))
sys.exit(1 if failures else 0)
