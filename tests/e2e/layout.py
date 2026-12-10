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

Suggested-question chips (390 and 360 px): before the first question they wrap, every chip fully on screen; after the
first answer they're one row, and a chip past the screen edge is only allowed with a scroll cue (edge fade and
scroll-snap). In that row the first chip in view always starts inside the screen: after the first answer, after
picking chips further along, and after a swipe.

System card (390 px): the headline is a lead (planted claims, unanswerable questions answered), one stat line and the
judge version and run date; the pass rate isn't repeated as a section verdict; a tap on a headline value shows its
question-clustered interval, and a tap on a jargon term (κ) shows what it means without opening the section whose
title holds it.

"How this site works" (the map in the empty Trace tab), at 1440×900, 1280×720, 1024×768, 900×700, 899×700, 390×844 and
360×740: its four boxes on one row inside the panel (no wrap at 360 px); on desktop the page never scrolls and the map
fits the panel, giving way in order on a short one (tighter spacing, then no captions, then no links row, then no
day-job line; a sweep of shorter panels at 1280 px exercises each step); on phones nothing is hidden and every map
target is 44 px tall; a "·" in its links row shows only between links on one line. At 1440×900, before any question,
the panes take only the room they need, so "Built like production" is in view under them; after an answer the panes
fill the view again, the card below it. On phones the Trace tab ends within 24 px of the map's links, and the empty
Judge report tab within 40 px of its last line.

    pip install playwright && python -m playwright install chromium
    BASE=http://127.0.0.1:4280/ python tests/e2e/layout.py
"""
import json, os, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:4280/')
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
  const name = document.querySelector('.name-main');
  const left = ['.head-l .logo-sm', '.name-main', '.name .aka'].map(s => document.querySelector(s)).filter(vis);
  const btns = [...document.querySelectorAll('.head-r > *')].filter(vis);
  const lines = name.getClientRects().length === 1 && name.getBoundingClientRect().height < 1.5 * parseFloat(getComputedStyle(name).fontSize);
  const overlaps = [];
  for (const b of btns) for (const l of left) if (hit(box(b), box(l))) overlaps.push(`${b.textContent.trim().slice(0, 12)} over ${l.className}`);
  const off = btns.filter(b => { const r = box(b); return r.l < 0 || r.r > innerWidth; }).map(b => b.textContent.trim().slice(0, 12));
  return { lines, overlaps, off, buttons: btns.length, wide: document.documentElement.scrollWidth, head: Math.round(document.querySelector('.head').getBoundingClientRect().height) };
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
  return { same: a.top < n.bottom - 4 && a.left >= n.right - 1, n: Math.round(n.top), a: Math.round(a.top) }; }"""

# The first chip in view (the leftmost one that shows at all) starts inside the screen and the row: none is cut off
# on the left.
FIRST_IN_VIEW = """() => {
  const row = document.querySelector('#chips'), r = row.getBoundingClientRect();
  const first = [...row.querySelectorAll('.chip')].map(c => c.getBoundingClientRect()).find(b => b.right > Math.max(0, r.left) + 0.5);
  return { left: first ? Math.round(first.left * 10) / 10 : null, row: Math.round(r.left * 10) / 10, ok: !!first && first.left >= -0.5 && first.left >= r.left - 0.5 };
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
  const p = document.querySelector('#site-map .sm-links');
  if (!p || !p.offsetParent) return { ok: false, missing: true };
  const bad = [...p.querySelectorAll('.sm-dot')].filter(s => {
    const wrapped = s.nextElementSibling.getBoundingClientRect().top > s.previousElementSibling.getBoundingClientRect().top + 2;
    return (getComputedStyle(s).visibility === 'hidden') !== wrapped;
  });
  return { ok: !bad.length, bad: bad.length };
}"""

# The empty Trace tab's map ("How this site works", js/site-map.js): its four boxes on one row, nothing past the panel.
# Desktop: the page never scrolls and the map fits the panel without scrolling it, giving way one step at a time on a
# short panel (tighter spacing, then no captions, then no links row, then no day-job line), and only as far as it
# must. Where even the outcome lines above it overflow the panel (900 × 700), every step is taken and the map is in
# the panel's scroll. Phones: every map target is 44 px tall.
FIT_STEPS = ['sm-fit-tight', 'sm-fit-caps', 'sm-fit-links', 'sm-fit-job']
MAP = """() => {
  const runs = document.getElementById('runs'), empty = document.getElementById('empty'), map = document.querySelector('#site-map .site-map');
  if (!map) return null;
  const rb = runs.getBoundingClientRect(), boxes = [...map.querySelectorAll('.sm-box')].map(b => b.getBoundingClientRect());
  const shown = [...map.querySelectorAll('.sm-h, .sm-flow, .sm-cap, .sm-job, .sm-links')].filter(e => e.getClientRects().length);
  const bottom = Math.max(...shown.map(e => e.getBoundingClientRect().bottom));
  const targets = [...map.querySelectorAll('a[href], button')].map(e => Math.round(e.getBoundingClientRect().height * 10) / 10);
  return { steps: FIT.filter(c => empty.classList.contains(c)), rows: new Set(boxes.map(b => Math.round(b.top))).size, n: boxes.length,
           inside: boxes.every(b => b.left >= rb.left - 0.5 && b.right <= rb.right + 0.5), bottom: Math.round(bottom), panel: Math.round(rb.bottom),
           fits: bottom <= rb.bottom + 0.5 && runs.scrollTop === 0, reach: runs.scrollHeight >= bottom - rb.top + runs.scrollTop - 0.5,
           page: document.scrollingElement.scrollHeight - innerHeight, wide: document.documentElement.scrollWidth, targets,
           under: Math.round(document.querySelector('.pane.trace').getBoundingClientRect().bottom - map.querySelector('.sm-links').getBoundingClientRect().bottom),
           proof: Math.round(document.querySelector('#proof .proof-item')?.getBoundingClientRect().bottom ?? 1e4), view: Math.round(document.getElementById('view-ask').getBoundingClientRect().bottom) };
}""".replace('FIT.', json.dumps(FIT_STEPS) + '.')
# The Judge report tab with no run: the space under its last line, to the bottom of its panel.
JR_EMPTY = """() => { const p = document.querySelector('.pane.trace').getBoundingClientRect(), last = document.querySelector('#calibration .empty > :last-child').getBoundingClientRect();
  return Math.round(p.bottom - last.bottom); }"""
# Desktop: the Ask panes and the view they sit in (after a first answer the panes fill the view, the card below it).
PANES = """() => { const p = document.querySelector('.view-ask > .panes').getBoundingClientRect(), v = document.getElementById('view-ask');
  return { panes: Math.round(p.height), view: v.clientHeight, proof: Math.round(document.getElementById('proof').getBoundingClientRect().top), bottom: Math.round(v.getBoundingClientRect().bottom),
           page: document.scrollingElement.scrollHeight - innerHeight }; }"""
# Phones: the name is the hero (Bebas at 32 px) and Email Peter beside it is the outline button, not solid black.
HERO = """() => { const n = getComputedStyle(document.querySelector('.name-main')), m = document.querySelector('.head-r .btn-mail'), s = getComputedStyle(m);
  return { size: n.fontSize, bg: s.backgroundColor, border: s.borderTopWidth !== '0px' && s.borderTopStyle !== 'none', color: s.color }; }"""

def map_fit(b):
    for w, h in [(1440, 900), (1280, 720), (1024, 768), (900, 700), (899, 700), (390, 844), (360, 740)]:
        kw = dict(viewport={'width': w, 'height': h})
        if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = b.new_page(**kw)
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
        pg.goto(BASE + '#/'); pg.wait_for_selector('#site-map .sm-box'); pg.wait_for_selector('#empty .pstrip-items', state='attached')
        pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(600)
        m = pg.evaluate(MAP)
        tag = f'{w}×{h} map'
        check(m['n'] == 4 and m['rows'] == 1 and m['inside'] and m['wide'] <= w, f'{tag}: the four boxes on one row, inside the panel ({m["rows"]} rows, page {m["wide"]} px)')
        if w >= 900:
            check(m['page'] <= 0, f'{tag}: the page itself never scrolls ({m["page"]} px over)')
            check(m['steps'] == FIT_STEPS[:len(m['steps'])], f'{tag}: the map gives way in order {m["steps"]}')
            if h >= 720:
                check(m['fits'], f'{tag}: the map fits the panel without scrolling it (bottom {m["bottom"]} px, panel {m["panel"]} px; {m["steps"]})')
            else:
                check(m['fits'] or (m['steps'] == FIT_STEPS and m['reach']), f'{tag}: the map fits, or with every step taken is in the panel\'s scroll ({m["steps"]})')
            if w == 1440: check(m['steps'] == [], f'{tag}: a tall panel shows the whole map, captions and links ({m["steps"]})')
            if (w, h) == (1440, 900):
                # Before the first question the panes take only the room they need, so "Built like production" comes
                # into view under them (the page itself still doesn't scroll).
                check(m['proof'] <= m['view'] and m['page'] <= 0, f'{tag}: "Built like production" is in view under the panes, its first line on screen (bottom {m["proof"]} px, view {m["view"]} px)')
        else:
            check(m['steps'] == [] and min(m['targets']) >= 43.5, f'{tag}: nothing hidden on a phone, and every map target is 44 px tall {m["targets"]}')
            check(0 <= m['under'] <= 24, f'{tag}: the Trace tab ends close under the map\'s links ({m["under"]} px)')
            pg.locator('#tab-calibration').click(); pg.wait_for_timeout(300)
            gap = pg.evaluate(JR_EMPTY)
            check(0 <= gap <= 40, f'{tag}: the empty Judge report tab has no tall empty block under its last line ({gap} px)')
            pg.locator('#tab-trace').click(); pg.wait_for_timeout(300)
        if 'sm-fit-links' not in m['steps']:
            sep = pg.evaluate(SEP)
            check(sep['ok'], f'{tag}: a "·" in the links row shows only between links on one line {sep}')
        if w == 1280:
            # Shorter and shorter panels: captions go before the links row, and the map stays on screen until the outcome
            # lines above it fill the panel.
            seen, bad = [], []
            for hh in range(720, 539, -10):
                pg.set_viewport_size({'width': w, 'height': hh}); pg.wait_for_timeout(250)
                m = pg.evaluate(MAP); seen.append((hh, len(m['steps'])))
                if not (m['steps'] == FIT_STEPS[:len(m['steps'])] and m['page'] <= 0 and (m['fits'] or m['steps'] == FIT_STEPS)): bad.append((hh, m['steps'], m['bottom'], m['panel']))
            check(not bad, f'1280 × 720 to 540 px: the map gives way in order and fits, or takes every step {bad}')
            check(any(n >= 3 for _, n in seen) and any(n == 2 for _, n in seen), f'1280 px: on short panels the captions, then the links row, give way {seen}')
            pg.set_viewport_size({'width': w, 'height': 900}); pg.wait_for_timeout(300)
            check(pg.evaluate(MAP)['steps'] == [], '1280×900 map: back to the whole map when the panel grows again')
        if (w, h) == (1440, 900):
            # After an answer the panes fill the view as they always did, the card one scroll below them.
            pg.locator('.chip').first.click()
            pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(400)
            a = pg.evaluate(PANES)
            check(abs(a['panes'] - a['view']) <= 1 and a['proof'] >= a['bottom'] and a['page'] <= 0, f'{tag}: after an answer the panes fill the view, the card below it {a}')
        check(not errors, f'{tag}: no page errors {errors[:2]}')
        pg.close()

with sync_playwright() as p:
    b = p.chromium.launch()
    map_fit(b)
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
        pg.goto(BASE + '#/'); pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(400)
        if w >= 900:
            pads = pg.evaluate(RAIL_PADS)
            check(len(pads) == 5 and all(min(x['left'], x['right']) >= 8 for x in pads), f'{w}px: every rail label has 8 px or more on each side inside its item {pads}')
        if w < 900:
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
sys.exit(1 if failures else 0)
