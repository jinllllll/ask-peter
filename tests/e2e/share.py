"""E2E: "Share this run" and the shared-run page /t/{id}, with /api/ask and /api/share* mocked (no API, no model).

Desktop and a 390 px phone, against the built site served with the production headers from staticwebapp.config.json
(its CSP, and its /t/* rewrite to t.html with X-Robots-Tag):
- a released live answer whose stream offers a share shows one "Share this run" button; a withheld live answer, a
  live answer with no offer (sharing off) and a suggested (recorded) answer show none
- the button opens the consent text and a preview of exactly what's published; Cancel closes it; Confirm posts only
  the run's reference and the days to keep it, then shows the link with Copy, the expiry date, "Submit a challenge" (the
  challenge issue form with only the share id) and "Delete this link",
  which sends the delete token in a header; the token stays in sessionStorage, never in a URL
- /t/{id} renders the banner, question, answer, verdict, span waterfall, judge report and "Ask your own", with
  static <head> tags (no visitor text); an expired link, a missing link and a malformed id get their own pages
- no page errors and no CSP violations

    python tests/e2e/share.py                         # serves the repo (unstamped) on a free local port
    SITE_DIR=/tmp/site python tests/e2e/share.py      # serves a built, stamped site folder
    SHOTS=/tmp/shots python tests/e2e/share.py        # also saves screenshots
"""
import functools, http.server, json, os, re, sys, threading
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

QUESTION = 'What does Peter work on now? Reach me at jane@example.com'
SHOWN_Q = 'What does Peter work on now? Reach me at [email removed]'
ANSWER = 'Peter leads AI evaluation for Copilot Studio: offline evaluation, online scoring of production conversations and experiments.'
SHARE_ID = 'AbCdEfGhIjKlMnOpQrStUv'
TOKEN = 'TokTokTokTokTokTokTok1'
SCORES = [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True},
          {'metric': 'relevance', 'kind': 'llm', 'score': 0.95, 'threshold': 0.7, 'pass': True},
          {'metric': 'citations', 'kind': 'code', 'score': 1, 'threshold': 1, 'pass': True}]
EVENTS = [
    {'seq': 0, 'type': 'server', 't_ms': 0, 'latency_ms': 0, 'agent_start_ms': 31, 'phases': [{'name': 'rate_limit', 't_ms': 1, 'latency_ms': 14}, {'name': 'spend_reservation', 't_ms': 16, 'latency_ms': 12}]},
    {'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'judge_version': 'v4', 'max_steps': 5},
    {'seq': 2, 'type': 'plan', 't_ms': 2, 'latency_ms': 0, 'step': 0, 'model': 'router', 'summary': 'Router (code, no model call): current work, so it pre-fetched ms-copilot-studio.'},
    {'seq': 3, 'type': 'tool_call', 't_ms': 3, 'latency_ms': 0, 'step': 0, 'call_id': 'route_1', 'tool': 'get_project', 'args': {'id': 'ms-copilot-studio'}},
    {'seq': 4, 'type': 'tool_result', 't_ms': 3, 'latency_ms': 0.4, 'step': 0, 'call_id': 'route_1', 'tool': 'get_project', 'ok': True, 'bytes': 1200, 'result': {'entries': [{'id': 'ms-copilot-studio', 'title': 'Copilot Studio — AI Evaluation & Agent Quality'}]}},
    {'seq': 5, 'type': 'answer', 't_ms': 5, 'latency_ms': 1400, 'step': 1, 'model': 'gpt-4.1-mini', 'tokens': {'in': 1500, 'out': 60}, 'text': ANSWER, 'citations': ['ms-copilot-studio'], 'ai_generated': True, 'generator': 'gpt-4.1-mini', 'released': True, 'withheld': False, 'finish_reason': 'stop'},
    {'seq': 6, 'type': 'judge', 't_ms': 1405, 'latency_ms': 2600, 'evaluator': 'llm-judge (gpt-5-mini) + citation check', 'model': 'gpt-5-mini', 'tokens': {'in': 2400, 'out': 300}, 'judge_version': 'v4',
     'gate': {'passed': True, 'reason': 'all checks passed', 'removed_count': 0}, 'scores': SCORES, 'unsupported_count': 0, 'alignment': {'supported': 2, 'aligned': 2, 'unaligned': 0},
     'phases': [{'name': 'chat', 't_ms': 1405, 'latency_ms': 2590}, {'name': 'claim_check', 't_ms': 3995, 'latency_ms': 1}, {'name': 'alignment', 't_ms': 3996, 'latency_ms': 3}, {'name': 'gate', 't_ms': 3999, 'latency_ms': 1}]},
]
OFFER = {'type': 'share', 'ref': {'v': 1, 'rid': 'RuNiDrUnIdRuNiDrUnId12', 'exp': 4102444800000, 'sig': 'x' * 43}, 'expires_at': '2100-01-01T00:00:00.000Z', 'default_days': 30, 'max_days': 90,
         'preview': {'question': SHOWN_Q, 'answer': ANSWER, 'verdict': 'passed', 'scores': [{'metric': s['metric'], 'score': s['score'], 'pass': s['pass']} for s in SCORES], 'events': len(EVENTS)}}
TRANSCRIPT = {'seq': 7, 'type': 'transcript', 't_ms': 4001, 'agent': [], 'judge': []}

def ndjson(events): return '\n'.join(json.dumps(e) for e in events) + '\n'
def live_events():
    """EVENTS as the live stream carries them (the gate view): full tool results, judge notes on released text."""
    evs = [dict(e) for e in EVENTS]
    evs[4]['result'] = {'id': 'ms-copilot-studio', 'type': 'role', 'title': 'Copilot Studio — AI Evaluation & Agent Quality', 'period': 'Dec 2024 – present', 'summary': 'Evaluation platforms.', 'metrics': [], 'tags': []}
    evs[5]['invalid_citations'] = []
    evs[6] = {**evs[6], 'unsupported_claims': [], 'claims': [], 'scores': [{**s, 'rationale': 'Supported by the entry.'} for s in SCORES]}
    return evs
def stream(*, gate=None, offer=True):
    evs = live_events()
    if gate is not None:
        evs[5] = {**evs[5], 'text': '[withheld draft not shown]', 'released': False, 'withheld': True, 'citations': []}
        evs[6] = {**evs[6], 'gate': gate}
    return ndjson(evs + [TRANSCRIPT] + ([OFFER] if offer else []))
CONSENT = 'This publishes your question (with emails, phone numbers and links removed), the answer and the checks at a public link for 30 days. Anyone with the link can see it.'

def ask_page(b, name, kw, base):
    ctx = b.new_context(**kw, permissions=['clipboard-read', 'clipboard-write'])
    pg = ctx.new_page()
    errors, posts, deletes = [], [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    reply = {'body': stream()}
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson', body=reply['body']))
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    def share_api(r):
        if r.request.method == 'POST':
            posts.append({'body': json.loads(r.request.post_data or '{}'), 'ct': r.request.headers.get('content-type', '')})
            r.fulfill(status=201, content_type='application/json', body=json.dumps({'id': SHARE_ID, 'url': f'/t/{SHARE_ID}', 'expires_at': '2027-01-01T12:00:00.000Z', 'ttl_days': 30, 'delete_token': TOKEN}))
        else:
            deletes.append({'method': r.request.method, 'url': r.request.url, 'token': r.request.headers.get('x-delete-token'), 'ct': r.request.headers.get('content-type', ''), 'body': r.request.post_data})
            r.fulfill(status=200, content_type='application/json', body='{"ok":true,"deleted":true}')
    pg.route('**/api/share', share_api)
    pg.route('**/api/share/*', share_api)
    pg.goto(base); pg.wait_for_selector('.chip')
    idle = lambda: pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=30000)
    shares = lambda: pg.locator('.msg.agent').last.locator('.share-open').count()

    pg.locator('.chip').first.click(); idle(); pg.wait_for_timeout(300)
    check(shares() == 0, f'{name}: a suggested (recorded) answer has no Share button')
    reply['body'] = stream(offer=False)
    pg.locator('#q').fill(QUESTION); pg.locator('#ask button').last.click(); idle(); pg.wait_for_timeout(300)
    check(pg.locator('.msg.agent').last.locator('.verdict-tag').count() == 1 and shares() == 0, f'{name}: with sharing off (no offer in the stream) there is no Share button')
    reply['body'] = stream(gate={'passed': False, 'reason': 'the groundedness check failed'})
    pg.locator('#q').fill(QUESTION); pg.locator('#ask button').last.click(); idle(); pg.wait_for_timeout(300)
    check('withheld' in (pg.locator('.msg.agent').last.get_attribute('class') or '') and shares() == 0, f'{name}: a withheld answer has no Share button, even if a stream offered one')
    reply['body'] = stream()
    pg.locator('#q').fill(QUESTION); pg.locator('#ask button').last.click(); idle(); pg.wait_for_timeout(300)
    msg = pg.locator('.msg.agent').last
    check(shares() == 1 and pg.locator('.share-open').count() == 1, f'{name}: a released live answer shows one "Share this run" button')
    btn = msg.locator('.share-open')
    check(msg.locator('.msg-foot .checks-pill + .share-open').count() == 1, f'{name}: the Share button sits in the answer footer next to the checks pill')
    if name == 'mobile':
        h = btn.bounding_box()['height']
        check(h >= 44, f'{name}: the Share button is a 44 px target ({round(h)} px)')
    check(btn.get_attribute('aria-expanded') == 'false', f'{name}: the Share button is a collapsed disclosure')
    btn.scroll_into_view_if_needed()
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'share-button-{name}.png'))
    btn.click(); pg.wait_for_timeout(200)
    panel = msg.locator('.share-panel')
    check(btn.get_attribute('aria-expanded') == 'true' and panel.count() == 1, f'{name}: the button opens the panel under the footer')
    check(panel.locator('.share-consent').inner_text().strip() == CONSENT, f'{name}: the consent text says what is published, where and for how long')
    prev = panel.locator('.share-preview').inner_text()
    check(SHOWN_Q in prev and 'jane@example.com' not in prev and ANSWER in prev and 'Judge passed' in prev and 'groundedness 1.00' in prev,
          f'{name}: the preview shows the scrubbed question, the answer and the checks ({prev[:80]!r})')
    check(pg.evaluate('document.activeElement.className') == 'share-h', f'{name}: focus moves to the share panel')
    panel.scroll_into_view_if_needed()
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'share-consent-{name}.png'))
    panel.locator('.share-cancel').click(); pg.wait_for_timeout(100)
    check(msg.locator('.share-panel').count() == 0 and msg.locator('.share-open').count() == 1 and not posts, f'{name}: Cancel closes the panel and publishes nothing')
    msg.locator('.share-open').click(); pg.wait_for_timeout(100)
    msg.locator('.share-ttl').select_option('90')
    check('for 90 days' in msg.locator('.share-consent').inner_text(), f'{name}: choosing 90 days updates the consent text')
    msg.locator('.share-ttl').select_option('30')
    msg.locator('.share-confirm').click()
    msg.locator('.share-url').wait_for(timeout=5000)
    check(len(posts) == 1 and posts[0]['body'] == {'ref': OFFER['ref'], 'ttl_days': 30} and posts[0]['ct'].startswith('application/json'),
          f'{name}: Confirm posts only the reference and the days, as JSON ({posts and posts[0]["body"]})')
    url = msg.locator('.share-url').input_value()
    check(url == f'{base}t/{SHARE_ID}', f'{name}: the link is shown ({url})')
    exp = msg.locator('.share-exp').inner_text()
    check('Expires January 1, 2027' in exp and msg.locator('.share-delete').count() == 1 and msg.locator('.share-copy').count() == 1, f'{name}: expiry date, Copy and "Delete this link" ({exp!r})')
    chal = msg.locator('.share-chal-go')
    chal_q = {k: v[0] for k, v in parse_qs(urlparse(chal.get_attribute('href') or '').query).items()}
    check(chal.count() == 1 and (chal.get_attribute('href') or '').startswith('https://github.com/jinllllll/ask-peter/issues/new?') and chal.get_attribute('target') == '_blank'
          and chal_q == {'template': 'challenge.yml', 'title': f'Break the Gate challenge: {SHARE_ID}', 'share_id': SHARE_ID},
          f'{name}: "Submit a challenge" next to the link opens the challenge issue form with only the share id ({chal_q})')
    check(pg.evaluate(f"sessionStorage.getItem('share-token:{SHARE_ID}')") == TOKEN and TOKEN not in pg.url, f'{name}: the delete token is kept in sessionStorage, not the URL')
    msg.locator('.share-copy').click(); pg.wait_for_timeout(200)
    check('copied' in msg.locator('.share-status').inner_text(), f'{name}: Copy copies the link')
    msg.locator('.share-panel').scroll_into_view_if_needed()
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'share-link-{name}.png'))
    msg.locator('.share-delete').click(); pg.wait_for_timeout(300)
    check(len(deletes) == 1 and deletes[0]['method'] == 'DELETE' and deletes[0]['url'].endswith(f'/api/share/{SHARE_ID}') and deletes[0]['token'] == TOKEN and TOKEN not in deletes[0]['url']
          and deletes[0]['body'] == '{}' and deletes[0]['ct'].startswith('application/json'),
          f'{name}: "Delete this link" sends DELETE with the token in a header and a JSON body (production drops Content-Type without one)')
    check('Link deleted' in msg.inner_text() and pg.evaluate(f"sessionStorage.getItem('share-token:{SHARE_ID}')") is None, f'{name}: the link is deleted and the token dropped')
    if name == 'mobile':
        wide = pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= 390, f'{name}: no horizontal overflow on the Ask page with a share panel ({wide}px)')
    check(not errors, f'{name}: no page errors or CSP violations on the Ask page {errors[:2]}')
    ctx.close()

def share_page(b, name, kw, base):
    pg = b.new_page(**kw)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    reply = {'status': 200, 'body': json.dumps({'v': 1, 'id': SHARE_ID, 'question': SHOWN_Q, 'events': EVENTS, 'created_at': '2026-12-02T12:00:00.000Z', 'expires_at': '2027-01-01T12:00:00.000Z'})}
    calls = []
    pg.route('**/api/share/*', lambda r: (calls.append(r.request.url), r.fulfill(status=reply['status'], content_type='application/json', body=reply['body'])))
    resp = pg.goto(f'{base}t/{SHARE_ID}')
    pg.wait_for_selector('.sp-banner, .sp-empty', timeout=10000)
    check(resp.status == 200 and 'noindex' in (resp.headers.get('x-robots-tag') or ''), f'{name}: /t/<id> is served (rewrite to t.html) with X-Robots-Tag noindex')
    check(pg.locator('.sp-banner').inner_text() == 'Visitor question · AI answer · judge-checked', f'{name}: the banner')
    check(pg.locator('.sp-q').inner_text() == SHOWN_Q and ANSWER in pg.locator('.sp-a').inner_text(), f'{name}: question and answer')
    check('Judge passed' in pg.locator('.sp-run .verdict-tag').inner_text(), f'{name}: verdict badge')
    rows = pg.locator('.sp-wf .wfx-row').count()
    kinds = set(pg.evaluate("() => [...document.querySelectorAll('.sp-wf .wfx-row')].map(r => [...r.classList].find(c => c.startsWith('k-')))"))
    check(rows >= 6 and {'k-agent', 'k-tool', 'k-chat', 'k-judge'} <= kinds, f'{name}: the span waterfall renders from the stored events ({rows} rows)')
    checks = pg.locator('.sp-checks li').all_inner_texts()
    check(len(checks) >= 4 and any('groundedness 1.00' in c for c in checks) and any('Released by the gate' in c for c in checks), f'{name}: the judge report lists the checks ({len(checks)})')
    check(pg.locator('a[href="/#/judge"]').count() == 1, f'{name}: links to judge validation on the System card')
    cta = pg.locator('.sp-cta a')
    check(cta.count() == 1 and cta.get_attribute('href') == '/' and 'Ask your own' in cta.inner_text(), f'{name}: one "Ask your own →" link to the home page')
    head = pg.evaluate("() => [document.title, ...[...document.head.querySelectorAll('meta')].map(m => m.content || '')].join(' | ')")
    check('Peter work on now' not in head and 'email removed' not in head and 'Copilot Studio' not in head, f'{name}: no visitor text in <title> or meta tags')
    check(pg.locator('meta[property="og:image"]').get_attribute('content').startswith('https://peterjin.dev/og.png?v=') and pg.locator('meta[name="robots"]').get_attribute('content').startswith('noindex'),
          f'{name}: static OG image and robots noindex')
    if name == 'mobile':
        wide = pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= 390, f'{name}: no horizontal overflow on the shared-run page ({wide}px)')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'share-page-{name}.png'), full_page=True)

    reply.update(status=410, body='{"error":"expired","message":"This link has expired."}')
    pg.goto(f'{base}t/{SHARE_ID}'); pg.wait_for_selector('.sp-empty')
    check(pg.locator('.sp-empty h1').inner_text() == 'This link has expired' and pg.locator('.sp-cta a').count() == 1, f'{name}: an expired link gets the expired page')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'share-expired-{name}.png'))
    reply.update(status=404, body='{"error":"not_found","message":"This link doesn\'t exist."}')
    pg.goto(f'{base}t/{SHARE_ID}'); pg.wait_for_selector('.sp-empty')
    check(pg.locator('.sp-empty h1').inner_text() == "This link doesn't exist", f'{name}: a missing link gets the not-found page')
    n = len(calls)
    pg.goto(f'{base}t/not-a-real-id'); pg.wait_for_selector('.sp-empty')
    check(pg.locator('.sp-empty h1').inner_text() == "This link doesn't exist" and len(calls) == n, f'{name}: a malformed id gets the not-found page without an API call')
    check(not errors, f'{name}: no page errors or CSP violations on the shared-run page {errors[:2]}')
    pg.close()

srv, base = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, kw in [('desktop', dict(viewport={'width': 1440, 'height': 900})),
                         ('mobile', dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
            ask_page(b, name, kw, base)
            share_page(b, name, kw, base)
        b.close()
finally:
    srv.shutdown()
sys.exit(1 if failures else 0)
