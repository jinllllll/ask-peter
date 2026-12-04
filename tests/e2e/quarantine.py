"""E2E: "Use my question as a test" under a thumbs-down, with /api/ask and /api/label mocked (no API, no model).

Desktop and a 390 px phone, against the built site served with the production headers from staticwebapp.config.json:
- the checkbox appears only after a thumbs-down on a released live answer whose label_ref carries qh (the server
  offers it only while QUARANTINE_ENABLED is on); not before a vote, not on a thumbs-up, not without qh, not on a
  withheld live answer and not on a suggested (recorded) answer
- the consent text says what is kept, for how long, and that nothing else is
- ticking it posts {mode: feedback, ref, vote: down, quarantine: true, question} as JSON, then shows it was kept
  and disables the box; a refusal (429) unticks it and shows the server's message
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
CONSENT = ('Optional. Peter keeps your question, with emails, phone numbers, links and @handles removed, for up to 30 days so he '
           'can write a reworded test from it. Your wording is never published, and nothing else about you is kept with it.')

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

def run(b, name, kw, base):
    pg = b.new_page(**kw)
    errors, posts = [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    reply = {'body': stream(), 'label': (200, None)}
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson', body=reply['body']))
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    def label(r):
        body = json.loads(r.request.post_data or '{}')
        posts.append({'body': body, 'ct': r.request.headers.get('content-type', '')})
        status, err = reply['label'] if body.get('quarantine') else (200, None)
        if err: r.fulfill(status=status, content_type='application/json', body=json.dumps(err))
        else: r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'stored': 'new', 'judge': 'pass', 'vote': body.get('vote'),
                        **({'quarantine': {'kept': True, 'days': 30}} if body.get('quarantine') else {})}))
    pg.route('**/api/label', label)
    pg.goto(base); pg.wait_for_selector('.chip')
    idle = lambda: pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=30000)
    last = lambda: pg.locator('.msg.agent').last
    def ask(body):
        reply['body'] = body
        pg.locator('#q').fill(QUESTION); pg.locator('#ask button').last.click(); idle(); pg.wait_for_timeout(300)
        return last()

    pg.locator('.chip').first.click(); idle(); pg.wait_for_timeout(300)
    check(last().locator('.fb').count() == 0 and pg.locator('.fb-keep').count() == 0, f'{name}: a suggested (recorded) answer has no vote and no checkbox')
    msg = ask(stream(passed=False))
    check(msg.locator('.fb').count() == 0 and msg.locator('.fb-keep').count() == 0, f'{name}: a withheld live answer has no vote and no checkbox')
    msg = ask(stream(qh=False))
    msg.locator('[data-vote="down"]').click(); pg.wait_for_timeout(200)
    check(msg.locator('.fb-keep').count() == 0, f'{name}: without qh in the reference (keeping questions switched off) a thumbs-down shows no checkbox')

    msg = ask(stream())
    before = len(posts)
    keep = msg.locator('.fb-keep')
    check(keep.count() == 1 and not keep.is_visible(), f'{name}: on a released live answer the checkbox is hidden before any vote')
    msg.locator('[data-vote="up"]').click(); pg.wait_for_timeout(200)
    check(not keep.is_visible(), f'{name}: a thumbs-up shows no checkbox')
    msg.locator('[data-vote="down"]').click(); pg.wait_for_timeout(200)
    cb = keep.locator('input[type="checkbox"]')
    check(keep.is_visible() and cb.count() == 1 and not cb.is_checked(), f'{name}: a thumbs-down shows the checkbox, unticked')
    check(keep.locator('label').inner_text().strip() == 'Use my question as a test', f'{name}: the checkbox label')
    note = keep.locator('.fb-keep-note')
    check(note.inner_text().strip() == CONSENT, f'{name}: the consent text says what is kept and for how long ({note.inner_text()[:60]!r})')
    check(cb.get_attribute('aria-describedby') == note.get_attribute('id'), f'{name}: the checkbox is described by the consent text')
    if name == 'mobile':
        h = keep.locator('label').bounding_box()['height']
        check(h >= 44, f'{name}: the checkbox label is a 44 px target ({round(h)} px)')
        wide = pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= 390, f'{name}: no horizontal overflow with the checkbox shown ({wide}px)')
    keep.scroll_into_view_if_needed()
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'quarantine-checkbox-{name}.png'))
    votes = len(posts)
    check(votes - before == 2 and all('quarantine' not in p['body'] and 'question' not in p['body'] for p in posts), f'{name}: the votes alone send no question ({votes - before} posts)')
    cb.check(); pg.wait_for_timeout(300)
    sent = posts[-1] if len(posts) > votes else None
    check(sent is not None and sent['body'] == {'mode': 'feedback', 'ref': REF, 'vote': 'down', 'quarantine': True, 'question': QUESTION} and sent['ct'].startswith('application/json'),
          f'{name}: ticking posts the reference, a thumbs-down, quarantine: true and the question, as JSON ({sent and sent["body"]})')
    status = keep.locator('.fb-keep-status').inner_text()
    check('Kept for review' in status and '30 days' in status and cb.is_disabled() and cb.is_checked(), f'{name}: it says it was kept and the box is locked ({status!r})')
    msg.locator('[data-vote="up"]').click(); pg.wait_for_timeout(200)
    check(keep.is_visible(), f'{name}: once kept, the confirmation stays even if the vote changes')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'quarantine-kept-{name}.png'))

    reply['label'] = (429, {'error': 'quarantine_limited', 'limit': 'visitor', 'message': 'Your vote is saved, but no more questions can be kept as tests today.'})
    msg = ask(stream())
    msg.locator('[data-vote="down"]').click(); pg.wait_for_timeout(200)
    cb = msg.locator('.fb-keep input[type="checkbox"]')
    cb.click(); pg.wait_for_timeout(300)   # click, not check(): the page unticks it again on the refusal
    check(not cb.is_checked() and not cb.is_disabled() and 'no more questions can be kept' in msg.locator('.fb-keep-status').inner_text(),
          f'{name}: a refusal unticks the box and shows why')
    check(not errors, f'{name}: no page errors or CSP violations {errors[:2]}')
    pg.close()

srv, base = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, kw in [('desktop', dict(viewport={'width': 1440, 'height': 900})),
                         ('mobile', dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
            run(b, name, kw, base)
        b.close()
finally:
    srv.shutdown()
sys.exit(1 if failures else 0)
