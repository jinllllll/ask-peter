"""E2E: "How this site works" (js/site-map.js, data/site_map.json), on the built site with the production CSP, every /api
call mocked or refused: no model call, and a spy on /api/ask proves no box ever makes one.

- Ask, desktop: the map is behind "See how" (in the footer), at the end of the intro column, with no judge pane before any question: its heading
  "Every answer is fact-checked", four larger boxes in flow order (You → Agent → Judge ✓ gate → Answer), at least 52 px tall with 16 px
  labels, with their captions, the Judge's caption the System card's generated headline.short ("0 of 136 got through")
  and its tooltip headline.lead with the eval date, the judge's four checks, the proof line ("… planted lies got through
  · System card →"), the day-job line and the links row (Fit check → · Incidents →).
- Keyboard order follows the flow: the four boxes left to right, then the proof line's System card link, then the
  links (the Watch card isn't in it: it has one place, under the suggested questions).
- You focuses the Ask box. With no run, Agent, Judge and Answer replay the recorded "What is Peter building now?" chip
  run (its chip becomes the current one) with no /api/ask request; Agent opens the Trace tab and Judge the Judge
  report (complete while the trace still replays), each with focus on that tab's panel; Answer lands on the released
  answer in the chat, not the replaying trace: the chips take their one row, and the answer card opens at the top of
  the chat, focused and briefly outlined, with the Trace tab as it was. Repeated clicks (three at once, and again from
  the System card while it plays) never restart or add a run.
- Links: Fit check opens #/fit, Incidents the Judge Lab with the incident log open and on screen, the proof line's System
  card #/system-card.
- The System card opens with the same map (no link to itself) and the "Around it" line, word for word, above its
  headline; its boxes open the Ask page and the run there.
- Phones (390 px): Agent from "See how" focuses the trace panel and brings it on screen. At 390 and
  360 px the Judge caption is at most two lines and never breaks mid-number, and the boxes keep 14 px labels.
- The small ▶ "replay" marks show from 600 px up where they fit (not 900-1199 px), never on phones, and never make a
  box wrap.
- Quiet fallbacks: a malformed site_map.json (bad JSON, or JSON off the schema) leaves "See how" a quiet "System card →"
  link and the trace pane its old one-line empty state (the Watch card in the column, after the chips), and no map on
  the System card; a recording or the chips' index that can't load leaves a quiet message.
- One soft pulse along the boxes per session, starting at least 600 ms after the map shows (opened by "See how") and over within 1.2 s;
  none on reload or another page in the same session, and none under prefers-reduced-motion.
- No page errors or CSP violations anywhere.

    SITE_DIR=/tmp/site python tests/e2e/site_map.py
    SHOTS=/tmp/shots SITE_DIR=/tmp/site python tests/e2e/site_map.py     # also saves screenshots
"""
import functools, http.server, json, os, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SITE = os.environ.get('SITE_DIR') or ROOT
SHOTS = os.environ.get('SHOTS')
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

def serve():
    headers = json.load(open(os.path.join(ROOT, 'staticwebapp.config.json'), encoding='utf-8'))['globalHeaders']
    class H(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json'}
        def end_headers(self):
            for k, v in headers.items():
                if k != 'Strict-Transport-Security': self.send_header(k, v.replace('; upgrade-insecure-requests', ''))
            super().end_headers()
        def log_message(self, *a): pass
    class S(http.server.ThreadingHTTPServer): request_queue_size = 64   # the page loads ~30 modules at once
    srv = S(('127.0.0.1', 0), functools.partial(H, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

read = lambda *p: json.load(open(os.path.join(SITE, *p), encoding='utf-8'))
CARD = read('data', 'system_card.json')['headline']
CHECKS = read('data', 'system_card.json')['judge']['checks']
MAP = read('data', 'site_map.json')
RUN_Q = next(r['question'] for r in read('data', 'traces', 'index.json')['runs'] if r['id'] == 'run_building_now')
AROUND = ('Fit check: job description → requirements → matched to my record → each row checked. Live agent eval: an AI '
          'interviewer asks, the same agent and gate answer, a goal checker scores each turn (up to 4). Daily canary. '
          'Incidents are written-up postmortems.')
NO_PULSE = "try { sessionStorage.setItem('pj-map-pulse', '1'); } catch {}"
asks, errors = [], []

def page(b, w=1440, h=900, pulse=False, reduced=False, routes=()):
    kw = dict(viewport={'width': w, 'height': h})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    if reduced: kw['reduced_motion'] = 'reduce'
    ctx = b.new_context(**kw)
    if not pulse: ctx.add_init_script(NO_PULSE)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(f'{w}px: {e}'))
    pg.on('console', lambda m: errors.append(f'{w}px: {m.text}') if m.type == 'error' and 'Content Security Policy' in m.text else None)
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.route('**/api/ask', lambda r: (asks.append(r.request.url), r.fulfill(status=503, content_type='application/json', body='{}')))
    for pat, fn in routes: pg.route(pat, fn)
    return ctx, pg

def open_how(pg, sel='#how-map .sm-box'):
    # (A click before js/ask.js has wired the button does nothing, so it's tried again.)
    pg.wait_for_selector('#see-how')
    for _ in range(20):
        if pg.locator('#see-how').get_attribute('aria-expanded') != 'true': pg.locator('#see-how').click()
        try: pg.wait_for_selector(sel, timeout=1500); return
        except Exception: pass
    pg.wait_for_selector(sel, timeout=1)

def ask_page(pg, base, sel='#how-map .sm-box'):
    # The map on Ask is behind "See how" in the intro column.
    pg.goto(base); pg.wait_for_selector('.chip'); open_how(pg, sel)
    pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(300)

ACTIVE = """() => { const a = document.activeElement; return { tag: a.tagName.toLowerCase(), id: a.id, cls: a.className || '',
  text: (a.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60), run: a.dataset?.run || null }; }"""
box = lambda pg, node, root='#how-map': pg.locator(f'{root} .sm-node[data-node="{node}"] .sm-box')
tab = lambda pg: pg.evaluate("document.querySelector('[role=tab][aria-selected=true]').id")
shot = lambda pg, name: SHOTS and pg.screenshot(path=os.path.join(SHOTS, name))

def content(b, base):
    ctx, pg = page(b)
    ask_page(pg, base)
    m = pg.evaluate("""() => { const s = document.querySelector('#how-map .site-map');
      return { eyebrow: s.querySelector('.sm-h').innerText.trim(), boxes: [...s.querySelectorAll('.sm-box')].map(b => b.innerText.replace(/\\s+/g, ' ').trim()),
        names: [...s.querySelectorAll('.sm-box')].map(b => b.getAttribute('aria-describedby') && document.getElementById(b.getAttribute('aria-describedby')).innerText.trim()),
        caps: [...s.querySelectorAll('.sm-cap')].map(c => c.innerText.trim()), tip: s.querySelector('[data-node=judge] .sm-box').title,
        job: s.querySelector('.sm-job').innerText.trim(), links: s.querySelector('.sm-links').innerText.replace(/\\s+/g, ' ').trim(),
        checks: [...s.querySelectorAll('.sm-checks li')].map(li => li.innerText.replace(/\\s+/g, ' ').trim()), proof: s.querySelector('.sm-proof')?.innerText.replace(/\\s+/g, ' ').trim(),
        under: !document.querySelector('.pane.trace').checkVisibility() && !!s.closest('#how-panel') && !document.body.classList.contains('in-thread'),
        xs: [...s.querySelectorAll('.sm-box')].map(b => Math.round(b.getBoundingClientRect().left)),
        hs: [...s.querySelectorAll('.sm-box')].map(b => Math.round(b.getBoundingClientRect().height * 10) / 10),
        label: [...new Set([...s.querySelectorAll('.sm-label')].map(l => getComputedStyle(l).fontSize))],
        old: document.querySelectorAll('.ask-more, .how-pick').length }; }""")
    check(m['eyebrow'] == 'Every answer is fact-checked', f'Ask: "See how" opens on "Every answer is fact-checked" ({m["eyebrow"]!r})')
    check(m['boxes'] == ['You', 'Agent', 'Judge ✓ gate', 'Answer'] and m['xs'] == sorted(m['xs']), f'Ask: four boxes, left to right in flow order {m["boxes"]}')
    check(min(m['hs']) >= 52 and m['label'] == ['16px'], f'Ask: the larger boxes, at least 52 px tall with 16 px labels {m["hs"]} {m["label"]}')
    check(m['caps'] == ['Ask', 'My record', CARD['short'], 'What you see'] and m['names'] == m['caps'],
          f'Ask: each box\'s caption under it (and as its description), the Judge\'s from headline.short {m["caps"]}')
    check(CARD['lead']['text'] in m['tip'] and CARD['ran'] in m['tip'], f'Ask: the Judge\'s tooltip is headline.lead with its eval date ({m["tip"]!r})')
    check(m['job'] == 'My day job in miniature: evaluate agents, gate what ships.', f'Ask: the day-job line ({m["job"]!r})')
    check(m['links'] == 'Fit check → · Incidents →', f'Ask: the links row ({m["links"]!r})')
    lead = CARD['lead']
    check(m['checks'] == [f'✓ {c["text"]}' for c in CHECKS] and m['proof'] == f'{lead["escaped"]} of {lead["runs"]} planted lies got through · System card →',
          f'Ask: the judge\'s 4 checks and the proof line, from the card {m["checks"]} {m["proof"]!r}')
    check(m['under'] and m['old'] == 0, 'Ask: the map is in the intro column\'s "See how" panel, with no judge pane before any run')
    # Keyboard: the boxes, then the links, in flow order.
    norm = lambda s: ' '.join(s.replace('→', '').replace('✓', '').split())
    box(pg, 'you').focus()
    order = [norm(pg.evaluate(ACTIVE)['text'])]
    for _ in range(6): pg.keyboard.press('Tab'); order.append(norm(pg.evaluate(ACTIVE)['text']))
    check(order == ['You', 'Agent', 'Judge gate', 'Answer', 'System card', 'Fit check', 'Incidents'],
          f'Ask: Tab follows the flow: the four boxes, the proof line\'s link, then the links (no Watch card in it) {order}')
    box(pg, 'agent').focus(); pg.keyboard.press('Shift+Tab')
    ring = pg.evaluate("() => { const s = getComputedStyle(document.activeElement); return [s.outlineStyle, s.outlineWidth, document.activeElement.matches(':focus-visible')]; }")
    check(ring[0] == 'solid' and ring[1] != '0px' and ring[2], f'Ask: a box focused from the keyboard shows a focus ring {ring}')
    # You: the Ask box.
    box(pg, 'you').click(); pg.wait_for_timeout(200)
    check(pg.evaluate(ACTIVE)['id'] == 'q', 'You: focuses the Ask box')
    pg.evaluate('document.activeElement.blur()'); pg.mouse.move(5, 5); pg.wait_for_timeout(200); shot(pg, 'w-ask-1440x900.png')
    ctx.close()

def agent(b, base):
    ctx, pg = page(b)
    ask_page(pg, base)
    box(pg, 'agent').click()
    pg.wait_for_function("() => document.activeElement?.id === 'runs'", timeout=10000)
    a = pg.evaluate("""() => ({ runs: document.querySelectorAll('#runs .run').length, q: document.querySelector('#runs .run .run-q')?.innerText.trim(),
      chip: document.querySelector('.chip[aria-current]')?.innerText.trim(), empty: !!document.getElementById('empty'),
      label: document.getElementById(document.activeElement.getAttribute('aria-labelledby'))?.innerText.trim(), role: document.activeElement.getAttribute('role') })""")
    check(a['runs'] == 1 and a['q'] == RUN_Q and a['chip'] == RUN_Q and not a['empty'],
          f'Agent, no run: replays the recorded "{RUN_Q}" chip run in place of the empty state {a}')
    check(tab(pg) == 'tab-trace' and a['role'] == 'tabpanel' and a['label'] == 'Trace', f'Agent: the Trace tab, with focus on its labelled panel {a}')
    pg.wait_for_selector('#runs .run .step:not(.pending)', timeout=10000); pg.wait_for_timeout(1500)
    shot(pg, 'w-agent-click-1440.png')
    # Three clicks at once on a fresh page: one run.
    ctx.close()
    ctx, pg = page(b)
    ask_page(pg, base)
    pg.evaluate("() => { const b = document.querySelector('#how-map .sm-node[data-node=agent] .sm-box'); b.click(); b.click(); b.click(); }")
    pg.wait_for_function("() => document.activeElement?.id === 'runs'", timeout=10000); pg.wait_for_timeout(800)
    n = pg.evaluate("() => [document.querySelectorAll('#runs .run').length, document.querySelectorAll('.msg.user').length]")
    check(n == [1, 1], f'Agent clicked three times at once: one run, one question {n}')
    ctx.close()

def judge(b, base):
    ctx, pg = page(b)
    ask_page(pg, base)
    box(pg, 'judge').click()
    pg.wait_for_function("() => document.activeElement?.id === 'calibration'", timeout=10000)
    j = pg.evaluate("""() => ({ checks: document.querySelectorAll('#calibration .jr-check').length, replaying: !!document.querySelector('#runs .run:not(.done)'),
      label: document.getElementById(document.activeElement.getAttribute('aria-labelledby'))?.innerText.trim(), q: document.querySelector('#calibration .run-q')?.innerText.trim() })""")
    check(tab(pg) == 'tab-calibration' and j['label'] == 'Judge report', f'Judge, no run: the Judge report tab, with focus on its labelled panel {j}')
    check(j['checks'] >= 3 and j['q'] == RUN_Q and j['replaying'], f'Judge: the report is complete as soon as the recording loads, while the trace still replays {j}')
    ctx.close()

def answer(b, base):
    ctx, pg = page(b)
    ask_page(pg, base)
    box(pg, 'answer').click()
    pg.wait_for_function("() => document.activeElement?.matches('.msg.agent')", timeout=10000)
    # The answer card itself, not the trace: its top near the top of the chat and on screen, outlined and focused; the
    # trace replays beside it, unfocused, on the Trace tab as it was.
    s = pg.evaluate("""() => { const m = document.activeElement, r = m.getBoundingClientRect(), box = document.getElementById('messages').getBoundingClientRect(), o = getComputedStyle(m);
      return { lit: m.classList.contains('is-spotlit'), outline: o.outlineStyle, body: m.querySelector('.body').innerText.trim().slice(0, 80), onScreen: r.top >= box.top - 1 && r.top < box.bottom,
               top: Math.round(r.top - box.top), inView: r.top >= 0 && r.top < innerHeight - 250, room: Math.round(box.bottom - r.top), inTrace: !!m.closest('.pane.trace'),
               released: m.querySelector('.who-tag .verdict-tag')?.innerText.trim() || '', compact: document.body.classList.contains('chips-compact'),
               end: (c => c.scrollTop >= c.scrollHeight - c.clientHeight - 1)(document.getElementById('messages')) }; }""")
    check(s['lit'] and s['outline'] == 'solid' and s['onScreen'] and not s['inTrace'], f'Answer, no run: the answer in the chat is focused, on screen and outlined {s}')
    check((s['top'] <= 20 or s['end']) and s['inView'] and s['room'] >= 220 and s['compact'],
          f'Answer: the card opens at the top of the chat, or the chat is scrolled as far as it goes (chips in their one row), with room for the answer under it ({s["top"]} px from the chat top, {s["room"]} px of room)')
    check(len(s['body']) > 40 and 'thinking' not in s['body'] and s['released'].startswith('✓'), f'Answer: it is the released answer of the recorded run ({s["released"]}: {s["body"][:40]!r}…)')
    check(tab(pg) == 'tab-trace', f'Answer: doesn\'t open Transcript ({tab(pg)})')
    shot(pg, 'w-answer-click-1440.png')
    pg.wait_for_timeout(2300)
    check(not pg.evaluate("document.querySelector('.msg.agent').classList.contains('is-spotlit')"), 'Answer: the outline is brief (gone after 2 s)')
    ctx.close()

def links(b, base):
    ctx, pg = page(b)
    for label, want, sel in [('Fit check', '#/fit', '#view-fit'), ('Incidents', '#/lab', '#view-lab'), ('System card', '#/system-card', '#view-system-card')]:
        ask_page(pg, base)
        pg.locator('#how-map :is(.sm-links, .sm-proof) a', has_text=label).click()
        pg.wait_for_function(f"() => location.hash === '{want}' && !document.querySelector('{sel}').hidden", timeout=5000)
        ok = True
        if label == 'Incidents':
            try:
                pg.wait_for_function("""() => { const e = document.getElementById('incident-log'); if (!e || !e.closest('details').open) return false;
                  const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.top < innerHeight && document.activeElement === e; }""", timeout=6000)
            except Exception:
                ok = False
                print(pg.evaluate("""() => { const e = document.getElementById('incident-log'), r = e.getBoundingClientRect();
                  return { open: e.closest('details').open, top: r.top, active: document.activeElement.id || document.activeElement.tagName }; }"""))
        check(ok, f'"{label} →" opens {want}{" with the incident log open, on screen and focused" if label == "Incidents" else ""}')
    ctx.close()

def system_card(b, base):
    ctx, pg = page(b)
    pg.goto(base + '#/system-card'); pg.wait_for_selector('#sc-map .sm-box'); pg.wait_for_timeout(300)
    s = pg.evaluate("""() => { const m = document.querySelector('#sc-map');
      return { first: document.querySelector('#system-card').firstElementChild === m, before: !!(m.compareDocumentPosition(document.querySelector('.sc-headline')) & 4),
        boxes: m.querySelectorAll('.sm-box').length, cap: m.querySelector('[data-node=judge] .sm-cap')?.innerText.trim(),
        around: m.querySelector('.sm-around')?.innerText.replace(/^Around it:\\s*/, '').trim(), links: [...m.querySelectorAll('.sm-links a')].map(a => a.getAttribute('href')) }; }""")
    check(s['first'] and s['before'] and s['boxes'] == 4 and s['cap'] == CARD['short'], f'System card: the same four-box map at the top, above the headline {s}')
    check(s['around'] == AROUND, f'System card: the "Around it" line, word for word ({s["around"]!r})')
    check(s['links'] == ['#/fit', '#/lab'], f'System card: the links row without a link to itself {s["links"]}')
    shot(pg, 'w-syscard-top-1440.png')
    # Its Agent box opens Ask and replays the run; again while it plays, from the System card, it doesn't restart.
    box(pg, 'agent', '#sc-map').click()
    pg.wait_for_function("() => document.body.dataset.route === 'ask' && document.activeElement?.id === 'runs'", timeout=10000)
    first = pg.evaluate("document.querySelector('#runs .run').id")
    pg.evaluate("location.hash = '#/system-card'"); pg.wait_for_selector('#sc-map .sm-box')
    box(pg, 'agent', '#sc-map').click()
    pg.wait_for_function("() => document.body.dataset.route === 'ask' && document.activeElement?.id === 'runs'", timeout=10000); pg.wait_for_timeout(300)
    again = pg.evaluate("() => [[...document.querySelectorAll('#runs .run')].map(r => r.id), document.querySelectorAll('.msg.user').length, document.querySelector('#runs .run.is-selected')?.id]")
    check(again == [[first], 1, first], f'System card → Agent while the run plays: the same run, not restarted {again}')
    pg.evaluate("location.hash = '#/system-card'"); pg.wait_for_selector('#sc-map .sm-box')
    box(pg, 'you', '#sc-map').click()
    pg.wait_for_function("() => document.body.dataset.route === 'ask' && document.activeElement?.id === 'q'", timeout=5000)
    check(True, 'System card → You: the Ask page with the Ask box focused')
    ctx.close()

def phone(b, base):
    for node, want in [('agent', 'runs'), ('answer', None)]:
        ctx, pg = page(b, 390, 844)
        ask_page(pg, base)
        box(pg, node).scroll_into_view_if_needed(); box(pg, node).tap()
        if want:
            pg.wait_for_function(f"() => document.activeElement?.id === '{want}'", timeout=10000); pg.wait_for_timeout(1200)
            top = pg.evaluate("document.querySelector('.pane.trace').getBoundingClientRect().top")
            check(-2 <= top < 200, f'390px Agent: the trace panel is focused and brought on screen (top {top:.0f} px)')
        else:
            pg.wait_for_function("() => document.activeElement?.matches('.msg.agent')", timeout=10000); pg.wait_for_timeout(1200)
            r = pg.evaluate("() => { const r = document.activeElement.getBoundingClientRect(); return [r.top, innerHeight]; }")
            check(0 <= r[0] < r[1] * 0.6, f'390px Answer: the answer is focused and on screen (top {r[0]:.0f} px)')
        ctx.close()

def marks(b, base):
    # The ▶ "replay" marks show from 600 px up wherever they fit (not on 900-1199 px desktops, where the map shares the
    # width with the chat) and never on phones; where they show, every box is one line: the labels aren't crowded.
    for w, h, want in [(1440, 900, True), (1280, 800, True), (1200, 800, True), (1199, 800, False), (1024, 768, False), (900, 700, False),
                       (899, 700, True), (600, 800, True), (599, 800, False), (390, 844, False), (360, 740, False)]:
        ctx, pg = page(b, w, h)
        ask_page(pg, base)
        m = pg.evaluate("""() => { const bs = [...document.querySelectorAll('#how-map .sm-box')];
          return { shown: bs.map(b => getComputedStyle(b.querySelector('.sm-go')).display !== 'none'), hs: bs.map(b => Math.round(b.getBoundingClientRect().height * 10) / 10) }; }""")
        check(len(m['shown']) == 4 and all(x == want for x in m['shown']), f'{w}px: the ▶ marks are {"shown" if want else "hidden"} ({m["shown"]})')
        if want: check(max(m['hs']) <= (52.5 if w >= 900 else 44.5), f'{w}px: with the marks, every box stays one line ({52 if w >= 900 else 44} px) {m["hs"]}')
        ctx.close()

def caption(b, base):
    # The Judge's caption ("0 of 136 got through") on phones: at most two lines, never broken mid-number.
    for w, h in [(390, 844), (360, 740)]:
        ctx, pg = page(b, w, h)
        ask_page(pg, base)
        c = pg.evaluate("""() => { const cap = document.querySelector('#how-map [data-node=judge] .sm-cap'), nb = cap.querySelector('.sm-nb'), r = document.createRange();
          r.selectNodeContents(cap);
          return { text: cap.innerText.replace(/\\s+/g, ' ').trim(), lines: new Set([...r.getClientRects()].map(x => Math.round(x.top))).size, nb: nb?.textContent, nbRects: nb ? nb.getClientRects().length : 0,
                   inside: cap.getBoundingClientRect().right <= document.getElementById('how-panel').getBoundingClientRect().right + 0.5 }; }""")
        check(c['text'] == CARD['short'] and c['lines'] <= 2 and c['nbRects'] == 1 and c['nb'] == ' '.join(CARD['short'].split()[:3]) and c['inside'],
              f'{w}px: the Judge caption is at most two lines, "{c["nb"]}" on one ({c})')
        s = pg.evaluate("""() => [[...document.querySelectorAll('#how-map .sm-box')].map(b => Math.round(b.getBoundingClientRect().height * 10) / 10),
          [...new Set([...document.querySelectorAll('#how-map .sm-label')].map(l => getComputedStyle(l).fontSize))]]""")
        check(min(s[0]) >= 44 and s[1] == ['14px'], f'{w}px: the boxes are at least 44 px tall with 14 px labels {s}')
        ctx.close()

def fallbacks(b, base):
    serve_body = lambda body: (lambda route: route.fulfill(status=200, content_type='application/json', body=body))
    for body, what in [('{"version": 1, "nodes": [', 'bad JSON'), ('{"version": 1, "title": "x", "nodes": [], "links": []}', 'JSON off the schema')]:
        ctx, pg = page(b, routes=[('**/data/site_map.json*', serve_body(body))])
        ask_page(pg, base, '#how-map .sm-fallback')
        t = pg.locator('#how-map').inner_text().strip()
        check(t == 'System card →' and pg.locator('#how-map a[href="#/system-card"]').count() == 1 and pg.locator('.sm-box').count() == 0,
              f'site_map.json with {what}: "See how" shows a quiet link to the System card ({t!r})')
        check(pg.locator('#site-map').inner_text().strip().startswith('Pick a question to see its trace here.'), f'site_map.json with {what}: the trace pane keeps its quiet one-line empty state')
        pg.wait_for_selector('#eval-cta[data-slug]')
        check(pg.locator('#eval-cta-home > #eval-cta').is_visible(), f'site_map.json with {what}: the Watch card stays in the column, after the chips')
        pg.goto(base + '#/system-card'); pg.wait_for_selector('.sc-headline'); pg.wait_for_timeout(500)
        check(pg.locator('#sc-map').inner_html().strip() == '' and pg.locator('#sc-proof .proof-item').count() > 0, f'site_map.json with {what}: the System card shows without the map')
        ctx.close()
    # The recording can't load: the chat says so quietly.
    ctx, pg = page(b, routes=[('**/data/traces/run_building_now.json*', lambda r: r.fulfill(status=404, body='nope'))])
    ask_page(pg, base)
    box(pg, 'agent').click()
    pg.wait_for_function("() => /Couldn't load this recorded run right now/.test(document.getElementById('messages').innerText)", timeout=10000)
    check(True, 'Agent with the recording unreachable: a quiet "Couldn\'t load this recorded run right now." in the chat')
    ctx.close()
    # The chips' index can't load: the map's own status line says so.
    ctx, pg = page(b, routes=[('**/data/traces/index.json*', lambda r: r.fulfill(status=404, body='nope'))])
    pg.goto(base); open_how(pg)
    box(pg, 'judge').click()
    pg.wait_for_function("() => /Couldn't load the recorded run right now/.test(document.querySelector('#how-map .sm-status')?.innerText || '')", timeout=20000)
    check(pg.locator('#runs .run').count() == 0, 'Judge with the chips\' index unreachable: a quiet message under the map, no run started')
    ctx.close()

PULSES = """() => { window.__pulses = []; new MutationObserver(ms => { for (const m of ms) if (m.target.classList?.contains('sm-flow')) {
  const on = m.target.classList.contains('is-pulsing'); if (on !== m.target.__on) { m.target.__on = on; window.__pulses.push([on, performance.now()]); } }
  for (const m of ms) for (const n of m.addedNodes || []) if (n.parentElement?.id === 'how-map' && n.querySelector?.('.sm-flow') && !window.__shown) window.__shown = performance.now(); })
  .observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }); }"""

def pulse(b, base):
    ctx, pg = page(b, pulse=True)
    pg.add_init_script(f'({PULSES})()')
    pg.goto(base); open_how(pg)
    pg.wait_for_function("() => window.__pulses.length >= 1", timeout=5000)
    timing = pg.evaluate("""() => { const b = document.querySelectorAll('#how-map .sm-box'); return [...b].map(x => { const s = getComputedStyle(x);
      return parseFloat(s.animationDelay) + parseFloat(s.animationDuration); }); }""")
    pg.wait_for_timeout(2500)
    p = pg.evaluate('[window.__pulses, window.__shown]')
    starts = [t for on, t in p[0] if on]
    check(len(starts) == 1 and starts[0] - p[1] >= 590, f'pulse: once, at least 600 ms after the map shows ({[round(t - p[1]) for t in starts]} ms)')
    check(max(timing) <= 1.2 and len(timing) == 4 and timing == sorted(timing), f'pulse: You → Agent → Judge → Answer, over within 1.2 s {timing}')
    pg.reload(); open_how(pg); pg.wait_for_timeout(2200)
    pg.evaluate("location.hash = '#/system-card'"); pg.wait_for_selector('#sc-map .sm-box'); pg.wait_for_timeout(2200)
    check(pg.evaluate('window.__pulses.length') == 0, 'pulse: none on reload or on the System card in the same session')
    ctx.close()
    ctx, pg = page(b, pulse=True, reduced=True)
    pg.add_init_script(f'({PULSES})()')
    pg.goto(base); open_how(pg); pg.wait_for_timeout(2500)
    check(pg.evaluate('window.__pulses.length') == 0, 'pulse: none under prefers-reduced-motion')
    ctx.close()

def shots(b, base):
    if not SHOTS: return
    for w, h, name, scroll in [(1024, 768, 'w-ask-1024x768.png', False), (1280, 720, 'w-ask-1280x720.png', False),
                                (390, 844, 'w-ask-390x844.png', False), (390, 844, 'w-ask-390x844-map.png', True), (360, 740, 'w-ask-360x740-map.png', True)]:
        ctx, pg = page(b, w, h)
        ask_page(pg, base)
        if scroll: pg.evaluate("document.querySelector('#how-map').scrollIntoView({ block: 'center' })"); pg.wait_for_timeout(300)
        pg.screenshot(path=os.path.join(SHOTS, name))
        ctx.close()

srv, base = serve()
with sync_playwright() as p:
    b = p.chromium.launch()
    only = os.environ.get('PARTS', '').split(',') if os.environ.get('PARTS') else None
    for part in (content, agent, judge, answer, links, system_card, phone, marks, caption, fallbacks, pulse, shots):
        if only and part.__name__ not in only: continue
        try: part(b, base)
        except Exception as e: check(False, f'{part.__name__}: {type(e).__name__}: {str(e).splitlines()[0]}')
    b.close()
srv.shutdown()
check(not asks, f'no box or link ever called /api/ask ({len(asks)} requests)')
check(not errors, f'no page errors or CSP violations {errors[:3]}')
print(f'\n{len(failures)} failed' if failures else '\nall passed')
sys.exit(1 if failures else 0)
