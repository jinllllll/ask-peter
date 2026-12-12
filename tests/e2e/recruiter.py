"""E2E: what a recruiter meets in the first 30 seconds, on the built site (the production CSP; /api/* mocked or held).

- Direct email (js/config.js): the address is never in the built site as one string, and no "mailto:" for it ships;
  with DIRECT_EMAIL_LIVE as committed (false) "Email Peter" opens the message form as before; with it switched on
  (this test rewrites config.js on the way to the browser) "Email Peter" in the header and the footer opens a panel
  with the address, Copy, a mailto link and LinkedIn, and "or send a message here" opens the form, its AI note smaller.
- The PDF résumé (tools/resume_pdf.py, from data/resume_pdf.md): the Résumé page links resume.pdf for download; the file
  is at most 2 pages, holds every line of the source as real text (no ligature characters), links peterjin.dev,
  LinkedIn and GitHub, carries the title and author and no file paths, and has the email (linked) only while
  DIRECT_EMAIL_LIVE is on. The Résumé page's note beside the link says how many pages it is.
- The outcome lines on Ask (js/resume.js, js/resume-facts.js), at 390, 360 and 1280 px with the API held: four lines quoted
  from data/resume.json, each with Peter's part from its entry's role, and a résumé download, above the fold; on desktop
  in the header under its role line, two columns with no eyebrow and no boxes, and "Résumé" (the PDF) beside Email Peter
  on the name's row; on a phone a compact card under the approved role line with "Download résumé (PDF)"; no footnote
  repeating the subtitle.
- Pages render before a slow API: with every /api/* call held for 5 s, each route shows its main content within
  1.5 s, no bare "Loading…" is left once it has, and what does wait on the API shows a skeleton.
- Selected work (data/case_studies.json): at 1280 and 390 px the Résumé opens with one card per case study, no
  Decisions list while the data has none, the covered projects not repeated below, nothing wider than the page; each
  "Ask my AI about this" (and a #/?q= deep link) opens Ask with the question in the box and never calls /api/ask.
- "Built like production" (js/proof.js), at 390 and 1280 px: on the System card only, right under its headline with 4
  proof points (not the judge gate line, which would repeat the headline), nothing past the card's edges; a skeleton
  while data/system_card.json loads, then the same lines whether /api is held or down (the card calls no API); no ids,
  host or resource names, settings or spend on it; repo links name files in the repo (uptime: the workflow file only),
  and site links open their target. Not on Ask, and neither is its "Unanswerable questions answered" line.
- Timeline labels the Copilot Studio start "on Copilot Studio since Dec 2024"; side projects (AgentDeck, runningPal)
  are named but never linked, on the Résumé or the Timeline.

    pip install playwright && python -m playwright install chromium
    node tools/build_dist.mjs /tmp/site && node tools/stamp_dist.mjs /tmp/site <sha> && python tools/resume_pdf.py /tmp/site
    SITE_DIR=/tmp/site python tests/e2e/recruiter.py
    SHOTS=/tmp/shots SITE_DIR=/tmp/site python tests/e2e/recruiter.py     # also saves screenshots
"""
import functools, http.server, json, os, re, sys, threading, time
from urllib.parse import quote, urlparse
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from resume_pdf import LINKS as PDF_LINKS, expected as resume_lines, link_uris, page_count, parse as parse_resume, pdf_info, pdf_text, render, squash  # noqa: E402

SITE = os.environ.get('SITE_DIR')
SHOTS = os.environ.get('SHOTS')
API_DELAY_S = 5
BUDGET_S = 1.5
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

if not SITE or not os.path.isfile(os.path.join(SITE, 'index.html')):
    sys.exit('set SITE_DIR to a built site folder (tools/build_dist.mjs, tools/stamp_dist.mjs, tools/resume_pdf.py)')

read = lambda *p: open(os.path.join(*p), encoding='utf-8').read()
config = read(ROOT, 'js', 'config.js')
parts = re.search(r"EMAIL_PARTS = \['([^']+)', '([^']+)'\]", config)
ADDR = '@'.join(parts.groups())
LIVE_AS_COMMITTED = re.search(r'DIRECT_EMAIL_LIVE = (true|false);', config).group(1) == 'true'
turn_on = lambda js: js.replace('DIRECT_EMAIL_LIVE = false;', 'DIRECT_EMAIL_LIVE = true;')
resume = json.loads(read(ROOT, 'data', 'resume.json'))
view = json.loads(read(ROOT, 'data', 'resume_view.json'))
by_id = {e['id']: e for e in resume['entries']}
WORK = json.loads(read(ROOT, 'data', 'case_studies.json'))['studies']
# The header's role line, as approved (index.html); the PDF prints the same line.
ROLE = 'Senior Software Engineer · Tech lead, AI evaluation at Microsoft Copilot Studio (used by 230,000+ organizations)'

# ---------- the built folder: no address, no mailto for it ----------
hits = []
for d, _, files in os.walk(SITE):
    for f in files:
        if f == 'resume.pdf': continue
        blob = open(os.path.join(d, f), 'rb').read().decode('utf-8', 'replace').lower()
        hits += [f'{os.path.relpath(os.path.join(d, f), SITE)}: {w}' for w in (ADDR.lower(), 'mailto:' + parts.group(1) + '@') if w in blob]
check(not hits, f'the built site never holds the address or a mailto for it as one string {hits[:3]}')

# ---------- the PDF résumé ----------
pdf_path = os.path.join(SITE, 'resume.pdf')
if not os.path.isfile(pdf_path):
    check(False, 'resume.pdf is in the built site (python tools/resume_pdf.py <site>)')
else:
    pdf = open(pdf_path, 'rb').read()
    text = squash(pdf_text(pdf)).lower()
    pages = page_count(pdf)
    check(pdf.startswith(b'%PDF') and 1 <= pages <= 2, f'resume.pdf is a PDF of at most 2 pages ({pages}, {len(pdf) // 1024} KB)')
    head, sections = parse_resume(read(ROOT, 'data', 'resume_pdf.md'))
    want = resume_lines(head, sections)
    missing = [s[:50] for s in want if squash(s).lower() not in text]
    check(len(want) > 40 and not missing, f'resume.pdf holds every line of data/resume_pdf.md as real text ({len(want)} lines) {missing[:2]}')
    check(not re.search('[\ufb00-\ufb06]', pdf_text(pdf)), 'resume.pdf text has no ligature characters (ATS-friendly)')
    check(head['Name'] == 'Peter Jin (Peng Jin)', 'resume.pdf is printed under "Peter Jin (Peng Jin)"')
    check(set(PDF_LINKS.values()) <= set(link_uris(pdf)), f'resume.pdf links peterjin.dev, LinkedIn and GitHub {link_uris(pdf)}')
    meta = pdf_info(pdf)
    check(meta.get('Title') == 'Peter Jin (Peng Jin) – Résumé' and meta.get('Author') == 'Peter Jin', f'resume.pdf metadata: title and author {meta}')
    check(not re.search(rb'file:|[A-Za-z]:\\\\|/home/|/tmp/|/Users/|runner', pdf), 'resume.pdf holds no file paths')
    check((squash(ADDR).lower() in text) == LIVE_AS_COMMITTED, f'resume.pdf has the email only while DIRECT_EMAIL_LIVE is on ({LIVE_AS_COMMITTED})')
    check(not re.search(r'agentdeck|personal-agent-dashboard', text, re.I), 'resume.pdf names only the approved side projects')
    if not LIVE_AS_COMMITTED:
        on_pdf, _ = render(SITE, overrides={'js/config.js': turn_on})
        check(page_count(on_pdf) <= 2 and squash(ADDR) in squash(pdf_text(on_pdf)) and f'mailto:{ADDR}' in link_uris(on_pdf),
              'with DIRECT_EMAIL_LIVE on, the PDF résumé adds the email (linked) to the contact line and stays within 2 pages')

# ---------- the link-preview image ----------
og_path = os.path.join(SITE, 'og.png')
if not os.path.isfile(og_path):
    check(False, 'og.png is in the built site (python tools/og_image.py <site>)')
else:
    og = open(og_path, 'rb').read()
    size = (int.from_bytes(og[16:20], 'big'), int.from_bytes(og[20:24], 'big')) if og[:8] == b'\x89PNG\r\n\x1a\n' else None
    check(size == (1200, 630), f'og.png is a 1200×630 PNG ({size})')
for page in ['index.html', 't.html']:
    head = open(os.path.join(SITE, page), encoding='utf-8').read()
    tags = re.findall(r'<meta (?:property="og:image"|name="twitter:image") content="([^"]+)"', head)
    check(len(tags) == 2 and all(re.fullmatch(r'https://peterjin\.dev/og\.png\?v=[0-9a-f]{7,40}', t) for t in tags), f'{page}: og:image and twitter:image carry ?v=<sha> {tags}')

# ---------- the browser ----------
def serve():
    headers = json.load(open(os.path.join(ROOT, 'staticwebapp.config.json'), encoding='utf-8'))['globalHeaders']
    class H(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json', '.pdf': 'application/pdf'}
        def end_headers(self):
            for k, v in headers.items():
                if k != 'Strict-Transport-Security': self.send_header(k, v.replace('; upgrade-insecure-requests', ''))
            super().end_headers()
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

def watch(pg):
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    return errors

def email_off(b, base):
    pg = b.new_page(viewport={'width': 1280, 'height': 900})
    errors = watch(pg)
    pg.route('**/api/**', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    pg.goto(base, wait_until='domcontentloaded'); pg.wait_for_selector('.chip')
    check(ADDR not in pg.content(), 'flag off: the address is nowhere in the page')
    pg.locator('.head-r [data-open="contact"]').click(); pg.wait_for_timeout(300)
    check(pg.locator('#contact').is_visible() and pg.locator('#email-peter').count() == 0, 'flag off: "Email Peter" opens the message form, as before')
    check(not errors, f'flag off: no page errors or CSP violations {errors[:2]}')
    pg.close()

def email_on(b, base, w):
    tag = f'flag on, {w}px'
    kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx = b.new_context(**kw)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base.rstrip('/'))
    pg = ctx.new_page()
    errors = watch(pg)
    pg.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=turn_on(read(SITE, urlparse(r.request.url).path.lstrip('/')))))
    pg.route('**/api/**', lambda r: r.fulfill(status=200, content_type='application/json', body='{"token":"t"}'))
    pg.goto(base, wait_until='domcontentloaded'); pg.wait_for_selector('.chip')
    check(ADDR not in pg.content(), f'{tag}: the address is only added once Email Peter opens')
    pg.locator('.head-r [data-open="contact"]').click(); pg.wait_for_timeout(300)
    panel = pg.locator('#email-peter')
    check(panel.is_visible() and not pg.locator('#contact').is_visible(), f'{tag}: header "Email Peter" opens the email panel, not the form')
    check(pg.evaluate('document.activeElement.id') == 'ep-title', f'{tag}: focus starts on the panel title')
    check(panel.locator('#ep-addr').inner_text().strip() == ADDR, f'{tag}: the panel shows the address')
    check(panel.locator('a.ep-mailto').get_attribute('href') == 'mailto:' + ADDR, f'{tag}: a mailto link for it')
    li = panel.locator('a[href*="linkedin.com/in/"]')
    check(li.count() == 1 and li.get_attribute('target') == '_blank', f'{tag}: LinkedIn is in the panel')
    check(pg.locator('.head-r a[href*="linkedin.com/in/"]').count() == 1, f'{tag}: LinkedIn stays in the header')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'after-contact-panel-{w}.png'))
    panel.locator('.ep-copy').click(); pg.wait_for_timeout(300)
    clip = pg.evaluate('() => navigator.clipboard.readText()')
    check(clip == ADDR and panel.locator('.ep-status').inner_text() == 'Address copied.', f'{tag}: Copy puts the address on the clipboard and says so')
    link, note = panel.locator('.ep-to-form'), panel.locator('.ep-fine')
    size = lambda loc: float(loc.evaluate('e => parseFloat(getComputedStyle(e).fontSize)'))
    check(link.inner_text().strip() == 'or send a message here' and note.is_visible() and 'AI' in note.inner_text() and size(note) < size(link),
          f'{tag}: "or send a message here" sits below, with the AI note in smaller text')
    link.click(); pg.wait_for_timeout(300)
    check(not panel.is_visible() and pg.locator('#contact').is_visible() and pg.locator('#cf-title').inner_text() == 'Email Peter',
          f'{tag}: "or send a message here" opens the message form')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
    pg.locator('.foot [data-open="contact"]').click(); pg.wait_for_timeout(300)
    check(panel.is_visible(), f'{tag}: the footer "Email Peter" opens the panel too')
    check(not errors, f'{tag}: no page errors or CSP violations {errors[:2]}')
    ctx.close()

ROUTES = [('#/', '.chip', 'ask'), ('#/lab', '#btj .btj-card', 'lab'), ('#/resume', '#resume .r-role', 'resume'),
          ('#/timeline', '#timeline .tl-item', 'timeline'), ('#/system-card', '#system-card .sc-headline', 'system-card')]
BARE_LOADING = """() => [...document.querySelectorAll('main *')].filter(e => {
  const b = e.getBoundingClientRect();
  return b.width > 1 && b.height > 1 && !e.closest('[hidden]') && /^Loading…?$/.test((e.textContent || '').trim()) && ![...e.children].length;
}).map(e => e.outerHTML.slice(0, 80))"""

def slow_api(b, base, w):
    kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    for h, sel, name in ROUTES:
        tag = f'{w}px {h}'
        # A page that waits on the API misses the budget by seconds every time; a one-off stall of the local test
        # server doesn't, so an over-budget first load gets one more try.
        times = []
        for attempt in range(2):
            pg = b.new_page(**kw)
            errors = watch(pg)
            held = []
            pg.route('**/api/**', lambda r: held.append(r))
            t0 = time.monotonic()
            pg.goto(base + h, wait_until='commit')
            pg.wait_for_selector(sel, state='visible', timeout=15000)
            times.append(time.monotonic() - t0)
            if times[-1] <= BUDGET_S or attempt: break
            pg.unroute_all(behavior='ignoreErrors')
            pg.close()
        check(min(times) <= BUDGET_S, f'{tag}: main content in {" then ".join(f"{t:.2f}" for t in times)} s with the API held (budget {BUDGET_S} s)')
        pg.wait_for_timeout(300)
        bare = pg.evaluate(BARE_LOADING)
        check(not bare, f'{tag}: no bare "Loading…" once the page shows {bare[:2]}')
        if name == 'system-card':
            check(pg.locator('#judge-validation .skel').count() == 1, f'{tag}: the judge report (live API) shows a skeleton while it waits')
        if name == 'lab':
            check(pg.locator('#lab-tally .skel-line').count() == 1, f'{tag}: the attack tally (live API) shows a skeleton while it waits')
        if name == 'timeline' and SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'after-timeline-{w}.png'), full_page=True)
        if name == 'resume' and SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'after-resume-{w}.png'))
        pg.wait_for_timeout(max(0, API_DELAY_S - (time.monotonic() - t0)) * 1000)
        for r in held:
            try: r.fulfill(status=200, content_type='application/json', body='{"btj":{"n":0},"attacks":{}}')
            except Exception: pass
        pg.wait_for_timeout(500)
        if name == 'system-card':
            check(pg.locator('#judge-validation .skel').count() == 0 and pg.locator('#judge-validation .run.cal').count() == 1,
                  f'{tag}: once the API answers, the judge report replaces its skeleton')
        if name == 'lab':
            check(pg.locator('#lab-tally .skel-line').count() == 0, f'{tag}: once the API answers, the tally skeleton goes')
        check(not errors, f'{tag}: no page errors or CSP violations {errors[:2]}')
        pg.unroute_all(behavior='ignoreErrors')
        pg.close()

PROOF_BOX = """(sel) => {
  const c = document.querySelector(sel), r = c.getBoundingClientRect();
  // The box the card scrolls in: the Ask view on desktop, the page on phones.
  let port = innerHeight;
  for (let e = c.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) { port = Math.min(port, e.getBoundingClientRect().bottom); break; }
  const out = [...c.querySelectorAll('*')].filter(e => { const b = e.getBoundingClientRect(); return b.width > 1 && (b.left < r.left - 0.5 || b.right > r.right + 0.5); }).map(e => e.className || e.tagName);
  return { top: r.top, port, items: c.querySelectorAll('.proof-item').length, out, scrolls: c.scrollWidth > c.clientWidth + 1, wide: document.documentElement.scrollWidth,
           links: [...c.querySelectorAll('a')].map(a => ({ href: a.getAttribute('href'), target: a.dataset.proofGoto || null, rel: a.rel })) };
}"""
REPO = 'https://github.com/jinllllll/ask-peter/blob/main/'
# Never on the card: account ids, host or resource names, settings, spend (tests/proof.test.mjs scans the data and the build).
FORBIDDEN = re.compile(r'\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|azurestaticapps|azurewebsites|\brg-|\bswa-|CONTACT_TO|RATE_SALT|subscription|\bbudget\b|headroom', re.I)

def proof(b, base, w):
    """"Built like production": not on Ask (nor its "Unanswerable questions answered" line); right under the System
    card's headline, at phone and desktop width, nothing past its edges; a skeleton while its committed data loads, and
    the same lines whether /api is slow, down or up (it calls no API); nothing forbidden on it; every link resolves."""
    card = json.loads(read(ROOT, 'data', 'system_card.json'))['proof']
    kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    # Ask: the panes and the judge panel, never the card.
    pg = b.new_page(**kw)
    errs = [watch(pg)]
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.goto(base, wait_until='domcontentloaded'); pg.wait_for_selector('#site-map .sm-proof'); pg.wait_for_timeout(300)
    said = pg.locator('#view-ask').inner_text()
    check(pg.locator('#proof, #view-ask .proof').count() == 0 and 'Built like production' not in said and 'Unanswerable questions answered' not in said,
          f'{w}px Ask: no "Built like production" card and no "Unanswerable questions answered" line')
    # The API held for the whole visit and the card's data slow: a skeleton, then the card, with the API still held.
    pg.close()
    pg = b.new_page(**kw)
    errs.append(watch(pg))
    held, data = [], []
    pg.route('**/api/**', lambda r: held.append(r))
    pg.route('**/data/system_card.json*', lambda r: data.append(r))
    pg.goto(base + '#/system-card', wait_until='domcontentloaded'); pg.wait_for_selector('#system-card .skel')
    tag = f'{w}px System card'
    check(pg.locator('#system-card .skel').count() >= 1 and pg.locator('#sc-proof .proof-item').count() == 0, f'{tag}: a skeleton while its data loads')
    pg.wait_for_timeout(300)
    for r in data: r.continue_()
    pg.unroute('**/data/system_card.json*')
    pg.wait_for_selector('#sc-proof .proof-item', state='attached', timeout=10000)
    s = pg.evaluate(PROOF_BOX, '#sc-proof')
    check(s['items'] == 4 and pg.locator('#system-card > .sc-headline + #sc-proof').count() == 1 and pg.locator('#sc-proof [data-proof="judge"]').count() == 0,
          f'{tag}: the card sits right under the headline, with its 4 proof points (no judge gate line repeating the headline), while /api is still held')
    check(pg.locator('#sc-proof-h').text_content().strip() == 'Built like production', f'{tag}: titled "Built like production"')
    check(not s['out'] and not s['scrolls'] and s['wide'] <= w, f'{tag}: nothing runs past the card or the page ({s["out"][:3]}, page {s["wide"]} px)')
    slow = pg.locator('#sc-proof .proof-list').inner_text()
    links = s['links']
    if SHOTS:
        pg.locator('#sc-proof').scroll_into_view_if_needed(); pg.wait_for_timeout(200)
        pg.screenshot(path=os.path.join(SHOTS, f'proof-system-card-{w}.png'))
    pg.unroute_all(behavior='ignoreErrors')
    pg.close()
    # The API down: the same card.
    pg = b.new_page(**kw)
    errs.append(watch(pg))
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.goto(base + '#/system-card', wait_until='domcontentloaded'); pg.wait_for_selector('#sc-proof .proof-item', state='attached', timeout=10000)
    check(pg.locator('#sc-proof .proof-list').inner_text() == slow, f'{tag}, /api down: the same card, word for word')
    # Every link resolves: repo files exist and site links land on their target.
    repo = [l for l in links if l['href'].startswith(REPO)]
    missing = [l['href'] for l in repo if not os.path.isfile(os.path.join(ROOT, *l['href'][len(REPO):].split('/')))]
    check(len(repo) >= 5 and not missing and all('noopener' in l['rel'] for l in repo), f'{tag}: {len(repo)} repo links, each to a file in the repo {missing}')
    check(all(l['href'].startswith((REPO, '#/')) for l in links) and any(l['href'].startswith('#/') for l in links), f'{tag}: every link is a repo file or a site page')
    check([l['href'] for l in links if 'uptime' in l['href']] == [REPO + card['uptime']['workflow']], f'{tag}: uptime links the public workflow file only')
    bad = FORBIDDEN.findall(pg.locator('#sc-proof').evaluate('e => e.outerHTML'))
    check(not bad, f'{tag}: no ids, host or resource names, settings or spend on the card {bad[:3]}')
    if w >= 900:
        for l in [l for l in links if l['href'].startswith('#')]:
            pg.goto(base + '#/system-card'); pg.wait_for_selector('#sc-proof .proof-item')
            pg.locator(f'#sc-proof a[href="{l["href"]}"]').click()
            goal = l['target']
            ok = False
            try:
                pg.wait_for_function("""id => { const e = document.getElementById(id); if (!e || e.closest('[hidden]')) return false;
                  const b = e.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.top < innerHeight; }""", arg=goal, timeout=6000)
                ok = True
            except Exception: pass
            check(ok, f'{tag}: "{l["href"]}" opens #{goal} on screen')
            if l['target']:
                sc = pg.evaluate("""() => { const d = document.scrollingElement, f = document.querySelector('.frame').getBoundingClientRect();
                  const over = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(); return b.height > 0 && b.bottom > innerHeight + 0.5 && (!e.closest('.frame') || e === document.querySelector('.frame')); })
                    .slice(0, 6).map(e => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}#${e.id}:${Math.round(e.getBoundingClientRect().bottom)}`);
                  return { top: d.scrollTop, height: d.scrollHeight, view: d.clientHeight, frame: [Math.round(f.top), Math.round(f.bottom)], over }; }""")
                check(sc['top'] == 0, f'{tag}: "{l["href"]}" scrolls only the page\'s own view, not the frame around it {sc if sc["top"] else ""}')
    errors = [e for x in errs for e in x]
    check(not errors, f'{tag}: no page errors or CSP violations {errors[:2]}')
    pg.close()

STRIP = """() => {
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const s = [...document.querySelectorAll('.pstrip')].find(vis);
  if (!s) return null;
  const fold = innerWidth < 900 ? document.querySelector('.rail').getBoundingClientRect().top : innerHeight;
  // The résumé button: in the card on a phone, beside Email Peter in the header on desktop.
  const items = [...s.querySelectorAll('.pstrip-items li')], pdf = [s.querySelector('a[href="resume.pdf"][download]'), document.querySelector('.head-r a.btn-pdf[href="resume.pdf"][download]')].find(vis);
  const role = document.querySelector('.head .role'), mail = document.querySelector('.head-r .btn-mail').getBoundingClientRect();
  const out = [...s.querySelectorAll('*')].filter(e => { const b = e.getBoundingClientRect(); return b.width > 1 && (b.left < -0.5 || b.right > innerWidth + 0.5); }).length;
  return { n: items.length, texts: items.map(li => li.innerText.replace(/\\s+/g, ' ').trim()), fold, out, height: Math.round(s.getBoundingClientRect().height),
           figures: items.map(li => li.querySelector('.pstrip-line')?.textContent.trim() ?? ''),
           parts: items.map(li => li.querySelector('.pstrip-who')?.textContent.trim() ?? ''),
           ownLine: items.every(li => { const a = li.querySelector('.pstrip-line'), b = li.querySelector('.pstrip-who'); return a && b && b.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 1; }),
           bottom: Math.round(Math.max(...[...items, pdf].filter(Boolean).map(e => e.getBoundingClientRect().bottom))),
           pdf: vis(pdf) ? pdf.innerText.trim() : null, pdfH: pdf ? pdf.getBoundingClientRect().height : 0,
           role: s.querySelector('.pstrip-role')?.textContent.trim() ?? null, headRole: role.textContent.trim(),
           cols: new Set(items.map(li => Math.round(li.getBoundingClientRect().left))).size,
           underRole: s.getBoundingClientRect().top >= (vis(role) ? role.getBoundingClientRect().bottom : document.querySelector('.head').getBoundingClientRect().bottom) - 0.5,
           eyebrow: [...document.querySelectorAll('.view-ask *')].some(e => vis(e) && !e.closest('.sr-only') && /^at microsoft copilot studio$/i.test(e.textContent.trim())),
           boxes: items.some(li => { const c = getComputedStyle(li); return c.borderTopStyle !== 'none' && parseFloat(c.borderTopWidth) > 0 || c.backgroundColor !== 'rgba(0, 0, 0, 0)'; }),
           pdfBesideMail: !!pdf && pdf.closest('.head-r') !== null && pdf.nextElementSibling?.classList.contains('btn-mail') && Math.abs(pdf.getBoundingClientRect().top - mail.top) < 1 && Math.round(pdf.getBoundingClientRect().height) === Math.round(mail.height),
           wide: document.documentElement.scrollWidth };
}"""

def strip(b, base, w):
    """The outcome lines on Ask: four lines quoted from data/resume.json and a résumé download, above the fold at 390
    and 1280 px (in the header on desktop, two columns under the role line, with "Résumé" beside Email Peter; a compact
    card above the chat on phones, under the role line, with "Download résumé (PDF)"), even with the API held."""
    tag = f'{w}px outcome lines'
    kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = b.new_page(**kw)
    errors = watch(pg)
    held = []
    pg.route('**/api/**', lambda r: held.append(r))
    pg.goto(base, wait_until='domcontentloaded')
    pg.wait_for_function("() => [...document.querySelectorAll('.pstrip-items')].some(e => e.getClientRects().length)", timeout=10000)
    pg.wait_for_function("() => document.fonts.status === 'loaded'"); pg.wait_for_timeout(200)
    m = pg.evaluate(STRIP)
    quoted = ' '.join(x for i in ('cs-offline-eval', 'cs-online-eval', 'cs-config-control-plane', 'cs-ai-native-team') for x in [*by_id[i]['metrics'], by_id[i]['summary']]).lower()
    loose = [t for line in m['figures'] for t in re.findall(r'~?\d[\d,.]*K?\+?|weeks|minutes|millions|thousands', line, re.I) if t.lower() not in quoted]
    check(m['n'] == 4 and not loose, f'{tag}: four outcome lines, each figure quoted from data/resume.json {m["figures"]} {loose}')
    said = ' '.join(f"{by_id[i]['role']} {by_id[i]['summary']}" for i in ('cs-offline-eval', 'cs-online-eval', 'cs-config-control-plane', 'cs-ai-native-team'))
    unsaid = [n for p in m['parts'] for n in re.findall(r'\d+', p) if n != '1' and n not in said]
    check(not unsaid, f'{tag}: each line naming Peter\'s part only uses numbers his entries state {m["parts"]} {unsaid}')
    check(m['bottom'] <= m['fold'], f'{tag}: the numbers and the PDF button are above the fold (bottom {m["bottom"]} px, fold {m["fold"]} px)')
    check(m['pdf'] == ('Résumé' if w >= 900 else 'Download résumé (PDF)') and m['pdfH'] >= 44, f'{tag}: a résumé download button ({m["pdf"]!r}, {m["pdfH"]:.0f} px)')
    check(m['headRole'] == ROLE, f'{tag}: the header\'s role line is the approved one ({m["headRole"]!r})')
    if w < 900:
        # Each grey role sits on its own line under its bold line, so the card runs ~360-385 px with Windows fonts (the
        # role line takes three lines at 360 px); Linux CI's fonts run ~26% taller, so the cap is looser there.
        # Above-the-fold is checked above.
        check(m['role'] == ROLE and m['height'] <= (490 if os.environ.get('CI') else 395), f'{tag}: on a phone, a compact card ({m["height"]} px) under the role line')
    else:
        check(m['cols'] == 2 and m['underRole'] and not m['eyebrow'] and not m['boxes'], f'{tag}: in the header under the role line, 2 columns, no "At Microsoft Copilot Studio" eyebrow, no boxes ({m["cols"]} columns)')
        check(m['pdfBesideMail'], f'{tag}: "Résumé" sits beside Email Peter, on its row and at its height')
    check(m['ownLine'], f'{tag}: each grey role sits on its own line under its bold line')
    want = ['founding engineer, offline eval platform', 'founding engineer, online eval platform', 'sole architect, agent config control plane', 'tech lead']
    check([p.lstrip('· ').strip() for p in m['parts']] == want and all('contributors' in t for t in m['texts'] if 'grew to' in t), f'{tag}: each line names Peter\'s part in grey, and the headcount reads as contributors {m["texts"]}')
    check(not m['out'] and m['wide'] <= w, f'{tag}: nothing past the screen edge ({m["out"]} elements, page {m["wide"]} px)')
    check(pg.locator('.ask-how').count() == 0 and pg.locator('.how-list').count() == 0, f'{tag}: no footnote repeating the subtitle, no "What you\'ll see" list')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'proof-strip-{w}.png'))
    check(not errors, f'{tag}: no page errors or CSP violations {errors[:2]}')
    pg.unroute_all(behavior='ignoreErrors')
    pg.close()

def pages(b, base):
    pg = b.new_page(viewport={'width': 1280, 'height': 900})
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.goto(base + '#/resume', wait_until='domcontentloaded'); pg.wait_for_selector('#resume .r-role')
    dl = pg.locator('#view-resume a[href="resume.pdf"][download]')
    check(dl.count() == 1 and dl.is_visible() and 'Download résumé (PDF)' in dl.inner_text(), 'the Résumé page has a "Download résumé (PDF)" link')
    # The note beside it says how many pages the PDF is (it was "One page" on a 2-page PDF).
    n = page_count(open(pdf_path, 'rb').read()) if os.path.isfile(pdf_path) else None
    note = pg.locator('#view-resume .r-pdf .muted').inner_text().strip()
    check(n is not None and note == ('One page' if n == 1 else f'{n} pages'), f'the Résumé page\'s note matches the PDF: {note!r} for {n} pages')
    res = pg.request.get(base + 'resume.pdf')
    check(res.ok and res.body().startswith(b'%PDF'), f'resume.pdf is served ({res.status})')
    with pg.expect_download() as d:
        dl.click()
    check(d.value.suggested_filename == 'Peter-Jin-Resume.pdf', f'the link downloads it as {d.value.suggested_filename}')
    side = lambda: pg.evaluate("""() => [...document.querySelectorAll('main a[href]')].filter(a => /agentdeck|runningpal|personal-agent-dashboard/i.test(a.href + ' ' + a.textContent)).length""")
    check(side() == 0 and 'AgentDeck' in pg.locator('#resume').inner_text(), 'Résumé: side projects are named but not linked')
    pg.evaluate("() => document.querySelectorAll('#resume details').forEach(d => d.open = true)")
    shown = pg.locator('#resume').inner_text()
    cut = [s for s in ['Peter builds the platforms', 'AI-native', '(a change to the models', '(each planning step', '(a shadow experiment)', '(such as answer quality', '(LLM calls, time to first token'] if s in shown]
    check(not cut, f'Résumé: the cut lines and parenthetical definitions are gone from the page {cut}')
    pg.goto(base + '#/timeline'); pg.wait_for_selector('#timeline .tl-item')
    check(pg.locator('#timeline .tl-now .tl-place').inner_text().strip().endswith('on Copilot Studio since Dec 2024'), 'Timeline: the current role says "on Copilot Studio since Dec 2024"')
    ends = [int(y) for i in ('gensler', 'berkeley-march', 'tianjin-barch') for y in re.findall(r'\d{4}', by_id[i]['period'])]
    summary = pg.locator('#timeline .tl-earlier summary').inner_text()
    check(f'{min(ends)}–{max(ends)}' in summary, f'Timeline: "Earlier" runs to the year the last of its roles ended ({summary!r})')
    check(pg.locator('#timeline').inner_text().count('Redmond') == 1, 'Timeline: "Redmond" is said once')
    check(side() == 0 and 'runningPal' in pg.locator('#view-timeline').inner_text(), 'Timeline: side projects are named but not linked')
    pg.goto(base + '#/lab'); pg.wait_for_selector('#btj-h')
    live = pg.locator('#view-lab .lab-sub').first.inner_text().strip()
    intro = pg.locator('#btj-h + .lab-sub').inner_text().strip()
    check(live.startswith('Live · 1 of 5/hr') and len(intro.split()) <= 8, f'Judge Lab: "Live · 1 of 5/hr" and a Beat the Judge intro of at most 8 words ({live!r}, {intro!r})')
    pg.close()

OVERFLOW = """() => {
  const v = document.querySelector('#view-resume'), r = v.getBoundingClientRect();
  const wide = [...document.querySelectorAll('#resume .cs-list, #resume .cs-list *')].filter(e => {
    const b = e.getBoundingClientRect(); return b.width && (b.left < r.left - 1 || b.right > r.right + 1);
  }).map(e => e.outerHTML.slice(0, 60));
  return { page: document.documentElement.scrollWidth - innerWidth, view: v.scrollWidth - v.clientWidth, wide };
}"""

def selected_work(b, base, w):
    tag = f'Selected work, {w}px'
    kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx = b.new_context(**kw)
    pg = ctx.new_page()
    errors = watch(pg)
    asks = []
    pg.route('**/api/**', lambda r: (asks.append(r.request.url) if '/api/ask' in r.request.url else None, r.fulfill(status=503, content_type='application/json', body='{}')))
    pg.goto(base + '#/resume', wait_until='domcontentloaded'); pg.wait_for_selector('#resume .cs-card')
    cards = pg.locator('#resume .cs-card')
    check(cards.count() == len(WORK) and [cards.nth(i).locator('h4').inner_text() for i in range(cards.count())] == [s['title'] for s in WORK],
          f'{tag}: one card per case study, in the data\'s order')
    check(pg.locator('#resume > h3').first.inner_text().strip().lower() == 'selected work', f'{tag}: the Résumé opens with Selected work')
    check(pg.locator('#resume .cs-decisions').count() == 0 and 'Decisions' not in pg.locator('#resume .cs-list').inner_text(), f'{tag}: no Decisions list while the data has none')
    listed = pg.locator('#resume .r-projects > li > strong').all_inner_texts()
    covered = [by_id[i]['title'] for s in WORK for i in s['covers']]
    check(not [t for t in covered if t in listed], f'{tag}: the covered projects are not repeated in the lists below')
    check(pg.locator('#resume .r-see [data-work]').count() == len(WORK), f'{tag}: the Copilot Studio role points up to each card')
    o = pg.evaluate(OVERFLOW)
    check(o['page'] <= 0 and o['view'] <= 0 and not o['wide'], f'{tag}: nothing wider than the page {o}')
    if SHOTS:
        pg.screenshot(path=os.path.join(SHOTS, f'selected-work-{w}.png'))
        pg.set_viewport_size({'width': w, 'height': 3200})
        pg.locator('#resume .cs-list').screenshot(path=os.path.join(SHOTS, f'selected-work-{w}-cards.png'))
        pg.set_viewport_size(kw['viewport'])
    first = cards.nth(0).locator('a.cs-ask')
    check(first.is_visible() and first.bounding_box()['height'] >= (44 if w < 900 else 1), f'{tag}: "Ask my AI about this" is visible{" with a 44 px target" if w < 900 else ""}')
    first.click()
    pg.wait_for_selector('#view-ask:not([hidden])'); pg.wait_for_timeout(800)
    check(pg.locator('#q').input_value() == WORK[0]['ask'], f'{tag}: the link puts the question in the Ask box ({pg.locator("#q").input_value()!r})')
    check(pg.evaluate('location.hash') == '#/', f'{tag}: the question is dropped from the address once it is in the box')
    check(not asks and not pg.evaluate("document.body.classList.contains('has-runs')"), f'{tag}: nothing is sent {asks[:1]}')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'selected-work-prefilled-{w}.png'))
    q = WORK[-1]['ask']
    pg.goto(base + '#/?q=' + quote(q + '\u202e\u0000  '), wait_until='domcontentloaded'); pg.wait_for_selector('.chip'); pg.wait_for_timeout(500)
    check(pg.locator('#q').input_value() == q and not asks, f'{tag}: a #/?q= deep link fills the box, cleaned, without sending')
    check(not errors, f'{tag}: no page errors or CSP violations {errors[:2]}')
    ctx.close()

srv, base = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        email_off(b, base)
        for w in [390, 1280]:
            email_on(b, base, w)
        pages(b, base)
        for w in [1280, 390]:
            selected_work(b, base, w)
        for w in [390, 360, 1280]:
            strip(b, base, w)
        for w in [390, 1280]:
            proof(b, base, w)
        for w in [390, 1280]:
            slow_api(b, base, w)
        b.close()
finally:
    srv.shutdown()
print(f'{len(failures)} failure(s)')
sys.exit(1 if failures else 0)
