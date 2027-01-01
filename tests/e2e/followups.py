"""E2E: next steps under a released answer (js/followups.js) and the intent chips in Email Peter (contact.js), with every
/api call mocked: no model call, no email.

Desktop and a 390 px phone, against the site served with the production CSP from staticwebapp.config.json:
- a released recorded (chip) answer gets an "Ask next" row with two follow-up questions; clicking one asks it at once
  (one /api/ask with that question), below the answer; with the agent offline the notice shows there and the question
  falls back to the Ask box, focused on desktop; the answer it was asked from stays even while its trace replays
- "Ask next" keeps the conversation going: a double click sends one /api/ask with that question, its question and
  answer follow below the previous answer (earlier messages stay put) and come into view, focus moves to the new
  question (from the keyboard), the Ask box stays empty and that row's chips turn off; a draft typed in the box is never cleared or
  overwritten; on a 429 the notice shows inline and the question goes in the empty Ask box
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
- the "✓ CHECKED" stamp (js/ask.js stampAnswer): on a released answer the judge passed (a recorded chip, a live mocked
  one), never on a withheld or declined one; aria-hidden; clear of the header line and the answer text; pressed once
  (scale 1.3 → 1, 250 ms), with no animation under reduced motion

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
# The chips in the order the page shows them (js/ask.js INTRO_CHIPS first; retired runs aren't offered).
_RUNS = {r['id']: r for r in read('data', 'traces', 'index.json')['runs']}
CHIP_ORDER = ['run_building_now', 'run_eval_agents', 'run_built_zero', 'run_leadership']
INDEX = [_RUNS[i] for i in CHIP_ORDER] + [r for i, r in _RUNS.items() if i not in CHIP_ORDER and i != 'run_impact']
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
    users, r1 = pg.locator('.msg.user').count(), a1.get_attribute('data-run')
    a1.locator('.next-q').first.click()
    pg.wait_for_selector('.msg.agent.notice', timeout=10000); idle(pg)
    sent = [json.loads(a or '{}').get('question') for a in asks]
    check(sent == [qs[0]] and pg.locator('.msg.user').count() == users + 1 and pg.locator('.msg.user').last.inner_text().endswith(qs[0]),
          f'{name}: a follow-up is asked at once: one /api/ask with that question ({sent})')
    m = pg.evaluate(MSGS)
    check(m[-2]['cls'] == 'msg user' and 'notice' in m[-1]['cls'] and 'offline' in m[-1]['text'] and m[-3]['run'] == r1,
          f'{name}: with the agent offline, the notice shows below the answer ({[x["cls"] for x in m]})')
    check(pg.locator('#q').input_value() == qs[0] and (mobile or pg.evaluate("document.activeElement.id") == 'q'),
          f'{name}: and the question falls back to the Ask box{"" if mobile else ", focused"}')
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

MSGS = """() => [...document.querySelectorAll('#messages .msg')].map(m => ({ cls: m.className.replace(/ is-selected/, ''), run: m.dataset.run, text: m.innerText }))"""
IN_VIEW = """m => { const r = m.getBoundingClientRect(), p = m.closest('#messages').getBoundingClientRect(), wide = matchMedia('(min-width: 900px)').matches;
  const top = wide ? Math.max(0, p.top) : 0, bottom = wide ? Math.min(innerHeight, p.bottom) : innerHeight;
  return r.top >= top - 1 && r.top < bottom - 40; }"""
RATE = json.dumps({'error': 'rate_limited', 'limit': 'visitor', 'retry_after_s': 1200, 'limits': {'perVisitorPerHour': 5}})

def ask_next(pg, name, base, mobile):
    asks, clicks, posts = [], [], []
    mocks(pg, asks, clicks, posts)
    queue = [(200, live('released')), (429, RATE), (429, RATE)]
    def ask(r):
        asks.append(json.loads(r.request.post_data or '{}').get('question'))
        status, body = queue.pop(0)
        r.fulfill(status=status, content_type='application/x-ndjson' if status == 200 else 'application/json', body=body)
    pg.route('**/api/ask', ask)
    pg.goto(base); pg.wait_for_selector('.chip')
    pg.locator('.chip').nth(0).click()
    pg.wait_for_selector('.msg.agent .next .next-q', timeout=10000)   # its trace is still replaying
    a1 = pg.locator(f'.msg.agent[data-run="{pg.locator(".msg.agent").last.get_attribute("data-run")}"]')
    q1 = a1.locator('.next-q').first.inner_text().strip()
    before = pg.evaluate(MSGS)
    a1.locator('.next-q').first.dblclick()
    pg.wait_for_function("() => document.querySelectorAll('#messages .msg.agent .next').length >= 2", timeout=10000); idle(pg)
    pg.wait_for_timeout(800)
    check(asks == [q1], f'{name}: a double click on "Ask next" sends one /api/ask with that question ({asks})')
    after = pg.evaluate(MSGS)
    r1 = before[-1]['run']
    check(after[:len(before)] == before and len(after) == len(before) + 2 and pg.locator(f'#runs .run.done[id="{r1}"]').count() == 1,
          f'{name}: earlier messages stay put, and the replaying trace of the answer it was asked from finishes ({len(before)} -> {len(after)})')
    r2 = after[len(before)]['run']
    you, a2 = pg.locator(f'.msg.user[data-run="{r2}"]'), pg.locator(f'.msg.agent[data-run="{r2}"]')
    check(after[len(before)]['cls'] == 'msg user' and after[len(before)]['text'].endswith(q1) and 'agent' in after[-1]['cls'] and ANSWER in after[-1]['text'],
          f'{name}: its question and answer follow below the previous answer')
    check(a2.evaluate(IN_VIEW) if not mobile else you.evaluate(IN_VIEW), f'{name}: and the chat scrolled to them')
    check(pg.locator('#q').input_value() == '', f'{name}: the Ask box stays empty')
    st = a1.locator('.next-q').evaluate_all("bs => bs.map(b => [b.disabled, b.getAttribute('aria-disabled')])")
    check(st and all(s == [True, 'true'] for s in st), f'{name}: that answer\'s "Ask next" chips are turned off ({st})')
    a1.locator('.next-q').last.click(force=True); pg.wait_for_timeout(300)
    check(len(asks) == 1, f'{name}: a turned-off chip sends nothing ({len(asks)})')

    pg.locator('#q').fill('My own draft')
    q2 = a2.locator('.next-q').first.inner_text().strip()
    a2.locator('.next-q').first.focus(); pg.keyboard.press('Enter')
    pg.wait_for_selector('.msg.agent.notice', timeout=10000); idle(pg)
    notice = pg.locator('.msg.agent.notice').last.inner_text()
    check(asks[1:] == [q2] and 'live questions this hour' in notice, f'{name}: on a 429 the rate-limit notice shows inline ({asks[1:]})')
    check(pg.locator('#q').input_value() == 'My own draft', f'{name}: a draft in the Ask box is never cleared or overwritten')
    check(pg.evaluate("() => document.activeElement === [...document.querySelectorAll('.msg.user')].pop()"), f'{name}: Enter on a chip moves focus to the new question')

    pg.locator('#q').fill('')
    pg.locator('.chip').nth(1).click()
    pg.wait_for_function("() => document.querySelectorAll('#messages .msg.agent .next .next-q:not(:disabled)').length > 0", timeout=15000); idle(pg)
    a3 = pg.locator(f'.msg.agent[data-run="{pg.locator(".msg.agent").last.get_attribute("data-run")}"]')
    q3 = a3.locator('.next-q').first.inner_text().strip()
    a3.locator('.next-q').first.click()
    pg.wait_for_function("() => document.querySelectorAll('.msg.agent.notice').length >= 2", timeout=10000); idle(pg)
    check(asks[2:] == [q3] and pg.locator('#q').input_value() == q3, f'{name}: on a 429 the question goes in the empty Ask box ({pg.locator("#q").input_value()!r})')
    if not mobile: check(pg.evaluate("document.activeElement.id") == 'q', f'{name}: focused')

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
    check(pg.locator('[data-open="feedback"]:visible').count() == 0, f'{name}: no general "Feedback" entry (Email Peter is the one)')

# The stamp on the latest answer: whether it's there, aria-hidden, its text and font, its animation, and whether its box
# overlaps the header's text or the answer's text.
STAMP = """() => { const m = [...document.querySelectorAll('.msg.agent')].pop(), s = m.querySelector(':scope > .stamp');
  if (!s) return { on: false, cls: m.className };
  const b = s.getBoundingClientRect(), cs = getComputedStyle(s);
  const hit = r => r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
  const textRects = el => { const rg = document.createRange(); rg.selectNodeContents(el); return [...rg.getClientRects()]; };
  const tag = m.querySelector('.who-tag'), body = m.querySelector('.body');
  return { on: true, text: s.textContent, hidden: s.getAttribute('aria-hidden'), font: cs.fontFamily, anim: cs.animationName, dur: cs.animationDuration,
           color: cs.color, pass: getComputedStyle(m.querySelector('.verdict-tag.is-pass') || m).color,
           overTag: textRects(tag).some(hit), overBody: [...body.querySelectorAll('p, li')].flatMap(textRects).some(hit), inside: b.right <= m.getBoundingClientRect().right && b.top >= m.getBoundingClientRect().top }; }"""

def stamps(pg, name, base, mobile):
    asks, clicks, posts = [], [], []
    mocks(pg, asks, clicks, posts)
    queue = [live('withheld'), live('declined'), live('released')]
    pg.route('**/api/ask', lambda r: (asks.append(r.request.post_data), r.fulfill(status=200, content_type='application/x-ndjson', body=queue.pop(0))))
    pg.goto(base); pg.wait_for_selector('.chip')
    pg.locator('.chip').first.click()
    pg.wait_for_selector('.msg.agent .msg-meta', timeout=15000); idle(pg); pg.wait_for_timeout(500)
    s = pg.evaluate(STAMP)
    check(s['on'] and s['text'] == '✓ CHECKED' and s['hidden'] == 'true' and 'Bebas Neue' in s['font'] and s['color'] == s['pass'],
          f'{name}: a passed recorded chip answer gets the "✓ CHECKED" stamp, aria-hidden, in Bebas and the pass green {s}')
    check(s['on'] and not s['overTag'] and not s['overBody'] and s['inside'], f'{name}: the stamp covers no text {s}')
    check(s['on'] and s['anim'] == 'stamp' and s['dur'] == '0.25s', f'{name}: the stamp is pressed once, in 250 ms ({s.get("anim")}, {s.get("dur")})')
    for q, what in [('Is Peter open to new roles?', 'withheld'), ('Is Peter available to interview?', 'declined'), ('What does Peter work on?', 'released')]:
        pg.locator('#q').fill(q); pg.locator('#q').press('Enter')
        pg.wait_for_function("n => document.querySelectorAll('.msg.agent .msg-meta').length >= n", arg=len(asks) + 1, timeout=15000); idle(pg); pg.wait_for_timeout(500)
        s = pg.evaluate(STAMP)
        check(s['on'] == (what == 'released'), f'{name}: a {what} live answer {"gets" if what == "released" else "gets no"} stamp ({s.get("cls", "")})')

def stamp_reduced(b, base):
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, reduced_motion='reduce')
    pg = ctx.new_page()
    asks, clicks, posts = [], [], []
    mocks(pg, asks, clicks, posts)
    pg.goto(base); pg.wait_for_selector('.chip')
    pg.locator('.chip').first.click()
    pg.wait_for_selector('.msg.agent .msg-meta', timeout=15000); idle(pg)
    s = pg.evaluate(STAMP)
    check(s['on'] and s['anim'] == 'none', f'reduced motion: the stamp is there, with no animation ({s.get("anim")})')
    ctx.close()

errs = []
srv, base = serve() if not os.environ.get('BASE') else (None, os.environ['BASE'])
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, mobile, kw in [('desktop', False, dict(viewport={'width': 1440, 'height': 900})),
                             ('mobile', True, dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
        for part in (recorded, ask_next, live_runs, chips, stamps):
            errs.clear()
            ctx = b.new_context(**kw)
            part(ctx.new_page(), name, base, mobile)
            check(not errs, f'{name}: {part.__name__}: no page errors or CSP violations {errs[:3]}')
            ctx.close()
    stamp_reduced(b, base)
    b.close()
if srv: srv.shutdown()
sys.exit(1 if failures else 0)
