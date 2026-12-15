"""E2E: the recorded mock interview (js/mock.js), against the site served with the production CSP; /api is mocked, so
no model call. The Ask page's Watch card ("▶ Watch an AI recruiter interview my AI") runs the interview live (js/mock-live.js,
tested in tests/e2e/mock_live.py, with the recorded fallback); here it is checked as the entry point, and the recorded player is opened from its permalinks. Expectations come from the served data (data/mock/index.json, review.json and the takes), so they hold
as takes are re-recorded and reviewed. One pass adds a review-redacted third judge-wrong take from
tests/fixtures/mock/judge-wrong-take3.json by intercepting data/mock/index.json, review.json and take3.json.

At 1440, 390 and 360 px:
- the "▶ Watch an AI recruiter interview my AI" card, with "Live: it asks, my AI answers, the judge checks each turn ·
  about 1 min" under it: before any thread, in the Ask page's centered column right below the suggested questions (and
  "More questions"), on desktop and phones. Before any thread it's at least as big as the
  card before PR BB: the full width of its column, outlined, at least 56 px tall (44 on phones),
  the play-icon circle, a 16 px semibold title and a 13 px grey sub-line (at most 2 lines on phones), the whole card one
  button named by its title and described by its sub-line; it's for the Ask interview (index.json "ask": judge-wrong),
  never hero, and the chip row holds only the suggested questions. Once a thread exists (the visitor's question, or an
  agent eval's card in the chat) it collapses into a pill at the end of the chips' row: the play icon and its title
  only (the sub-line stays its description), the same button, a 44 px hit area
- while the visitor's own live answer streams it is aria-disabled with "Ready after this answer.", stays focusable, and a
  click starts nothing
- "Ask next" never offers the interview (the card is always on Ask)
- the card: sticky row "Recorded agent eval · n/N · ⏸ ⏭ · ✋ Your turn" (44 px targets, ≤ 48 px tall, no overflow-hidden ancestor,
  stays at the top while the card scrolls), the sub-line and take line, the bubbles, "checking…", "Passed release checks",
  details ▸, one screen-reader line per turn; ⏸, ⏭, ▶, "✋ Your turn"; timers stop on a route change, a hidden tab,
  collapsing and another chip click
- the end card: headline, label, quoted bullets, actions, footer "Copy summary · How this works" (no "Next:"), Copy
  summary's exact text, "Talk to Peter about this" and its one anonymous count
- no sideways overflow, no page errors or CSP violations
Plus: permalinks (#/mock/hero opens hero's default take paused, with its take line; ?take=N; hero's review-redacted turn
shows "Unsupported claim", no pass pill, and the marker muted), the redacted fixture take (tag, tooltip, no pill, marker
style, nothing quoted from it or copied), "default": false, unapproved and stale reviews, reduced motion, keyboard only,
no visitor-visible "mock interview" on Ask, the Lab and the System card (the frozen selection rule aside), and
the Judge Lab card (every take newest first with its reviewed items, permalink and redaction count; hero's
"Not on Ask yet" line).

    SITE_DIR=<built site> python tests/e2e/mock.py
    SHOTS=<folder> SITE_DIR=<built site> python tests/e2e/mock.py    # also saves screenshots
"""
import functools, hashlib, http.server, json, os, re, sys, threading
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
INDEX = read('data', 'mock', 'index.json')
REVIEW = read('data', 'mock', 'review.json')
ASK = INDEX['ask']
TITLE = 'Senior Software Engineer · Tech lead, AI evaluation at Microsoft Copilot Studio (used by 230,000+ organizations)'
MARKER_RE = re.compile(r'\[Unsupported claim removed in review[^\]]*\]')
UNSUPPORTED_TIP = "Review found a claim the knowledge base doesn't support; it was removed from this recording."

def iv_of(slug, index=INDEX): return next(i for i in index['interviews'] if i['slug'] == slug)
def approved(slug, index=INDEX): return sorted([t for t in iv_of(slug, index)['takes'] if t['approved']], key=lambda t: t['take'])
def default_take(slug, index=INDEX):
    a = approved(slug, index)
    return next((t for t in reversed(a) if t.get('default') is not False), a[-1])
def take_json(slug, n): return read('data', 'mock', slug, f'take{n}.json')
def plain(s): return re.sub(r'\*\*(.+?)\*\*', r'\1', s)
def classifications(slug, n, review=REVIEW):
    e = review.get(f'{slug}/take{n}')
    return e['classifications'] if e and 'classifications' in e else take_json(slug, n)['checklist_results']
def headline(cls):
    c = {k: sum(1 for x in cls if x['status'] == k) for k in ('answered', 'not_shown', 'missed', 'unscored')}
    return f"{c['answered']} answered · {c['not_shown']} not shown · {c['missed']} missed" + (f" · {c['unscored']} unscored" if c['unscored'] else '')
def expected_bullets(take, cls, skip=()):
    order = [c['id'] for c in take['checklist']]; label = {c['id']: c for c in take['checklist']}
    cls = sorted(cls, key=lambda c: order.index(c['item']) if c['item'] in order else 99)
    quotes = [f"{label[c['item']]['label']}: “{plain(c['quote'])}” Turn {c['turn']}" for c in cls
              if c['status'] == 'answered' and c['item'] in label and c['turn'] not in skip and c['quote'] and not MARKER_RE.search(c['quote'])]
    ns = next((c for c in cls if c['status'] == 'not_shown' and c['item'] in label), None)
    gap = [f"Not shown by the agent: {label[ns['item']]['text']}. Ask Peter."] if ns else []
    return quotes[:2 if gap else 3] + gap
def take_line(slug, n, index=INDEX):
    a = approved(slug, index); total = len(a); latest = a[-1]['take']
    if total < 2: return None
    head = f'Take {n} of {total}'
    if n != latest: return head + (''.join(f' · ▶ Take {t["take"]}' for t in a if t['take'] != n) if default_take(slug, index)['take'] == n else '')
    sw = ''.join(f' · ▶ Take {t["take"]}' for t in a if t['take'] != n)
    if total > 2: return f'{head} · earlier attempts missed questions{sw}'
    first = next(t for t in iv_of(slug, index)['takes'] if t['take'] == 1)['counts']
    k = first['missed'] + first['not_shown']
    return (f'{head} · the first attempt missed {k} question{"" if k == 1 else "s"}' if k else head) + sw

ASK_T = default_take(ASK)
ASK_TAKE = take_json(ASK, ASK_T['take'])
ASK_CLS = classifications(ASK, ASK_T['take'])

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
  const bad = [...document.querySelectorAll('.mk, .mk *, #eval-cta, #eval-cta *')].filter(e => e.getClientRects().length && !e.closest('.chips'))
    .filter(e => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > vw + 0.5; }).map(e => e.className).slice(0, 5);
  const bar = document.querySelector('.mk-bar');
  return { wide: document.documentElement.scrollWidth > vw + 1, bad, bar: bar ? bar.scrollWidth - bar.clientWidth : 0 }; }"""
TARGETS = """() => [...document.querySelectorAll('.mk-bar button')].map(b => { const r = b.getBoundingClientRect(); return [b.className, Math.round(r.width), Math.round(r.height)]; })"""
# The Ask page's Watch card: where it sits (the judge panel or after the chips), its size and type against the card
# before PR BB, its sub-line's lines, its accessible description, and what the chip row holds.
CTA = '#eval-cta'
CTA_TITLE = 'Watch an AI recruiter interview my AI'
CTA_SUB = 'Live: it asks, my AI answers, the judge checks each turn · about 1 min'
CARD = """() => { const c = document.getElementById('eval-cta'), s = c.querySelector('.eval-cta-sub'), r = c.getBoundingClientRect();
  const form = document.getElementById('ask').getBoundingClientRect(), fine = document.getElementById('fine-note').getBoundingClientRect(), tr = document.querySelector('.try').getBoundingClientRect();
  const col = c.parentElement.closest('.ask-top, .site-map'), cs = getComputedStyle(col), inner = col.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const lh = parseFloat(getComputedStyle(s).lineHeight), t = c.querySelector('.eval-cta-title'), ic = c.querySelector('.eval-cta-ic').getBoundingClientRect();
  const checks = document.querySelector('#empty .sm-checks')?.getBoundingClientRect(), proof = document.querySelector('#empty .sm-proof')?.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, h: r.height, w: r.width, inner, formBottom: form.bottom, fineBottom: fine.bottom, tryTop: tr.top, tryBottom: tr.bottom,
    where: c.closest('#empty .sm-cta-slot') ? 'panel' : c.closest('.ask-top > #eval-cta-home') ? 'chat' : c.parentElement === document.querySelector('.ask-top > .try') && c.previousElementSibling?.id === 'chips' ? 'pill' : 'elsewhere',
    pill: c.classList.contains('is-pill'), subShown: !!s.getClientRects().length,
    hit: (() => { const a = getComputedStyle(c, '::after'); return a.content === 'none' ? r.height : r.height - 2 * parseFloat(a.top || 0); })(),
    afterTry: c.parentElement.previousElementSibling === document.querySelector('.ask-top > .try'),
    betweenChecksAndProof: !!checks && !!proof && r.top >= checks.bottom - 0.5 && r.bottom <= proof.top + 0.5,
    lines: Math.round(s.getBoundingClientRect().height / lh), clamped: s.scrollHeight > s.clientHeight + 1,
    titleFont: [getComputedStyle(t).fontSize, getComputedStyle(t).fontWeight], subFont: [getComputedStyle(s).fontSize, getComputedStyle(s).color],
    icon: [Math.round(ic.width), Math.round(ic.height), getComputedStyle(c.querySelector('.eval-cta-ic')).borderRadius],
    port: innerHeight - (matchMedia('(max-width: 899px)').matches ? document.querySelector('.rail').getBoundingClientRect().height : 0),
    inView: r.top >= 0 && r.bottom <= innerHeight - (matchMedia('(max-width: 899px)').matches ? document.querySelector('.rail').getBoundingClientRect().height : 0) + 0.5,
    title: c.querySelector('.eval-cta-title').textContent, sub: s.textContent.replace(/\\s+/g, ' ').trim(),
    desc: (c.getAttribute('aria-describedby') || '').split(' ').map(id => document.getElementById(id)?.textContent.replace(/\\s+/g, ' ').trim()),
    border: getComputedStyle(c).borderTopWidth, tag: c.tagName, inChips: !!c.closest('#chips'), hidden: c.hidden,
    rowKids: [...document.querySelectorAll('#chips > *')].map(e => e.className).filter(k => k !== 'chip' && !k.startsWith('chip ')) }; }"""
# A redacted turn: its tag, the tag's tooltip, whether a pass pill shows, and the marker's text and style.
REDACTED = """n => { const li = [...document.querySelectorAll('.mk-turn')].find(l => l.id.endsWith('-t' + n)); if (!li) return null;
  const tag = li.querySelector('.mk-unsupported'), mk = li.querySelector('.mk-redacted');
  return { tag: tag ? [...tag.childNodes].filter(n => !n.classList?.contains('sr-only')).map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim() : null,
           tipSr: tag?.querySelector('.sr-only')?.textContent, tip: tag?.title, pill: li.querySelectorAll('.mk-pill').length,
           marker: mk?.textContent, italic: mk ? getComputedStyle(mk).fontStyle : null, color: mk ? getComputedStyle(mk).color : null,
           text: getComputedStyle(li.querySelector('.mk-text')).color }; }"""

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
def play_permalink(pg, slug):
    """Opens the interview's recorded player from its permalink (paused at the start) and presses Play."""
    pg.evaluate(f"location.hash = '#/mock/{slug}'")
    pg.wait_for_selector('.mk .mk-play', timeout=6000)
    pg.locator('.mk-play').click()
answers = lambda pg: pg.locator('.mk-a .mk-foot').count()
playing = lambda pg: pg.locator('.mk.is-playing').count() == 1
def skip_to_end(pg, card='.mk'):
    for _ in range(10):
        if pg.locator(f'{card} .mk-endcard').count(): return
        pg.locator(f'{card} .mk-next').click(); pg.wait_for_timeout(60)
# Wider fonts than the dev machine's (CI's Linux runner renders wider): appended to the site's own stylesheet, so the
# production CSP still applies.
WIDE_FONT_CSS = '\n*{font-family:Verdana,"DejaVu Sans",sans-serif !important;letter-spacing:.02em}\n'
def wide_fonts(pg):
    def handle(r):
        resp = r.fetch()
        r.fulfill(response=resp, body=resp.text() + WIDE_FONT_CSS)
    pg.route('**/styles.css*', handle)
def shot(pg, name):
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, name))
def norm(s): return ' '.join(s.split())

def main_pass(b, base, name, vw, vh):
    errs.clear()
    mobile = vw < 900
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, **({'device_scale_factor': 2, 'is_mobile': True, 'has_touch': True} if mobile else {}))
    pg = ctx.new_page()
    clicks, asks, hold = [], [], []
    setup(pg, clicks, asks, hold)
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]'); pg.wait_for_selector('#chips .chip')
    chip = pg.locator(CTA)
    c = pg.evaluate(CARD)
    check(c['tag'] == 'BUTTON' and c['title'] == CTA_TITLE and c['sub'] == CTA_SUB and not c['hidden'], f'{name}: the card reads "▶ {CTA_TITLE}" with its sub-line ({c["title"]} / {c["sub"]})')
    check(pg.get_by_role('button', name=CTA_TITLE, exact=True).count() == 1 and pg.locator(CTA).count() == 1 and c['desc'] == [CTA_SUB],
          f'{name}: one entry point: one button named by its title and described by its sub-line ({c["desc"]})')
    # Wholly in view above the tab bar at 1440 and 390; on a short 360×740 phone (taller fonts wrap the role line) at
    # least its title row is.
    seen = c['inView'] if name != '360' else c['top'] >= 0 and c['top'] + 48 <= c['port']
    check(c['where'] == 'chat' and c['afterTry'] and c['top'] >= c['tryBottom'] - 0.5 and not c['inChips'] and seen,
          f'{name}: before any thread the card sits right below the suggested questions, in view ({c["tryBottom"]:.0f} ≤ {c["top"]:.0f}, bottom {c["bottom"]:.0f} ≤ {c["port"]:.0f})')
    check(abs(c['w'] - c['inner']) <= 1 and c['h'] >= (44 if mobile else 56) and c['border'] != '0px' and c['lines'] <= 2,
          f'{name}: a full-size card: the full width of its column ({c["w"]:.0f}/{c["inner"]:.0f} px), outlined, {c["h"]:.0f} px tall, sub-line {c["lines"]} line(s){" (clamped)" if c["clamped"] else ""}')
    check(c['titleFont'] == ['16px', '600'] and c['subFont'][0] == '13px' and c['subFont'][1] != 'rgb(15, 17, 21)' and c['icon'][0] >= 28 and c['icon'][0] == c['icon'][1] and c['icon'][2] == '50%',
          f'{name}: as bold as before PR BB: a 16 px semibold title, a 13 px grey sub-line and the play-icon circle {c["titleFont"]} {c["subFont"]} {c["icon"]}')
    check(chip.get_attribute('data-slug') == ASK == 'judge-wrong' and not c['rowKids'], f'{name}: the card is for the Ask interview ({ASK}); no hero; the chip row holds only suggested questions ({c["rowKids"]})')
    if vw in (1440, 390, 360):
        if mobile: pg.evaluate("() => scrollTo(0, document.querySelector('.ask-top').getBoundingClientRect().top + scrollY - 8)")
        shot(pg, f't1-ask-{vw}.png')
        pg.evaluate('() => scrollTo(0, 0)')

    # Disabled while the visitor's own live answer streams: focusable, tooltip, a click starts nothing.
    pg.locator('#q').fill('What does Peter work on?'); pg.locator('#q').press('Enter')
    pg.wait_for_function(f"() => document.querySelector('{CTA}')?.getAttribute('aria-disabled') === 'true'", timeout=5000)
    desc = pg.evaluate(f"(document.querySelector('{CTA}').getAttribute('aria-describedby') || '').split(' ').map(id => document.getElementById(id)?.textContent)")
    check(chip.get_attribute('title') == 'Ready after this answer.' and desc[0] == 'Ready after this answer.',
          f'{name}: while the live answer streams the card is aria-disabled with "Ready after this answer." ({desc})')
    chip.focus()
    check(pg.evaluate("document.activeElement.id") == 'eval-cta', f'{name}: the disabled card stays focusable')
    chip.click(force=True); pg.wait_for_timeout(400)
    check(pg.locator('.mk').count() == 0 and pg.locator('#sr-status').text_content() == 'Ready after this answer.', f'{name}: clicking it while disabled starts nothing')
    hold.pop(0).fulfill(status=200, content_type='application/x-ndjson', body=live_stream())
    pg.wait_for_function(f"() => !document.querySelector('{CTA}').hasAttribute('aria-disabled')", timeout=10000)
    check(not chip.get_attribute('title') and pg.evaluate(f"document.querySelector('{CTA}').getAttribute('aria-describedby')") == 'eval-cta-sub', f'{name}: when the answer is done the card works again')
    pg.wait_for_selector('.msg.agent .next', timeout=10000)
    nxt = pg.locator('.msg.agent .next').first
    check(nxt.locator('.next-mock').count() == 0 and CTA_TITLE not in nxt.inner_text() and 'agent eval' not in nxt.inner_text().lower(),
          f'{name}: "Ask next" doesn\'t offer the interview (the card is always on Ask)')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')")
    pg.locator('#chips .chip').nth(0).click()
    pg.wait_for_selector('.msg.agent >> nth=1', timeout=10000); pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    pg.wait_for_timeout(500)
    c2 = pg.evaluate(CARD)
    check(c2['where'] == 'pill' and c2['pill'] and not c2['subShown'] and c2['title'] == CTA_TITLE and c2['desc'] == [CTA_SUB] and pg.locator(CTA).count() == 1,
          f'{name}: once there\'s a thread the card is a pill at the end of the chips\' row, its title only, still described by its sub-line ({c2["where"]})')
    check(c2['hit'] >= 43.5 and (not mobile or c2['h'] >= 44) and c2['w'] < c2['inner'], f'{name}: the pill has a 44 px hit area ({c2["h"]:.0f} px tall, hit {c2["hit"]:.0f} px, {c2["w"]:.0f} px wide)')
    if not mobile and pg.evaluate("() => { const r = document.querySelector('#chips'); return r.scrollWidth > r.clientWidth; }"):
        pg.locator('#chips .chip').last.click(); pg.wait_for_timeout(900)
        # (once scrolled, the row's left end fades: the chip stops just clear of that fade, --fl)
        g = pg.evaluate("""() => { const row = document.querySelector('#chips'), r = row.getBoundingClientRect(), c = row.querySelector('.chip[aria-current]').getBoundingClientRect(), cs = getComputedStyle(row);
          return { gap: c.left - r.left, fl: parseFloat(cs.getPropertyValue('--fl')) || 0, right: r.right - c.right, fr: parseFloat(cs.getPropertyValue('--fr')) || 0 }; }""")
        check(g['fl'] - 1 <= g['gap'] <= g['fl'] + 8 and g['right'] >= g['fr'] - 2, f'{name}: the chosen chip scrolls to the row\'s start, whole, clear of the fades ({g})')
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)

    # Play: the Ask interview's default take in one card, from its permalink (the chip runs it live: tests/e2e/mock_live.py).
    play_permalink(pg, ASK)
    pg.wait_for_selector('.mk .mk-turn', timeout=5000)
    mk = pg.locator('.mk')
    check(mk.count() == 1 and mk.get_attribute('data-slug') == ASK and mk.get_attribute('data-take') == str(ASK_T['take']) and pg.locator('.mk-banner').count() == 0,
          f'{name}: it plays {ASK} take {ASK_T["take"]} (the latest approved), no preview banner')
    check(pg.locator('#messages > .mk').count() == 1 and pg.locator('.mk .msg').count() == 0, f'{name}: in one group card in the chat, apart from visitor messages')
    n_turns = len(ASK_TAKE['turns'])
    bar = norm(pg.locator('.mk-bar').inner_text())
    check(bar.startswith('Recorded agent eval') and f'1/{n_turns}' in bar and '✋ Your turn' in bar and '⏸' in bar and '⏭' in bar, f'{name}: the sticky row reads "Recorded agent eval · 1/{n_turns} · ⏸ ⏭ · ✋ Your turn" ({bar})')
    check(mk.get_attribute('aria-label') == f'Recorded agent eval: {iv_of(ASK)["goal"]}', f'{name}: the card is labeled a recorded agent eval, never live ({mk.get_attribute("aria-label")})')
    t = pg.evaluate(TARGETS)
    check(all(w >= 44 and h >= 44 for _, w, h in t), f'{name}: every control in the row is a 44 px target ({t})')
    check(pg.locator('.mk-sub').inner_text() == f'AI recruiter, AI answers · Take {ASK_T["take"]} · {ASK_TAKE["date"]} · no memory between turns', f'{name}: the sub-line')
    tl = take_line(ASK, ASK_T['take'])
    check((norm(pg.locator('.mk-takes').inner_text()) if pg.locator('.mk-takes').count() else None) == tl, f'{name}: the take line "{tl}"')
    q = pg.locator('.mk-q').first
    check(norm(q.locator('.mk-who').inner_text()) == 'AI recruiter · mock' and q.locator('.mk-who svg').count() == 1 and pg.evaluate("getComputedStyle(document.querySelector('.mk-q')).borderTopStyle") == 'dashed',
          f'{name}: "AI recruiter · mock" bubble: dashed outline, robot icon')
    check(q.locator('p').inner_text() == ASK_TAKE['turns'][0]['question'], f'{name}: turn 1 asks the recorded question')
    pg.wait_for_selector('.mk-a .thinking', timeout=8000)
    check(pg.locator('.mk-a .mk-who').first.inner_text().strip() == "Peter's AI", f'{name}: "checking…" under "Peter\'s AI" before the answer')
    pg.wait_for_selector('.mk-a .mk-foot', timeout=3000)
    a = pg.locator('.mk-a').first
    pill = a.locator('.mk-pill').inner_text().strip() if a.locator('.mk-pill').count() else ''
    check(plain(ASK_TAKE['turns'][0]['answer']['text'])[:50] in a.locator('.mk-text').inner_text() and pill.startswith('✓') and pill.endswith('Passed release checks') and a.locator('.mk-foot > *').count() == 2,
          f'{name}: the answer shows with only its pill, "Passed release checks" ({pill})')
    check(a.locator('details.mk-det:not([open]) > summary').inner_text() == 'details ▸', f'{name}: sources, trace and judge wait behind "details ▸"')
    check(pg.locator('#sr-status').text_content() == f'Turn 1 of {n_turns}. Recruiter: {ASK_TAKE["turns"][0]["question"]}. Answer ready.', f'{name}: one screen-reader line for the turn')
    if vw == 390: shot(pg, 'q-player2-390.png')

    pg.locator('.mk-pp').click()
    n = turns(pg); pg.wait_for_timeout(7000)
    check(turns(pg) == n and not playing(pg) and pg.locator('.mk-pp').get_attribute('aria-label') == 'Play', f'{name}: ⏸ pauses: no new turn in 7 s')
    pg.locator('.mk-next').click()
    check(turns(pg) == 2 and answers(pg) == 2, f'{name}: ⏭ shows the next turn whole')
    pg.locator('.mk-pp').click()
    check(playing(pg), f'{name}: ▶ resumes')
    pg.wait_for_function("() => document.querySelectorAll('.mk-turn').length === 3", timeout=9000)
    check(True, f'{name}: auto-advance reaches turn 3')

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

    pg.locator('.mk-you').click()
    check(not playing(pg) and pg.evaluate("document.activeElement.id") == 'q' and pg.locator('.mk-status').inner_text() == 'Paused. Your turn.' and pg.locator('#sr-status').text_content() == 'Paused. Your turn.',
          f'{name}: "✋ Your turn" pauses, focuses the Ask box and says "Paused. Your turn."')
    n = turns(pg); pg.wait_for_timeout(4000)
    check(turns(pg) == n, f'{name}: and nothing advances after it')

    skip_to_end(pg)
    pg.wait_for_selector('.mk-endcard')
    end = pg.locator('.mk-endcard')
    check(end.locator('h4').inner_text() == headline(ASK_CLS), f'{name}: the headline counts the reviewed items ({end.locator("h4").inner_text()})')
    check(end.locator('.mk-trust').inner_text() == 'AI-generated answers, checked by AI', f'{name}: "AI-generated answers, checked by AI"')
    lis = [norm(x) for x in end.locator('.mk-bullets li').all_inner_texts()]
    want = expected_bullets(ASK_TAKE, ASK_CLS)
    check(lis == want, f'{name}: the bullets quote the reviewed sentences whole, with turn links ({lis})')
    acts = [norm(x) for x in end.locator('.mk-actions button').all_inner_texts()]
    check(acts == ['Talk to Peter about this →', 'Ask your own'], f'{name}: the actions ({acts})')
    foot = norm(end.locator('.mk-endfoot').inner_text())
    check(foot == 'Copy summary · How this works' and pg.locator('.mk-nextiv').count() == 0, f'{name}: the footer is "Copy summary · How this works", no "Next:" ({foot})')
    check(pg.locator('.mk-pp').get_attribute('aria-disabled') == 'true', f'{name}: the controls rest when it ends')
    if vw == 1440:
        pg.evaluate("() => { const b = document.querySelector('#messages'); b.scrollTop = b.scrollHeight; }"); pg.wait_for_timeout(200)
        shot(pg, 'q-player2-ask-1440.png')
    end.locator('.mk-copy').click(); pg.wait_for_timeout(200)
    lines = (pg.evaluate('window.__copied') or '').split('\n')
    want_copy = ['From peterjin.dev · recorded Dec 2026 · AI-generated answers, checked by AI', 'Peter Jin (Peng Jin)', TITLE,
                 *[f'- {re.sub(r" Turn \d+$", "", x)}' for x in want], base + f'#/mock/{ASK}?take={ASK_T["take"]}', base + 'resume.pdf']
    check(lines == want_copy, f'{name}: Copy summary text ({lines})')
    check(end.locator('.mk-copy').inner_text() == 'Copied ✓', f'{name}: Copy summary confirms')
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'] and not o['bad'] and o['bar'] <= 0, f'{name}: nothing runs past the screen edge ({o})')
    if end.locator('.mk-goto').count():
        end.locator('.mk-goto').first.click(); pg.wait_for_timeout(600)
        check(re.search(r'-t\d+$', pg.evaluate("document.activeElement.id") or ''), f'{name}: a turn link goes to its turn')
    end.locator('.mk-talk').click()
    pg.wait_for_selector('#contact[open]')
    check(pg.locator('#cf-message').input_value() == 'Re: Recorded agent eval\n\n', f'{name}: "Talk to Peter about this" opens Email Peter with "Re: Recorded agent eval"')
    pg.wait_for_timeout(300)
    check(len(clicks) == 1 and json.loads(clicks[0]) == {'run': 'mock_judge_wrong', 'topic': None}, f'{name}: counted once by the existing counter, no visitor data ({clicks})')
    pg.keyboard.press('Escape')
    end.locator('.mk-own').click()
    check(pg.evaluate("document.activeElement.id") == 'q', f'{name}: "Ask your own" focuses the Ask box')
    check(len(asks) == 1, f'{name}: the interview made no /api/ask call ({len(asks)} = the one typed question)')

    # Another take from the take line, then the timers: route change, hidden tab, collapsing, another chip.
    other = next((t['take'] for t in approved(ASK) if t['take'] != ASK_T['take']), None)
    if other:
        pg.locator(f'.mk-takes .mk-take[data-take="{other}"]').click()
        pg.wait_for_function(f"() => document.querySelector('.mk')?.dataset.take === '{other}' && document.querySelector('.mk .mk-turn')", timeout=6000)
        check(pg.locator('.mk').count() == 1 and playing(pg), f'{name}: "▶ Take {other}" plays that take in place of the card')
    else:
        pg.locator('.mk-pp').click(); pg.wait_for_selector('.mk.is-playing')
    n = turns(pg)
    pg.evaluate("location.hash = '#/lab'"); pg.wait_for_selector('#view-lab:not([hidden])')
    pg.wait_for_timeout(6000)
    check(not playing(pg) and turns(pg) == n, f'{name}: leaving the page clears the timers (no new turn in 6 s)')
    pg.evaluate("location.hash = '#/'"); pg.wait_for_selector('#view-ask:not([hidden])')
    card = '.mk.is-playing, .mk'
    pg.locator('.mk').last.locator('.mk-pp').click()
    check(playing(pg), f'{name}: back on Ask, ▶ resumes')
    pg.evaluate("() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); }")
    check(not playing(pg), f'{name}: a hidden tab pauses it')
    pg.evaluate("() => { delete document.hidden; }")
    pg.locator('.mk').last.locator('.mk-pp').click()
    pg.locator('.mk').last.locator('.mk-title').click()
    check(not playing(pg) and pg.locator('.mk').last.locator('.mk-body').is_hidden() and pg.locator('.mk').last.locator('.mk-title').get_attribute('aria-expanded') == 'false',
          f'{name}: collapsing the card pauses it')
    pg.locator('.mk').last.locator('.mk-title').click()
    pg.locator('.mk').last.locator('.mk-pp').click()
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')")
    pg.locator('#chips .chip').nth(1).click()
    check(not playing(pg), f'{name}: another chip click pauses it')
    check(all(s == ASK for s in pg.locator('.mk').evaluate_all('els => els.map(e => e.dataset.slug)')), f'{name}: nothing on Ask opened hero')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    check(not pg.evaluate(OVERFLOW)['wide'], f'{name}: still no sideways scroll')
    check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def permalinks(b, base, name, vw, vh):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    hero = default_take('hero')
    for h, slug, n in [('#/mock/hero', 'hero', hero['take']), ('#/mock/hero?take=1', 'hero', 1), (f'#/mock/{ASK}', ASK, ASK_T['take'])]:
        meta = next(t for t in iv_of(slug)['takes'] if t['take'] == n)
        pg.goto('about:blank'); pg.goto(base + h); pg.wait_for_selector('.mk .mk-play')
        pg.wait_for_timeout(2000)
        mk = pg.locator('.mk')
        check(mk.count() == 1 and mk.get_attribute('data-slug') == slug and mk.get_attribute('data-take') == str(n) and turns(pg) == 0 and not playing(pg), f'{name}: {h} opens {slug} take {n} paused at the start')
        check(pg.locator('.mk-play').inner_text() == f'▶ Play · {meta["seconds"]} s' and 'mk-play' in pg.evaluate("document.activeElement.className"), f'{name}: {h}: "▶ Play · {meta["seconds"]} s", focused')
        check(pg.locator('.rail-item[aria-current="page"]').get_attribute('data-route') == 'ask' and pg.locator('#view-ask').is_visible(), f'{name}: {h}: the Ask rail item stays current')
        tl = take_line(slug, n)
        check((norm(pg.locator('.mk-takes').inner_text()) if pg.locator('.mk-takes').count() else None) == tl, f'{name}: {h}: take line "{tl}"')
        check(pg.locator(CTA).get_attribute('data-slug') == ASK, f'{name}: {h}: the Ask card still plays {ASK}')
        pg.locator('.mk-play').click(); pg.wait_for_selector('.mk-turn')
        check(playing(pg) and pg.locator('.mk-start').is_hidden(), f'{name}: {h}: Play starts it')
        skip_to_end(pg)
        foot = norm(pg.locator('.mk-endfoot').inner_text())
        check(foot == 'Copy summary · How this works', f'{name}: {h}: footer without "Next:" ({foot})')
        cls = classifications(slug, n)
        check(pg.locator('.mk-endcard h4').inner_text() == headline(cls), f'{name}: {h}: headline from the reviewed classifications')
        later = [t['take'] for t in approved(slug) if t['take'] > n]
        if later:
            bad = sorted({c['turn'] for c in cls if c['status'] in ('missed', 'not_shown') and isinstance(c['turn'], int)})
            lead = '' if not bad else (f'Turn {bad[0]} missed. ' if len(bad) == 1 else f'Turns {", ".join(map(str, bad[:-1]))} and {bad[-1]} missed. ')
            want = f'{lead}Fixed and re-recorded: ▶ Take {later[-1]} · What changed'
            check(norm(pg.locator('.mk-miss').inner_text()) == want, f'{name}: {h}: miss line "{want}"')
        # A turn review redacted: "Unsupported claim" (with its tooltip) instead of the pass pill; the marker muted.
        for turn in meta.get('unsupported_turns', []):
            r = pg.evaluate(REDACTED, turn)
            check(r and r['tag'] == '✗ Unsupported claim' and r['tip'] == UNSUPPORTED_TIP and r['pill'] == 0, f'{name}: {h}: turn {turn} shows "Unsupported claim" with its tooltip and no pass pill ({r})')
            check(r and MARKER_RE.fullmatch(r['marker'] or '') and r['italic'] == 'italic' and r['color'] != r['text'], f'{name}: {h}: the redaction marker is set apart, muted italic')
            pg.locator('.mk-copy').click(); pg.wait_for_timeout(150)
            check('removed in review' not in (pg.evaluate('window.__copied') or 'x'), f'{name}: {h}: Copy summary never carries the marker')
        if vw == 1440 and slug == 'hero' and n == hero['take'] and meta.get('unsupported_turns'):
            pg.evaluate("n => { const li = [...document.querySelectorAll('.mk-turn')].find(l => l.id.endsWith('-t' + n)), b = document.querySelector('#messages'); b.scrollTop += li.querySelector('.mk-a').getBoundingClientRect().top - b.getBoundingClientRect().top - 60; }", meta['unsupported_turns'][0])
            pg.wait_for_timeout(200)
            shot(pg, 'q-player2-hero-redacted.png')
    check(not errs, f'{name}: permalinks: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def fixture(b, base, name, vw, vh):
    """A review-redacted judge-wrong Take 3 (fixture): the tag, no pill, the marker; "default": false; stale and unapproved reviews."""
    errs.clear()
    t3 = read_text('tests', 'fixtures', 'mock', 'judge-wrong-take3.json', root=ROOT); T3 = json.loads(t3)
    red = T3['redactions'][0]['turn']
    base_rv = REVIEW['judge-wrong/take2']
    def data(entry3, all_approved=True):
        idx = json.loads(json.dumps(INDEX)); rv = json.loads(json.dumps(REVIEW))
        jw = iv_of('judge-wrong', idx)
        t2 = next(t for t in jw['takes'] if t['take'] == 2)
        jw['takes'].append({**t2, 'take': 3, 'file': 'data/mock/judge-wrong/take3.json', 'sha256': sha(t3), 'approved': entry3.get('approved', True),
                            'default': entry3.get('default', True), 'unsupported_turns': entry3.get('unsupported_turns', []), 'fixes': [{'incident': 5, 'title': 'x'}]})
        rv['judge-wrong/take3'] = {**base_rv, **entry3}
        if not all_approved:
            for k, v in rv.items():
                if isinstance(v, dict): v['approved'] = False
            for iv in idx['interviews']:
                for t in iv['takes']: t['approved'] = False
        return idx, rv
    def page(idx, rv):
        ctx = b.new_context(viewport={'width': vw, 'height': vh})
        pg = ctx.new_page(); setup(pg)
        pg.route('**/data/mock/index.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(idx)))
        pg.route('**/data/mock/review.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(rv)))
        pg.route('**/data/mock/judge-wrong/take3.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=t3))
        return ctx, pg
    entry = {'sha256': sha(t3), 'approved': True, 'unsupported_turns': [red], 'fixes': [{'incident': 5}]}
    idx, rv = data(entry)
    ctx, pg = page(idx, rv)
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]')
    play_permalink(pg, 'judge-wrong'); pg.wait_for_selector('.mk-turn')
    check(pg.locator('.mk').get_attribute('data-take') == '3', f'{name}: the permalink plays the latest approved take (fixture Take 3)')
    check(norm(pg.locator('.mk-takes').inner_text()) == 'Take 3 of 3 · earlier attempts missed questions · ▶ Take 1 · ▶ Take 2', f'{name}: three takes: "Take 3 of 3 · earlier attempts missed questions · ▶ Take 1 · ▶ Take 2"')
    skip_to_end(pg)
    r = pg.evaluate(REDACTED, red)
    check(r['tag'] == '✗ Unsupported claim' and r['tip'] == UNSUPPORTED_TIP and r['pill'] == 0, f'{name}: the redacted turn shows "Unsupported claim" with its tooltip, never the pass pill ({r})')
    check(MARKER_RE.fullmatch(r['marker'] or '') and r['italic'] == 'italic' and r['color'] != r['text'], f'{name}: the marker reads in full, muted italic ({r["marker"]}, {r["italic"]})')
    others = [i + 1 for i, t in enumerate(T3['turns']) if t['answer']['released'] and i + 1 != red]
    check(all(pg.evaluate(REDACTED, k)['pill'] == 1 and pg.evaluate(REDACTED, k)['tag'] is None for k in others), f'{name}: the other released turns keep their pass pill')
    lis = [norm(x) for x in pg.locator('.mk-bullets li').all_inner_texts()]
    check(lis == expected_bullets(T3, base_rv['classifications'], skip=(red,)) and not any('Promotion' in x for x in lis), f'{name}: nothing is quoted from the redacted turn ({lis})')
    pg.locator('.mk-copy').click(); pg.wait_for_timeout(150)
    check('removed in review' not in pg.evaluate('window.__copied') and 'Unsupported claim' not in pg.evaluate('window.__copied'), f'{name}: Copy summary never carries the marker or the tag')
    if vw < 900:
        o = pg.evaluate(OVERFLOW)
        check(not o['wide'] and not o['bad'], f'{name}: the tag stays on screen ({o})')
    pg.locator('.mk-takes .mk-take[data-take="2"]').click()
    pg.wait_for_function("() => document.querySelector('.mk')?.dataset.take === '2'")
    skip_to_end(pg)
    check(norm(pg.locator('.mk-miss').inner_text()) == 'Fixed and re-recorded: ▶ Take 3 · What changed', f'{name}: an earlier take\'s end card: "Fixed and re-recorded: ▶ Take 3 · What changed"')
    pg.locator('.mk-miss .mk-changed').click()
    pg.wait_for_selector('#inc-5', state='visible', timeout=8000)
    check(pg.evaluate("location.hash") == '#/lab' and pg.evaluate("document.activeElement.id") == 'inc-5', f'{name}: "What changed" opens the incident in the Lab')
    check(not errs, f'{name}: fixture: no page errors or CSP violations {errs[:3]}')
    ctx.close()
    # "default": false: Take 2 plays by default and offers the others; ?take=3 still opens Take 3.
    idx, rv = data({**entry, 'default': False})
    ctx, pg = page(idx, rv)
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]')
    play_permalink(pg, 'judge-wrong'); pg.wait_for_selector('.mk-turn')
    check(pg.locator('.mk').get_attribute('data-take') == '2' and norm(pg.locator('.mk-takes').inner_text()) == 'Take 2 of 3 · ▶ Take 1 · ▶ Take 3',
          f'{name}: "default": false keeps Take 3 from playing by default; Take 2 offers the others')
    pg.goto('about:blank'); pg.goto(base + '#/mock/judge-wrong?take=3'); pg.wait_for_selector('.mk .mk-play')
    check(pg.locator('.mk').get_attribute('data-take') == '3', f'{name}: ?take=3 still opens it')
    ctx.close()
    # A review of another artifact approves nothing; with nothing approved, nothing shows without ?mock=preview.
    idx, rv = data({**entry, 'sha256': sha(read_text('data', 'mock', 'judge-wrong', 'take2.json'))})
    ctx, pg = page(idx, rv)
    pg.goto(base + '#/mock/judge-wrong?take=3'); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(1500)
    check(pg.locator('.mk').count() == 0, f'{name}: a stale review hash keeps Take 3 off the page')
    ctx.close()
    idx, rv = data(entry, all_approved=False)
    ctx, pg = page(idx, rv)
    pg.goto(base + f'#/mock/{ASK}'); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(1500)
    pg.wait_for_function("() => document.getElementById('eval-cta').hidden", timeout=5000)
    check(pg.locator(CTA).is_hidden() and pg.locator('.mk').count() == 0, f'{name}: unapproved takes show nowhere: no card, the permalink opens nothing')
    pg.goto(base + f'?mock=preview#/mock/{ASK}'); pg.wait_for_selector('.mk .mk-play')
    check(pg.locator('.mk-banner').inner_text() == 'Preview: not approved', f'{name}: ?mock=preview shows them under "Preview: not approved"')
    ctx.close()

def reduced(b, base, name, vw, vh):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, reduced_motion='reduce')
    pg = ctx.new_page(); setup(pg)
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]')
    play_permalink(pg, ASK)
    pg.wait_for_selector('.mk-a .mk-foot')
    check(turns(pg) == 1 and pg.locator('.mk-a .thinking').count() == 0 and pg.locator('.mk-step-b').is_visible() and pg.locator('.mk-step-b').inner_text() == 'Next turn',
          f'{name}: reduced motion shows turn 1 whole, no "checking…", and a "Next turn" button')
    pg.wait_for_timeout(8000)
    check(turns(pg) == 1, f'{name}: and never auto-advances')
    pg.locator('.mk-step-b').click()
    check(turns(pg) == 2 and answers(pg) == 2, f'{name}: "Next turn" shows the next turn')
    for _ in range(8):
        if pg.locator('.mk-endcard').count(): break
        pg.locator('.mk-step-b').click()
    check(pg.locator('.mk-endcard').count() == 1 and pg.evaluate("document.activeElement.tagName") == 'H4', f'{name}: the last "Next turn" ends on the end card, focused')
    ctx.close()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]')
    play_permalink(pg, ASK); pg.wait_for_selector('.mk-turn')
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
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]')
    pg.locator('#q').focus()
    def tab_to(sel, limit=40):
        for _ in range(limit):
            pg.keyboard.press('Tab')
            if pg.evaluate(f"!!document.activeElement.closest('{sel}')"): return True
        return False
    check(tab_to(CTA), f'{name}: Tab reaches the agent eval card')
    ring = pg.evaluate("() => { const s = getComputedStyle(document.activeElement); return [document.activeElement.matches(':focus-visible'), s.outlineStyle, s.outlineWidth]; }")
    check(ring[0] and ring[1] == 'solid' and ring[2] == '2px', f'{name}: with a visible focus ring ({ring})')
    if vw == 1440: shot(pg, 't1-focus-1440.png')
    pg.evaluate(f"location.hash = '#/mock/{ASK}'"); pg.wait_for_selector('.mk .mk-play')
    pg.wait_for_function("() => document.activeElement?.classList.contains('mk-play')")
    pg.keyboard.press('Enter')
    pg.wait_for_selector('.mk-turn')
    check(playing(pg), f'{name}: Enter on the permalink\'s Play plays it')
    check(tab_to('.mk-pp', 60), f'{name}: Tab reaches ⏸')
    pg.keyboard.press(' ')
    check(not playing(pg), f'{name}: Space pauses')
    pg.keyboard.press('Tab'); pg.keyboard.press('Enter')
    check(answers(pg) >= 1, f'{name}: ⏭ by keyboard')
    pg.keyboard.press('Tab'); pg.keyboard.press('Enter')
    check(pg.evaluate("document.activeElement.id") == 'q' and pg.locator('.mk-status').inner_text() == 'Paused. Your turn.', f'{name}: "✋ Your turn" by keyboard lands in the Ask box')
    check(tab_to('.mk-det > summary', 60), f'{name}: Tab reaches details ▸')
    pg.keyboard.press('Enter')
    det = pg.locator('.mk-det[open]').inner_text()
    check(pg.locator('.mk-det[open] .mk-dl').count() == 1 and 'Sources' in det, f'{name}: details open by keyboard: sources, judge and trace')
    check('rationale' not in det.lower() and '[withheld draft not shown]' not in det, f'{name}: details hold no rationales or drafts')
    check(not errs, f'{name}: keyboard: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def lab(b, base, name, vw, vh, wide=False):
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    if wide: wide_fonts(pg)
    pg.goto(base + '#/lab'); pg.wait_for_selector('#mock-lab .mk-lab')
    t = pg.locator('#mock-lab').inner_text()
    check(pg.locator('#mock-lab-h').text_content() == 'Recorded agent evals' and pg.locator('#mock-live-lab-h').text_content() == 'Live agent evals', f'{name}: the Lab has the "Live agent evals" and "Recorded agent evals" cards')
    check(read('data', 'mock', 'freeze.json')['selection_rule'] == pg.locator('.mk-rule').inner_text(), f'{name}: the selection rule, verbatim')
    check('Prior art: τ-bench (Sierra).' in t, f'{name}: prior art credited')
    for iv in INDEX['interviews']:
        sec = pg.locator(f'.mk-iv[data-slug="{iv["slug"]}"]')
        order = [int(x) for x in sec.locator('.mk-takelist > li').evaluate_all('els => els.map(e => e.dataset.take)')]
        check(order == sorted([x['take'] for x in iv['takes']], reverse=True), f'{name}: {iv["slug"]}: every take listed, newest first ({order})')
        for tk in iv['takes']:
            li = sec.locator(f'.mk-takelist > li[data-take="{tk["take"]}"]')
            txt = norm(li.inner_text())
            items = ' · '.join(f'{i["label"]}: {i["status"].replace("_", " ")}' for i in tk['items'])
            check(items in txt, f'{name}: {iv["slug"]} take {tk["take"]}: its reviewed items ({items})')
            href = f'#/mock/{iv["slug"]}?take={tk["take"]}'
            check((li.locator('.mk-perma').get_attribute('href') if li.locator('.mk-perma').count() else None) == (href if tk['approved'] else None), f'{name}: {iv["slug"]} take {tk["take"]}: permalink {href if tk["approved"] else "(none: not approved)"}')
            k = len(tk.get('unsupported_turns') or [])
            want = f'{k} turn{"" if k == 1 else "s"} redacted in review' if k else None
            check((want in txt) if want else 'redacted in review' not in txt, f'{name}: {iv["slug"]} take {tk["take"]}: {want or "nothing redacted"}')
    hero_note = "Not on Ask yet: hero returns once Peter's case-study decision lines are in the knowledge base."
    check(pg.locator('.mk-iv[data-slug="hero"] .mk-notask').inner_text() == hero_note and pg.locator(f'.mk-iv[data-slug="{ASK}"] .mk-notask').count() == 0, f'{name}: hero says it isn\'t on Ask yet')
    check(pg.locator('.mk-cases li').count() == sum(len(s['cases']) for s in INDEX['checker']['sets']), f'{name}: the checker results case by case')
    check('%' not in t and 'reliab' not in t.lower() and 'accuracy' not in t.lower(), f'{name}: no reliability claim')
    pg.evaluate("() => { const v = document.querySelector('#view-lab'), s = document.getElementById('mock-lab'); v.scrollTop += s.getBoundingClientRect().top - v.getBoundingClientRect().top - 8; }"); pg.wait_for_timeout(200)
    if vw == 1440 and not wide: shot(pg, 'q-player2-lab.png')
    hero = default_take('hero')
    pg.locator(f'.mk-iv[data-slug="hero"] li[data-take="{hero["take"]}"] .mk-perma').click()
    pg.wait_for_selector('.mk .mk-play', timeout=6000)
    check(pg.evaluate("location.hash") == f'#/mock/hero?take={hero["take"]}' and pg.locator('.mk').get_attribute('data-slug') == 'hero' and not playing(pg), f'{name}: a take\'s permalink opens it on Ask, paused')
    pg.evaluate("location.hash = '#/lab'"); pg.wait_for_selector('#view-lab:not([hidden])')
    pg.locator(f'.mk-iv[data-slug="{ASK}"] .mk-labplay').first.click()
    pg.wait_for_selector('.mk.is-playing .mk-turn', timeout=6000)
    check(pg.evaluate("location.hash").startswith(f'#/mock/{ASK}'), f'{name}: Play in the Lab plays it on Ask, with its permalink')
    skip_to_end(pg, f'.mk[data-slug="{ASK}"]')
    pg.locator('.mk-endcard .mk-how').last.click()
    pg.wait_for_function("() => document.activeElement?.id === 'mock-lab'", timeout=6000)
    where = pg.evaluate("() => ({ scrollY, top: Math.round(document.getElementById('mock-lab').getBoundingClientRect().top), vh: innerHeight, view: document.querySelector('#view-lab').scrollTop })")
    check(where['scrollY'] == 0 and 0 <= where['top'] < where['vh'] / 2, f'{name}: "How this works" goes to the Lab card, in view, without scrolling the window ({where})')
    check(not errs, f'{name}: lab: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def wide_font(b, base, name, vw, vh):
    """CI's Linux runner renders wider fonts: with a wider font stack the sticky row still fits one line inside the screen,
    every control a 44 px target, "✋ Your turn" keeps its name, and nothing runs past the edge."""
    errs.clear()
    mobile = vw < 900
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, **({'device_scale_factor': 2, 'is_mobile': True, 'has_touch': True} if mobile else {}))
    pg = ctx.new_page(); setup(pg); wide_fonts(pg)
    pg.goto(base + f'#/mock/{ASK}'); pg.wait_for_selector('.mk .mk-play')
    check('Verdana' in pg.evaluate("getComputedStyle(document.querySelector('.mk-bar')).fontFamily"), f'{name}: the wider font stack applies')
    BAR = """() => { const b = document.querySelector('.mk-bar'), vw = document.documentElement.clientWidth, r = b.getBoundingClientRect();
      const parts = [...b.children].filter(c => c.getClientRects().length).map(c => c.getBoundingClientRect());
      return { over: b.scrollWidth - b.clientWidth, h: Math.round(r.height), tight: b.classList.contains('is-tight'),
               inside: r.left >= -0.5 && r.right <= vw + 0.5 && parts.every(p => p.left >= r.left - 0.5 && p.right <= r.right + 0.5) }; }"""
    def fits(when):
        r = pg.evaluate(BAR)
        check(r['over'] <= 0 and r['inside'] and r['h'] <= 48.5, f'{name}: {when}: the sticky row fits one line inside the screen ({r})')
        t = pg.evaluate(TARGETS)
        check(all(w >= 44 and h >= 44 for _, w, h in t), f'{name}: {when}: every control is still a 44 px target ({t})')
        bar = pg.locator('.mk-bar')
        names = [bar.get_by_role('button', name='✋ Your turn', exact=True).count(), bar.get_by_role('button', name='Recorded agent eval', exact=True).count()]
        check(names == [1, 1], f'{name}: {when}: "✋ Your turn" and "Recorded agent eval" keep their names ({names})')
    fits('paused at the start')
    pg.locator('.mk-play').click(); pg.wait_for_selector('.mk-a .mk-foot', timeout=10000)
    fits('playing')
    skip_to_end(pg)
    fits('at the end card')
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'] and not o['bad'] and o['bar'] <= 0, f'{name}: nothing runs past the screen edge ({o})')
    check(not errs, f'{name}: wide font: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def old_name(b, base, name, vw, vh):
    """No visitor-visible "mock interview" (text, sr-only text, aria-labels, titles, prefills) on Ask, the Judge Lab
    (with its incident log), the System card, or a recorded take's card; the selection rule is quoted verbatim as frozen
    before recording, so it alone keeps its words."""
    errs.clear()
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    pg = ctx.new_page(); setup(pg)
    found = {}
    def scan(where):
        found[where] = pg.evaluate("""() => { const c = document.body.cloneNode(true); c.querySelectorAll('.mk-rule, script, style, template').forEach(e => e.remove());
          const attrs = [...c.querySelectorAll('*')].flatMap(e => ['aria-label', 'title', 'alt', 'placeholder', 'data-prefill'].map(a => e.getAttribute(a) || ''));
          const text = [c.textContent, ...attrs, document.title].join('\\n');
          return [...text.matchAll(/.{0,40}mock interview.{0,40}/gi)].map(m => m[0].replace(/\\s+/g, ' ')); }""")
    pg.goto(base + '#/'); pg.wait_for_selector(f'{CTA}[data-slug]'); pg.wait_for_selector('#chips .chip')
    scan('Ask')
    pg.evaluate("location.hash = '#/lab'")
    pg.wait_for_selector('#mock-lab .mk-lab'); pg.wait_for_selector('#mock-live-lab .mk-live-lab'); pg.wait_for_selector('.inc-chip[data-cls="mock"]', state='attached')
    cls = norm(pg.locator('.inc-chip[data-cls="mock"]').text_content())
    check(cls.startswith('Agent eval '), f'{name}: the incident class reads "Agent eval" ({cls})')
    scan('Judge Lab')
    pg.evaluate("location.hash = '#/system-card'"); pg.wait_for_selector('#system-card .sc-headline')
    scan('System card')
    play_permalink(pg, ASK); skip_to_end(pg); pg.wait_for_selector('.mk-endcard')
    check(norm(pg.locator('.mk-title').inner_text()) == 'Recorded agent eval', f'{name}: a recorded take\'s card is a "Recorded agent eval"')
    scan('Recorded agent eval card')
    for where, hits in found.items():
        check(not hits, f'{name}: {where}: no "mock interview" anywhere a visitor (or a screen reader) meets it ({hits[:3]})')
    check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
    ctx.close()

srv, base = serve() if not os.environ.get('BASE') else (None, os.environ['BASE'])
ONLY = os.environ.get('MOCK_ONLY')   # run only the passes whose name contains this (e.g. "wide font"), for quick local checks
def run(fn, name, *a, **kw):
    if not ONLY or ONLY in name: fn(b, base, name, *a, **kw)
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, vw, vh in [('1440', 1440, 900), ('390', 390, 844), ('360', 360, 740)]:
        run(main_pass, name, vw, vh)
    run(permalinks, '1440 permalinks', 1440, 900)
    run(fixture, '1440 fixture', 1440, 900)
    run(fixture, '390 fixture', 390, 844)
    run(reduced, '390 reduced', 390, 844)
    run(keyboard, '1440 keyboard', 1440, 900)
    run(lab, '1440 lab', 1440, 900)
    run(old_name, '1440 old name', 1440, 900)
    for name, vw, vh in [('1440 wide font', 1440, 900), ('390 wide font', 390, 844), ('360 wide font', 360, 740), ('320 wide font', 320, 640)]:
        run(wide_font, name, vw, vh)
    run(lab, '1440 lab wide font', 1440, 900, wide=True)
    b.close()
if srv: srv.shutdown()
print(f'{len(failures)} failed' if failures else 'all passed')
sys.exit(1 if failures else 0)
