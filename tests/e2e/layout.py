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

The right panel before any question ("Every answer is fact-checked": the map, the judge's four checks and the proof
line, with the Watch card under the checks), at 1440×900, 1280×720, 1024×768, 900×700, 899×700, 390×844 and 360×740: no tabs until there's a run; the map's
four boxes on one row inside the panel (no wrap at 360 px); on desktop the page never scrolls and the panel fits without
scrolling, giving way in order on a short one (tighter spacing, then no captions, then no links row, then no day-job
line; a sweep of shorter panels at 1280 px exercises each step); at 1440×900 and 1280×720 the heading, the map, the 4
checks, the Watch card and the proof line ("N of M planted lies got through", N and M from data/system_card.json) are all
in view, and so is the whole chat pane; on phones nothing is hidden and every map target is 44 px tall; a
"·" in its links row shows only between links on one line. The outcome lines sit in the header on desktop, two columns.
After an answer the tabs are back and the panes fill the rest of the view. On phones the panel ends within 24 px of the
map's links. With the API down (its offline note in the chat pane) at 1280×720 the Watch card is still in view.

Header (desktop, every route, 1280 and 1440 px): GitHub and LinkedIn as 44 px logo buttons (aria-label and title), then
Résumé and Email Peter, all one height and on the name's row, nothing under them. Phones keep name + Email Peter, and
GitHub, LinkedIn and the résumé are in the Ask page's hero card.

Wide screens (1920×1080, 2560×1440): the frame is at most 1600 px wide, centered (equal margins ±2 px), and the page
doesn't scroll.

After a chip (desktop): the answer area (the chat's messages region) is at least 450 px tall at 1440×900; at 1280×720
the answer card's right edge and, scrolled to its end, its meta line sit inside the pane's padding. The one-row chips
fade at the right while there are more chips that way, and at the left once scrolled; the Watch card is a pill at the
end of the row.

The rail's current item (1440 and 390 px) is marked by a straight 3 px bar clear of its rounded corners (left on
desktop, bottom on phones), never an inset border that curves into a bracket.

Pages (Judge Lab, Résumé, Timeline, System card) at 1440, 1280 and 2560 px: the page card's left edge is Ask's content
edge (±2 px), and it keeps its 880 px max width.

Claim popups on phones: a tap on another part of the page, or a scroll, closes a claim's source popup.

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
  const p = document.querySelector('#site-map .sm-links');
  if (!p || !p.offsetParent) return { ok: false, missing: true };
  const bad = [...p.querySelectorAll('.sm-dot')].filter(s => {
    const wrapped = s.nextElementSibling.getBoundingClientRect().top > s.previousElementSibling.getBoundingClientRect().top + 2;
    return (getComputedStyle(s).visibility === 'hidden') !== wrapped;
  });
  return { ok: !bad.length, bad: bad.length };
}"""

# The right panel before any question ("Every answer is fact-checked", js/site-map.js): the map's four boxes on one row,
# nothing past the panel. Desktop: the page never scrolls and the panel fits without scrolling, giving way one step at a
# time on a short one (tighter spacing, then no captions, then no links row, then no day-job line), and only as far as
# it must. Where even the checks above them overflow the panel (900 × 700), every step is taken and the rest is in the
# panel's scroll. Phones: every map target is 44 px tall.
FIT_STEPS = ['sm-fit-tight', 'sm-fit-caps', 'sm-fit-links', 'sm-fit-job']
MAP = """() => {
  const runs = document.getElementById('runs'), empty = document.getElementById('empty'), map = document.querySelector('#site-map .site-map');
  if (!map) return null;
  const rb = runs.getBoundingClientRect(), boxes = [...map.querySelectorAll('.sm-box')].map(b => b.getBoundingClientRect());
  const shown = [...map.querySelectorAll('.sm-h, .sm-flow, .sm-cap, .sm-checks, .sm-cta-slot .eval-cta, .sm-proof, .sm-job, .sm-links')].filter(e => e.getClientRects().length);
  const bottom = Math.max(...shown.map(e => e.getBoundingClientRect().bottom));
  const targets = [...map.querySelectorAll('a[href], button')].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height * 10) / 10);
  return { steps: FIT.filter(c => empty.classList.contains(c)), rows: new Set(boxes.map(b => Math.round(b.top))).size, n: boxes.length,
           inside: boxes.every(b => b.left >= rb.left - 0.5 && b.right <= rb.right + 0.5), bottom: Math.round(bottom), panel: Math.round(rb.bottom),
           fits: bottom <= rb.bottom + 0.5 && runs.scrollTop === 0, reach: runs.scrollHeight >= bottom - rb.top + runs.scrollTop - 0.5,
           page: document.scrollingElement.scrollHeight - innerHeight, wide: document.documentElement.scrollWidth, targets,
           under: Math.round(document.querySelector('.pane.trace').getBoundingClientRect().bottom - map.querySelector('.sm-links').getBoundingClientRect().bottom),
           tabs: !!document.querySelector('.pane.trace .pane-head')?.getClientRects().length, view: Math.round(document.getElementById('view-ask').getBoundingClientRect().bottom) };
}""".replace('FIT.', json.dumps(FIT_STEPS) + '.')
# Desktop: the Ask panes and the view they sit in (after a first answer the panes fill the rest of the view, under the
# outcome lines), and whether the tabs show.
PANES = """() => { const p = document.querySelector('.view-ask > .panes').getBoundingClientRect(), v = document.getElementById('view-ask').getBoundingClientRect();
  return { bottom: Math.round(p.bottom), view: Math.round(v.bottom), top: Math.round(p.top), wins: Math.round(document.querySelector('.view-ask > .pstrip-m').getBoundingClientRect().bottom),
           tabs: !!document.querySelector('.pane.trace .pane-head')?.getClientRects().length, page: document.scrollingElement.scrollHeight - innerHeight }; }"""
# Desktop, before any question: what must be in view (the panel's heading, map, checks, Watch card and proof line, and
# the whole chat pane), the room left under the lower of the two panes' content, and the outcome lines' columns.
FOLD = """() => { const r = s => document.querySelector(s)?.getBoundingClientRect();
  const v = r('#view-ask'), chat = document.querySelector('.pane.chat'), cta = r('#eval-cta'), c = chat.getBoundingClientRect();
  const inView = e => e && e.top >= v.top - 0.5 && e.bottom <= v.bottom + 0.5 && e.height > 0;
  const parts = ['#site-map .sm-h', '#site-map .sm-flow', '#site-map .sm-checks', '#site-map .sm-cta-slot #eval-cta', '#site-map .sm-proof'].map(s => [s, inView(r(s))]);
  const t = r('.ask-top');
  const items = [...document.querySelectorAll('.view-ask > .pstrip-m .pstrip-items li')].map(li => li.getBoundingClientRect());
  return { parts, checks: [...document.querySelectorAll('#site-map .sm-checks li')].map(li => li.innerText.replace(/^✓\\s*/, '').trim()),
           proof: document.querySelector('#site-map .sm-proof')?.innerText.trim(), chat: inView(t) && t.bottom <= c.bottom + 0.5 && chat.scrollTop === 0,
           room: Math.round(v.bottom - Math.max(t.bottom, r('#site-map .sm-links').bottom)), page: document.scrollingElement.scrollHeight - innerHeight,
           cols: new Set(items.map(b => Math.round(b.left))).size, rows: new Set(items.map(b => Math.round(b.top))).size, n: items.length,
           winsAbove: Math.round(r('.view-ask > .pstrip-m').bottom) <= Math.round(r('.view-ask > .panes').top) };
}"""
# With the offline note in the chat pane: the Watch card, in the judge panel, still in view.
REACH = """() => { const v = document.getElementById('view-ask').getBoundingClientRect(), b = document.getElementById('eval-cta').getBoundingClientRect();
  return { inView: b.top >= v.top - 0.5 && b.bottom <= v.bottom + 0.5 && b.height > 0, inPanel: !!document.getElementById('eval-cta').closest('#empty .sm-cta-slot'),
           page: document.scrollingElement.scrollHeight - innerHeight }; }"""
# Desktop header: the actions on the name's row, each one height, nothing under them; the logo buttons' names.
HEADER = """() => { const r = e => e.getBoundingClientRect(), name = r(document.querySelector('.name-main'));
  const acts = [...document.querySelectorAll('.head-r > *')].filter(e => e.getClientRects().length);
  const bs = acts.map(r), icons = [...document.querySelectorAll('.head-r .btn-icon')];
  return { labels: acts.map(e => e.getAttribute('aria-label') || e.innerText.trim()), heights: [...new Set(bs.map(b => Math.round(b.height)))],
           row: Math.max(...bs.map(b => Math.abs((b.top + b.bottom) / 2 - (name.top + name.bottom) / 2))) <= 4,
           under: [...document.querySelectorAll('.head *')].some(e => e.getClientRects().length && e.matches('a, button') && r(e).top >= Math.max(...bs.map(b => b.bottom)) - 0.5),
           icons: icons.map(e => [e.getAttribute('aria-label'), e.title, Math.round(r(e).width), Math.round(r(e).height), !!e.querySelector('svg path'), e.target, e.href]) }; }"""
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

def map_fit(b):
    card = None
    for w, h in [(1440, 900), (1280, 720), (1024, 768), (900, 700), (899, 700), (390, 844), (360, 740)]:
        kw = dict(viewport={'width': w, 'height': h})
        if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = b.new_page(**kw)
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', api_up)
        pg.goto(BASE + '#/'); pg.wait_for_selector('#site-map .sm-proof'); pg.wait_for_selector('.view-ask > .pstrip-m .pstrip-items', state='attached')
        pg.wait_for_selector('#eval-cta[data-slug]')
        pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(600)
        card = card or pg.evaluate("fetch('data/system_card.json').then(r => r.json())")
        m = pg.evaluate(MAP)
        tag = f'{w}×{h} map'
        check(m['n'] == 4 and m['rows'] == 1 and m['inside'] and m['wide'] <= w, f'{tag}: the four boxes on one row, inside the panel ({m["rows"]} rows, page {m["wide"]} px)')
        check(not m['tabs'], f'{tag}: no Trace / Transcript / Judge report tabs before any run')
        if (w, h) in [(1440, 900), (1280, 720)]:
            fo = pg.evaluate(FOLD)
            lead = card['headline']['lead']
            check(all(ok for _, ok in fo['parts']) and fo['page'] <= 0, f'{tag}: "Every answer is fact-checked", the map, the checks, the Watch card and the proof line are all in view, the page unscrolled {fo["parts"]}')
            check(fo['checks'] == [c['text'] for c in card['judge']['checks']] and len(fo['checks']) == 4, f'{tag}: the judge\'s 4 checks, one line each, from the card {fo["checks"]}')
            check(fo['proof'] == f'{lead["escaped"]} of {lead["runs"]} planted lies got through · System card →', f'{tag}: the proof line, its numbers from data/system_card.json ({fo["proof"]!r})')
            check(fo['chat'], f'{tag}: the whole chat pane shows, nothing cut off ({fo["room"]} px to spare under the panes\' content)')
            check(fo['n'] == 4 and fo['cols'] == 2 and fo['rows'] == 2 and fo['winsAbove'], f'{tag}: the 4 outcome lines in the header, 2 columns × 2 rows, above the panes {fo}')
        if w >= 900:
            check(m['page'] <= 0, f'{tag}: the page itself never scrolls ({m["page"]} px over)')
            check(m['steps'] == FIT_STEPS[:len(m['steps'])], f'{tag}: the map gives way in order {m["steps"]}')
            if h >= 720:
                check(m['fits'], f'{tag}: the map fits the panel without scrolling it (bottom {m["bottom"]} px, panel {m["panel"]} px; {m["steps"]})')
            else:
                check(m['fits'] or (m['steps'] == FIT_STEPS and m['reach']), f'{tag}: the map fits, or with every step taken is in the panel\'s scroll ({m["steps"]})')
            if w in (1440, 1280): check(m['steps'] == [], f'{tag}: a tall panel shows the whole map, captions and links ({m["steps"]})')
        else:
            check(m['steps'] == [] and min(m['targets']) >= 43.5, f'{tag}: nothing hidden on a phone, and every map target is 44 px tall {m["targets"]}')
            check(0 <= m['under'] <= 24, f'{tag}: the panel ends close under the map\'s links ({m["under"]} px)')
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
        if (w, h) == (1280, 720):
            # The API down: the chat pane's offline note makes it taller; the Watch card, in the judge panel, stays in view.
            off = b.new_page(viewport={'width': w, 'height': h})
            off.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
            off.goto(BASE + '#/'); off.wait_for_selector('#eval-cta[data-slug]'); off.wait_for_function("() => document.body.classList.contains('api-offline')")
            off.wait_for_function("() => document.fonts.status === 'loaded'"); off.wait_for_timeout(400)
            r = off.evaluate(REACH)
            check(r['page'] <= 0 and r['inView'] and r['inPanel'], f'{tag}, API down: the Watch card is still in view, in the judge panel {r}')
            off.close()
        if (w, h) == (1440, 900):
            # After an answer the tabs are back and the panes fill the rest of the view, under the outcome lines.
            pg.locator('.chip').first.click()
            pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(400)
            a = pg.evaluate(PANES)
            check(a['tabs'] and abs(a['bottom'] - a['view']) <= 1 and a['top'] >= a['wins'] and a['page'] <= 0, f'{tag}: after an answer the tabs are back and the panes fill the rest of the view {a}')
            check(pg.locator('#tab-trace').get_attribute('aria-selected') == 'true' and pg.locator('#runs .run').count() >= 1, f'{tag}: the Trace tab shows the run, as before')
            pg.wait_for_function("() => document.body.classList.contains('chips-compact')"); pg.wait_for_timeout(600)
            an = pg.evaluate(ANSWER)
            check(an['area'] >= 450, f'{tag}: after a chip the answer gets at least 450 px ({an["area"]} px)')
            check(an['pill'], f'{tag}: the Watch card is a pill at the end of the chips\' row')
            check(not an['overflow'] or (an['fadeR'] and 'gradient' in an['mask']), f'{tag}: a chip row that runs past its end fades there, so the cut chip reads as scrollable {an}')
            pg.evaluate("() => document.querySelector('#chips').scrollBy({ left: 400 })"); pg.wait_for_timeout(700)
            fl = pg.evaluate("() => document.querySelector('#chips').classList.contains('fade-l')")
            check(not an['overflow'] or fl, f'{tag}: scrolled, the row fades at its left end too')
        if (w, h) == (1280, 720):
            pg.set_viewport_size({'width': 1280, 'height': 720}); pg.wait_for_timeout(300)
            pg.locator('.chip').first.click()
            pg.wait_for_function("() => document.body.classList.contains('chips-compact') && !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(800)
            an = pg.evaluate(ANSWER)
            check(an['cardRight'] <= an['innerRight'] + 0.5 and an['cardLeft'] >= an['innerLeft'] - 0.5 and an['metaRight'] <= an['cardRight'] and an['metaBottom'] <= an['visBottom'] + 0.5,
                  f'{tag}: after a chip the answer card and, scrolled to the end, its meta line sit inside the pane\'s padding {an}')
        check(not errors, f'{tag}: no page errors {errors[:2]}')
        pg.close()

def pages(b):
    # The page cards start where Ask's content starts (no jump between tabs) and keep their readable max width.
    for w, h in [(1440, 900), (1280, 720), (2560, 1440)]:
        pg = b.new_page(viewport={'width': w, 'height': h})
        pg.route('**/api/**', api_up)
        pg.goto(BASE + '#/'); pg.wait_for_selector('.view-ask > .panes'); pg.wait_for_timeout(300)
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
        pg.goto(BASE + '#/'); pg.wait_for_selector('#eval-cta[data-slug]'); pg.wait_for_timeout(400)
        v = pg.evaluate(FOLD)
        check(all(ok for _, ok in v['parts']), f'{w}×{h}: the judge panel and its Watch card are in view {v["parts"]}')
        pg.close()

with sync_playwright() as p:
    b = p.chromium.launch()
    wide(b)
    pages(b)
    nav(b)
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
                hd = pg.evaluate(HEADER)
                gh = ['GitHub', 'GitHub', 44, 44, True, '_blank', 'https://github.com/jinllllll']
                li = ['LinkedIn', 'LinkedIn', 44, 44, True, '_blank', 'https://www.linkedin.com/in/peter-jin-410a00200/']
                check(hd['labels'] == ['GitHub', 'LinkedIn', 'Résumé', 'Email Peter'] and hd['heights'] == [44] and hd['row'] and not hd['under'] and hd['icons'] == [gh, li],
                      f'{tag}: the header actions are GitHub and LinkedIn logos, Résumé and Email Peter, all 44 px, on the name\'s row, nothing under them {hd}')
        pg.goto(BASE + '#/'); pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(400)
        if w >= 900:
            # A logo button focused from the keyboard shows the focus ring.
            pg.locator('.head-r .btn-icon').first.focus(); pg.keyboard.press('Shift+Tab'); pg.keyboard.press('Tab')
            ring = pg.evaluate("() => { const e = document.activeElement, s = getComputedStyle(e); return [e.getAttribute('aria-label'), s.outlineStyle, s.outlineWidth, e.matches(':focus-visible')]; }")
            check(ring[0] == 'GitHub' and ring[1] == 'solid' and ring[2] != '0px' and ring[3], f'{w}px: the GitHub logo button shows a focus ring from the keyboard {ring}')
            pads = pg.evaluate(RAIL_PADS)
            check(len(pads) == 5 and all(min(x['left'], x['right']) >= 8 for x in pads), f'{w}px: every rail label has 8 px or more on each side inside its item {pads}')
        if w < 900:
            # GitHub, LinkedIn and the résumé stay reachable on a phone: in the Ask page's hero card where the header hides them.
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
sys.exit(1 if failures else 0)
