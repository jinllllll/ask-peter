"""E2E: the Playground (js/playground.js), a preview of Peter's game from the header, on the built site with the
production CSP, every /api call refused and every request outside the site blocked.

- First view (1440×900, 1280×720, 390×844, 375×667, 360×740), at scrollY 0 and before anything scrolls: the header's
  one "Playground" entry (a link to #/playground with its blocks mark, named "Playground: A Little Off Center, a 3D
  physics toy") is wholly in view above the tab bar, and elementFromPoint across its hit shape finds it, not anything
  over it; a click or tap at that spot (not a locator click, which could scroll first) opens the preview. It's an
  outlined pill with no fill, smaller than the Ask box and the interview card, 44 px on phones; the rail keeps 5 items,
  the page doesn't scroll on desktop and the Watch card stays 12 px or more above the tab bar. On desktop it's at the
  top of every page; on a phone, where the header shows the name (other pages, the thread) there's no room beside it,
  so the one visible entry there is a 44 px link in the footer.
- #/playground: Enter opens it within 500 ms; Esc, Close or the backdrop close it back to the page under it (#/, or
  #/timeline when opened there), focus on the entry, the draft kept; Back closes it, Forward reopens it, and opening
  and closing add no history. Loaded straight from the link it opens over Ask, and closing goes to #/ in place, focus
  on the Ask box (its heading on a phone).
- A click before the page's script has loaded (app.js held 3.5 s) still sets #/playground, and the preview opens once
  the script lands.
- Nothing of the game loads with the page: no poster or clip request until the dialog opens (only js/playground.js,
  its code, loads when the page is idle), and never a request to the game's own host.
- The dialog: "A Little Off Center", "Build a skyscraper. Turn on gravity. See if it stands.", a 16:9 frame and
  Play now + Close.
- Play now (PLAYGROUND_LIVE on, as committed) is a link to PLAYGROUND_URL, new tab, rel=noopener, no iframe or embed,
  the only link to the game in the built page; clicking it opens the game's page in a new tab (a stub the test serves:
  the real game is never loaded) and leaves Ask as it was. Switched off (config.js rewritten on the way to the
  browser): a disabled button with "Coming soon" and no link.
- Media (the real media/playground/poster.webp and gameplay.mp4 from the built site): nothing before the dialog opens;
  then the 1280×720 poster at once and the clip playing muted (currentTime past 0.5 s and advancing, no audio decoded)
  with a 44 px Pause button that stops it; closing pauses and rewinds it, and it plays again on reopening; under reduced
  motion it isn't fetched or started until Play; a clip that 404s leaves the poster, and with the poster failing too,
  the plain panel. PLAYGROUND_MEDIA off: the plain panel, nothing fetched. The clip is H.264: the first browser here
  that plays it is used (Playwright's Chromium, Chrome, Edge); with none (CI), a generated WebM test pattern stands in
  for it so the player is still checked.
- No page errors or CSP violations.

    SITE_DIR=/tmp/site python tests/e2e/playground.py
    SHOTS=/tmp/shots SITE_DIR=/tmp/site python tests/e2e/playground.py     # also saves screenshots
"""
import base64, functools, http.server, json, os, re, sys, threading
from urllib.parse import urlparse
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
    class S(http.server.ThreadingHTTPServer): request_queue_size = 64
    srv = S(('127.0.0.1', 0), functools.partial(H, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

CONFIG = open(os.path.join(ROOT, 'js', 'config.js'), encoding='utf-8').read()
GAME_URL = re.search(r"PLAYGROUND_URL = '([^']+)'", CONFIG).group(1)
GAME_HOST = urlparse(GAME_URL).hostname
TITLE, SUB = 'A Little Off Center', 'Build a skyscraper. Turn on gravity. See if it stands.'
errors = []

def flags(live=None, media=None):
    s = CONFIG
    if live is not None: s = re.sub(r'PLAYGROUND_LIVE = (true|false)', f'PLAYGROUND_LIVE = {"true" if live else "false"}', s)
    if media is not None: s = re.sub(r'PLAYGROUND_MEDIA = (true|false)', f'PLAYGROUND_MEDIA = {"true" if media else "false"}', s)
    return s

FIXTURES = {}
def make_fixtures(b):
    """Only for a browser without H.264 (Playwright's own Chromium; CI): a ~1.5 s silent WebM drawn on a canvas, a plain
    test pattern served in place of the clip, so the player's behaviour is still checked. The real files are used
    wherever the browser can play them."""
    pg = b.new_page()
    pg.set_content('<canvas id="c" width="1280" height="720"></canvas>')
    out = pg.evaluate("""async () => {
      const c = document.getElementById('c'), x = c.getContext('2d');
      const draw = t => { x.fillStyle = '#dfe3ea'; x.fillRect(0, 0, 1280, 720); x.fillStyle = '#8a93a3'; x.fillRect(560 + 40 * Math.sin(t), 260, 160, 200); };
      draw(0);
      const poster = c.toDataURL('image/jpeg', 0.8).split(',')[1];
      const rec = new MediaRecorder(c.captureStream(24), { mimeType: 'video/webm' }), parts = [];
      rec.ondataavailable = e => parts.push(e.data);
      const done = new Promise(r => { rec.onstop = r; });
      rec.start(); let t = 0; const iv = setInterval(() => draw(t += 0.3), 40);
      await new Promise(r => setTimeout(r, 1500)); clearInterval(iv); rec.stop(); await done;
      const buf = new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192));
      return { poster, video: btoa(s) };
    }""")
    pg.close()
    FIXTURES['poster'] = base64.b64decode(out['poster'])
    FIXTURES['video'] = base64.b64decode(out['video'])

CAL = json.dumps({'btj': {'pp': 0, 'pf': 0, 'fp': 0, 'ff': 0, 'n': 0}, 'judged_live': {'pp': 0, 'pf': 0, 'fp': 0, 'ff': 0, 'n': 0}, 'feedback': {'up': 0, 'down': 0}})
GAME_STUB = '<!doctype html><title>game stub</title><p>Not the game: a stub the test serves in its place.'

def page(b, base, w=1440, h=900, live=None, media=None, reduced=False, poster=True, video=True, path='#/'):
    kw = dict(viewport={'width': w, 'height': h})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    if reduced: kw['reduced_motion'] = 'reduce'
    ctx = b.new_context(**kw)
    ctx.add_init_script("try { sessionStorage.setItem('pj-map-pulse', '1'); } catch {}")
    pg = ctx.new_page()
    reqs = []
    pg.on('request', lambda r: reqs.append(r.url))
    pg.on('pageerror', lambda e: errors.append(f'{w}px: {e}'))
    pg.on('console', lambda m: errors.append(f'{w}px: {m.text}') if m.type == 'error' and 'Content Security Policy' in m.text else None)
    # Nothing outside the site, ever: the game's page is a stub (for the tab Play now opens), the rest is refused.
    ctx.route(lambda u: not u.startswith(base), lambda r: r.fulfill(status=200, content_type='text/html', body=GAME_STUB) if urlparse(r.request.url).hostname == GAME_HOST else r.abort())
    # The API as it usually is on load (the calibration counts answer, so no "offline" note), everything else 503.
    pg.route('**/api/**', lambda r: r.fulfill(status=200, content_type='application/json', body=CAL) if '/api/calibration' in r.request.url else r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=flags(live, media)))
    # The real files from the built site, unless a test fails one on purpose (or the browser can't play H.264).
    if not poster: pg.route('**/media/playground/poster.*', lambda r: r.fulfill(status=404, body='nope'))
    if not video: pg.route('**/media/playground/gameplay.mp4', lambda r: r.fulfill(status=404, body='nope'))
    elif FIXTURES: pg.route('**/media/playground/gameplay.mp4', lambda r: r.fulfill(status=200, content_type='video/webm', body=FIXTURES['video']))
    pg.goto(base + path); pg.wait_for_selector('#chips .chip'); pg.wait_for_selector('#eval-cta[data-slug]')
    pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(400)
    return ctx, pg, reqs

# The game's media or host (js/playground.js itself, a few KB of code, loads when the page is idle so opening is instant).
game = lambda reqs: [u for u in reqs if 'media/' in u or (GAME_HOST and GAME_HOST in u)]
DLG = """() => { const d = document.getElementById('playground'), r = d.getBoundingClientRect(), m = d.querySelector('.play-media').getBoundingClientRect();
  const go = d.querySelector('#play-now'), v = d.querySelector('.play-video'), img = d.querySelector('.play-poster'), t = d.querySelector('.play-toggle');
  const shown = e => !!e && !e.hidden && e.checkVisibility();
  return { open: d.open, title: d.querySelector('#play-title').textContent.trim(), sub: d.querySelector('.play-sub').textContent.trim(),
    ratio: Math.round(m.width / m.height * 100) / 100, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
    go: { tag: go.tagName, disabled: go.disabled, href: go.getAttribute('href'), target: go.getAttribute('target'), rel: go.getAttribute('rel'), text: go.textContent.trim() },
    soon: shown(d.querySelector('.play-soon')) ? d.querySelector('.play-soon').textContent.trim() : null,
    links: [...document.querySelectorAll('a[href]')].map(a => a.href).filter(h => /HOST/.test(h)).length, frames: document.querySelectorAll('iframe, embed, object').length,
    fallback: shown(d.querySelector('.play-fallback')), poster: shown(img) && img.naturalWidth > 0, video: shown(v),
    playing: !!v && !v.paused && v.currentTime > 0, muted: !!v && v.muted, t: v ? Math.round(v.currentTime * 100) / 100 : null,
    audio: v ? (v.webkitAudioDecodedByteCount ?? null) : null, size: v ? [v.videoWidth, v.videoHeight] : null, posterSize: img ? [img.naturalWidth, img.naturalHeight] : null, toggle: shown(t) ? [t.textContent.trim(), Math.round(t.getBoundingClientRect().height)] : null,
    focus: document.activeElement?.id || document.activeElement?.className || null, q: document.getElementById('q').value }; }""".replace('HOST', re.escape(GAME_HOST or 'x').replace('\\', '\\\\'))
shot = lambda pg, name: SHOTS and pg.screenshot(path=os.path.join(SHOTS, name))

ENTRY = '.head-r .btn-play'
# The entry at scrollY 0, before anything scrolls: its box against the viewport and the tab bar, and what is actually on
# top across its hit shape (Chromium hit-tests a pill's rounded shape, so its box's literal corners belong to the header
# behind it: the probes are the ends of its straight top and bottom edges, the middles of its ends, and its center).
FIRST = """() => { const e = document.querySelector('.head-r .btn-play'), r = e.getBoundingClientRect(), s = getComputedStyle(e);
  const navTop = innerWidth < 900 ? document.querySelector('.rail').getBoundingClientRect().top : innerHeight;
  const rad = Math.min(parseFloat(s.borderTopLeftRadius) || 0, r.height / 2), my = (r.top + r.bottom) / 2;
  const pts = [[r.left + Math.max(2, rad), r.top + 2], [r.right - Math.max(2, rad), r.top + 2], [r.left + Math.max(2, rad), r.bottom - 2], [r.right - Math.max(2, rad), r.bottom - 2],
               [r.left + 2, my], [r.right - 2, my], [(r.left + r.right) / 2, my]];
  const on = pts.map(([x, y]) => { const t = document.elementFromPoint(x, y); return !!t && (t === e || e.contains(t)); });
  const mail = document.querySelector('.head-r .btn-mail'), ms = getComputedStyle(mail), ask = document.querySelector('#ask .ask-go') || document.querySelector('#ask button[type=submit]');
  const watch = document.getElementById('eval-cta').getBoundingClientRect();
  return { y: scrollY, box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], navTop: Math.round(navTop), on,
    inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= navTop, h: Math.round(r.height), w: Math.round(r.width),
    text: e.innerText.trim(), name: e.getAttribute('aria-label'), href: e.getAttribute('href'), tag: e.tagName, icon: !!e.querySelector('svg.play-ic[aria-hidden="true"]'),
    bg: s.backgroundColor, border: s.borderTopStyle !== 'none' && parseFloat(s.borderTopWidth) > 0, shadow: s.boxShadow,
    smaller: r.height <= Math.max(document.getElementById('q').getBoundingClientRect().height, watch.height) && r.width < watch.width,
    rail: [...document.querySelectorAll('.rail-item')].filter(x => x.offsetParent).length, entries: [...document.querySelectorAll('[href="#/playground"], [data-open="playground"]')].filter(x => x.checkVisibility()).length,
    watchGap: Math.round(navTop - watch.bottom), page: document.scrollingElement.scrollHeight - innerHeight }; }"""
EARLY_MS = 3500

def entry(b, base):
    for w, h in [(1440, 900), (1280, 720), (390, 844), (375, 667), (360, 740)]:
        ctx, pg, reqs = page(b, base, w, h)
        tag = f'{w}×{h} Playground entry'
        e = pg.evaluate(FIRST)
        check(e['y'] == 0 and e['inView'] and all(e['on']), f'{tag}: at the top of the page, wholly in view above the tab bar, nothing over it across its hit shape {e["box"]} (tab bar {e["navTop"]}) {e["on"]}')
        check(e['tag'] == 'A' and e['href'] == '#/playground' and e['text'] == 'Playground' and e['icon'] and e['name'] == NAME and e['entries'] == 1,
              f'{tag}: one entry, a link to #/playground labeled "Playground" with its mark, named {NAME!r} {({k: e[k] for k in ("tag", "href", "text", "entries")})}')
        check(e['bg'] in ('rgba(0, 0, 0, 0)', 'transparent') and e['border'] and e['shadow'] == 'none' and e['smaller'] and (w >= 900 or e['h'] >= 44),
              f'{tag}: secondary: an outlined pill with no fill or shadow, smaller than the Ask box and the interview card, {e["w"]}×{e["h"]} px')
        check(e['rail'] == 5, f'{tag}: the rail keeps its 5 items ({e["rail"]})')
        if w >= 900: check(e['page'] <= 0, f'{tag}: the page still doesn\'t scroll ({e["page"]} px)')
        else: check(e['watchGap'] >= 12, f'{tag}: the Watch card still sits {e["watchGap"]} px above the tab bar')
        check(not game(reqs), f'{tag}: nothing of the game loads with the page {game(reqs)[:2]}')
        # The first-view click, at its center, with nothing scrolled first.
        x, y = (e['box'][0] + e['box'][2]) / 2, (e['box'][1] + e['box'][3]) / 2
        (pg.touchscreen.tap(x, y) if w < 900 else pg.mouse.click(x, y))
        try: pg.wait_for_function("() => document.getElementById('playground').open", timeout=3000); ok = True
        except Exception: ok = False
        check(ok and pg.evaluate('location.hash') == '#/playground', f'{tag}: a {"tap" if w < 900 else "click"} at its first-view position opens the preview (#/playground)')
        if w in (1440, 390):
            pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
            for route in ['#/lab', '#/timeline', '#/system-card']:
                pg.goto(base + route); pg.wait_for_timeout(500)
                vis = pg.evaluate("() => [...document.querySelectorAll('[href=\"#/playground\"]')].filter(x => x.checkVisibility()).map(x => [x.className, Math.round(x.getBoundingClientRect().height)])")
                if w >= 900: check(vis == [['btn soft btn-play', 44]], f'{tag}: also at the top of {route}, the one entry {vis}')
                else: check(len(vis) == 1 and vis[0][0] == 'foot-play' and vis[0][1] >= 44, f'{tag}: on {route} (the header shows the name, no room beside it) the one entry is the footer\'s 44 px link {vis}')
        ctx.close()
    # The built page links the game once, from Play now, at the address js/config.js keeps; never as a frame.
    page_html = open(os.path.join(SITE, 'index.html'), encoding='utf-8').read()
    links = re.findall(r'<a [^>]*href="([^"]*' + re.escape(GAME_HOST) + r'[^"]*)"[^>]*>', page_html)
    play = re.search(r'<a [^>]*id="play-now"[^>]*>', page_html)
    check(links == [GAME_URL] and play and 'target="_blank"' in play.group(0) and 'rel="noopener"' in play.group(0) and not re.search(r'<(iframe|embed|object)\b', page_html),
          f'the built page links the game once, from Play now, in a new tab, at js/config.js\'s address, with no frame {links}')

STATE = "() => ({ open: document.getElementById('playground').open, hash: location.hash, route: document.body.dataset.route, n: history.length, focus: document.activeElement?.id || document.activeElement?.className || null, q: document.getElementById('q').value })"

def dialog(b, base):
    for w, h in [(1440, 900), (390, 844)]:
        ctx, pg, reqs = page(b, base, w, h)
        tag = f'{w}px Playground dialog'
        pg.locator('#q').fill('A draft question')
        btn = pg.locator(ENTRY)
        btn.focus(); t0 = pg.evaluate('performance.now()'); pg.keyboard.press('Enter')
        pg.wait_for_function("() => document.getElementById('playground').open"); ms = pg.evaluate('performance.now()') - t0
        check(ms <= 500, f'{tag}: Enter on the entry opens it within 500 ms ({ms:.0f} ms)')
        try: pg.wait_for_function("() => document.querySelector('.play-poster')?.naturalWidth > 0", timeout=5000)
        except Exception: pass
        d = pg.evaluate(DLG)
        check(d['title'] == TITLE and d['sub'] == SUB and d['ratio'] == 1.78 and d['inside'], f'{tag}: "{TITLE}", its line and a 16:9 frame, inside the screen ({d["ratio"]})')
        check(d['go']['tag'] == 'A' and d['go']['href'] == GAME_URL and d['go']['target'] == '_blank' and 'noopener' in (d['go']['rel'] or '') and d['soon'] is None and d['frames'] == 0,
              f'{tag}: Play now links to the game\'s own page, in a new tab, never embedded; no "Coming soon" {d["go"]}')
        check(d['fallback'] and d['poster'] and d['posterSize'] == [1280, 720], f'{tag}: the poster shows on open, over the plain panel {d["posterSize"]}')
        try: pg.wait_for_function("() => { const v = document.querySelector('.play-video'); return v && !v.paused && v.currentTime > 1; }", timeout=8000)
        except Exception: pass
        shot(pg, f'dialog-{w}-live.png')
        n0 = pg.evaluate(STATE)['n']
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        s = pg.evaluate(STATE)
        check(not s['open'] and s['hash'] == '#/' and s['route'] == 'ask' and 'btn-play' in (s['focus'] or '') and s['q'] == 'A draft question',
              f'{tag}: Esc closes it, back on #/ (Ask as it was), focus on the entry, the draft kept {s}')
        btn.click(); pg.wait_for_function("() => document.getElementById('playground').open")
        pg.locator('#playground form button').click(); pg.wait_for_timeout(300)
        s = pg.evaluate(STATE)
        check(not s['open'] and s['hash'] == '#/' and 'btn-play' in (s['focus'] or ''), f'{tag}: Close closes it, back on #/, focus on the entry {s}')
        btn.click(); pg.wait_for_function("() => document.getElementById('playground').open")
        pg.mouse.click(5, h - 5) if w >= 900 else pg.touchscreen.tap(5, 5); pg.wait_for_timeout(300)
        check(not pg.evaluate(STATE)['open'], f'{tag}: a click on the backdrop closes it')
        # Browser Back closes it; Forward opens it again; no history piles up from opening and closing.
        btn.click(); pg.wait_for_function("() => document.getElementById('playground').open")
        pg.go_back(); pg.wait_for_timeout(400)
        s = pg.evaluate(STATE)
        check(not s['open'] and s['hash'] in ('', '#/') and s['route'] == 'ask' and s['q'] == 'A draft question', f'{tag}: Back closes it, Ask as it was {s}')
        pg.go_forward(); pg.wait_for_function("() => document.getElementById('playground').open", timeout=3000)
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        s = pg.evaluate(STATE)
        check(not s['open'] and s['n'] <= n0, f'{tag}: Forward opens it again; opening and closing leave no extra history ({s["n"]} entries, {n0} before)')
        # From another page: it opens over that page and closes back to it.
        pg.goto(base + '#/timeline'); pg.wait_for_timeout(400)
        pg.locator('[href="#/playground"]:visible').click(); pg.wait_for_function("() => document.getElementById('playground').open")
        s = pg.evaluate(STATE)
        check(s['route'] == 'timeline' and pg.locator('#view-timeline').is_visible(), f'{tag}: over the Timeline, the Timeline stays under it {s}')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        s = pg.evaluate(STATE)
        check(not s['open'] and s['hash'] == '#/timeline' and s['route'] == 'timeline' and 'play' in (s['focus'] or ''), f'{tag}: and closes back to #/timeline, focus on the entry {s}')
        ctx.close()

NAME = 'Playground: A Little Off Center, a 3D physics toy'

def deep_link(b, base):
    """https://peterjin.dev/#/playground: the site loads with Ask under the preview, open; closing it leaves the link for
    #/ in place (no history entry), focus to the Ask box (its heading on a phone); the poster and clip still load only now."""
    for w, h in [(1440, 900), (390, 844)]:
        ctx, pg, reqs = page(b, base, w, h, path='#/playground')
        tag = f'{w}px #/playground'
        pg.wait_for_function("() => document.getElementById('playground').open", timeout=5000); pg.wait_for_timeout(500)
        s = pg.evaluate(STATE)
        check(s['open'] and s['route'] == 'ask' and pg.locator('#chips .chip').first.is_visible(), f'{tag}: the link opens the preview over Ask {s}')
        check([u for u in game(reqs) if 'poster' in u] and pg.evaluate(DLG)['poster'], f'{tag}: the poster loads now, with the preview')
        shot(pg, f'after-{w}-deeplink.png')
        n0 = s['n']
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        s = pg.evaluate(STATE)
        check(not s['open'] and s['hash'] == '#/' and s['route'] == 'ask' and s['n'] == n0 and s['focus'] == ('q' if w >= 900 else 'ask-h'),
              f'{tag}: closing it goes to #/ in place (no history entry), focus on the {"Ask box" if w >= 900 else "Ask heading"} {s}')
        pg.locator('#q').fill('Typed after'); pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open")
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        check(pg.evaluate(STATE)['q'] == 'Typed after', f'{tag}: then the entry opens it again and the draft is kept')
        ctx.close()

def early(b, base):
    """A click before the page's script has loaded (app.js held for EARLY_MS) still opens the preview once it lands:
    the entry is a link, so the click sets #/playground and the router opens it on start."""
    for w, h in [(1440, 900), (375, 667)]:
        kw = dict(viewport={'width': w, 'height': h})
        if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
        ctx = b.new_context(**kw); pg = ctx.new_page()
        ctx.route(lambda u: not u.startswith(base), lambda r: r.abort())
        pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
        held, pending = [], {}
        pg.route('**/app.js', lambda r: held.append(r))
        pg.on('request', lambda r: pending.__setitem__(r.url, 1))
        pg.on('requestfinished', lambda r: pending.pop(r.url, None))
        pg.on('requestfailed', lambda r: pending.pop(r.url, None))
        # The page as parsed, its script not yet arrived (a module script holds DOMContentLoaded, so wait for the entry).
        pg.goto(base + '#/', wait_until='commit'); pg.wait_for_selector(ENTRY, state='visible')
        # (the web fonts load without the script; measured before they land, the header could still shift under the tap)
        pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(150)
        box = pg.locator(ENTRY).bounding_box()
        x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        t0 = pg.evaluate('performance.now()')
        (pg.touchscreen.tap(x, y) if w < 900 else pg.mouse.click(x, y))
        hash1, ran = pg.evaluate('location.hash'), pg.evaluate("() => !!document.body.dataset.route")
        pg.wait_for_timeout(EARLY_MS)
        for r in held: r.continue_()
        try: pg.wait_for_function("() => document.getElementById('playground').open", timeout=20000); ok = True
        except Exception: ok = False
        ms = pg.evaluate('performance.now()') - t0
        if not ok: print('DEBUG early', w, pg.evaluate("[location.hash, document.body.dataset.route, document.getElementById('playground').open]"), list(pending)[:6])
        check(not ran and hash1 == '#/playground' and ok, f'{w}px early click: clicked before the script had loaded (held {EARLY_MS} ms), the link set #/playground at once and the preview opened when it landed ({ms:.0f} ms after the click)')
        ctx.close()

    # PLAYGROUND_MEDIA off: the plain panel, nothing fetched.
    ctx, pg, reqs = page(b, base, media=False)
    pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(600)
    d = pg.evaluate(DLG)
    check(d['fallback'] and not d['poster'] and not d['video'] and d['toggle'] is None and not [u for u in game(reqs) if 'playground.js' not in u],
          f'media off: the frame is the plain panel and nothing is fetched {game(reqs)[:2]}')
    shot(pg, 'dialog-panel-media-off.png')
    ctx.close()
    # Play now opens the game's page in a new tab (a stub here), and nothing is requested from it before the click.
    ctx, pg, reqs = page(b, base)
    pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(300)
    check(not [u for u in reqs if GAME_HOST in u], 'nothing is requested from the game\'s host until Play now is clicked')
    with ctx.expect_page() as tab:
        pg.locator('#play-now').click()
    t = tab.value; t.wait_for_load_state()
    check(t.url == GAME_URL and t.title() == 'game stub' and pg.evaluate("document.getElementById('playground').open") and pg.url.startswith(base),
          f'Play now opens the game\'s page in a new tab and Ask stays where it was ({t.url})')
    t.close(); ctx.close()
    # PLAYGROUND_LIVE off (config.js rewritten on the way): a disabled button marked "Coming soon", no link, no embed.
    ctx, pg, reqs = page(b, base, live=False)
    pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(300)
    d = pg.evaluate(DLG)
    check(d['go']['tag'] == 'BUTTON' and d['go']['disabled'] and d['go']['href'] is None and d['soon'] == 'Coming soon' and d['links'] == 0 and d['frames'] == 0,
          f'switched off: Play now is a disabled button marked "Coming soon": no link to the game, no embed {d["go"]}')
    shot(pg, 'dialog-switched-off.png')
    ctx.close()

PLAYING = "(t) => { const v = document.querySelector('.play-video'); return !!v && !v.paused && v.currentTime > t; }"
CLIP = {'browser': None}

def media(b, base):
    which = CLIP['browser']
    # Motion allowed: nothing before opening; then the poster at once, and the clip playing muted, with Pause.
    ctx, pg, reqs = page(b, base)
    check(not game(reqs), f'media ({which}): nothing of the game loads with the page')
    pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open")
    pg.wait_for_function("() => document.querySelector('.play-poster')?.naturalWidth > 0", timeout=5000)
    try: pg.wait_for_function(PLAYING, arg=0.5, timeout=10000)
    except Exception: pass
    d = pg.evaluate(DLG)
    readings = [d['t']]
    pg.wait_for_timeout(700); readings.append(pg.evaluate(DLG)['t'])
    check(d['poster'] and d['video'] and d['playing'] and d['t'] > 0.5 and readings[1] > readings[0] and d['muted'] and d['toggle'] and d['toggle'][0] == 'Pause' and d['toggle'][1] >= 44,
          f'media ({which}): the poster, then the clip plays muted and advances (currentTime {readings}), {d["size"]}, a {d["toggle"]} px button')
    if not FIXTURES: check(d['audio'] in (0, None), f'media ({which}): no audio decoded (webkitAudioDecodedByteCount {d["audio"]})')
    CLIP['readings'] = readings
    shot(pg, 'dialog-video-playing.png')
    pg.locator('.play-toggle').click(); pg.wait_for_timeout(200)
    t0 = pg.evaluate(DLG)['t']; pg.wait_for_timeout(800); d = pg.evaluate(DLG)
    check(not d['playing'] and d['t'] == t0 and d['toggle'][0] == 'Play', f'media ({which}): Pause stops it (currentTime {t0} → {d["t"]}), the button says Play')
    shot(pg, 'dialog-paused.png')
    pg.locator('.play-toggle').click(); pg.wait_for_timeout(500)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
    v = pg.evaluate("() => { const v = document.querySelector('.play-video'); return [v.paused, v.currentTime]; }")
    check(v[0] and v[1] == 0, f'media ({which}): closing stops the clip and rewinds it {v}')
    pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open")
    try: pg.wait_for_function(PLAYING, arg=0.5, timeout=10000); ok = True
    except Exception: ok = False
    check(ok, f'media ({which}): opened again, it plays again')
    ctx.close()
    # Reduced motion: no autoplay; the poster and a Play button; Play starts it.
    ctx, pg, reqs = page(b, base, reduced=True)
    pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(1500)
    d = pg.evaluate(DLG)
    check(d['poster'] and not d['playing'] and d['toggle'] and d['toggle'][0] == 'Play' and not [u for u in reqs if 'gameplay' in u],
          f'reduced motion ({which}): the poster, no autoplay (the clip not even fetched), a Play button {d["toggle"]}')
    shot(pg, 'dialog-reduced-motion.png')
    pg.locator('.play-toggle').click()
    try: pg.wait_for_function(PLAYING, arg=0.3, timeout=10000); ok = True
    except Exception: ok = False
    check(ok, f'reduced motion ({which}): Play starts the clip')
    ctx.close()
    # On a phone: the dialog fits, the button is 44 px.
    ctx, pg, reqs = page(b, base, 390, 844)
    pg.locator(ENTRY).tap(); pg.wait_for_function("() => document.getElementById('playground').open")
    try: pg.wait_for_function("() => !document.querySelector('.play-toggle').hidden", timeout=10000)
    except Exception: pass
    d = pg.evaluate(DLG)
    check(d['toggle'] and d['toggle'][1] >= 44 and d['inside'], f'390px media ({which}): the Pause button is a 44 px target and the dialog fits the screen {d["toggle"]}')
    ctx.close()
    # The clip fails: the poster stays, no button. Both fail: the plain panel.
    for poster, label in [(True, 'the poster stays'), (False, 'the plain panel stays')]:
        ctx, pg, reqs = page(b, base, poster=poster, video=False)
        pg.locator(ENTRY).click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(1500)
        d = pg.evaluate(DLG)
        check(not d['video'] and d['toggle'] is None and d['fallback'] and d['poster'] == poster, f'the clip failing (404){"" if poster else " and the poster too"}: {label}, no Play/Pause button')
        if not poster: shot(pg, 'dialog-both-failed.png')
        ctx.close()

CAN_H264 = "() => document.createElement('video').canPlayType('video/mp4; codecs=\"avc1.42E01E\"')"

def clip_browser(p):
    """The first browser here that plays H.264: Playwright's Chromium (no proprietary codecs), then Chrome, then Edge."""
    for channel in (None, 'chrome', 'msedge'):
        try: b = p.chromium.launch(channel=channel) if channel else p.chromium.launch()
        except Exception: continue
        pg = b.new_page(); ok = pg.evaluate(CAN_H264); pg.close()
        if ok: return b, channel or 'chromium'
        b.close()
    return None, None

srv, base = serve()
with sync_playwright() as p:
    b = p.chromium.launch()
    for part in (entry, dialog, deep_link, early):
        try: part(b, base)
        except Exception as e: check(False, f'{part.__name__}: {type(e).__name__}: {str(e).splitlines()[0]}')
    cb, name = clip_browser(p)
    if not cb:
        # No H.264 here (CI's Chromium): the player is still checked, with a generated WebM in the clip's place.
        print('NOTE no browser here plays H.264: the real clip is not played; a generated test clip stands in')
        make_fixtures(b); cb, name = b, 'chromium + test clip'
    CLIP['browser'] = name
    try: media(cb, base)
    except Exception as e: check(False, f'media: {type(e).__name__}: {str(e).splitlines()[0]}')
    print(f'clip played in: {name}; currentTime readings {CLIP.get("readings")}')
    if cb is not b: cb.close()
    b.close()
srv.shutdown()
check(not errors, f'no page errors or CSP violations {errors[:3]}')
print(f'\n{len(failures)} failed' if failures else '\nall passed')
sys.exit(1 if failures else 0)
