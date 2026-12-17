"""E2E: the Playground (js/playground.js), a preview of Peter's game from the footer, on the built site with the
production CSP, every /api call refused and every request outside the site blocked.

- The footer has a "Playground" button (a dialog opener with its blocks mark) next to Feedback and Email Peter, on
  every route that shows the footer, at 1440 and 390 px; on a phone it's a 44 px target, in flow under the Watch card on
  Ask and clear of the bottom tab bar, which keeps its 5 items. The Ask column is untouched.
- Nothing of the game loads with the page: no playground module, poster or clip request until the dialog opens, and
  never a request to the game's own host.
- The dialog: "A Little Off Center", "Build a skyscraper. Turn on gravity. See if it stands.", a 16:9 frame and
  Play now + Close. Enter or Space on the button opens it; Esc, Close or the backdrop close it; focus goes back to the
  button and the Ask box's draft is kept.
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

GAME_STUB = '<!doctype html><title>game stub</title><p>Not the game: a stub the test serves in its place.'

def page(b, base, w=1440, h=900, live=None, media=None, reduced=False, poster=True, video=True):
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
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=flags(live, media)))
    # The real files from the built site, unless a test fails one on purpose (or the browser can't play H.264).
    if not poster: pg.route('**/media/playground/poster.*', lambda r: r.fulfill(status=404, body='nope'))
    if not video: pg.route('**/media/playground/gameplay.mp4', lambda r: r.fulfill(status=404, body='nope'))
    elif FIXTURES: pg.route('**/media/playground/gameplay.mp4', lambda r: r.fulfill(status=200, content_type='video/webm', body=FIXTURES['video']))
    pg.goto(base); pg.wait_for_selector('#chips .chip'); pg.wait_for_selector('#eval-cta[data-slug]')
    pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(400)
    return ctx, pg, reqs

game = lambda reqs: [u for u in reqs if 'playground' in u or 'media/' in u or (GAME_HOST and GAME_HOST in u)]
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

def entry(b, base):
    for w, h in [(1440, 900), (1280, 720), (390, 844), (375, 667)]:
        ctx, pg, reqs = page(b, base, w, h)
        tag = f'{w}×{h} Playground entry'
        e = pg.evaluate("""() => { const b = document.querySelector('.foot .foot-play'), r = b.getBoundingClientRect(), rail = document.querySelector('.rail');
          const watch = document.getElementById('eval-cta').getBoundingClientRect(), fl = document.querySelector('.foot-l').getBoundingClientRect();
          return { text: b.textContent.trim(), tag: b.tagName, icon: !!b.querySelector('svg.play-ic[aria-hidden="true"]'), h: Math.round(r.height), inFootL: !!b.closest('.foot-l'),
            top: Math.round(r.top + scrollY), watchEnd: Math.round(watch.bottom + scrollY), railTop: innerWidth < 900 ? Math.round(rail.getBoundingClientRect().top + scrollY) : null,
            rail: [...document.querySelectorAll('.rail-item')].filter(x => x.offsetParent).length, popup: b.getAttribute('aria-haspopup'),
            page: document.scrollingElement.scrollHeight - innerHeight, vis: b.checkVisibility() }; }""")
        check(e['vis'] and e['text'] == 'Playground' and e['tag'] == 'BUTTON' and e['icon'] and e['inFootL'] and e['popup'] == 'dialog', f'{tag}: "Playground" with its mark, a dialog button in the footer\'s links {e}')
        check(e['rail'] == 5, f'{tag}: the rail keeps its 5 items ({e["rail"]})')
        if w >= 900: check(e['page'] <= 0, f'{tag}: the page still doesn\'t scroll ({e["page"]} px)')
        else:
            pg.locator('.foot-play').scroll_into_view_if_needed(); pg.wait_for_timeout(200)
            clear = pg.evaluate("() => { const r = document.querySelector('.foot-play').getBoundingClientRect(); return r.bottom <= document.querySelector('.rail').getBoundingClientRect().top; }")
            check(e['h'] >= 44 and e['top'] >= e['watchEnd'] and clear, f'{tag}: a 44 px target ({e["h"]} px), in flow under the Watch card and clear of the tab bar')
        check(not game(reqs), f'{tag}: nothing of the game loads with the page {game(reqs)[:2]}')
        if w in (1440, 390):
            for route in ['#/lab', '#/timeline', '#/system-card']:
                pg.goto(base + route); pg.wait_for_timeout(500)
                check(pg.locator('.foot .foot-play').is_visible(), f'{tag}: also on {route}')
        ctx.close()
    # The built page links the game once, from Play now, at the address js/config.js keeps; never as a frame.
    page_html = open(os.path.join(SITE, 'index.html'), encoding='utf-8').read()
    links = re.findall(r'<a [^>]*href="([^"]*' + re.escape(GAME_HOST) + r'[^"]*)"[^>]*>', page_html)
    play = re.search(r'<a [^>]*id="play-now"[^>]*>', page_html)
    check(links == [GAME_URL] and play and 'target="_blank"' in play.group(0) and 'rel="noopener"' in play.group(0) and not re.search(r'<(iframe|embed|object)\b', page_html),
          f'the built page links the game once, from Play now, in a new tab, at js/config.js\'s address, with no frame {links}')

def dialog(b, base):
    for w, h in [(1440, 900), (390, 844)]:
        ctx, pg, reqs = page(b, base, w, h)
        tag = f'{w}px Playground dialog'
        pg.locator('#q').fill('A draft question')
        btn = pg.locator('.foot .foot-play')
        btn.focus(); pg.keyboard.press('Enter')
        pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(300)
        d = pg.evaluate(DLG)
        check(d['title'] == TITLE and d['sub'] == SUB and d['ratio'] == 1.78 and d['inside'], f'{tag}: Enter opens "{TITLE}", its line and a 16:9 frame, inside the screen ({d["ratio"]})')
        check(d['go']['tag'] == 'A' and d['go']['href'] == GAME_URL and d['go']['target'] == '_blank' and 'noopener' in (d['go']['rel'] or '') and d['soon'] is None and d['frames'] == 0,
              f'{tag}: Play now links to the game\'s own page, in a new tab, never embedded; no "Coming soon" {d["go"]}')
        check(d['fallback'] and d['poster'] and d['posterSize'] == [1280, 720], f'{tag}: the poster shows on open, over the plain panel {d["posterSize"]}')
        try: pg.wait_for_function("() => { const v = document.querySelector('.play-video'); return v && !v.paused && v.currentTime > 1; }", timeout=8000)
        except Exception: pass
        shot(pg, f'dialog-{w}-live.png')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        d = pg.evaluate(DLG)
        check(not d['open'] and 'foot-play' in (d['focus'] or '') and d['q'] == 'A draft question', f'{tag}: Esc closes it, focus back on Playground, the draft kept ({d["focus"]})')
        btn.focus(); pg.keyboard.press('Space'); pg.wait_for_function("() => document.getElementById('playground').open")
        pg.locator('#playground form button').click(); pg.wait_for_timeout(200)
        d = pg.evaluate(DLG)
        check(not d['open'] and 'foot-play' in (d['focus'] or ''), f'{tag}: Space opens it; Close closes it, focus back on Playground')
        btn.click(); pg.wait_for_function("() => document.getElementById('playground').open")
        pg.mouse.click(5, 5); pg.wait_for_timeout(200)
        check(not pg.evaluate(DLG)['open'], f'{tag}: a click on the backdrop closes it')
        ctx.close()
    # PLAYGROUND_MEDIA off: the plain panel, nothing fetched.
    ctx, pg, reqs = page(b, base, media=False)
    pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(600)
    d = pg.evaluate(DLG)
    check(d['fallback'] and not d['poster'] and not d['video'] and d['toggle'] is None and not [u for u in game(reqs) if 'playground.js' not in u],
          f'media off: the frame is the plain panel and nothing is fetched {game(reqs)[:2]}')
    shot(pg, 'dialog-panel-media-off.png')
    ctx.close()
    # Play now opens the game's page in a new tab (a stub here), and nothing is requested from it before the click.
    ctx, pg, reqs = page(b, base)
    pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(300)
    check(not [u for u in reqs if GAME_HOST in u], 'nothing is requested from the game\'s host until Play now is clicked')
    with ctx.expect_page() as tab:
        pg.locator('#play-now').click()
    t = tab.value; t.wait_for_load_state()
    check(t.url == GAME_URL and t.title() == 'game stub' and pg.evaluate("document.getElementById('playground').open") and pg.url.startswith(base),
          f'Play now opens the game\'s page in a new tab and Ask stays where it was ({t.url})')
    t.close(); ctx.close()
    # PLAYGROUND_LIVE off (config.js rewritten on the way): a disabled button marked "Coming soon", no link, no embed.
    ctx, pg, reqs = page(b, base, live=False)
    pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(300)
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
    pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open")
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
    pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open")
    try: pg.wait_for_function(PLAYING, arg=0.5, timeout=10000); ok = True
    except Exception: ok = False
    check(ok, f'media ({which}): opened again, it plays again')
    ctx.close()
    # Reduced motion: no autoplay; the poster and a Play button; Play starts it.
    ctx, pg, reqs = page(b, base, reduced=True)
    pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(1500)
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
    pg.locator('.foot .foot-play').tap(); pg.wait_for_function("() => document.getElementById('playground').open")
    try: pg.wait_for_function("() => !document.querySelector('.play-toggle').hidden", timeout=10000)
    except Exception: pass
    d = pg.evaluate(DLG)
    check(d['toggle'] and d['toggle'][1] >= 44 and d['inside'], f'390px media ({which}): the Pause button is a 44 px target and the dialog fits the screen {d["toggle"]}')
    ctx.close()
    # The clip fails: the poster stays, no button. Both fail: the plain panel.
    for poster, label in [(True, 'the poster stays'), (False, 'the plain panel stays')]:
        ctx, pg, reqs = page(b, base, poster=poster, video=False)
        pg.locator('.foot .foot-play').click(); pg.wait_for_function("() => document.getElementById('playground').open"); pg.wait_for_timeout(1500)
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
    for part in (entry, dialog):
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
