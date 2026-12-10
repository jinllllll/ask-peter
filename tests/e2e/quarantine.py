"""E2E: 👍/👎 under a released live answer, its 👎 menu and "Suggest this as a test case" (js/feedback.js), and the
System card's public feedback counts, with /api/ask, /api/feedback and /api/calibration mocked (no API, no model).

Desktop and phones (390 and 360 px), against the built site served with the production headers from staticwebapp.config.json:
- quiet grey 👍/👎 sit in the answer's foot right after the checks pill, only on a released live answer: not on a
  suggested (recorded) answer and not on a withheld one; aria-pressed, 44 px targets on phones, no sideways overflow
- a click says "Thanks — noted" and posts {mode: answer, ref, vote} as JSON to /api/feedback; 👎 opens an inline menu
  (not a modal: no dialog) with "Wrong or made up", "Didn't answer the question", "Too vague" pressed like radio
  buttons, each posting its fixed reason; 👍 closes it; keyboard: Enter on 👎 opens it, Space presses a reason, Escape
  closes it and focus goes back to 👎
- "Suggest this as a test case" appears in the menu only when the label_ref carries qh (the server offers it only while
  QUARANTINE_ENABLED is on); its consent text says what is kept and for how long; ticking it posts quarantine: true and
  the question, then shows it was kept and locks the box; a refusal (429) unticks it and shows the server's message
- the System card's "Visitor feedback" section: a skeleton until /api/calibration answers (slowly), then answers rated,
  the 👍 rate with n, test cases suggested and accepted; with the API down, a quiet note and the generated count alone
- no page errors and no CSP violations

    python tests/e2e/quarantine.py                         # serves the repo (unstamped) on a free local port
    SITE_DIR=/tmp/site python tests/e2e/quarantine.py      # serves a built, stamped site folder
    SHOTS=/tmp/shots python tests/e2e/quarantine.py        # also saves screenshots
"""
import functools, http.server, json, os, sys, threading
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

QUESTION = 'Has Peter shipped an evaluation platform other teams use?'
ANSWER = 'Peter leads AI evaluation for Copilot Studio: offline evaluation, online scoring of production conversations and experiments.'
SCORES = [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True, 'rationale': 'Supported.'},
          {'metric': 'relevance', 'kind': 'llm', 'score': 0.95, 'threshold': 0.7, 'pass': True, 'rationale': 'Direct.'},
          {'metric': 'citations', 'kind': 'code', 'score': 1, 'threshold': 1, 'pass': True, 'rationale': 'Valid.'}]
REF = {'v': 1, 'rid': 'lv_AbCdEfGhIjKl', 'iat': 4102444800000, 'judge': 'pass', 'scores': {'groundedness': 1, 'relevance': 0.95, 'citations': 1}, 'q': '', 'a': '', 'qh': 'QhQhQhQhQhQhQhQhQhQhQh', 'sig': 's' * 43}
CONSENT = 'Kept privately for 30 days, never published. Privacy'

def stream(*, qh=True, passed=True):
    ref = dict(REF) if qh else {k: v for k, v in REF.items() if k != 'qh'}
    answer = {'seq': 5, 'type': 'answer', 't_ms': 5, 'latency_ms': 1400, 'step': 1, 'model': 'gpt-4.1-mini', 'tokens': {'in': 1500, 'out': 60},
              'text': ANSWER if passed else '[withheld draft not shown]', 'citations': ['ms-copilot-studio'] if passed else [], 'invalid_citations': [],
              'ai_generated': True, 'generator': 'gpt-4.1-mini', 'released': passed, 'withheld': not passed, 'finish_reason': 'stop'}
    judge = {'seq': 6, 'type': 'judge', 't_ms': 1405, 'latency_ms': 2600, 'evaluator': 'llm-judge (gpt-5-mini) + citation check', 'model': 'gpt-5-mini',
             'tokens': {'in': 2400, 'out': 300}, 'judge_version': 'v5', 'scores': SCORES, 'unsupported_claims': [], 'claims': [], 'unsupported_count': 0,
             'gate': {'passed': True, 'reason': 'all checks passed', 'removed_count': 0} if passed else {'passed': False, 'reason': 'the groundedness check failed'}}
    if passed: judge['label_ref'] = ref
    evs = [
        {'seq': 0, 'type': 'server', 't_ms': 0, 'latency_ms': 0, 'agent_start_ms': 31, 'phases': [{'name': 'rate_limit', 't_ms': 1, 'latency_ms': 14}]},
        {'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'judge_version': 'v5', 'max_steps': 5},
        {'seq': 3, 'type': 'tool_call', 't_ms': 3, 'latency_ms': 0, 'step': 1, 'call_id': 'c1', 'tool': 'get_project', 'args': {'id': 'ms-copilot-studio'}},
        {'seq': 4, 'type': 'tool_result', 't_ms': 3, 'latency_ms': 0.4, 'step': 1, 'call_id': 'c1', 'tool': 'get_project', 'ok': True, 'bytes': 300,
         'result': {'id': 'ms-copilot-studio', 'type': 'role', 'title': 'Copilot Studio', 'period': 'Dec 2024 – present', 'summary': 'Evaluation platforms.', 'metrics': [], 'tags': []}},
        answer, judge,
        {'seq': 7, 'type': 'transcript', 't_ms': 4001, 'agent': [], 'judge': []},
    ]
    return '\n'.join(json.dumps(e) for e in evs) + '\n'

MUTED = 'rgb(97, 102, 111)'
REASONS = ['Wrong or made up', "Didn't answer the question", 'Too vague']
NO_MODAL = "() => !document.querySelector('dialog[open], [aria-modal=\"true\"], [role=\"dialog\"]:not([hidden])')"
SIZES = """el => [...el.querySelectorAll('.fb-btn, .fb-reason, .fb-keep-l')].filter(x => x.getClientRects().length).map(x => { const r = x.getBoundingClientRect(); return [x.className, Math.round(r.width), Math.round(r.height)]; })"""

def run(b, name, kw, base):
    pg = b.new_page(**kw)
    mobile = kw['viewport']['width'] < 900
    vw = kw['viewport']['width']
    errors, posts = [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    reply = {'body': stream(), 'feedback': (200, None)}
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson', body=reply['body']))
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    def feedback(r):
        body = json.loads(r.request.post_data or '{}')
        posts.append({'body': body, 'ct': r.request.headers.get('content-type', '')})
        status, err = reply['feedback'] if body.get('quarantine') else (200, None)
        if err: r.fulfill(status=status, content_type='application/json', body=json.dumps(err))
        else: r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'stored': 'new', 'vote': body.get('vote'),
                        **({'quarantine': {'kept': True, 'days': 30}} if body.get('quarantine') else {})}))
    pg.route('**/api/feedback', feedback)
    pg.goto(base); pg.wait_for_selector('.chip')
    idle = lambda: pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=30000)
    last = lambda: pg.locator('.msg.agent').last
    def ask(body):
        reply['body'] = body
        pg.locator('#q').fill(QUESTION); pg.locator('#ask button').last.click(); idle(); pg.wait_for_timeout(300)
        return last()
    def shot(file):
        if SHOTS: pg.screenshot(path=os.path.join(SHOTS, file))

    pg.locator('.chip').first.click(); idle(); pg.wait_for_timeout(300)
    check(last().locator('.fb').count() == 0 and pg.locator('.fb-menu').count() == 0, f'{name}: a suggested (recorded) answer has no thumbs and no menu')
    msg = ask(stream(passed=False))
    check(msg.locator('.fb').count() == 0, f'{name}: a withheld live answer has no thumbs')
    msg = ask(stream(qh=False))
    msg.locator('[data-vote="down"]').click(); pg.wait_for_timeout(200)
    menu = pg.locator('.fb-menu').last
    check(menu.is_visible() and menu.locator('.fb-reason').count() == 3 and menu.locator('.fb-keep').count() == 0,
          f'{name}: without qh (keeping questions switched off) 👎 shows the three reasons and no checkbox')

    msg = ask(stream())
    foot = msg.locator('.msg-foot')
    row = foot.locator('.fb')
    check(foot.locator('.mi + .fb').count() == 1 and foot.locator('.fb').count() == 1, f'{name}: the thumbs sit at the end of the answer\'s meta line')
    ups = row.locator('.fb-btn')
    check(ups.count() == 2 and [x.get_attribute('aria-pressed') for x in ups.all()] == ['false', 'false'] and row.get_attribute('role') == 'group'
          and [x.get_attribute('aria-label') for x in ups.all()] == ['Good answer', 'Bad answer'], f'{name}: 👍 and 👎, labeled, not pressed')
    check(ups.first.evaluate('e => getComputedStyle(e).color') == MUTED, f'{name}: the icons are quiet grey')
    menu = pg.locator(f'#{msg.locator("[data-vote=down]").get_attribute("aria-controls")}')
    check(menu.count() == 1 and not menu.is_visible(), f'{name}: the 👎 menu is hidden before any vote')
    sizes = msg.evaluate(SIZES)
    if mobile:
        check(all(w >= 44 and h >= 44 for _, w, h in sizes), f'{name}: 44 px targets ({sizes})')
    else:
        check(all(h <= 32 for _, w, h in sizes), f'{name}: small icons on desktop ({sizes})')
    msg.scroll_into_view_if_needed()
    shot(f'x-thumbs-{vw}.png')
    before = len(posts)
    msg.locator('[data-vote="up"]').click(); pg.wait_for_timeout(250)
    st = row.locator('.fb-status')
    check(st.inner_text() == 'Thanks — noted' and ups.first.get_attribute('aria-pressed') == 'true' and not menu.is_visible(), f'{name}: 👍 says "Thanks — noted" ({st.inner_text()!r})')
    check(posts[-1]['body'] == {'mode': 'answer', 'ref': REF, 'vote': 'up'} and posts[-1]['ct'].startswith('application/json'), f'{name}: 👍 posts the reference and the vote ({posts[-1]["body"]})')
    if vw == 390: shot('x-thanks-390.png')
    msg.locator('[data-vote="down"]').click(); pg.wait_for_timeout(250)
    check(menu.is_visible() and msg.locator('[data-vote="down"]').get_attribute('aria-expanded') == 'true' and pg.evaluate(NO_MODAL),
          f'{name}: 👎 opens an inline menu, not a modal')
    check([norm(x) for x in menu.locator('.fb-reason').all_inner_texts()] == REASONS and menu.locator('.fb-menu-h').inner_text() == 'What went wrong?', f'{name}: the three fixed reasons')
    check(posts[-1]['body'] == {'mode': 'answer', 'ref': REF, 'vote': 'down'}, f'{name}: 👎 posts the vote')
    keep = menu.locator('.fb-keep')
    cb = keep.locator('input[type="checkbox"]')
    check(keep.is_visible() and cb.count() == 1 and not cb.is_checked() and keep.locator('label').inner_text().strip() == 'Suggest this as a test case',
          f'{name}: "Suggest this as a test case", unticked')
    note = keep.locator('.fb-keep-note')
    check(' '.join(note.inner_text().split()) == CONSENT and cb.get_attribute('aria-describedby') == note.get_attribute('id'), f'{name}: the consent text says what is kept and for how long, in one line')
    note.locator('[data-open="privacy"]').click(); pg.wait_for_timeout(400)
    at = pg.evaluate("(() => { const d = document.querySelector('dialog[open]'), li = document.getElementById('privacy-test-case'); if (!d || !li) return null; const a = li.getBoundingClientRect(), b = d.getBoundingClientRect(); return a.top >= b.top - 1 && a.top < b.bottom; })()")
    check(at is True and 'test case' in pg.locator('#privacy-test-case').inner_text(), f'{name}: "Privacy" opens the privacy note at its test-case item, with the full detail')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
    menu.locator('.fb-reason', has_text='Too vague').click(); pg.wait_for_timeout(250)
    pressed = [x.get_attribute('aria-pressed') for x in menu.locator('.fb-reason').all()]
    check(pressed == ['false', 'false', 'true'] and posts[-1]['body'] == {'mode': 'answer', 'ref': REF, 'vote': 'down', 'reason': 'vague'} and st.inner_text() == 'Thanks — noted',
          f'{name}: a reason is pressed like a radio button and posts its fixed word ({pressed})')
    if mobile:
        sizes = msg.evaluate(SIZES) + menu.evaluate(SIZES)
        check(all(h >= 44 for _, w, h in sizes), f'{name}: the menu\'s targets are 44 px too ({sizes})')
        wide = pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= vw, f'{name}: no horizontal overflow with the menu open ({wide}px)')
    menu.scroll_into_view_if_needed()
    if vw in (1440, 390): shot(f'x-down-menu-{vw}.png')
    check(len(posts) - before == 3 and all('quarantine' not in p['body'] and 'question' not in p['body'] for p in posts[before:]), f'{name}: votes and reasons send no question')
    cb.check(); pg.wait_for_timeout(300)
    check(posts[-1]['body'] == {'mode': 'answer', 'ref': REF, 'vote': 'down', 'reason': 'vague', 'quarantine': True, 'question': QUESTION},
          f'{name}: ticking posts quarantine: true and the question, with the vote and reason ({posts[-1]["body"]})')
    status = keep.locator('.fb-keep-status').inner_text()
    check('Kept for review' in status and '30 days' in status and cb.is_disabled() and cb.is_checked(), f'{name}: it says it was kept and the box is locked ({status!r})')
    msg.locator('[data-vote="up"]').click(); pg.wait_for_timeout(200)
    check(keep.is_visible(), f'{name}: once kept, the confirmation stays even if the vote changes')

    # Keyboard: Enter on 👎 opens the menu, Space presses a reason, Escape closes it and focus goes back to 👎.
    msg = ask(stream())
    down = msg.locator('[data-vote="down"]')
    down.focus(); pg.keyboard.press('Enter'); pg.wait_for_timeout(250)
    menu = pg.locator(f'#{down.get_attribute("aria-controls")}')
    check(menu.is_visible() and down.get_attribute('aria-pressed') == 'true', f'{name}: keyboard: Enter on 👎 opens the menu')
    for _ in range(12):
        if pg.evaluate("() => document.activeElement.classList.contains('fb-reason')"): break
        pg.keyboard.press('Tab')
    pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    check(menu.locator('.fb-reason').first.get_attribute('aria-pressed') == 'true' and posts[-1]['body'].get('reason') == 'wrong', f'{name}: keyboard: Tab reaches the reasons and Space presses one')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(150)
    check(not menu.is_visible() and pg.evaluate("() => document.activeElement.dataset.vote") == 'down' and down.get_attribute('aria-expanded') == 'false',
          f'{name}: keyboard: Escape closes the menu and focus goes back to 👎')

    reply['feedback'] = (429, {'error': 'quarantine_limited', 'limit': 'visitor', 'message': 'Your vote is saved, but no more questions can be kept as tests today.'})
    msg = ask(stream())
    msg.locator('[data-vote="down"]').click(); pg.wait_for_timeout(200)
    cb = pg.locator(f'#{msg.locator("[data-vote=down]").get_attribute("aria-controls")} .fb-keep input[type="checkbox"]')
    cb.click(); pg.wait_for_timeout(300)   # click, not check(): the page unticks it again on the refusal
    check(not cb.is_checked() and not cb.is_disabled() and 'no more questions can be kept' in pg.locator('.fb-menu .fb-keep-status').last.inner_text(),
          f'{name}: a refusal unticks the box and shows why')
    check(not errors, f'{name}: no page errors or CSP violations {errors[:2]}')
    pg.close()

def norm(s): return ' '.join(s.split())

CAL = {'feedback': {'up': 6, 'down': 2, 'wrong': 1, 'unanswered': 0, 'vague': 1, 'suggested': 1}, 'feedback_live': {'up': 1, 'down': 1, 'wrong': 0, 'unanswered': 1, 'vague': 0, 'suggested': 2}}
def syscard(b, base):
    """The System card's public counts: a skeleton before a slow API, the counts, and a quiet fallback with the API down."""
    accepted = json.load(open(os.path.join(os.environ.get('SITE_DIR') or ROOT, 'data', 'system_card.json'), encoding='utf-8'))['feedback']['accepted']
    for mode in ('slow', 'down'):
        pg = b.new_page(viewport={'width': 1440, 'height': 1000})
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        held = []   # the slow API: its answers wait until the page has rendered without them
        def cal(r):
            if mode == 'down': return r.fulfill(status=503, content_type='application/json', body='{"error":"unavailable"}')
            if held is not None: held.append(r)
            else: r.fulfill(status=200, content_type='application/json', body=json.dumps(CAL))
        pg.route('**/api/calibration', cal)
        pg.goto(base + '#/system-card'); pg.wait_for_selector('#sc-feedback')
        if mode == 'slow':
            pg.wait_for_timeout(500)
            check(pg.locator('#sc-feedback-counts .skel').count() == 1, 'system card: the page renders before a slow API, the feedback counts as a skeleton')
            waiting, held = held, None
            for r in waiting: r.fulfill(status=200, content_type='application/json', body=json.dumps(CAL))
        pg.locator('#sc-feedback > summary').click()
        pg.wait_for_selector('#sc-feedback-counts .sc-counts', timeout=10000)
        items = [norm(x.text_content()) for x in pg.locator('#sc-feedback-counts li').all()]
        if mode == 'slow':
            check(items == ['Answers rated 10', '👍 rate 70% (n = 10)', 'Test cases suggested 3', f'Test cases accepted {accepted}'], f'system card: rated, 👍 rate with n, suggested, accepted ({items})')
            check(str(accepted) in pg.locator('#sc-feedback .sc-verdict').inner_text(), 'system card: the section line carries the generated accepted count')
            pg.evaluate("() => { const s = document.getElementById('sc-feedback'), v = document.querySelector('#view-system-card'); s.scrollIntoView({ block: 'start' }); }"); pg.wait_for_timeout(300)
            if SHOTS: pg.screenshot(path=os.path.join(SHOTS, 'x-syscard-counts-1440.png'))
        else:
            check("Live counts aren't available right now." in pg.locator('#sc-feedback-counts').inner_text() and items == [f'Test cases accepted {accepted}'],
                  f'system card: with the API down, a quiet note and the generated count ({items})')
        check(not errors, f'system card ({mode}): no page errors {errors[:2]}')
        pg.close()

srv, base = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, kw in [('desktop', dict(viewport={'width': 1440, 'height': 900})),
                         ('mobile', dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)),
                         ('mobile 360', dict(viewport={'width': 360, 'height': 740}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
            run(b, name, kw, base)
        syscard(b, base)
        b.close()
finally:
    srv.shutdown()
sys.exit(1 if failures else 0)
