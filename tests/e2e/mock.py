"""E2E: the recorded mock interview (js/mock.js), against the site served with the production CSP; /api is mocked, so
no model call. The takes aren't approved yet, so most passes use ?mock=preview (which shows unapproved takes under a
"Preview: not approved" banner); one pass serves an approved two-take case from tests/fixtures/mock/hero-take2.json
by intercepting data/mock/index.json, review.json and take2.json, without the preview flag.

At 1440, 390 and 360 px:
- the "▶ Mock interview · 45 s" chip is first in the chip row, outlined, with its aria-label; in the one-row chips it
  stays pinned at the left (sticky, opaque) while the row scrolls, and the chosen chip scrolls to just after it
- while the visitor's own live answer streams it is aria-disabled with "Ready after this answer.", stays focusable, and
  a click starts nothing; it works again once the answer is done
- a click plays hero in one card: the sticky row "Mock interview · n/N · ⏸ ⏭ · ✋ Your turn" (44 px targets, ≤ 48 px tall),
  the sub-line, "AI recruiter · mock" and "Peter's AI" bubbles, "checking…", the "Passed release checks" pill, details ▸,
  the site's withheld notice, one screen-reader line per turn; ⏸ stops auto-advance, ⏭ shows the next turn, "✋ Your turn"
  pauses and focuses the Ask box with "Paused. Your turn."
- the sticky row has no overflow-hidden ancestor and stays at the top of the scroll area while the card scrolls under it
- timers stop on a route change, a hidden tab, collapsing the card and another chip click
- #/mock/hero and #/mock/judge-wrong?take=1 open the card paused with "▶ Play · 45 s" (or its own length), the Ask rail
  item current
- the end card's headline, quoted bullets (whole sentences), "Not shown by the agent: … Ask Peter.", label, actions and
  footer; Copy summary's exact text; "Talk to Peter about this" prefill and its one anonymous count; a turn link
- the first "Ask next" chip after the first answer is the mock interview, once per session
- no sideways overflow, no page errors or CSP violations
Plus reduced motion (no auto-advance; "Next turn"; read live when the setting changes mid-play), keyboard only, the
approved two-take case (latest take by default, "Take 2 of 2 · the first attempt missed 1 question · ▶ Take 1", the miss
line on Take 1, "What changed" to the incident), unapproved and stale-hash takes never showing without the flag, and the
Judge Lab card.

    SITE_DIR=<built site> python tests/e2e/mock.py
    SHOTS=<folder> SITE_DIR=<built site> python tests/e2e/mock.py    # also saves screenshots
"""
import functools, hashlib, http.server, json, os, sys, threading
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

def read_text(*p, root=SITE): return open(os.path.join(root, *p), encoding='utf-8').read()
def read(*p, root=SITE): return json.loads(read_text(*p, root=root))
def sha(text): return hashlib.sha256(text.replace('\r\n', '\n').encode('utf-8')).hexdigest()
FREEZE = read('data', 'mock', 'freeze.json')
HERO = read('data', 'mock', 'hero', 'take1.json')
INDEX = read('data', 'mock', 'index.json')
HERO_S = next(t for i in INDEX['interviews'] if i['slug'] == 'hero' for t in i['takes'] if t['take'] == 1)['seconds']
JW_S = next(t for i in INDEX['interviews'] if i['slug'] == 'judge-wrong' for t in i['takes'] if t['take'] == 1)['seconds']
LABELS = {c['id']: c for c in next(i for i in FREEZE['interviews'] if i['slug'] == 'hero')['checklist']}
TITLE = 'Senior Software Engineer · Tech lead, AI evaluation at Microsoft Copilot Studio (230,000+ organizations)'

SCORES = [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True, 'rationale': 'ok'},
          {'metric': 'relevance', 'kind': 'llm', 'score': 0.95, 'threshold': 0.7, 'pass': True, 'rationale': 'ok'}]
def live_stream():
    evs = [{'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'prices': {}},
           {'seq': 2, 'type': 'answer', 't_ms': 1, 'latency_ms': 1, 'step': 1, 'model': 'gpt-4.1-mini', 'text': 'Peter leads AI evaluation for Copilot Studio.', 'citations': ['ms-copilot-studio'], 'ai_generated': True, 'released': True, 'withheld': False},
           {'seq': 3, 'type': 'judge', 't_ms': 2, 'latency_ms': 400, 'evaluator': 'llm-judge', 'unsupported_claims': [], 'claims': [], 'scores': SCORES,
            'gate': {'passed': True, 'reason': 'all checks passed', 'removed_count': 0, 'citations': ['ms-copilot-studio']}}]
    return '\n'.join(json.dumps(e) for e in evs) + '\n'

# Where the card's sticky row is, against the top of the area that scrolls it (the chat pane on desktop, the window on phones),
# and every ancestor that would stop it sticking (overflow: hidden; clip is fine).
STICKY = """() => {
  const bar = document.querySelector('.mk .mk-bar'), card = bar.closest('.mk');
  const wide = matchMedia('(min-width: 900px)').matches;
  const top = wide ? document.querySelector('#messages').getBoundingClientRect().top : 0;
  const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect();
  const bad = [];
  for (let e = bar.parentElement; e && e !== document.documentElement; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.overflowX === 'hidden' || s.overflowY === 'hidden') bad.push(e.id || e.className || e.tagName);
  }
  return { bar: r.top, top, card: c.top, h: r.height, bottom: r.bottom, vh: innerHeight, bad, pos: getComputedStyle(bar).position };
}"""
SCROLL_CARD = """px => { if (matchMedia('(min-width: 900px)').matches) document.querySelector('#messages').scrollTop += px; else window.scrollBy(0, px); }"""
OVERFLOW = """() => { const vw = document.documentElement.clientWidth;
  const bad = [...document.querySelectorAll('.mk, .mk *, .mock-chip, .next-mock')].filter(e => e.getClientRects().length && !e.closest('.chips'))
    .filter(e => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > vw + 0.5; }).map(e => e.className).slice(0, 5);
  const bar = document.querySelector('.mk-bar');
  return { wide: document.documentElement.scrollWidth > vw + 1, bad, bar: bar ? bar.scrollWidth - bar.clientWidth : 0 }; }"""
TARGETS = """() => [...document.querySelectorAll('.mk-bar button')].map(b => { const r = b.getBoundingClientRect(); return [b.className, Math.round(r.width), Math.round(r.height)]; })"""
PINNED = """() => { const row = document.querySelector('#chips'), pin = row.querySelector('.mock-chip');
  const r = row.getBoundingClientRect(), p = pin.getBoundingClientRect(), cs = getComputedStyle(pin);
  return { left: p.left - r.left, pos: cs.position, bg: cs.backgroundColor, scroll: row.scrollLeft, max: row.scrollWidth - row.clientWidth,
           first: row.firstElementChild === pin, after: getComputedStyle(pin, '::after').backgroundImage }; }"""

errs = []
def setup(pg, clicks=None, asks=None, hold=None):
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and ('Content Security Policy' in m.text or 'Refused' in m.text) else None)
    pg.add_init_script("""Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied = t; return Promise.resolve(); } } });""")
    pg.route('**/api/contact/click', lambda r: ((clicks if clicks is not None else []).append(r.request.post_data), r.fulfill(status=204)))
    pg.route('**/api/contact/start', lambda r: r.fulfill(status=200, content_type='application/json', body='{"token":"tok"}'))
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    def ask(r):
        if asks is not None: asks.append(r.request.post_data)
        if hold is not None: hold.append(r)
        else: r.fulfill(status=200, content_type='application/x-ndjson', body=live_stream())
    pg.route('**/api/ask', ask)

turns = lambda pg: pg.locator('.mk-turn').count()
answers = lambda pg: pg.locator('.mk-a .mk-foot').count()
playing = lambda pg: pg.locator('.mk.is-playing').count() == 1
def skip_to_end(pg):
    for _ in range(8):
        if pg.locator('.mk-endcard').count(): return
        pg.locator('.mk-next').click(); pg.wait_for_timeout(60)
def shot(pg, name):
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, name))

def main_pass(b, base, name, vw, vh):
    errs.clear()
    mobile = vw < 900
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, **({'device_scale_factor': 2, 'is_mobile': True, 'has_touch': True} if mobile else {}))
    pg = ctx.new_page()
    clicks, asks, hold = [], [], []
    setup(pg, clicks, asks, hold)
    pg.goto(base + '?mock=preview#/'); pg.wait_for_selector('.mock-chip')
    chip = pg.locator('.mock-chip')
    first = pg.evaluate("() => { const c = document.querySelector('#chips').firstElementChild; return [c.className, c.innerText.replace(/\\s+/g, ' ').trim(), c.getAttribute('aria-label')]; }")
    check(first == ['mock-chip', '▶ Mock interview · 45 s', 'Recorded mock interview: an AI recruiter questions my AI'], f'{name}: the mock interview chip is first in the chip row with its label ({first})')
    check(pg.evaluate("getComputedStyle(document.querySelector('.mock-chip')).borderTopWidth") != '0px', f'{name}: the chip is outlined')

    # Disabled while the visitor's own live answer streams: focusable, tooltip, a click starts nothing.
    pg.locator('#q').fill('What does Peter work on?'); pg.locator('#q').press('Enter')
    pg.wait_for_function("() => document.querySelector('.mock-chip')?.getAttribute('aria-disabled') === 'true'", timeout=5000)
    check(chip.get_attribute('title') == 'Ready after this answer.' and pg.evaluate("document.getElementById(document.querySelector('.mock-chip').getAttribute('aria-describedby'))?.textContent") == 'Ready after this answer.',
          f'{name}: while the live answer streams the chip is aria-disabled with "Ready after this answer."')
    chip.focus()
    check(pg.evaluate("document.activeElement.className") == 'mock-chip', f'{name}: the disabled chip stays focusable')
    chip.click(force=True); pg.wait_for_timeout(400)
    check(pg.locator('.mk').count() == 0 and pg.locator('#sr-status').text_content() == 'Ready after this answer.', f'{name}: clicking it while disabled starts nothing')
    pg.wait_for_timeout(200)
    hold.pop(0).fulfill(status=200, content_type='application/x-ndjson', body=live_stream())
    pg.wait_for_function("() => !document.querySelector('.mock-chip').hasAttribute('aria-disabled')", timeout=10000)
    check(not chip.get_attribute('title'), f'{name}: when the answer is done the chip works again')
    # The first "Ask next" chip after the visitor's first answer, once per session.
    pg.wait_for_selector('.msg.agent .next', timeout=10000)
    nxt = pg.locator('.msg.agent .next').first
    check(nxt.locator('button').first.get_attribute('class') == 'next-mock' and nxt.locator('.next-mock').inner_text().strip() == '▶ Mock interview · 45 s',
          f'{name}: the first "Ask next" chip after the first answer is the mock interview')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')")
    pg.locator('#chips .chip').nth(0).click()
    pg.wait_for_selector('.msg.agent >> nth=1', timeout=10000); pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    pg.wait_for_timeout(500)
    check(pg.locator('.next-mock').count() == 1, f'{name}: and only once per session')

    # Pinned in the one-row chips: sticky, opaque, a right-edge fade; the chosen chip scrolls to just after it.
    p = pg.evaluate(PINNED)
    check(p['pos'] == 'sticky' and p['first'] and p['bg'] not in ('rgba(0, 0, 0, 0)', 'transparent') and 'gradient' in p['after'], f'{name}: in the one-row chips the mock chip is sticky, opaque, with a right-edge fade ({p})')
    if p['max'] > 0:
        pg.locator('#chips .chip').last.click(); pg.wait_for_timeout(900)
        p2 = pg.evaluate(PINNED)
        gap = pg.evaluate("""() => { const pin = document.querySelector('.mock-chip').getBoundingClientRect(), c = document.querySelector('#chips .chip[aria-current]').getBoundingClientRect(); return c.left - pin.right; }""")
        check(abs(p2['left']) < 3 and p2['scroll'] > 0 and gap >= -1, f'{name}: scrolled, it stays at the left and the chosen chip lands after it (left {p2["left"]:.1f}, gap {gap:.1f})')
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)

    # Play: one card, sticky row, sub-line, bubbles and pacing.
    pg.locator('.next-mock').click()
    pg.wait_for_selector('.mk .mk-turn', timeout=5000)
    check(pg.locator('.mk').count() == 1 and pg.locator('#messages > .mk').count() == 1 and pg.locator('.mk .msg').count() == 0, f'{name}: the interview plays in one group card in the chat, apart from visitor messages')
    check(pg.locator('.mk-banner').inner_text() == 'Preview: not approved', f'{name}: an unapproved take shows only under "Preview: not approved"')
    bar = ' '.join(pg.locator('.mk-bar').inner_text().split())
    check(bar.startswith('Mock interview') and '1/4' in bar and '✋ Your turn' in bar and '⏸' in bar and '⏭' in bar, f'{name}: the sticky row reads "Mock interview · 1/4 · ⏸ ⏭ · ✋ Your turn" ({bar})')
    t = pg.evaluate(TARGETS)
    check(all(w >= 44 and h >= 44 for _, w, h in t), f'{name}: every control in the row is a 44 px target ({t})')
    check(pg.locator('.mk-sub').inner_text() == f'AI recruiter, AI answers · Take 1 · {HERO["date"]} · no memory between turns', f'{name}: the sub-line')
    q = pg.locator('.mk-q').first
    check(' '.join(q.locator('.mk-who').inner_text().split()) == 'AI recruiter · mock' and q.locator('.mk-who svg').count() == 1 and pg.evaluate("getComputedStyle(document.querySelector('.mk-q')).borderTopStyle") == 'dashed',
          f'{name}: "AI recruiter · mock" bubble: dashed outline, robot icon')
    check(q.locator('p').inner_text() == HERO['turns'][0]['question'], f'{name}: turn 1 asks the recorded question')
    pg.wait_for_selector('.mk-a .thinking', timeout=8000)
    check(pg.locator('.mk-a .mk-who').first.inner_text().strip() == "Peter's AI", f'{name}: "checking…" under "Peter\'s AI" before the answer')
    pg.wait_for_selector('.mk-a .mk-foot', timeout=3000)
    a = pg.locator('.mk-a').first
    pill = a.locator('.mk-pill').inner_text().strip()
    check(HERO['turns'][0]['answer']['text'][:60] in a.locator('.mk-text').inner_text() and pill.startswith('✓') and pill.endswith('Passed release checks') and a.locator('.mk-foot > *').count() == 2,
          f'{name}: the answer shows with only its pill, "Passed release checks" ({pill})')
    check(a.locator('details.mk-det:not([open]) > summary').inner_text() == 'details ▸', f'{name}: sources, trace and judge wait behind "details ▸"')
    check(pg.locator('#sr-status').text_content() == f'Turn 1 of 4. Recruiter: {HERO["turns"][0]["question"]}. Answer ready.', f'{name}: one screen-reader line for the turn')
    shot(pg, f'q-player-{vw}-playing.png') if vw in (1440, 390) else None

    # Pause stops auto-advance; ⏭ shows the next turn; play again carries on.
    pg.locator('.mk-pp').click()
    n = turns(pg); pg.wait_for_timeout(7000)
    check(turns(pg) == n and not playing(pg) and pg.locator('.mk-pp').get_attribute('aria-label') == 'Play', f'{name}: ⏸ pauses: no new turn in 7 s')
    pg.locator('.mk-next').click()
    check(turns(pg) == 2 and answers(pg) == 2, f'{name}: ⏭ shows the next turn whole')
    w = pg.locator('.mk-a').nth(1)
    check(w.get_attribute('class').split().count('withheld') == 1 and w.locator('.mk-text').inner_text().startswith('Answer withheld') and w.locator('.mk-pill').count() == 0,
          f'{name}: a withheld turn shows the site\'s withheld notice, no pill')
    pg.locator('.mk-pp').click()
    check(playing(pg), f'{name}: ▶ resumes')
    pg.wait_for_function("() => document.querySelectorAll('.mk-turn').length === 3", timeout=9000)
    check(True, f'{name}: auto-advance reaches turn 3')

    # The sticky row stays visible while the card scrolls under it, with no overflow-hidden ancestor.
    pg.locator('.mk-next').click(); pg.locator('.mk-pp').click()
    s0 = pg.evaluate(STICKY)
    check(s0['pos'] == 'sticky' and not s0['bad'], f'{name}: the row is sticky with no overflow-hidden ancestor ({s0["bad"]})')
    check(s0['h'] <= 48.5, f'{name}: the row is one line, ≤ 48 px ({s0["h"]})')
    pg.evaluate(SCROLL_CARD, int(s0['card'] - s0['top']) + 200)
    pg.wait_for_timeout(300)
    s1 = pg.evaluate(STICKY)
    check(s1['card'] < s1['top'] - 20 and abs(s1['bar'] - s1['top']) <= 1.5 and s1['bottom'] <= s1['vh'], f'{name}: scrolled past the card top, the row stays at the top of the scroll area ({s1})')
    mt = pg.evaluate("() => parseFloat(getComputedStyle(document.querySelector('.mk-turn')).scrollMarginTop)")
    check(mt >= s1['h'], f'{name}: turns scroll in below the row (scroll-margin-top {mt} from the measured {s1["h"]:.0f} px)')
    if not mobile:
        check(pg.evaluate("() => scrollY === 0 && document.querySelector('#view-ask').scrollTop === 0"), f'{name}: playing scrolls only the chat pane, never the page around it')

    # Your turn: pause, the Ask box focused, "Paused. Your turn."
    pg.locator('.mk-pp').click()
    pg.locator('.mk-you').click()
    check(not playing(pg) and pg.evaluate("document.activeElement.id") == 'q' and pg.locator('.mk-status').inner_text() == 'Paused. Your turn.' and pg.locator('#sr-status').text_content() == 'Paused. Your turn.',
          f'{name}: "✋ Your turn" pauses, focuses the Ask box and says "Paused. Your turn."')
    n = turns(pg); pg.wait_for_timeout(5000)
    check(turns(pg) == n, f'{name}: and nothing advances after it')
    pg.locator('.mock-chip').click()
    check(pg.locator('.mk').count() == 1 and playing(pg), f'{name}: clicking the chip again plays on in the same card, no second card')
    pg.locator('.mk-pp').click()

    # End card.
    skip_to_end(pg)
    pg.wait_for_selector('.mk-endcard')
    end = pg.locator('.mk-endcard')
    check(end.locator('h4').inner_text() == '2 answered · 1 not shown · 0 missed · 1 unscored', f'{name}: the headline counts ({end.locator("h4").inner_text()})')
    check(end.locator('.mk-trust').inner_text() == 'AI-generated answers, checked by AI', f'{name}: "AI-generated answers, checked by AI"')
    lis = [' '.join(x.split()) for x in end.locator('.mk-bullets li').all_inner_texts()]
    want = [f'Owned: “{HERO["checklist_results"][0]["quote"]}” Turn 1', f'Scope: “{HERO["checklist_results"][1]["quote"]}” Turn 3',
            f'Not shown by the agent: {LABELS["decision"]["text"]}. Ask Peter.']
    check(lis == want, f'{name}: Owned and Scope quoted whole with turn links, then "Not shown by the agent: … Ask Peter." ({lis})')
    acts = [' '.join(x.split()) for x in end.locator('.mk-actions button').all_inner_texts()]
    check(acts == ['Talk to Peter about this →', 'Ask your own'], f'{name}: the actions ({acts})')
    foot = ' '.join(end.locator('.mk-endfoot').inner_text().split())
    check(foot == 'Copy summary · Next: When the judge is wrong ▶ · How this works', f'{name}: the footer ({foot})')
    check(pg.locator('.mk-pp').get_attribute('aria-disabled') == 'true', f'{name}: the controls rest when it ends')
    shot(pg, f'q-player-{vw}-end.png') if vw in (1440, 360) else None
    end.locator('.mk-copy').click(); pg.wait_for_timeout(200)
    copied = pg.evaluate('window.__copied') or ''
    lines = copied.split('\n')
    check(lines[:3] == [f'From peterjin.dev · recorded Dec 2026 · AI-generated answers, checked by AI', 'Peter Jin (Peng Jin)', TITLE]
          and lines[3:6] == [f'- {x}' for x in [want[0][:-len(' Turn 1')], want[1][:-len(' Turn 3')], want[2]]]
          and lines[6] == base + '#/mock/hero?take=1' and lines[7] == base + 'resume.pdf' and len(lines) == 8,
          f'{name}: Copy summary text ({lines})')
    check(end.locator('.mk-copy').inner_text() == 'Copied ✓', f'{name}: Copy summary confirms')
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'] and not o['bad'] and o['bar'] <= 0, f'{name}: nothing runs past the screen edge ({o})')
    end.locator('.mk-goto').first.click(); pg.wait_for_timeout(600)
    check(pg.evaluate("document.activeElement.id").endswith('-t1'), f'{name}: a turn link goes to its turn')
    end.locator('.mk-talk').click()
    pg.wait_for_selector('#contact[open]')
    check(pg.locator('#cf-message').input_value() == 'Re: Mock interview\n\n', f'{name}: "Talk to Peter about this" opens Email Peter with "Re: Mock interview"')
    pg.wait_for_timeout(300)
    check(len(clicks) == 1 and json.loads(clicks[0]) == {'run': 'mock_hero', 'topic': None}, f'{name}: counted once by the existing counter, no visitor data ({clicks})')
    pg.keyboard.press('Escape')
    end.locator('.mk-own').click()
    check(pg.evaluate("document.activeElement.id") == 'q', f'{name}: "Ask your own" focuses the Ask box')
    check(len(asks) == 1, f'{name}: the interview made no /api/ask call ({len(asks)} = the one typed question)')

    # Next: When the judge is wrong, then timers on route change, a hidden tab, collapsing and another chip.
    end.locator('.mk-nextiv').click()
    pg.wait_for_selector('.mk[data-slug="judge-wrong"] .mk-turn', timeout=6000)
    check(playing(pg) and pg.locator('.mk[data-slug="judge-wrong"] .mk-bar').inner_text().count('/2') == 1, f'{name}: "Next: When the judge is wrong ▶" plays that interview')
    n = turns(pg)
    pg.evaluate("location.hash = '#/lab'"); pg.wait_for_selector('#view-lab:not([hidden])')
    pg.wait_for_timeout(6000)
    check(not playing(pg) and turns(pg) == n, f'{name}: leaving the page clears the timers (no new turn in 6 s)')
    pg.evaluate("location.hash = '#/'"); pg.wait_for_selector('#view-ask:not([hidden])')
    pg.locator('.mk[data-slug="judge-wrong"] .mk-pp').click()
    check(playing(pg), f'{name}: back on Ask, ▶ resumes')
    pg.evaluate("() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); }")
    check(not playing(pg), f'{name}: a hidden tab pauses it')
    pg.evaluate("() => { delete document.hidden; }")
    pg.locator('.mk[data-slug="judge-wrong"] .mk-pp').click()
    pg.locator('.mk[data-slug="judge-wrong"] .mk-title').click()
    check(not playing(pg) and pg.locator('.mk[data-slug="judge-wrong"] .mk-body').is_hidden() and pg.locator('.mk[data-slug="judge-wrong"] .mk-title').get_attribute('aria-expanded') == 'false',
          f'{name}: collapsing the card pauses it')
    pg.locator('.mk[data-slug="judge-wrong"] .mk-title').click()
    pg.locator('.mk[data-slug="judge-wrong"] .mk-pp').click()
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')")
    pg.locator('#chips .chip').nth(1).click()
    check(not playing(pg), f'{name}: another chip click pauses it')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'], f'{name}: still no sideways scroll ({o})')
    check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def permalinks(b, base, name, vw, vh):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    for h, slug, secs, total in [('#/mock/hero', 'hero', HERO_S, 4), ('#/mock/judge-wrong?take=1', 'judge-wrong', JW_S, 2)]:
        pg.goto('about:blank'); pg.goto(base + '?mock=preview' + h); pg.wait_for_selector('.mk .mk-play')
        pg.wait_for_timeout(2500)
        check(pg.locator('.mk').count() == 1 and pg.locator('.mk').get_attribute('data-slug') == slug and turns(pg) == 0 and not playing(pg), f'{name}: {h} opens the card paused at the start')
        check(pg.locator('.mk-play').inner_text() == f'▶ Play · {secs} s' and pg.evaluate("document.activeElement.className").startswith('btn primary sm mk-play'), f'{name}: with "▶ Play · {secs} s", focused')
        check(pg.locator('.rail-item[aria-current="page"]').get_attribute('data-route') == 'ask' and pg.locator('#view-ask').is_visible(), f'{name}: the Ask rail item stays current')
        check(' '.join(pg.locator('.mk-bar').inner_text().split()).startswith(f'Mock interview 0/{total}'), f'{name}: the row counts {total} turns')
    pg.locator('.mk-play').click()
    pg.wait_for_selector('.mk-turn')
    check(playing(pg) and pg.locator('.mk-start').is_hidden(), f'{name}: Play starts it')
    # Without the flag, an unapproved take never shows: no chip, and the permalink opens nothing.
    pg.goto(base + '#/mock/hero'); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(1500)
    check(pg.locator('.mock-chip').count() == 0 and pg.locator('.mk').count() == 0, f'{name}: without ?mock=preview an unapproved take shows nowhere')
    check(not errs, f'{name}: permalinks: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def reduced(b, base, name, vw, vh):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, reduced_motion='reduce')
    pg = ctx.new_page(); setup(pg)
    pg.goto(base + '?mock=preview#/'); pg.wait_for_selector('.mock-chip')
    pg.locator('.mock-chip').click()
    pg.wait_for_selector('.mk-a .mk-foot')
    check(turns(pg) == 1 and pg.locator('.mk-a .thinking').count() == 0 and pg.locator('.mk-step-b').is_visible() and pg.locator('.mk-step-b').inner_text() == 'Next turn',
          f'{name}: reduced motion shows turn 1 whole, no "checking…", and a "Next turn" button')
    pg.wait_for_timeout(8000)
    check(turns(pg) == 1, f'{name}: and never auto-advances')
    pg.locator('.mk-step-b').click()
    check(turns(pg) == 2 and answers(pg) == 2, f'{name}: "Next turn" shows the next turn')
    pg.locator('.mk-step-b').click(); pg.locator('.mk-step-b').click()
    check(pg.locator('.mk-endcard').count() == 1 and pg.evaluate("document.activeElement.tagName") == 'H4', f'{name}: the last "Next turn" ends on the end card, focused')
    ctx.close()
    # Read live: switching the setting mid-play stops auto-advance at once.
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    pg.goto(base + '?mock=preview#/'); pg.wait_for_selector('.mock-chip')
    pg.locator('.mock-chip').click(); pg.wait_for_selector('.mk-turn')
    pg.emulate_media(reduced_motion='reduce'); pg.wait_for_timeout(300)
    n = turns(pg)
    check(pg.locator('.mk-step-b').is_visible() and answers(pg) == n, f'{name}: turning reduced motion on mid-play shows the turn whole and "Next turn"')
    pg.wait_for_timeout(7000)
    check(turns(pg) == n, f'{name}: and auto-advance stops')
    check(not errs, f'{name}: reduced motion: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def keyboard(b, base, name, vw, vh):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    pg.goto(base + '?mock=preview#/'); pg.wait_for_selector('.mock-chip')
    pg.locator('#q').focus()
    def tab_to(sel, limit=40):
        for _ in range(limit):
            pg.keyboard.press('Tab')
            if pg.evaluate(f"!!document.activeElement.closest('{sel}')"): return True
        return False
    check(tab_to('.mock-chip'), f'{name}: Tab reaches the mock interview chip')
    pg.keyboard.press('Enter')
    pg.wait_for_selector('.mk-turn')
    check(playing(pg), f'{name}: Enter plays it')
    check(tab_to('.mk-pp'), f'{name}: Tab reaches ⏸')
    pg.keyboard.press(' ')
    check(not playing(pg), f'{name}: Space pauses')
    pg.keyboard.press('Tab'); pg.keyboard.press('Enter')
    check(answers(pg) >= 1, f'{name}: ⏭ by keyboard')
    pg.keyboard.press('Tab'); pg.keyboard.press('Enter')
    check(pg.evaluate("document.activeElement.id") == 'q' and pg.locator('.mk-status').inner_text() == 'Paused. Your turn.', f'{name}: "✋ Your turn" by keyboard lands in the Ask box')
    check(tab_to('.mk-det > summary'), f'{name}: Tab reaches details ▸')
    pg.keyboard.press('Enter')
    check(pg.locator('.mk-det[open] .mk-dl').count() == 1 and 'Sources' in pg.locator('.mk-det[open]').inner_text(), f'{name}: details open by keyboard: sources, judge and trace')
    det = pg.locator('.mk-det[open]').inner_text()
    check('rationale' not in det.lower() and '[withheld draft not shown]' not in det, f'{name}: details hold no rationales or drafts')
    check(not errs, f'{name}: keyboard: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def two_takes(b, base, name, vw, vh):
    """An approved two-take case without the preview flag: index, review and Take 2 served from the fixture."""
    errs.clear()
    t1 = read_text('data', 'mock', 'hero', 'take1.json'); t2 = read_text('tests', 'fixtures', 'mock', 'hero-take2.json', root=ROOT)
    idx = json.loads(json.dumps(INDEX))
    hero = next(i for i in idx['interviews'] if i['slug'] == 'hero')
    hero['takes'][0]['approved'] = True
    hero['takes'].append({**hero['takes'][0], 'take': 2, 'file': 'data/mock/hero/take2.json', 'sha256': sha(t2), 'turns': 2, 'seconds': 20,
                          'counts': {'answered': 1, 'not_shown': 0, 'missed': 1, 'unscored': 2}, 'fixes': [{'incident': 5, 'title': 'x'}]})
    review = {'hero/take1': {'sha256': sha(t1), 'approved': True, 'classifications': HERO['checklist_results']},
              'hero/take2': {'sha256': sha(t2), 'approved': True, 'fixes': [{'incident': 5}]}}
    def ctx_with(rv):
        ctx = b.new_context(viewport={'width': vw, 'height': vh})
        pg = ctx.new_page(); setup(pg)
        pg.route('**/data/mock/index.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(idx)))
        pg.route('**/data/mock/review.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(rv)))
        pg.route('**/data/mock/hero/take2.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=t2))
        return ctx, pg
    ctx, pg = ctx_with(review)
    pg.goto(base + '#/'); pg.wait_for_selector('.mock-chip')
    check(pg.locator('.mock-chip').count() == 1, f'{name}: approved takes show without the preview flag')
    pg.locator('.mock-chip').click(); pg.wait_for_selector('.mk-turn')
    mk = pg.locator('.mk')
    check(mk.get_attribute('data-take') == '2' and pg.locator('.mk-banner').count() == 0, f'{name}: the latest approved take (Take 2) plays by default, no preview banner')
    check(' '.join(pg.locator('.mk-takes').inner_text().split()) == 'Take 2 of 2 · the first attempt missed 1 question · ▶ Take 1', f'{name}: "Take 2 of 2 · the first attempt missed 1 question · ▶ Take 1" ({pg.locator(".mk-takes").inner_text()})')
    check(pg.locator('.mk-sub').inner_text().startswith('AI recruiter, AI answers · Take 2 ·'), f'{name}: the sub-line names Take 2')
    skip_to_end(pg)
    tag = pg.locator('.mk-turn').nth(1).locator('.mk-missed')
    check(tag.count() == 1 and tag.get_attribute('title') == "The checker found this answer didn't address the question." and tag.inner_text().startswith('Missed the question'),
          f'{name}: the missed turn has the amber "Missed the question" tag and its tooltip')
    check(pg.locator('.mk-turn').nth(0).locator('.mk-missed').count() == 0, f'{name}: and only that turn')
    check(pg.locator('.mk-miss').count() == 0, f'{name}: the latest take has no miss line')
    pg.locator('.mk-take').click()
    pg.wait_for_function("() => document.querySelector('.mk')?.dataset.take === '1'")
    check(pg.locator('.mk').count() == 1 and pg.locator('.mk-takes').inner_text() == 'Take 1 of 2', f'{name}: "▶ Take 1" switches to Take 1, "Take 1 of 2"')
    skip_to_end(pg)
    miss = ' '.join(pg.locator('.mk-miss').inner_text().split())
    check(miss == 'Turn 4 missed. Fixed and re-recorded: ▶ Take 2 · What changed', f'{name}: Take 1\'s miss line ({miss})')
    pg.locator('.mk-miss .mk-changed').click()
    pg.wait_for_selector('#inc-5', state='visible', timeout=8000)
    check(pg.evaluate("location.hash") == '#/lab' and pg.evaluate("document.activeElement.id") == 'inc-5', f'{name}: "What changed" opens the incident in the Lab')
    pg.goto('about:blank'); pg.goto(base + '#/mock/hero'); pg.wait_for_selector('.mk .mk-play')
    check(pg.locator('.mk').get_attribute('data-take') == '2', f'{name}: #/mock/hero opens the latest take')
    pg.goto('about:blank'); pg.goto(base + '#/mock/hero?take=1'); pg.wait_for_selector('.mk .mk-play')
    check(pg.locator('.mk').get_attribute('data-take') == '1', f'{name}: #/mock/hero?take=1 opens Take 1')
    check(not errs, f'{name}: two takes: no page errors or CSP violations {errs[:3]}')
    ctx.close()
    # A review bound to another artifact (the take changed after approval) approves nothing.
    ctx, pg = ctx_with({**review, 'hero/take2': {**review['hero/take2'], 'sha256': sha(t1)}})
    pg.goto(base + '#/mock/hero?take=2'); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(1500)
    check(pg.locator('.mk').count() == 0, f'{name}: a stale review hash keeps Take 2 off the page')
    ctx.close()

def lab(b, base, name, vw, vh):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    pg.goto(base + '?mock=preview#/lab'); pg.wait_for_selector('#mock-lab .mk-lab')
    t = pg.locator('#mock-lab').inner_text()
    check(pg.locator('#mock-lab-h').inner_text().lower() == 'mock interviews', f'{name}: the Lab has a "Mock interviews" card')
    check(FREEZE['selection_rule'] == pg.locator('.mk-rule').inner_text(), f'{name}: the selection rule, verbatim')
    check('Prior art: τ-bench (Sierra).' in t, f'{name}: prior art credited')
    for iv in INDEX['interviews']:
        check(iv['goal'] in t, f'{name}: {iv["slug"]}: listed')
    check('Attempts: 1' in t and 'stopped at the 4-question limit' in t and 'Retries: 2 (turn 3: contact details ×3)' in t, f'{name}: attempts, termination and retries in words')
    check(pg.locator('.mk-cases li').count() == sum(len(s['cases']) for s in INDEX['checker']['sets']), f'{name}: the checker results case by case')
    check('%' not in t and 'reliab' not in t.lower() and 'accuracy' not in t.lower(), f'{name}: no reliability claim')
    pg.evaluate("() => { const v = document.querySelector('#view-lab'), s = document.getElementById('mock-lab'); v.scrollTop += s.getBoundingClientRect().top - v.getBoundingClientRect().top - 8; }"); pg.wait_for_timeout(200)
    shot(pg, 'q-player-lab.png') if vw == 1440 else None
    pg.locator('.mk-labplay').first.click()
    pg.wait_for_selector('.mk .mk-turn', timeout=6000)
    check(pg.evaluate("location.hash").startswith('#/mock/hero') and playing(pg), f'{name}: Play in the Lab plays it on Ask, with its permalink')
    skip_to_end(pg)
    pg.locator('.mk-how').click()
    pg.wait_for_function("() => document.activeElement?.id === 'mock-lab'", timeout=6000)
    check(pg.evaluate("scrollY") == 0 and pg.evaluate("() => { const r = document.getElementById('mock-lab').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight / 2; }"),
          f'{name}: "How this works" goes to the Lab card, in view, without scrolling the window')
    check(not errs, f'{name}: lab: no page errors or CSP violations {errs[:3]}')
    ctx.close()

srv, base = serve() if not os.environ.get('BASE') else (None, os.environ['BASE'])
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, vw, vh in [('1440', 1440, 900), ('390', 390, 844), ('360', 360, 740)]:
        main_pass(b, base, name, vw, vh)
    permalinks(b, base, '1440', 1440, 900)
    reduced(b, base, '390 reduced', 390, 844)
    keyboard(b, base, '1440 keyboard', 1440, 900)
    two_takes(b, base, '1440 two takes', 1440, 900)
    two_takes(b, base, '390 two takes', 390, 844)
    lab(b, base, '1440 lab', 1440, 900)
    b.close()
if srv: srv.shutdown()
print(f'{len(failures)} failed' if failures else 'all passed')
sys.exit(1 if failures else 0)
