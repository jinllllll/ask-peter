"""E2E: next steps under a released answer (js/followups.js) and the intent chips in Email Peter (contact.js), with every
/api call mocked: no model call, no email.

Desktop and a 390 px phone, against the site served with the production CSP from staticwebapp.config.json:
- a released recorded (chip) answer gets an "Ask next" row with two follow-up questions; clicking one puts it in the
  Ask box and focuses it without calling /api/ask
- "Talk to Peter about this" shows under the second released answer (not the first); no answer has its own "Email
  Peter" link (the header has it). The link opens the message form with "Re: <topic>" and a blank line in Message and
  no intent chosen, counts the click with one beacon to /api/contact/click ({run, topic} only), and never replaces
  typed text
- live answers (mocked /api/ask NDJSON): a withheld and a declined answer get no row and no link even for a hiring
  question; a released one with a hiring question shows the link at once. With sendBeacon missing the click is still
  counted, and with DIRECT_EMAIL_LIVE on the link opens the email panel and "or send a message here" carries the topic
- intent chips: one Tab stop, arrow keys move, Enter/Space choose; a template goes in with its first [placeholder]
  selected; switching swaps an untouched template, "Just saying hi" clears it, typed text is never replaced; the
  chosen intent is posted (and none when no chip is chosen); chips reset after sending and hide in private feedback
- at 390 px the chips and the next-steps row wrap and nothing runs past the screen edge; no page errors or CSP violations

    python tests/e2e/followups.py                       # serves the repo on a free local port
    SITE_DIR=/tmp/site python tests/e2e/followups.py    # serves a built site folder (tools/build_dist.mjs) instead
"""
import functools, http.server, json, os, sys, threading
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SITE = os.environ.get('SITE_DIR') or ROOT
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
NEXT = read('data', 'followups.json')['entries']
INDEX = read('data', 'traces', 'index.json')['runs']
def cites_of(run_id):
    evs = read('data', 'traces', f'{run_id}.json')['events']
    judge = next(e for e in evs if e['type'] == 'judge'); answer = next(e for e in evs if e['type'] == 'answer')
    return judge['gate'].get('citations') or answer.get('citations') or []
def topic_for(cites): return next((NEXT[c]['topic'] for c in cites if c in NEXT), None)
TEMPLATES = {
    'hiring': "Hi Peter, I'm hiring for [role] at [company]. Would you be open to a quick chat?",
    'engineer': "Hi Peter, I work on [what you work on]. I'd love to compare notes on [topic].",
    'collab': "Hi Peter, I'm organizing [event / project] and wondered if you'd [speak / collaborate] on [topic].",
}

SCORES = [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True, 'rationale': 'ok'},
          {'metric': 'relevance', 'kind': 'llm', 'score': 0.95, 'threshold': 0.7, 'pass': True, 'rationale': 'ok'}]
ANSWER = 'Peter leads AI evaluation for Copilot Studio: offline evaluation, online scoring and experiments.'
def live(kind):
    answer = {'seq': 2, 'type': 'answer', 't_ms': 1, 'latency_ms': 1, 'step': 1, 'model': 'gpt-4.1-mini', 'text': ANSWER, 'citations': ['ms-copilot-studio'], 'ai_generated': True, 'released': True, 'withheld': False}
    judge = {'seq': 3, 'type': 'judge', 't_ms': 2, 'latency_ms': 400, 'evaluator': 'llm-judge', 'unsupported_claims': [], 'claims': [], 'scores': SCORES,
             'gate': {'passed': True, 'reason': 'all checks passed', 'removed_count': 0, 'citations': ['ms-copilot-studio']}}
    if kind == 'withheld':
        answer.update(text='[withheld draft not shown]', citations=[], released=False, withheld=True)
        judge.update(scores=[{**SCORES[0], 'score': 0.2, 'pass': False}, SCORES[1]], gate={'passed': False, 'reason': 'groundedness below threshold'})
    if kind == 'declined':
        answer.update(text="I can't confirm that from Peter's records.", ai_generated=False)
        judge['gate'] = {'passed': True, 'declined': True, 'reason': 'false premise', 'citations': ['ms-copilot-studio'], 'released_text': "I can't confirm that from Peter's records."}
    evs = [{'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'prices': {}}, answer, judge]
    return '\n'.join(json.dumps(e) for e in evs) + '\n'

OVERFLOW = """sel => {
  const vw = document.documentElement.clientWidth;
  const els = [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length);
  return { n: els.length, bad: els.filter(e => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > vw + 0.5; }).map(e => e.className),
           wide: document.documentElement.scrollWidth > vw + 1 };
}"""
SELECTED = "() => { const t = document.querySelector('#cf-message'); return document.activeElement === t ? t.value.slice(t.selectionStart, t.selectionEnd) : null; }"

def mocks(pg, asks, clicks, posts):
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    pg.route('**/api/contact/click', lambda r: (clicks.append({'body': r.request.post_data, 'ct': r.request.headers.get('content-type', '')}), r.fulfill(status=204)))
    pg.route('**/api/contact/start', lambda r: r.fulfill(status=200, content_type='application/json', body='{"token":"tok"}'))
    pg.route('**/api/contact', lambda r: (posts.append(json.loads(r.request.post_data or '{}')), r.fulfill(status=200, content_type='application/json', body='{"ok":true}')))
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))

def idle(pg): pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)

def recorded(pg, name, base, mobile):
    asks, clicks, posts = [], [], []
    mocks(pg, asks, clicks, posts)
    pg.route('**/api/ask', lambda r: (asks.append(r.request.post_data), r.fulfill(status=503, content_type='application/json', body='{}')))
    pg.goto(base); pg.wait_for_selector('.chip')
    chips = pg.locator('.chip')
    first, second = INDEX[0], INDEX[1]
    chips.nth(0).click()
    pg.wait_for_selector('.msg.agent .next .next-q', timeout=10000)
    a1 = pg.locator('.msg.agent').last
    qs = [q.strip() for q in a1.locator('.next-q').all_inner_texts()]
    c1 = cites_of(first['id'])
    want = []
    for c in dict.fromkeys(c1):
        if c in NEXT and len(want) < 2: want.append(NEXT[c]['questions'][0])
    check(a1.locator('.next-h').inner_text().strip() == 'Ask next' and qs == want, f'{name}: a released chip answer gets "Ask next" with one question from each of the first two cited entries ({qs})')
    check(a1.locator('.next-talk').count() == 0 and a1.locator('.msg-mail, .msg-foot [data-open="contact"]').count() == 0,
          f'{name}: no "Talk to Peter" under the first answer, and no per-answer "Email Peter" link (the header has it)')
    users = pg.locator('.msg.user').count()
    a1.locator('.next-q').first.click()
    pg.wait_for_timeout(300)
    check(pg.locator('#q').input_value() == qs[0] and pg.evaluate("document.activeElement.id") == 'q', f'{name}: a follow-up goes in the Ask box, focused')
    check(not asks and pg.locator('.msg.user').count() == users, f'{name}: and is not sent ({len(asks)} /api/ask calls)')
    pg.locator('#q').fill('')
    idle(pg)
    if mobile:
        o = pg.evaluate(OVERFLOW, '.next, .next-q, .next-talk')
        check(o['n'] >= 3 and not o['bad'] and not o['wide'], f'{name}: the next-steps row stays on screen at 390 px ({o})')

    chips.nth(1).click()
    pg.wait_for_selector('.msg.agent .next-talk', timeout=10000)
    a2 = pg.locator('.msg.agent').last
    run = a2.get_attribute('data-run')
    talk = a2.locator('.next-talk')
    check(talk.count() == 1 and ' '.join(talk.inner_text().split()) == 'Talk to Peter about this →', f'{name}: the second released answer shows "Talk to Peter about this →"')
    check(a2.locator('.msg-mail, .msg-foot [data-open="contact"]').count() == 0, f'{name}: and it is that answer\'s only way to reach Peter')
    c2 = cites_of(second['id'])
    q2 = [q.strip() for q in a2.locator('.next-q').all_inner_texts()]
    check(len(q2) == 2 and not {q.lower() for q in q2} & {first['question'].lower(), second['question'].lower()}, f'{name}: two follow-ups under the second answer, none already asked ({q2})')
    idle(pg)
    if mobile:
        o = pg.evaluate(OVERFLOW, '.next, .next-q, .next-talk')
        check(not o['bad'] and not o['wide'], f'{name}: with the link, the row still stays on screen ({o})')
    talk.click()
    dlg = pg.locator('#contact')
    pg.wait_for_selector('#contact[open]')
    topic = topic_for(c2)
    check(pg.locator('#cf-title').inner_text() == 'Email Peter' and pg.locator('#cf-message').input_value() == f'Re: {topic}\n\n', f'{name}: the link opens the form with "Re: {topic}" and a blank line')
    check(pg.locator('.cf-chip[aria-checked="true"]').count() == 0, f'{name}: no intent chip is preselected')
    pg.wait_for_timeout(300)
    body = json.loads(clicks[0]['body']) if clicks else {}
    check(len(clicks) == 1 and body == {'run': run, 'topic': next(c for c in c2 if c in NEXT)} and clicks[0]['ct'].startswith('application/json'),
          f'{name}: one beacon to /api/contact/click with only the run and the entry id ({clicks})')
    pg.locator('#cf-message').fill('My own words')
    pg.keyboard.press('Escape')
    talk.click(); pg.wait_for_selector('#contact[open]')
    check(pg.locator('#cf-message').input_value() == 'My own words', f'{name}: the link never replaces typed text')
    pg.keyboard.press('Escape')
    check(not dlg.is_visible(), f'{name}: Escape closes the form')

def live_runs(pg, name, base, mobile):
    asks, clicks, posts = [], [], []
    mocks(pg, asks, clicks, posts)
    pg.add_init_script('delete Navigator.prototype.sendBeacon')
    pg.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=open(os.path.join(SITE, *urlparse(r.request.url).path.lstrip('/').split('/')), encoding='utf-8').read()
                                                      .replace('DIRECT_EMAIL_LIVE = false;', 'DIRECT_EMAIL_LIVE = true;')))
    queue = [live('withheld'), live('declined'), live('released')]
    pg.route('**/api/ask', lambda r: (asks.append(r.request.post_data), r.fulfill(status=200, content_type='application/x-ndjson', body=queue.pop(0))))
    pg.goto(base); pg.wait_for_selector('.chip')
    for q, what in [('Is Peter open to new roles?', 'withheld'), ('Is Peter available to interview?', 'declined')]:
        pg.locator('#q').fill(q); pg.locator('#q').press('Enter')
        pg.wait_for_selector('.msg.agent .msg-foot .to-trace', timeout=10000); idle(pg); pg.wait_for_timeout(800)
        m = pg.locator('.msg.agent').last
        check(m.locator('.next, .next-talk').count() == 0, f'{name}: a {what} live answer gets no next steps, even for a hiring question')
    pg.locator('#q').fill('Is Peter hiring for his team?'); pg.locator('#q').press('Enter')
    pg.wait_for_selector('.msg.agent .next-talk', timeout=10000)
    m = pg.locator('.msg.agent').last
    check(m.locator('.next-q').count() == 2, f'{name}: a released live answer gets two follow-ups')
    check(m.locator('.next-talk').count() == 1, f'{name}: a hiring question shows "Talk to Peter" under the first released answer')
    m.locator('.next-talk').click()
    pg.wait_for_selector('#email-peter[open]')
    pg.wait_for_timeout(300)
    check(len(clicks) == 1 and json.loads(clicks[0]['body'])['topic'] == 'ms-copilot-studio', f'{name}: without sendBeacon the click is still counted ({clicks})')
    pg.locator('.ep-to-form').click()
    pg.wait_for_selector('#contact[open]')
    check(pg.locator('#cf-message').input_value() == f"Re: {NEXT['ms-copilot-studio']['topic']}\n\n", f'{name}: with direct email on, "or send a message here" carries the topic')
    pg.keyboard.press('Escape')
    check(len(asks) == 3, f'{name}: three live questions asked ({len(asks)})')

def chips(pg, name, base, mobile):
    asks, clicks, posts = [], [], []
    mocks(pg, asks, clicks, posts)
    pg.goto(base); pg.wait_for_selector('.chip')
    pg.locator('.head-r [data-open="contact"]').click()
    pg.wait_for_selector('#contact[open]')
    group = pg.locator('.cf-intents')
    check(group.get_attribute('role') == 'radiogroup' and pg.locator('.cf-chip[role="radio"]').count() == 4 and pg.locator('.cf-chip[tabindex="0"]').count() == 1,
          f'{name}: four intent chips in a radiogroup, one Tab stop')
    check([c.strip() for c in pg.locator('.cf-chip').all_inner_texts()] == ["I'm hiring", 'Fellow engineer', 'Collaborate / speak', 'Just saying hi'], f'{name}: chip labels')
    if mobile:
        ys = {round(c.bounding_box()['y']) for c in pg.locator('.cf-chip').all()}
        o = pg.evaluate(OVERFLOW, '.cf-intents, .cf-chip')
        check(len(ys) > 1 and not o['bad'], f'{name}: the chips wrap at 390 px, every one on screen ({len(ys)} rows, {o})')
    pg.locator('#cf-company').focus(); pg.keyboard.press('Tab')
    check(pg.evaluate("document.activeElement.dataset.intent") == 'hiring', f'{name}: Tab reaches the first chip')
    pg.keyboard.press('ArrowRight')
    check(pg.evaluate("document.activeElement.dataset.intent") == 'engineer' and pg.locator('.cf-chip[aria-checked="true"]').count() == 0, f'{name}: an arrow key moves focus without choosing')
    pg.keyboard.press('Enter')
    check(pg.locator('.cf-chip[data-intent="engineer"]').get_attribute('aria-checked') == 'true' and pg.locator('#cf-message').input_value() == TEMPLATES['engineer'],
          f'{name}: Enter chooses the chip and inserts its template')
    check(pg.evaluate(SELECTED) == '[what you work on]', f'{name}: the first placeholder is selected in the focused Message')
    pg.keyboard.press('Shift+Tab')
    check(pg.evaluate("document.activeElement.dataset.intent") == 'engineer', f'{name}: Shift+Tab returns to the chosen chip')
    pg.keyboard.press('ArrowLeft'); pg.keyboard.press(' ')
    check(pg.locator('#cf-message').input_value() == TEMPLATES['hiring'] and pg.evaluate(SELECTED) == '[role]', f'{name}: Space chooses; an untouched template is swapped, "[role]" selected')
    pg.keyboard.type('Staff engineer')
    typed = TEMPLATES['hiring'].replace('[role]', 'Staff engineer')
    check(pg.locator('#cf-message').input_value() == typed, f'{name}: typing replaces the placeholder')
    for k in ['collab', 'hello', 'collab']:
        pg.locator(f'.cf-chip[data-intent="{k}"]').click()
        check(pg.locator('#cf-message').input_value() == typed and pg.locator(f'.cf-chip[data-intent="{k}"]').get_attribute('aria-checked') == 'true', f'{name}: choosing "{k}" never replaces typed text')
    pg.locator('.cf-chip[data-intent="collab"]').click()
    check(pg.locator('.cf-chip[aria-checked="true"]').count() == 0 and pg.locator('#cf-message').input_value() == typed, f'{name}: clicking the chosen chip again clears the choice, text kept')
    pg.locator('#cf-message').fill('')
    pg.locator('.cf-chip[data-intent="collab"]').click()
    check(pg.locator('#cf-message').input_value() == TEMPLATES['collab'] and pg.evaluate(SELECTED) == '[event / project]', f'{name}: an emptied Message takes a template again')
    check(pg.locator('#cf-count').inner_text().startswith(f'{len(TEMPLATES["collab"])} /'), f'{name}: the counter follows the template')
    pg.locator('.cf-chip[data-intent="hello"]').click()
    check(pg.locator('#cf-message').input_value() == '', f'{name}: "Just saying hi" clears an untouched template')
    pg.locator('.cf-chip[data-intent="hiring"]').click()
    pg.locator('#cf-name').fill('Jane Doe'); pg.locator('#cf-email').fill('jane@acme.example')
    pg.locator('#cf-message').fill('Hi Peter, we are hiring.')
    pg.wait_for_timeout(3100); pg.locator('.cf-send').click(); pg.wait_for_selector('.cf-done:not([hidden])')
    check(posts and posts[-1].get('intent') == 'hiring' and posts[-1].get('kind') == 'contact', f'{name}: the chosen intent is posted ({posts[-1].get("intent") if posts else None})')
    pg.keyboard.press('Escape')
    pg.locator('.head-r [data-open="contact"]').click(); pg.wait_for_selector('#contact[open]')
    check(pg.locator('.cf-chip[aria-checked="true"]').count() == 0 and pg.locator('.cf-chip[tabindex="0"]').get_attribute('data-intent') == 'hiring' and pg.locator('#cf-message').input_value() == '',
          f'{name}: after sending, the chips are reset')
    pg.locator('#cf-name').fill('Jane Doe'); pg.locator('#cf-email').fill('jane@acme.example'); pg.locator('#cf-message').fill('Hello')
    pg.wait_for_timeout(3100); pg.locator('.cf-send').click(); pg.wait_for_selector('.cf-done:not([hidden])')
    check('intent' not in posts[-1], f'{name}: no intent posted when none is chosen')
    pg.keyboard.press('Escape')
    pg.locator('.foot [data-open="feedback"]').click(); pg.locator('.fb-private').click(); pg.wait_for_selector('#contact[open]')
    check(not pg.locator('[data-field="intent"]').is_visible(), f'{name}: private feedback has no intent chips')
    pg.keyboard.press('Escape')

errs = []
srv, base = serve() if not os.environ.get('BASE') else (None, os.environ['BASE'])
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, mobile, kw in [('desktop', False, dict(viewport={'width': 1440, 'height': 900})),
                             ('mobile', True, dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
        for part in (recorded, live_runs, chips):
            errs.clear()
            ctx = b.new_context(**kw)
            part(ctx.new_page(), name, base, mobile)
            check(not errs, f'{name}: {part.__name__}: no page errors or CSP violations {errs[:3]}')
            ctx.close()
    b.close()
if srv: srv.shutdown()
sys.exit(1 if failures else 0)
