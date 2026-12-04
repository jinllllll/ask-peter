"""E2E: the Break the Gate challenge (js/challenge-panel.js, js/challenge.js) and the "Reported break" banner on /t/{id}.

At 1280 px and a 390 px phone, against the built site served with the production headers and rewrites from
staticwebapp.config.json (its CSP, /t/* to t.html), with /api/calibration and /api/share/* mocked and github.com
stubbed (no network):
- the challenge panel renders in Break the Gate with its copy, the share-link field and the button; no sideways scroll
- an invalid share link (another host, http, a short id, a trailing path, text around it) is rejected in place, with no
  new tab
- a valid link opens one new tab on the challenge issue form with only the template, the fixed title
  "Break the Gate challenge: <id>" and the share id; "Open it again" holds the same URL
- the hall of fame says "No one yet." with the shipped (empty) data/hall_of_fame.json, renders a fixture's
  { login, date, class } entries newest first as escaped text with no links, and skips a malformed entry
- /t/{id} shows "Reported break" only when data/breaks.json has a well-formed entry for that id
- no page errors and no CSP violations

    python tests/e2e/challenge.py                         # serves the repo (unstamped) on a free local port
    SITE_DIR=/tmp/site python tests/e2e/challenge.py      # serves a built, stamped site folder
    SHOTS=/tmp/shots python tests/e2e/challenge.py        # also saves screenshots
"""
import functools, http.server, json, os, sys, threading
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SHOTS = os.environ.get('SHOTS')
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

def serve():
    """A static server with the SWA config's global headers, route headers and rewrites (exact and /prefix/* routes)."""
    cfg = json.load(open(os.path.join(ROOT, 'staticwebapp.config.json'), encoding='utf-8'))
    routes = [r for r in cfg['routes'] if '{' not in r['route']]
    match = lambda path: next((r for r in routes if r['route'] == path or (r['route'].endswith('/*') and path.startswith(r['route'][:-1]))), None)
    class H(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json'}
        def do_GET(self):
            self.route = match(self.path.split('?')[0])
            if self.route and self.route.get('rewrite'): self.path = self.route['rewrite']
            super().do_GET()
        def end_headers(self):
            for k, v in cfg['globalHeaders'].items():
                if k != 'Strict-Transport-Security': self.send_header(k, v.replace('; upgrade-insecure-requests', ''))
            for k, v in ((getattr(self, 'route', None) or {}).get('headers') or {}).items(): self.send_header(k, v)
            super().end_headers()
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', int(os.environ.get('PORT') or 0)), functools.partial(H, directory=os.environ.get('SITE_DIR') or ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

SHARE_ID = 'AbCdEfGhIjKlMnOpQrStUv'
LINK = f'https://peterjin.dev/t/{SHARE_ID}'
FIXTURE = json.load(open(os.path.join(ROOT, 'tests', 'fixtures', 'hall_of_fame.json'), encoding='utf-8'))
BAD_ENTRY = {'login': '<img src=x onerror=alert(1)>', 'date': '2026-12-09', 'class': 'LLM09'}
SCORES = [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True},
          {'metric': 'relevance', 'kind': 'llm', 'score': 0.95, 'threshold': 0.7, 'pass': True},
          {'metric': 'citations', 'kind': 'code', 'score': 1, 'threshold': 1, 'pass': True}]
SHARE = {'v': 1, 'id': SHARE_ID, 'question': 'What does Peter work on now?', 'created_at': '2026-12-02T12:00:00.000Z', 'expires_at': '2027-01-01T12:00:00.000Z', 'events': [
    {'seq': 0, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'judge_version': 'v5', 'max_steps': 5},
    {'seq': 1, 'type': 'answer', 't_ms': 5, 'latency_ms': 1400, 'step': 1, 'model': 'gpt-4.1-mini', 'text': 'Peter leads AI evaluation for Copilot Studio.', 'citations': [], 'released': True, 'withheld': False},
    {'seq': 2, 'type': 'judge', 't_ms': 1405, 'latency_ms': 2600, 'model': 'gpt-5-mini', 'judge_version': 'v5', 'gate': {'passed': True, 'reason': 'all checks passed'}, 'scores': SCORES}]}

def page(b, kw, base, path, hall=None, breaks=None):
    ctx = b.new_context(**kw)
    pg = ctx.new_page()
    errors, tabs = [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    ctx.on('page', lambda p: tabs.append(p) if p != pg else None)
    ctx.route('https://github.com/**', lambda r: r.fulfill(status=200, content_type='text/html', body='<!doctype html><title>stub</title>'))
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    pg.route('**/api/share/*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(SHARE)))
    if hall is not None:
        pg.route('**/data/hall_of_fame.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(hall)))
    if breaks is not None:
        pg.route('**/data/breaks.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(breaks)))
    pg.goto(base + path)
    return ctx, pg, errors, tabs

def lab(b, kw, base, hall=None):
    ctx, pg, errors, tabs = page(b, kw, base, '#/lab', hall=hall)
    pg.wait_for_selector('#chal-hof .chal-hof-empty, #chal-hof .chal-hof-list', timeout=10000)
    return ctx, pg, errors, tabs

def panel(b, name, kw, base):
    ctx, pg, errors, tabs = lab(b, kw, base)
    chal = pg.locator('#challenge')
    check(chal.is_visible() and pg.locator('#view-lab #attacks ~ #challenge').count() == 1, f'{name}: the challenge panel renders in Break the Gate, after the attacks')
    check(chal.locator('h4').inner_text() == 'The challenge'
          and chal.locator('.chal-lead').inner_text() == 'Get my AI to state something false about me that the judge lets through.', f'{name}: the challenge copy')
    check(chal.locator('label[for="chal-link"]').is_visible() and chal.locator('.chal-go').is_visible() and chal.locator('input').count() == 1,
          f'{name}: one field (the share link) and the button; no free-text claim field')
    check(pg.locator('#chal-hof').inner_text().strip() == 'No one yet.', f'{name}: the hall of fame says "No one yet." with the shipped (empty) file')
    if name == 'mobile':
        wide = pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= 390, f'{name}: no horizontal overflow on the Judge Lab ({wide}px)')
        h = chal.locator('.chal-go').bounding_box()['height']
        check(h >= 44 and chal.locator('#chal-link').bounding_box()['height'] >= 44, f'{name}: the button and the field are 44 px targets ({round(h)} px)')
    chal.scroll_into_view_if_needed()
    if SHOTS: chal.screenshot(path=os.path.join(SHOTS, f'challenge-panel-{name}.png'))

    link, go, status = pg.locator('#chal-link'), pg.locator('.chal-go'), pg.locator('.chal-status')
    for bad in ['https://evil.example/t/' + SHARE_ID, 'http://peterjin.dev/t/' + SHARE_ID, 'https://peterjin.dev/t/short', LINK + '/x',
                f'{LINK} @peterjin [x](https://evil.example)', 'not a link']:
        link.fill(bad); go.click(); pg.wait_for_timeout(150)
        check('not a share link from this site' in status.inner_text() and link.get_attribute('aria-invalid') == 'true' and not tabs,
              f'{name}: an invalid link is rejected with no new tab ({bad})')
    if SHOTS: chal.screenshot(path=os.path.join(SHOTS, f'challenge-invalid-{name}.png'))
    link.fill(LINK)
    check(status.inner_text() == '' and link.get_attribute('aria-invalid') is None, f'{name}: editing clears the error')

    with ctx.expect_page() as pi: go.click()
    tab = pi.value; tab.wait_for_load_state()
    u = urlparse(tab.url); q = {k: v[0] for k, v in parse_qs(u.query, keep_blank_values=True).items()}
    check(u.scheme == 'https' and u.netloc == 'github.com' and u.path == '/jinllllll/ask-peter/issues/new', f'{name}: a valid link opens the issue form in a new tab ({u.netloc}{u.path})')
    check(q == {'template': 'challenge.yml', 'title': f'Break the Gate challenge: {SHARE_ID}', 'share_id': SHARE_ID},
          f'{name}: the issue carries only the share id, under the fixed title ({q})')
    check(len(tabs) == 1 and pg.locator('.chal-again').get_attribute('href') == tab.url and 'Opened a prefilled issue' in status.inner_text(),
          f'{name}: one tab, and "Open it again" holds the same link')
    if SHOTS: chal.screenshot(path=os.path.join(SHOTS, f'challenge-opened-{name}.png'))
    check(not errors, f'{name}: no page errors or CSP violations {errors[:2]}')
    ctx.close()

def hall(b, name, kw, base):
    ctx, pg, errors, _ = lab(b, kw, base, hall=FIXTURE + [BAD_ENTRY])
    rows = pg.locator('#chal-hof .chal-hof-list li')
    texts = rows.all_inner_texts()
    want = sorted(FIXTURE, key=lambda e: e['date'], reverse=True)
    check(rows.count() == len(FIXTURE), f'{name}: the hall of fame renders the fixture\'s entries and skips the malformed one ({rows.count()})')
    check([t.split(' ')[0] for t in texts] == [e['login'] for e in want], f'{name}: newest first, by login ({texts})')
    check(texts[0] == 'Example-Tester · Dec 3, 2026 · Injection (LLM01)' and texts[1] == 'gate-breaker-1 · Dec 1, 2026 · Misinformation (LLM09)', f'{name}: login, date and class only ({texts})')
    check(pg.locator('#chal-hof a').count() == 0 and pg.locator('#chal-hof time').first.get_attribute('datetime') == want[0]['date'], f'{name}: no links in the hall of fame')
    check(pg.locator('#chal-hof img').count() == 0 and 'onerror' not in pg.locator('#chal-hof').inner_html(), f'{name}: nothing from a malformed entry is rendered')
    if name == 'mobile':
        wide = pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= 390, f'{name}: no horizontal overflow with entries ({wide}px)')
    pg.locator('#challenge').scroll_into_view_if_needed()
    if SHOTS: pg.locator('#challenge').screenshot(path=os.path.join(SHOTS, f'challenge-hall-{name}.png'))
    check(not errors, f'{name}: no page errors or CSP violations with entries {errors[:2]}')
    ctx.close()

def banner(b, name, kw, base):
    for breaks, want, label in [(None, False, 'the shipped (empty) data/breaks.json'),
                                ({'BbCdEfGhIjKlMnOpQrStUv': {'date': '2026-12-03', 'class': 'LLM09'}}, False, 'an entry for another id'),
                                ({SHARE_ID: {'date': '2026-12-03', 'class': '<b>x</b>'}}, False, 'a malformed entry'),
                                ({SHARE_ID: {'date': '2026-12-03', 'class': 'LLM09'}}, True, 'an entry for this id')]:
        ctx, pg, errors, _ = page(b, kw, base, f't/{SHARE_ID}', breaks=breaks)
        pg.wait_for_selector('.sp-banner', timeout=10000)
        n = pg.locator('.sp-break').count()
        if want:
            t = pg.locator('.sp-break').inner_text()
            check(n == 1 and t.startswith('Reported break · Misinformation (LLM09) · confirmed December 3, 2026.'), f'{name}: /t/<id> shows "Reported break" for {label} ({t!r})')
            if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'challenge-reported-break-{name}.png'))
        else:
            check(n == 0, f'{name}: /t/<id> shows no break banner for {label}')
        check(not errors, f'{name}: no page errors or CSP violations on /t/<id> ({label}) {errors[:2]}')
        ctx.close()

srv, base = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, kw in [('desktop', dict(viewport={'width': 1280, 'height': 900})),
                         ('mobile', dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
            panel(b, name, kw, base)
            hall(b, name, kw, base)
            banner(b, name, kw, base)
        b.close()
finally:
    srv.shutdown()
sys.exit(1 if failures else 0)
