"""E2E: Compare two eval runs (#/compare), on the built site with the production CSP (no API needed: it's static).

At 390 and 1280 px:
- the page opens with two runs of one question set picked (B the newest run of that set, A the one before it), each
  labelled with its set, judge, date and n, a one-line verdict and one table row per shared question;
- switching A to another run updates the verdict, the runs line and the table (rows = the questions both runs have,
  flip rows = the flips count);
- picking runs of different question sets shows a refusal and no table; its button picks a run of B's set instead;
- a set that changed between runs is compared on the shared questions only, and says so;
- "Only questions that changed" filters the table;
- nothing overflows sideways, and there are no page errors or CSP violations.
Also: the System card's Evaluation section links here, shows an all-pass rate as a count (no degenerate interval) and
says held-out v3 was rerun; its Judge section shows the AI-annotator κ next to visitors' κ (unavailable, then live from a
mocked /api/calibration); its footer names the commit the site was stamped with.

    node tools/build_dist.mjs /tmp/site && node tools/stamp_dist.mjs /tmp/site <sha> && python tools/resume_pdf.py /tmp/site
    SITE_DIR=/tmp/site python tests/e2e/compare.py
    SHOTS=/tmp/shots SITE_DIR=/tmp/site python tests/e2e/compare.py     # also saves screenshots
"""
import functools, http.server, json, os, re, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SITE = os.environ.get('SITE_DIR')
SHOTS = os.environ.get('SHOTS')
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

if not SITE or not os.path.isfile(os.path.join(SITE, 'index.html')):
    sys.exit('set SITE_DIR to a built site folder (tools/build_dist.mjs, tools/stamp_dist.mjs, tools/resume_pdf.py)')

load = lambda *p: json.load(open(os.path.join(SITE, 'data', *p), encoding='utf-8'))
INDEX = load('runs_index.json')
RUNS = {r['id']: load('runs', r['id'] + '.json') for r in INDEX['runs']}
cases = lambda key: [q['c'] for q in RUNS[key.split('|')[0]]['sets'][key.split('|')[1]]['q']]
shared = lambda a, b: len(set(cases(a)) & set(cases(b)))
SLICES = [(f"{r['id']}|{s}", r, s) for r in INDEX['runs'] for s in r['sets']]

def serve():
    headers = json.load(open(os.path.join(ROOT, 'staticwebapp.config.json'), encoding='utf-8'))['globalHeaders']
    class H(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json'}
        def end_headers(self):
            for k, v in headers.items():
                if k != 'Strict-Transport-Security': self.send_header(k, v.replace('; upgrade-insecure-requests', ''))
            super().end_headers()
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

OVERFLOW = """() => {
  const d = document.documentElement, v = document.querySelector('#view-compare'), t = document.querySelector('#ab .ab-scroll');
  return [d.scrollWidth - d.clientWidth, v.scrollWidth - v.clientWidth, t ? t.scrollWidth - t.clientWidth : 0];
}"""

def settled(pg, a, b):
    """Waits until the page shows the pair (a, b): its runs line names both runs and the table has their shared questions."""
    want = shared(a, b)
    pg.wait_for_function("""([want]) => { const o = document.querySelector('#ab-out');
      return o && !o.hasAttribute('aria-busy') && document.querySelectorAll('#ab-rows tr[data-c]').length === want; }""", arg=[want], timeout=10000)

def run(b, base, w):
    tag = f'{w}px'
    kw = dict(viewport={'width': w, 'height': 844 if w < 900 else 900})
    if w < 900: kw.update(device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx = b.new_context(**kw)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))

    # ---------- defaults ----------
    pg.goto(base + '#/compare', wait_until='domcontentloaded')
    pg.wait_for_selector('#ab-verdict', timeout=10000)
    a, bk = pg.input_value('#ab-a'), pg.input_value('#ab-b')
    sa, sb = a.split('|')[1], bk.split('|')[1]
    newest = next(k for k, r, s in SLICES if s == sb)
    before = next(k for k, r, s in SLICES if s == sb and r['id'] < bk.split('|')[0])
    check(sa == sb and bk == newest and a == before, f'{tag}: defaults are the two most recent runs of one set ({a} vs {bk})')
    settled(pg, a, bk)
    check(pg.locator('#compare-h').inner_text() == 'Compare two eval runs' and pg.title().startswith('Compare eval runs'), f'{tag}: the page has its heading and title')
    verdict = pg.locator('#ab-verdict').inner_text()
    check(re.fullmatch(r'(No detectable difference|B passes (more|less) often) \([−+]?\d+ to [−+]?\d+ points\)', verdict) is not None, f'{tag}: a one-line verdict from the CI: "{verdict}"')
    labels = pg.locator('#ab-out .ab-runs li').all_inner_texts()
    check(len(labels) == 2 and all(re.search(r'(Regression|Held-out v\d(?: · (?:run 1|rerun \d+) of \d+)?) · (judge v\d+|judge not versioned yet) · \d+ \w{3} \d{4}, \d\d:\d\d UTC · n = \d+', l) for l in labels),
          f'{tag}: each run is labelled with its set, judge, date and n {labels}')
    if sb.startswith('heldout-'):
        check(re.search(r'^B Held-out v\d · rerun \d+ of \d+ · ', labels[1]) is not None, f'{tag}: a repeated held-out run is labelled a rerun ("{labels[1][:40]}")')
    opt = pg.locator('#ab-a option').first.inner_text()
    check(re.search(r' · n = \d+$', opt) is not None, f'{tag}: the run pickers carry the same labels ("{opt}")')
    flips = len(pg.locator('#ab-rows tr[data-flip]').all())
    m = re.match(r'(\d+) pass → fail\s+(\d+) fail → pass', pg.locator('#ab-flips').inner_text())
    check(m and int(m[1]) + int(m[2]) == flips, f'{tag}: the flips count matches the flagged rows ({flips})')
    check(pg.locator('.rail-item[aria-current="page"]').get_attribute('data-route') == 'system-card', f'{tag}: the rail keeps the System card current')
    ov = pg.evaluate(OVERFLOW)
    check(max(ov) <= 0, f'{tag}: defaults: nothing overflows sideways {ov}')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'compare-default-{w}.png'), full_page=True)

    # ---------- switching runs ----------
    oldest = [k for k, r, s in SLICES if s == sb and k not in (a, bk)][-1]
    rows_before = pg.locator('#ab-rows').inner_html()
    pg.select_option('#ab-a', oldest)
    settled(pg, oldest, bk)
    a_line = pg.locator('#ab-out .ab-runs li').first.inner_text()
    r_old = next(r for k, r, s in SLICES if k == oldest)
    check(f"n = {r_old['sets'][sb]['n']}" in a_line and f"{r_old['sets'][sb]['passed']}/{r_old['sets'][sb]['runs']} runs passed" in a_line, f'{tag}: switching A updates its line ({a_line[:60]}…)')
    check(pg.locator('#ab-rows').inner_html() != rows_before, f'{tag}: switching A updates the table')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'compare-switched-{w}.png'), full_page=True)

    # ---------- only the questions that changed ----------
    total = len(pg.locator('#ab-rows tr[data-c]').all())
    pg.locator('#ab-changed').check()
    changed = len(pg.locator('#ab-rows tr[data-c]').all())
    check(changed < total and len(pg.locator('#ab-rows tr[data-flip]').all()) == flips_of(pg), f'{tag}: "Only questions that changed" filters the table ({total} → {changed})')
    pg.locator('#ab-changed').uncheck()

    # ---------- mismatched sets ----------
    other = next(k for k, r, s in SLICES if s != sb)
    pg.select_option('#ab-a', other)
    pg.wait_for_selector('#ab-refuse', timeout=5000)
    refuse = pg.locator('#ab-refuse').inner_text()
    check('different question sets' in refuse and pg.locator('#ab-rows').count() == 0 and pg.locator('#ab-verdict').count() == 0, f'{tag}: different sets are refused, with no table or verdict')
    ov = pg.evaluate(OVERFLOW)
    check(max(ov) <= 0, f'{tag}: refusal: nothing overflows sideways {ov}')
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'compare-mismatch-{w}.png'), full_page=True)
    pg.locator('#ab-refuse [data-pick-a]').click()
    fixed = pg.input_value('#ab-a')
    settled(pg, fixed, bk)
    check(fixed.split('|')[1] == sb and fixed != bk, f'{tag}: the refusal\'s button picks a run of B\'s set ({fixed})')

    # ---------- a set that changed: shared questions only ----------
    pair = next(((x, y) for x, rx, s in SLICES for y, ry, t in SLICES if s == t and rx['id'] < ry['id'] and set(cases(x)) != set(cases(y))), None)
    if pair:
        pg.select_option('#ab-b', pair[1]); pg.select_option('#ab-a', pair[0])
        settled(pg, *pair)
        sub = pg.locator('#ab-subset').inner_text() if pg.locator('#ab-subset').count() else ''
        check(f'only the {shared(*pair)} questions both have' in sub, f'{tag}: a changed set compares only the shared questions and says so')
        ov = pg.evaluate(OVERFLOW)
        check(max(ov) <= 0, f'{tag}: subset: nothing overflows sideways {ov}')
        if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'compare-subset-{w}.png'), full_page=True)

    # ---------- the System card links here ----------
    pg.goto(base + '#/system-card'); pg.wait_for_selector('#sc-evals')
    pg.locator('#sc-evals > summary').click()
    evals = pg.locator('#sc-evals').inner_text()
    reg = next((l for l in evals.splitlines() if l.startswith('Regression cases:')), '')
    check(re.fullmatch(r'Regression cases: [\d,]+/[\d,]+ runs, \d+ questions(?: \(\d+%, 95% CI \d+%–\d+%\))?', reg) is not None and not re.search(r'(\d+%)–\1', evals),
          f'{tag}: no degenerate interval: an all-pass rate shows its count only ("{reg}")')
    check('rerun across releases' in evals and 'no longer strictly blind' in evals and 'blind v4 is planned' in evals, f'{tag}: the Evaluation section says held-out v3 was rerun and v4 is planned')
    pg.locator('#sc-judge-version > summary').click()
    pg.wait_for_function("() => !/loading/.test(document.querySelector('#sc-agreement')?.innerText || 'loading')", timeout=10000)
    agree = pg.locator('#sc-agreement').inner_text()
    check(re.search(r'AI annotator: κ \d\.\d\d \[95% CI −?\d\.\d\d, \d\.\d\d\] n = \d+', agree) is not None and "Pass/Flag calls (live): couldn't load right now" in agree,
          f'{tag}: the Judge section shows the AI-annotator κ with n and CI, and the visitors\' side unavailable while /api is down ({agree[:120]!r})')
    # With live calls: 30 of them, the judge agreeing less than chance.
    items = {'a': {'pp': 8, 'pf': 0, 'fp': 0, 'ff': 0, 'n': 8}, 'b': {'pp': 0, 'pf': 9, 'fp': 9, 'ff': 4, 'n': 22}}
    cal = {'btj': {'pp': 8, 'pf': 9, 'fp': 9, 'ff': 4, 'n': 30, 'items': items}, 'judged_live': {'n': 0, 'pass': 0}, 'feedback': {'up': 0, 'down': 0}}
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(cal)))
    pg.reload(); pg.wait_for_selector('#sc-judge-version')
    pg.locator('#sc-judge-version > summary').click()
    pg.wait_for_function("() => /calls \\(live\\): κ/.test(document.querySelector('#sc-agreement')?.innerText || '')", timeout=10000)
    agree = pg.locator('#sc-agreement').inner_text()
    check(re.search(r"Pass/Flag calls \(live\): κ −\d\.\d\d \[95% CI −\d\.\d\d, \d\.\d\d\] n = 30", agree) is not None
          and "Against visitors' calls the judge isn't validated yet (n is small)." in agree, f'{tag}: the visitors\' κ shows live with n and CI, and says the judge isn\'t validated against them ({agree[-160:]!r})')
    pg.unroute('**/api/calibration')
    stamp = load('system_card.json').get('git_sha')
    check(bool(stamp) and f'Generated from the repository at {stamp[:7]}' in pg.locator('.sc-foot').inner_text(), f'{tag}: the footer names the stamped commit ({stamp})')
    pg.locator('#sc-evals > summary').click()
    link = pg.locator('#sc-evals a[href="#/compare"]')
    check(link.inner_text().strip() == 'Compare two eval runs →', f'{tag}: the System card\'s Evaluation section links the comparison')
    link.click()
    pg.wait_for_selector('#view-compare:not([hidden]) #ab-verdict')
    check(pg.evaluate('document.activeElement.id') == 'compare-h', f'{tag}: following it opens #/compare with focus on its heading')
    check(not errors, f'{tag}: no page errors or CSP violations {errors[:2]}')
    ctx.close()

def flips_of(pg):
    m = re.match(r'(\d+) pass → fail\s+(\d+) fail → pass', pg.locator('#ab-flips').inner_text())
    return int(m[1]) + int(m[2])

srv, base = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for w in [390, 1280]:
            run(b, base, w)
        b.close()
finally:
    srv.shutdown()
print(f'{len(failures)} failure(s)')
sys.exit(1 if failures else 0)
