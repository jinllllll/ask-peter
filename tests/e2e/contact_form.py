"""E2E: "Email Peter" and "Feedback" (contact.js), with /api/contact mocked: no email is sent, no model is called.

Desktop and mobile:
- the header button opens an accessible dialog; empty fields show errors and send nothing; a valid form posts JSON
  (kind, fields, empty honeypot, the signed form-start token, page context) no sooner than 3 s after the token was
  issued and shows "Sent"; a 429 shows the daily limit; an expired token is refreshed and the form resent once
- a suggested (recorded) answer has no "Email Peter" link of its own; the header's still opens the dialog
- Feedback: the GitHub issue link points at the right issue form with a URL-encoded prefill (question, run id,
  page, browser, viewport, site version); "Send privately" posts kind "feedback" with the run context
- no page errors and no CSP violations (the local server sends the production CSP from staticwebapp.config.json)

    pip install playwright && python -m playwright install chromium
    python tests/e2e/contact_form.py                       # serves the repo on a free local port
    SITE_DIR=/tmp/site python tests/e2e/contact_form.py    # serves a built site folder (tools/build_dist.mjs) instead
    BASE=https://peterjin.dev/ python tests/e2e/contact_form.py
    SHOTS=/tmp/shots python tests/e2e/contact_form.py      # also saves dialog screenshots
"""
import functools, http.server, json, os, sys, threading, time
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
BASE = os.environ.get('BASE')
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
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=os.environ.get('SITE_DIR') or ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

def scenario(pg, name, wide):
    errors, posts, tokens = [], [], []
    reply = {'status': 200, 'body': '{"ok":true}'}
    queued = []   # one-off replies, used before `reply`
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    def api(route):
        posts.append({'body': json.loads(route.request.post_data or '{}'), 'ct': route.request.headers.get('content-type', ''), 't': time.monotonic()})
        r = queued.pop(0) if queued else reply
        route.fulfill(status=r['status'], content_type='application/json', body=r['body'])
    def start(route):
        tokens.append(time.monotonic())
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'token': f'tok{len(tokens)}'}))
    pg.route('**/api/contact', api)
    pg.route('**/api/contact/start', start)
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    pg.goto(BASE); pg.wait_for_selector('.chip')
    dlg = pg.locator('#contact')

    # Email Peter from the header
    pg.locator('.head-r [data-open="contact"]').click()
    check(dlg.is_visible(), f'{name}: header "Email Peter" opens the dialog')
    check(dlg.get_attribute('aria-labelledby') == 'cf-title' and pg.locator('#cf-title').inner_text() == 'Email Peter', f'{name}: dialog is labelled "Email Peter"')
    focused = pg.evaluate('document.activeElement.id')
    check(focused == ('cf-name' if wide else 'cf-title'), f'{name}: focus starts on {"the first field" if wide else "the title (no keyboard pop-up)"} ({focused})')
    hp = pg.locator('#cf-website').bounding_box()
    check(pg.locator('#cf-website').get_attribute('tabindex') == '-1' and hp and hp['x'] + hp['width'] <= 0, f'{name}: honeypot is off-screen and unfocusable')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'contact-{name}.png'))
    pg.locator('.cf-send').click()
    check(pg.locator('#cf-name-err').inner_text() == 'Required.' and pg.locator('#cf-message-err').inner_text() == 'Required.', f'{name}: empty form shows field errors')
    check(pg.locator('#cf-name').get_attribute('aria-invalid') == 'true', f'{name}: invalid fields are marked aria-invalid')
    check(not posts, f'{name}: an invalid form sends nothing')
    pg.locator('#cf-name').fill('Jane Doe')
    pg.locator('#cf-email').fill('not-an-email')
    pg.locator('#cf-company').fill('Acme · Recruiter')
    pg.locator('#cf-message').fill('Hi Peter, we have a Staff AI Eval role.\nOpen to a chat?')
    check(pg.locator('#cf-count').inner_text().startswith('55 /'), f'{name}: character counter updates ({pg.locator("#cf-count").inner_text()})')
    pg.locator('.cf-send').click()
    check(pg.locator('#cf-email-err').inner_text().startswith('Enter a valid email'), f'{name}: bad email is caught before sending')
    pg.locator('#cf-email').fill('jane@acme.example')
    pg.locator('.cf-send').click()
    pg.wait_for_selector('.cf-done:not([hidden])')
    b = posts[-1]['body'] if posts else {}
    check(len(posts) == 1 and posts[0]['ct'].startswith('application/json'), f'{name}: one JSON POST to /api/contact')
    check(b.get('kind') == 'contact' and b.get('name') == 'Jane Doe' and b.get('email') == 'jane@acme.example' and b.get('company') == 'Acme · Recruiter', f'{name}: fields posted as typed')
    check(b.get('website') == '' and b.get('form_token') == 'tok1' and len(tokens) == 1, f'{name}: empty honeypot and the form-start token ({b.get("form_token")}, {len(tokens)} fetched)')
    check(posts[0]['t'] - tokens[0] >= 3.0, f'{name}: sent no sooner than 3 s after the token was issued ({posts[0]["t"] - tokens[0]:.1f} s)')
    check(set(b.get('context', {})) == {'page', 'version'}, f'{name}: contact sends only page and version context ({b.get("context")})')
    check('Thanks, Jane.' in pg.locator('.cf-done').inner_text(), f'{name}: success message shown')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'contact-sent-{name}.png'))
    pg.keyboard.press('Escape')
    check(not dlg.is_visible(), f'{name}: Escape closes the dialog')

    # Over the daily limit
    reply.update(status=429, body='{"error":"rate_limited","limit":"visitor","retry_after_s":3600}')
    pg.locator('.head-r [data-open="contact"]').click()
    check(pg.locator('#cf-name').input_value() == '', f'{name}: the form is fresh after a sent message')
    pg.locator('#cf-name').fill('Jane'); pg.locator('#cf-email').fill('jane@acme.example'); pg.locator('#cf-message').fill('Hello again')
    pg.wait_for_timeout(3100); pg.locator('.cf-send').click()
    pg.wait_for_selector('.cf-status:has-text("limit for today")')
    check(pg.locator('.cf-status a[href*="linkedin.com"]').count() == 1, f'{name}: 429 points to LinkedIn')
    pg.keyboard.press('Escape')
    reply.update(status=200, body='{"ok":true}')
    pg.locator('.head-r [data-open="contact"]').click()      # the draft survives a close; sending it right away must not look like a bot
    pg.locator('.cf-send').click(); pg.wait_for_selector('.cf-done:not([hidden])')
    check(posts[-1]['body'].get('form_token') == 'tok2' and len(tokens) == 2, f'{name}: a reopened draft keeps its form token ({posts[-1]["body"].get("form_token")}, {len(tokens)} fetched)')
    pg.keyboard.press('Escape')

    # An expired form token: the page gets a fresh one and sends once more, still no sooner than 3 s after it
    queued.append({'status': 400, 'body': '{"error":"form_expired","message":"This form expired. Send it again."}'})
    pg.locator('.head-r [data-open="contact"]').click()
    pg.locator('#cf-name').fill('Jane'); pg.locator('#cf-email').fill('jane@acme.example'); pg.locator('#cf-message').fill('Third time')
    n = len(posts)
    pg.locator('.cf-send').click(); pg.wait_for_selector('.cf-done:not([hidden])', timeout=20000)
    check(len(posts) == n + 2 and [p['body'].get('form_token') for p in posts[n:]] == ['tok3', 'tok4'], f'{name}: an expired token is replaced and the form resent once ({[p["body"].get("form_token") for p in posts[n:]]})')
    check(posts[-1]['t'] - tokens[-1] >= 3.0, f'{name}: the resend waits 3 s for the new token ({posts[-1]["t"] - tokens[-1]:.1f} s)')
    pg.keyboard.press('Escape')

    # After a suggested answer: no per-answer "Email Peter" link (the header's and "Talk to Peter about this" remain)
    pg.locator('.chip').first.click()
    pg.wait_for_selector('.msg.agent .msg-meta .to-trace', timeout=60000)
    check(pg.locator('.msg.agent .msg-mail, .msg.agent .msg-foot [data-open="contact"]').count() == 0, f'{name}: a suggested answer has no "Email Peter" link of its own')
    pg.locator('.head-r [data-open="contact"]').click()
    check(dlg.is_visible() and pg.locator('#cf-title').inner_text() == 'Email Peter', f'{name}: the header\'s "Email Peter" still opens the dialog after an answer')
    pg.keyboard.press('Escape')

    # Feedback → GitHub issue (prefilled) and → Send privately
    run = pg.locator('.msg.user.is-selected[data-run]').first.get_attribute('data-run') if pg.locator('.msg.user.is-selected').count() else ''
    if not run:
        pg.locator('.msg.agent .to-trace').first.click()
        run = pg.locator('.msg.user.is-selected[data-run]').first.get_attribute('data-run')
    question = pg.locator(f'.msg.user[data-run="{run}"] p').inner_text().strip()
    # No general "Feedback" entry any more (the header's Email Peter is the one way to write): the rest of this block
    # runs only where an opener still exists.
    check(pg.locator('[data-open="feedback"]:visible').count() == 0 and pg.locator('.foot').get_by_text('Feedback').count() == 0,
          f'{name}: no "Feedback" link anywhere on the page')
    check(pg.locator('.foot [data-open="contact"]').count() == 0 and pg.locator('.head-r [data-open="contact"]').count() == 1, f'{name}: one "Email Peter" (the header\'s), none in the footer')
    opener = pg.locator('[data-open="feedback"]')
    if opener.count() == 0:
        pg.keyboard.press('Escape')
        check(pg.locator('.foot [data-open="privacy"]:visible').count() == 1 and 'AI' in pg.locator('#privacy').inner_text() and 'Email Peter' in pg.locator('#privacy').inner_text(), f'{name}: privacy note covers the contact form')
        check(not errors, f'{name}: no page errors or CSP violations {errors[:3]}')
        return
    opener.click()
    fb = pg.locator('#feedback')
    check(fb.is_visible() and pg.evaluate('document.activeElement.id') == 'fb-title', f'{name}: Feedback opens with focus on its title')
    pg.locator('.fb-kind:has-text("answer is wrong")').click()
    href = pg.locator('.fb-gh').get_attribute('href')
    u = urlparse(href); q = parse_qs(u.query)
    check(u.netloc == 'github.com' and u.path == '/jinllllll/ask-peter/issues/new', f'{name}: issue link goes to the repo ({u.netloc}{u.path})')
    check(q.get('template') == ['answer.yml'], f'{name}: answer issue form selected')
    check(q.get('run_id') == [run] and q.get('question') == [f'`{question}`'], f'{name}: run id and question prefilled, the question as an inert code span ({run})')
    ctx = (q.get('context') or [''])[0]
    vw = pg.viewport_size
    for want in ['Page: https://peterjin.dev/#/', f'Run: {run}', f'Viewport: {vw["width"]}x{vw["height"]}', 'Site version: ', 'Browser: ']:
        check(want in ctx, f'{name}: context has "{want.strip()}"')
    check(' ' not in href and '\n' not in href and '%0A' in href and q.get('title', [''])[0].startswith('Wrong or weak answer: '), f'{name}: prefill is URL-encoded')
    check(pg.locator('.fb-gh').get_attribute('target') == '_blank' and 'noopener' in pg.locator('.fb-gh').get_attribute('rel'), f'{name}: issue link opens a new tab with noopener')
    pg.locator('.fb-kind:has-text("Idea")').click()
    check(parse_qs(urlparse(pg.locator('.fb-gh').get_attribute('href')).query).get('template') == ['idea.yml'], f'{name}: switching kind updates the link')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'feedback-{name}.png'))
    pg.locator('.fb-private').click()
    check(not fb.is_visible() and dlg.is_visible() and pg.locator('#cf-title').inner_text() == 'Send feedback privately', f'{name}: "Send privately" opens the private form')
    check(not pg.locator('#cf-company').is_visible() and '(optional)' in pg.locator('label[for="cf-email"]').inner_text(), f'{name}: private feedback needs only a message')
    pg.locator('#cf-name').fill(''); pg.locator('#cf-email').fill('')   # still holds what was typed before the 429
    pg.locator('#cf-message').fill('The trace tab overlaps on my phone.')
    pg.wait_for_timeout(3100); pg.locator('.cf-send').click()
    pg.wait_for_selector('.cf-done:not([hidden])')
    b = posts[-1]['body']
    check(b.get('kind') == 'feedback' and b.get('name') == '' and b.get('email') == '', f'{name}: private feedback posts kind "feedback" without contact details')
    check(b.get('context', {}).get('run') == run and b['context'].get('viewport') == f'{vw["width"]}x{vw["height"]}', f'{name}: private feedback carries the run context')
    pg.keyboard.press('Escape')
    check(pg.locator('.foot [data-open="privacy"]:visible').count() == 1 and 'AI' in pg.locator('#privacy').inner_text() and 'Email Peter' in pg.locator('#privacy').inner_text(), f'{name}: privacy note covers the contact form')
    check(not errors, f'{name}: no page errors or CSP violations {errors[:3]}')

srv = None
if not BASE: srv, BASE = serve()
if SHOTS: os.makedirs(SHOTS, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, wide, kw in [('desktop', True, dict(viewport={'width': 1440, 'height': 900})),
                           ('mobile', False, dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
        scenario(b.new_page(**kw), name, wide)
    b.close()
if srv: srv.shutdown()
sys.exit(1 if failures else 0)
