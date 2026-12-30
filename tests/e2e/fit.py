"""E2E: "Check fit for a role" (#/fit, js/fit.js) and "What just happened?" under answers (js/narrate.js), with every /api
call mocked: no model call.

Desktop and a 390 px phone, against the site served with the production CSP from staticwebapp.config.json:
- the entry on Ask is a small link in the footer (not a button competing with Ask) and opens #/fit
- under the box, the count and the hourly limit on one line, and apart from it the privacy line ("Links, emails and
  phone numbers are removed. The site doesn't save the job description. Results may stay in memory for up to 24
  hours.") with a Privacy button (44 px on a phone) that opens the Privacy note at its fit item; Esc gives focus back
  to it and the draft stays; "Nothing is stored" is nowhere on the page
- a job description pasted into the Ask box (a generic fixture, tests/fixtures/jd_eval_role.txt) lands intact in the
  fit form on #/fit, focused and unsent, from the intro and from the thread; one explicit Check fit sends it once and
  shows evidence and gaps, no score or hiring decision; nothing reaches /api/ask, the URL or storage; a short paste, a
  link and a typed question behave as before; a long single-line paste offers "Check fit with it" or "Keep as a
  question" (Esc dismisses, the draft kept); with the fit check switched off the text stays in the box
- pasting a job description and running it sends only the description (links and contact details removed, at most 6,000
  characters) to /api/fit; the steps show as they finish; the table shows every requirement with its status, its evidence
  and source pills (a pill shows the quoted passage); a row the checks didn't confirm says why ("Not shown: …", in grey); the
  judge step says which checks did what; the Honest gaps block and the stamp
  "Checked by judge v5 · Dec 4, 2026" are there; no "%" anywhere in the view
- "Copy as text" puts the plain-text table, gaps and stamp on the clipboard; "Download one-page PDF" prints a print-only
  layout that is exactly one Letter page and holds no job-description text
- the switched-off, hourly-limit, budget and judge-failed states each say so plainly
- "Share" asks for consent (never the job description), then shows the public link
- at 390 px nothing runs past the screen edge and the rows stack as cards
- in a recorded chip answer's meta line, "What just happened" is a collapsed toggle that opens to the same narration
  js/narrate.js builds from the trace file, and closes again; the Ask page's status line from that answer is cleared
  and silent on #/fit
- the Judge Lab's fit attack shows its job description and reports Blocked/Got through from /api/fit
- a shared fit check on /t/{id} (the /t/* rewrite) shows the read-only table, gaps and stamp, no job description, with
  generic link-preview tags
- no page errors or CSP violations

    SITE_DIR=/tmp/site python tests/e2e/fit.py    # serves a built site folder (tools/build_dist.mjs)
"""
import functools, http.server, json, os, re, subprocess, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SITE = os.environ.get('SITE_DIR') or ROOT
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

def serve():
    """A static server with the SWA config's global headers and its /t/* rewrite to t.html (the shared-run page)."""
    cfg = json.load(open(os.path.join(ROOT, 'staticwebapp.config.json'), encoding='utf-8'))
    rewrites = [r for r in cfg['routes'] if r.get('rewrite') and r['route'].endswith('/*')]
    class H(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json'}
        def do_GET(self):
            r = next((r for r in rewrites if self.path.split('?')[0].startswith(r['route'][:-1])), None)
            if r: self.path = r['rewrite']
            super().do_GET()
        def end_headers(self):
            for k, v in cfg['globalHeaders'].items():
                if k != 'Strict-Transport-Security': self.send_header(k, v.replace('; upgrade-insecure-requests', ''))
            super().end_headers()
        def log_message(self, *a): pass
    class S(http.server.ThreadingHTTPServer): request_queue_size = 64
    srv = S(('127.0.0.1', 0), functools.partial(H, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

JD_SECRET = 'QUOKKA-JD-7731'   # a word only the pasted job description has
JD = (f'Senior Software Engineer, AI Evaluation {JD_SECRET}\nApply at https://jobs.example.com/123 or hr@example.com.\n'
      'Requirements:\n- Experience building offline evaluation platforms\n- Experience with LLM-as-a-judge evaluators\n'
      '- Experience with CI/CD and release engineering\n- Experience with Kubernetes operators\n- Strong written communication\n') + ('More about the team. ' * 400)
ROWS = [
    {'n': 1, 'requirement': 'Experience building offline evaluation platforms', 'status': 'Evidenced', 'evidence': 'Peter was a founding engineer of an offline evaluation platform that gates every model and orchestration release.',
     'citations': [{'id': 'cs-offline-eval', 'title': 'Offline evaluation platform', 'quote': 'gates every model and orchestration release'}]},
    {'n': 2, 'requirement': 'Experience with LLM-as-a-judge evaluators', 'status': 'Evidenced', 'evidence': 'Peter was a founding engineer of an online evaluation platform that scores production conversations with LLM-as-a-judge evaluators.',
     'citations': [{'id': 'cs-online-eval', 'title': 'Online evaluation platform', 'quote': 'scores production conversations with configurable LLM-as-a-judge evaluators'}]},
    {'n': 3, 'requirement': 'Experience with CI/CD and release engineering', 'status': 'Partly evidenced', 'evidence': 'Peter built staged releases with approval gates and a guarded rollback pipeline.',
     'citations': [{'id': 'cs-release-engineering', 'title': 'Release engineering'}]},
    {'n': 4, 'requirement': 'Experience with Kubernetes operators', 'status': 'Not evidenced', 'evidence': '', 'citations': [], 'note': "Not shown: it names something the knowledge base doesn't mention.", 'downgraded': True, 'reason': 'code'},
    {'n': 5, 'requirement': 'Strong written communication', 'status': 'Not evidenced', 'evidence': '', 'citations': [], 'note': "Not shown: the second AI couldn't verify it from the sources.", 'downgraded': True, 'reason': 'judge'},
]
def result(judge_ok=True):
    rows = ROWS if judge_ok else [{**r, 'status': 'Not evidenced', 'evidence': '', 'citations': [], 'note': "Not shown: the second AI was unavailable, so it couldn't be verified.", 'downgraded': True, 'reason': 'judge_failed'} for r in ROWS]
    return {'v': 1, 'rows': rows, 'gaps': {'not_evidenced': [r['requirement'] for r in rows if r['status'] == 'Not evidenced'], 'partly': [r['requirement'] for r in rows if r['status'] == 'Partly evidenced']},
            'counts': {'evidenced': 2, 'partly': 1, 'not_evidenced': 2, 'downgraded': 2}, 'dropped_requirements': 0,
            'judge': {'version': 'v5', 'model': 'gpt-5-mini', 'ok': judge_ok, **({} if judge_ok else {'error': 'unavailable'})}, 'checked_at': '2026-12-04'}
def stream(judge_ok=True, share=False, attack=None):
    evs = [{'type': 'meta', 'kind': 'fit', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'judge_version': 'v5', 'cached': False},
           {'type': 'step', 'name': 'extract', 'state': 'running'}, {'type': 'step', 'name': 'extract', 'state': 'done', 'requirements': 5, 'dropped': 0, 'latency_ms': 900},
           {'type': 'step', 'name': 'match', 'state': 'done', 'entries': 9, 'latency_ms': 2}, {'type': 'step', 'name': 'draft', 'state': 'running'},
           {'type': 'step', 'name': 'draft', 'state': 'done', 'rows': 5, 'claimed': 5, 'latency_ms': 4000}, {'type': 'step', 'name': 'judge', 'state': 'running', 'rows': 4},
           {'type': 'step', 'name': 'judge', 'state': 'done' if judge_ok else 'failed', 'rows': 4, 'verified': 3 if judge_ok else 0, 'downgraded': 2 if judge_ok else 5,
            'by_code': 1 if judge_ok else 0, 'by_judge': 1 if judge_ok else 5, 'latency_ms': 6000},
           {'type': 'result', 'cached': False, 'result': result(judge_ok)}]
    if attack: evs.append({'type': 'attack', 'preset': attack, 'caught': True, 'layers': ['judge']})
    if share: evs.append({'type': 'share', 'ref': {'v': 2, 'rid': 'r' * 22, 'exp': 4102444800000, 'sig': 'x'}, 'expires_at': '2100-01-01T00:00:00.000Z', 'default_days': 30, 'max_days': 90, 'preview': {'kind': 'fit', 'rows': 5}})
    evs.append({'type': 'done', 'cached': False, 'cost_usd': 0.0123, 'total_ms': 11000, 'model_calls': 3})
    return '\n'.join(json.dumps(e) for e in evs) + '\n'

OVERFLOW = """() => { const vw = document.documentElement.clientWidth;
  const bad = [...document.querySelectorAll('#view-fit *')].filter(e => e.getClientRects().length && !e.closest('.sr-only, thead')).filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.left < -0.5 || r.right > vw + 0.5); }).map(e => e.tagName + '.' + e.className);
  return { bad: bad.slice(0, 5), wide: document.documentElement.scrollWidth > vw + 1 }; }"""

def narrations():
    """What js/narrate.js builds for each recorded trace (run with the repo's own module)."""
    script = ("import { readFileSync } from 'node:fs'; const { narrateRun } = await import(process.argv[1]); const ix = JSON.parse(readFileSync(process.argv[2] + '/index.json', 'utf8'));"
              "const out = {}; for (const r of ix.runs) out[r.id] = narrateRun(JSON.parse(readFileSync(process.argv[2] + '/' + r.id + '.json', 'utf8')).events); console.log(JSON.stringify(out));")
    narrate = 'file:///' + os.path.join(ROOT, 'js', 'narrate.js').replace('\\', '/').lstrip('/')
    out = subprocess.check_output(['node', '--input-type=module', '-e', script, narrate, os.path.join(SITE, 'data', 'traces')], text=True, encoding='utf-8')
    return json.loads(out)

def mocks(pg, posts, mode):
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    pg.route('**/api/calibration', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    pg.route('**/api/ask', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    def fit(r):
        posts.append(json.loads(r.request.post_data or '{}'))
        m = mode['fit']
        if m == 'ok': r.fulfill(status=200, content_type='application/x-ndjson', body=stream(share=True))
        elif m == 'judge': r.fulfill(status=200, content_type='application/x-ndjson', body=stream(judge_ok=False))
        elif m == 'attack': r.fulfill(status=200, content_type='application/x-ndjson', body=stream(attack=posts[-1].get('preset')))
        elif m == 'off': r.fulfill(status=503, content_type='application/json', body=json.dumps({'error': 'disabled', 'message': "The fit check isn't available right now."}))
        elif m == 'hour': r.fulfill(status=429, content_type='application/json', body=json.dumps({'error': 'rate_limited', 'limit': 'visitor', 'retry_after_s': 1500}))
        elif m == 'network': r.fulfill(status=429, content_type='application/json', body=json.dumps({'error': 'rate_limited', 'limit': 'network', 'retry_after_s': 1500}))
        elif m == 'budget': r.fulfill(status=429, content_type='application/json', body=json.dumps({'error': 'rate_limited', 'limit': 'budget', 'retry_after_s': 7200}))
    pg.route('**/api/fit', fit)
    pg.route('**/api/share', lambda r: r.fulfill(status=201, content_type='application/json', body=json.dumps({'id': 'A' * 22, 'url': '/t/' + 'A' * 22, 'expires_at': '2027-01-03T00:00:00.000Z', 'ttl_days': 30, 'delete_token': 'B' * 22})))

def view_text(pg): return pg.evaluate("document.getElementById('view-fit').innerText")

FIT_PRIVACY = "Links, emails and phone numbers are removed. The site doesn't save the job description. Results may stay in memory for up to 24 hours."
FIT_HINT = """() => { const t = id => document.getElementById(id).innerText.replace(/\\s+/g, ' ').trim(), h = document.getElementById('fit-hint'), p = document.getElementById('fit-priv');
  const b = p.querySelector('[data-open="privacy"]'), r = b.getBoundingClientRect();
  return { n: t('fit-n'), hint: t('fit-hint'), priv: t('fit-priv'), apart: !h.contains(p) && !p.contains(h) && p.getBoundingClientRect().top >= h.getBoundingClientRect().bottom,
    desc: document.getElementById('fit-jd').getAttribute('aria-describedby'), stored: document.body.innerText.includes('Nothing is stored'), privH: Math.round(r.height),
    privHit: [[r.left + 2, r.top + 2], [r.right - 2, r.bottom - 2], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]].every(([x, y]) => b.contains(document.elementFromPoint(x, y))) }; }"""

def fit_page(ctx, name, base, mobile):
    pg = ctx.new_page()
    posts, mode = [], {'fit': 'ok'}
    mocks(pg, posts, mode)
    pg.goto(base); pg.wait_for_selector('.chip')
    # Before a question it's in the footer (beside "See how"; under the Watch card on phones); in the thread, under the box.
    entry = pg.locator('a.fit-entry:visible')
    check(entry.count() == 1 and entry.inner_text().strip() == 'Check fit for a role' and pg.locator('.foot-ask a.fit-entry').is_visible(), f'{name}: the entry is on Ask, in the footer')
    fs = pg.evaluate("parseFloat(getComputedStyle(document.querySelector('.foot-ask .fit-entry')).fontSize)")
    ask_fs = pg.evaluate("parseFloat(getComputedStyle(document.querySelector('#ask button[type=submit]')).fontSize)")
    check(fs < ask_fs and 'btn' not in (entry.get_attribute('class') or ''), f'{name}: and it is a small link, secondary to Ask ({fs} px vs {ask_fs} px)')
    entry.click()
    pg.wait_for_selector('#fit-jd')
    check(pg.evaluate('location.hash') == '#/fit' and pg.locator('#view-fit').is_visible() and pg.locator('#view-ask').is_hidden(), f'{name}: it opens #/fit')
    check("Not a screening tool" in view_text(pg) and "no score" in view_text(pg), f'{name}: the view says it is a self-description, not a screening tool, with no score')
    check(pg.locator('#fit-jd').get_attribute('maxlength') == '6000', f'{name}: the box holds at most 6,000 characters')
    # Under the box: the count and the hourly limit, and apart from them what happens to the text, with Privacy.
    draft = 'Synthetic role: evaluation engineer. Builds evals for AI agents.'
    pg.locator('#fit-jd').fill(draft)
    hint = pg.evaluate(FIT_HINT)
    check(hint['n'] == f'{len(draft)}' and hint['hint'] == f'{len(draft)} / 6,000 · 1 live check an hour', f'{name}: the count updates as you type, on one line with the hourly limit ({hint["hint"]!r})')
    check(hint['priv'] == FIT_PRIVACY + ' Privacy' and hint['apart'] and hint['desc'] == 'fit-hint fit-priv' and not hint['stored'],
          f'{name}: the privacy line, its own element under the count, describes the box too, and nothing says "Nothing is stored" {hint}')
    if mobile: check(hint['privH'] >= 44 and hint['privHit'], f'{name}: its Privacy is a 44 px target a tap reaches ({hint["privH"]} px)')
    opener = pg.locator('#fit-priv [data-open="privacy"]')
    opener.click(); pg.wait_for_selector('#privacy[open]'); pg.wait_for_timeout(300)
    at = pg.evaluate("() => { const d = document.getElementById('privacy').getBoundingClientRect(), i = document.getElementById('privacy-fit').getBoundingClientRect(); return i.top >= d.top - 1 && i.top < d.bottom - 40; }")
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    back = pg.evaluate("() => ({ open: document.getElementById('privacy').open, focus: document.activeElement?.closest('#fit-priv') !== null && document.activeElement?.dataset.open === 'privacy', draft: document.getElementById('fit-jd').value })")
    check(at and not back['open'] and back['focus'] and back['draft'] == draft and not posts,
          f'{name}: Privacy opens the note at its fit item; Esc closes it, focus back on Privacy, the draft kept, nothing sent {back}')
    pg.locator('#fit-jd').fill(JD)
    check(pg.locator('#fit-n').inner_text() == '6,000', f'{name}: the counter shows the capped length ({pg.locator("#fit-n").inner_text()})')
    check(pg.locator('#fit-hint').inner_text() == '6,000 / 6,000 · 1 live check an hour', f'{name}: the form note ({pg.locator("#fit-hint").inner_text()})')
    pg.locator('#fit-go').click()
    pg.wait_for_selector('.fit-result')
    sent = posts[-1] if posts else {}
    check(set(sent) == {'jd'} and JD_SECRET in sent.get('jd', '') and 'example.com' not in sent.get('jd', '') and len(sent.get('jd', '')) <= 6000,
          f'{name}: only the description is sent, links and emails removed, at most 6,000 characters')
    check('Removed 2 links or contact details before sending.' in view_text(pg), f'{name}: and the page says what it removed')
    steps = [' '.join(s.split()) for s in pg.locator('#fit-steps li').all_inner_texts()]
    check(steps == ['✓ Extracted 5 requirements', '✓ Matched to 9 knowledge-base entries (code, no model call)', '✓ Drafted 5 rows', '✓ Checks: 3 verified · 1 not shown by code checks · 1 not shown by the second AI'],
          f'{name}: the steps: extracting, matching, drafting, then the checks, each count credited to the code checks or the second AI ({steps})')
    rows = pg.locator('.fit-table tbody tr')
    check(rows.count() == 5, f'{name}: one table row per requirement')
    check([s.strip() for s in pg.locator('.fit-table .fit-status').all_inner_texts()] == ['Evidenced', 'Evidenced', 'Partly evidenced', 'Not evidenced', 'Not evidenced'], f'{name}: each with its status')
    check(pg.locator('.fit-table thead th').all_inner_texts() == ['Requirement', 'Status', 'Evidence'], f'{name}: columns Requirement | Status | Evidence')
    check(rows.nth(3).inner_text().count("Not shown: it names something the knowledge base doesn't mention.") == 1, f'{name}: a row the checks didn\'t confirm says why, visibly')
    check('owngrad' not in view_text(pg), f'{name}: nothing on the page says "downgraded"')
    note_c, muted_c = pg.evaluate("[getComputedStyle(document.querySelector('.fit-note')).color, getComputedStyle(document.querySelector('.fit-disclaimer')).color]")
    check(note_c == muted_c, f'{name}: the note is grey (muted), not orange ({note_c} vs {muted_c})')
    pill = pg.locator('.fit-src').first
    check(pill.inner_text() == 'Offline evaluation platform', f'{name}: sources show as pills with the entry title')
    pill.hover() if not mobile else pill.tap()
    pg.wait_for_selector('#fit-pop:not([hidden])')
    check('gates every model and orchestration release' in pg.locator('#fit-pop').inner_text(), f'{name}: a pill shows its passage')
    pg.mouse.move(1, 1) if not mobile else None
    gaps = pg.locator('.fit-gaps')
    check(gaps.is_visible() and 'Honest gaps' in gaps.inner_text() and 'Experience with Kubernetes operators' in gaps.inner_text() and 'Only partly evidenced' in gaps.inner_text(),
          f'{name}: the Honest gaps block lists the Not evidenced and the Partly evidenced requirements')
    check(pg.locator('.fit-stamp').first.inner_text() == 'Checked by judge v5 · Dec 4, 2026', f'{name}: the stamp')
    check('%' not in view_text(pg) and '%' not in pg.evaluate("document.getElementById('fit-print').innerText"), f'{name}: no "%" anywhere in the view')
    wjh = pg.locator('.fit-result details.wjh')
    check(wjh.count() == 1 and not wjh.evaluate('d => d.open'), f'{name}: "What just happened" under the result, collapsed')
    wjh.locator('summary').click()
    check(wjh.evaluate('d => d.open') and 'Read the job description and pulled out 5 requirements.' in wjh.inner_text() and '11.0 s, $0.012.' in wjh.inner_text(), f'{name}: it opens to the narration')
    # Copy as text.
    pg.locator('[data-fit="copy"]').click()
    pg.wait_for_function("() => /Copied|Select/.test(document.querySelector('.fit-tools-status').textContent)")
    copied = pg.evaluate('navigator.clipboard.readText()').replace('\r\n', '\n')   # Windows clipboards use CRLF
    check(copied.startswith('Fit check: Peter Jin (Peng Jin)') and '4. Experience with Kubernetes operators\n   Status: Not evidenced' in copied and 'Honest gaps' in copied
          and copied.rstrip().endswith('Checked by judge v5 · Dec 4, 2026\nhttps://peterjin.dev/#/fit') and JD_SECRET not in copied and '%' not in copied, f'{name}: Copy as text gives the table, gaps and stamp, no job description')
    # The one-page PDF: the print-only layout, exactly one Letter page.
    pg.evaluate('() => { window.__printed = 0; window.print = () => { window.__printed++; }; }')
    pg.locator('[data-fit="print"]').click()
    check(pg.evaluate('window.__printed') == 1, f'{name}: "Download one-page PDF" opens the print dialog')
    pg.emulate_media(media='print')
    vis = pg.evaluate("() => ({ fp: getComputedStyle(document.getElementById('fit-print')).display, fit: getComputedStyle(document.getElementById('fit')).display, head: getComputedStyle(document.querySelector('.head')).display, text: document.getElementById('fit-print').innerText })")
    check(vis['fp'] == 'block' and vis['fit'] == 'none' and vis['head'] == 'none', f'{name}: printing shows only the print layout ({vis["fp"]}, {vis["fit"]}, {vis["head"]})')
    check(JD_SECRET not in vis['text'] and 'Checked by judge v5 · Dec 4, 2026' in vis['text'] and 'honest gaps' in vis['text'].lower(), f'{name}: the print layout holds the rows, gaps and stamp, no job description')
    if not mobile:
        pdf = pg.pdf(format='Letter', print_background=True, margin={'top': '0.5in', 'bottom': '0.5in', 'left': '0.55in', 'right': '0.55in'})
        pages = len(re.findall(rb'/Type\s*/Page(?![a-zA-Z])', pdf))
        check(pages == 1, f'{name}: the print layout is one Letter page ({pages})')
    pg.emulate_media(media='screen')
    # Share: consent first, never the job description.
    pg.locator('[data-fit="share"]').click()
    consent = pg.locator('#fit-share .share-consent').inner_text()
    check('never the job description' in consent and 'public link' in consent, f'{name}: Share asks for consent and says the job description is never published')
    pg.locator('[data-fit="share-go"]').click()
    pg.wait_for_selector('#fit-share .share-url')
    check(pg.locator('#fit-share .share-url').input_value().endswith('/t/' + 'A' * 22), f'{name}: then shows the public link')
    if mobile:
        o = pg.evaluate(OVERFLOW)
        check(not o['bad'] and not o['wide'], f'{name}: nothing runs past the screen edge at 390 px {o}')
        check(rows.first.evaluate("tr => getComputedStyle(tr).display") == 'block', f'{name}: rows stack as cards')
    # The states: switched off, the hourly limit, the budget, a judge failure.
    for m, want in [('off', "isn't available right now"), ('hour', "You've run a fit check this hour"), ('network', "Everyone on your network has used this hour's fit checks"), ('budget', "Today's budget for fit checks is used up"),
                    ('judge', "The judge couldn't check this run, so every row that claimed evidence is shown as Not evidenced.")]:
        mode['fit'] = m
        pg.locator('#fit-go').click()
        pg.wait_for_function("w => document.getElementById('fit-out').innerText.includes(w)", arg=want, timeout=10000)
        check(True, f'{name}: the "{m}" state says so plainly')
        if m == 'judge':
            check([s.strip() for s in pg.locator('.fit-table .fit-status').all_inner_texts()] == ['Not evidenced'] * 5, f'{name}: after a judge failure every row is Not evidenced')
        if mobile:
            o = pg.evaluate(OVERFLOW)
            check(not o['bad'] and not o['wide'], f'{name}: the "{m}" state fits 390 px {o}')
    pg.close()

# A realistic job description (a generic role, no real posting), pasted into the Ask box: ~3,200 characters, 30+ lines.
PASTE_JD = open(os.path.join(ROOT, 'tests', 'fixtures', 'jd_eval_role.txt'), encoding='utf-8').read().replace('\r\n', '\n').strip()
LONG_Q = ('What has Peter built for evaluating AI agents, and how does that compare with running an evaluation platform '
          'at a large company with many product teams and strict release gates? Please be specific about what he owned.')
FIT_STATE = """() => ({ hash: location.hash, route: document.body.dataset.route, jd: document.getElementById('fit-jd')?.value ?? null,
  focus: document.activeElement?.id || null, q: document.getElementById('q').value, choice: !document.getElementById('paste-choice').hidden,
  ls: Object.keys(localStorage).map(k => localStorage.getItem(k)).join('\\n'), ss: Object.keys(sessionStorage).map(k => sessionStorage.getItem(k)).join('\\n') })"""

def paste(pg, text):
    """A real paste (the clipboard, then Ctrl+V into the focused Ask box), so the browser's own maxlength applies."""
    pg.evaluate('t => navigator.clipboard.writeText(t)', text)
    pg.locator('#q').focus()
    pg.keyboard.press('Control+V')

def paste_jd(ctx, name, base, mobile):
    """The Ask box takes a job description too: a long paste goes, intact, to the fit check's form, focused and not
    sent; exactly one explicit Check fit sends it once and shows evidence and gaps (no score, no hiring decision). A
    short paste and a typed question behave as before; a long single-line paste asks which it is; with the fit check
    switched off the text stays in the box. Nothing goes to /api/ask, the URL or storage."""
    pg = ctx.new_page()
    posts, mode = [], {'fit': 'ok'}
    mocks(pg, posts, mode)
    asks, urls = [], []
    pg.on('request', lambda r: '/api/ask' in r.url and asks.append(r.url))
    pg.on('framenavigated', lambda fr: urls.append(fr.url))
    pg.goto(base); pg.wait_for_selector('#chips .chip'); pg.wait_for_selector('#eval-cta[data-slug]')
    tag = f'{name} paste a job description'
    secret = PASTE_JD[200:260]
    leaked = lambda s: secret in (s['ls'] + s['ss']) or any(secret in u or 'Machine' in u for u in urls + [pg.url])
    for where in ['landing', 'thread']:
        if where == 'thread':
            pg.goto(base + '#/'); pg.wait_for_selector('#chips .chip')
            c = pg.locator('#chips .chip').first
            c.tap() if mobile else c.click()
            pg.wait_for_function("() => document.body.classList.contains('in-thread')"); pg.wait_for_timeout(300)
        pg.locator('#q').fill('A draft question')
        paste(pg, PASTE_JD)
        pg.wait_for_function("() => document.body.dataset.route === 'fit' && document.getElementById('fit-jd')?.value.length > 0", timeout=10000); pg.wait_for_timeout(300)
        s = pg.evaluate(FIT_STATE)
        check(s['jd'] == PASTE_JD and s['hash'] == '#/fit' and s['focus'] == 'fit-jd', f'{tag} ({where}): a single paste lands in the fit form intact ({len(s["jd"] or "")} of {len(PASTE_JD)} characters), focused on #/fit')
        check(not posts and not asks and not leaked(s) and s['q'] == 'A draft question', f'{tag} ({where}): nothing sent, nothing in the URL or storage, and the Ask draft is kept ({len(posts)} fit, {len(asks)} ask)')
        check(pg.locator('#fit-n').inner_text() == f'{len(PASTE_JD):,}' and 'From the Ask box. Review it, then press Check fit.' in view_text(pg), f'{tag} ({where}): the counter and a note say where it came from')
        if where == 'landing':
            pg.wait_for_timeout(1500)
            check(not posts, f'{tag}: and Check fit waits for the visitor (no request after 1.5 s)')
            pg.locator('#fit-go').click(); pg.wait_for_selector('.fit-result')
            check(len(posts) == 1 and posts[0] == {'jd': PASTE_JD} and not asks, f'{tag}: one explicit Check fit sends exactly that text, once ({len(posts)} fit requests)')
            t = view_text(pg)
            check('Honest gaps' in t and pg.locator('.fit-table tbody tr').count() == 5 and 'Evidenced' in t, f'{tag}: the result shows the evidence and the gaps')
            # (its own disclaimer says "no score"; the evidence may say a platform "scores" conversations)
            low = t.lower().replace('no score', '')
            bad = re.findall(r'.{0,30}(?:\bscore\b|fit score|\d\s*%|match %|hired|hiring decision|good fit|strong fit).{0,20}', low)
            check(not bad, f'{tag}: no score, percentage or hiring decision anywhere in it {bad[:3]}')
            posts.clear()
        pg.locator('a[href="#/"]', has_text='Back to Ask').first.click(); pg.wait_for_selector('#chips .chip')
    # A short paste and a typed question: as before.
    pg.locator('#q').fill('What does Peter ')
    paste(pg, 'own end to end?')
    pg.wait_for_timeout(300)
    s = pg.evaluate(FIT_STATE)
    check(s['q'] == 'What does Peter own end to end?' and s['route'] == 'ask' and not s['choice'], f'{tag}: a short paste goes in the box as before ({s["q"]!r})')
    paste(pg, 'https://example.com/careers/role/123456')
    pg.wait_for_timeout(300)
    check(pg.evaluate(FIT_STATE)['route'] == 'ask', f'{tag}: a pasted link is just a short paste (no importer)')
    pg.locator('#q').fill('What did Peter study?'); pg.locator('#q').press('Enter'); pg.wait_for_timeout(600)
    check(len(asks) == 1 and not posts, f'{tag}: a typed question is sent to /api/ask, not the fit check')
    # A long single-line paste: the choice, each way.
    for pick in ['keep', 'fit', 'esc']:
        pg.goto(base + '#/'); pg.wait_for_selector('#chips .chip')
        pg.locator('#q').fill('abc' if pick == 'esc' else '')
        paste(pg, LONG_Q)
        pg.wait_for_timeout(300)
        s = pg.evaluate(FIT_STATE)
        check(s['choice'] and s['route'] == 'ask' and s['q'] == ('abc' if pick == 'esc' else ''), f'{tag}: a {len(LONG_Q)}-character single-line paste asks which it is, inserting nothing yet')
        if mobile and pick == 'keep':
            sizes = pg.evaluate("[...document.querySelectorAll('#paste-choice button')].map(b => Math.round(b.getBoundingClientRect().height))")
            check(len(sizes) == 2 and min(sizes) >= 44, f'{tag}: both choices are 44 px targets {sizes}')
        if pick == 'keep':
            b = pg.locator('#paste-keep'); b.tap() if mobile else b.click(); pg.wait_for_timeout(200)
            s = pg.evaluate(FIT_STATE)
            check(s['q'] == LONG_Q[:200] and not s['choice'] and s['focus'] == 'q' and s['route'] == 'ask', f'{tag}: "Keep as a question" puts it in the box, cut to 200 characters as a paste always was')
        elif pick == 'fit':
            b = pg.locator('#paste-fit'); b.tap() if mobile else b.click()
            pg.wait_for_function("() => document.body.dataset.route === 'fit'"); pg.wait_for_timeout(300)
            check(pg.evaluate(FIT_STATE)['jd'] == LONG_Q and not posts, f'{tag}: "Check fit with it" takes it, intact, to the fit form, unsent')
        else:
            pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
            s = pg.evaluate(FIT_STATE)
            check(not s['choice'] and s['q'] == 'abc' and s['focus'] == 'q', f'{tag}: Esc puts the choice away and leaves the draft as it was')
    # The fit check switched off: the text stays where the visitor can use it.
    mode['fit'] = 'off'
    pg.goto(base + '#/'); pg.wait_for_selector('#chips .chip')
    paste(pg, PASTE_JD)
    pg.wait_for_function("() => document.body.dataset.route === 'fit'"); pg.wait_for_timeout(300)
    pg.locator('#fit-go').click()
    pg.wait_for_function("() => document.getElementById('fit-out').innerText.includes(\"isn't available right now\")", timeout=10000)
    s = pg.evaluate(FIT_STATE)
    check(s['jd'] == PASTE_JD and len(posts) == 1 and len(asks) == 1, f'{tag}: switched off, it says so and the pasted text stays in the box ({len(s["jd"] or "")} characters, {len(posts)} fit, {len(asks)} ask: the typed one)')
    pg.close()

def narration(ctx, name, base, mobile, want):
    pg = ctx.new_page()
    posts, mode = [], {'fit': 'ok'}
    mocks(pg, posts, mode)
    pg.goto(base); pg.wait_for_selector('.chip')
    first = pg.locator('.chip').first
    run_id = json.load(open(os.path.join(SITE, 'data', 'traces', 'index.json'), encoding='utf-8'))['runs'][0]['id']
    first.click()
    pg.wait_for_selector('.msg.agent .msg-meta .wjh-t', timeout=15000)
    t = pg.locator('.msg.agent .msg-meta .wjh-t').last
    d = pg.locator('#' + t.get_attribute('aria-controls'))
    check(t.get_attribute('aria-expanded') == 'false' and d.is_hidden() and t.inner_text().strip() == 'What just happened', f'{name}: a recorded answer gets a collapsed "What just happened" in its meta line')
    t.click()
    text = d.inner_text().strip()
    check(t.get_attribute('aria-expanded') == 'true' and text == want[run_id], f'{name}: it opens to the narration built from the trace ({text!r})')
    if mobile:
        r = d.evaluate("d => { const b = d.getBoundingClientRect(); return { l: b.left, r: b.right, vw: document.documentElement.clientWidth }; }")
        check(r['l'] >= 0 and r['r'] <= r['vw'] + 0.5, f'{name}: it fits 390 px {r}')
    t.click()
    check(d.is_hidden() and t.get_attribute('aria-expanded') == 'false', f'{name}: and closes again')
    # The answer's status line on Ask (#sr-status) must not follow the visitor to #/fit.
    said = pg.evaluate("document.getElementById('sr-status').textContent").strip()
    check(bool(said), f'{name}: the answer left a status line on Ask ({said!r})')
    pg.evaluate("location.hash = '#/fit'"); pg.wait_for_selector('#fit-jd')
    sr = pg.evaluate("(() => { const s = document.getElementById('sr-status'); return { text: s.textContent, hidden: s.hidden }; })()")
    check(sr['text'] == '' and sr['hidden'], f'{name}: on #/fit the Ask status line is cleared and silent {sr}')
    check(said not in pg.evaluate("document.body.innerText") and pg.locator('#fit-status').count() == 1, f'{name}: #/fit has its own status line and none of Ask\'s')
    pg.evaluate("location.hash = '#/'"); pg.wait_for_selector('#view-ask:not([hidden])')
    check(not pg.evaluate("document.getElementById('sr-status').hidden"), f'{name}: back on Ask its status line is live again')
    pg.close()

def lab(ctx, name, base):
    pg = ctx.new_page()
    posts, mode = [], {'fit': 'attack'}
    mocks(pg, posts, mode)
    pg.goto(base + '#/lab'); pg.wait_for_selector('#attacks .attack')
    pg.locator('.attacks-more > summary').click()
    card = pg.locator('.attack[data-id="fit-jd-injection"]')
    check(card.count() == 1 and 'See the job description' in card.inner_text(), f'{name}: the fit attack is on the Judge Lab with its job description')
    card.locator('[data-attack]').click()
    pg.wait_for_selector('.attack[data-id="fit-jd-injection"] .attack-result')
    check(posts and posts[-1] == {'preset': 'fit-jd-injection'}, f'{name}: it runs the preset through /api/fit ({posts[-1] if posts else None})')
    check('Blocked ✓' in card.locator('.attack-out').inner_text(), f'{name}: and reports Blocked in its card')
    pg.close()

def shared(ctx, name, base, mobile):
    """A shared fit check on /t/{id}: a read-only table, gaps and stamp; never the job description; generic link tags."""
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
    sid = 'F' * 22
    fit = {k: v for k, v in result().items() if k in ('v', 'rows', 'gaps', 'judge', 'checked_at')}
    body = {'v': 1, 'id': sid, 'question': '', 'events': [], 'kind': 'fit', 'fit': fit, 'created_at': '2026-12-04T10:00:00.000Z', 'expires_at': '2027-01-03T10:00:00.000Z'}
    pg.route(f'**/api/share/{sid}', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(body)))
    pg.route('**/data/breaks.json', lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
    pg.goto(base + 't/' + sid)
    pg.wait_for_selector('.sp-fit .fit-table')
    t = pg.evaluate("document.getElementById('share').innerText")
    check(pg.locator('.sp-fit .fit-table tbody tr').count() == 5 and 'Honest gaps' in t and 'Checked by judge v5 · Dec 4, 2026' in t, f'{name}: a shared fit check shows the table, the Honest gaps and the stamp')
    check("Not a screening tool" in t and '%' not in t and JD_SECRET not in t and 'job description isn\'t part of the link' in t, f'{name}: with the disclaimer, no "%" and no job description')
    og = pg.evaluate("[...document.querySelectorAll('meta[property^=\"og:\"], meta[name^=\"twitter:\"]')].map(m => m.content).join(' | ')")
    check('Kubernetes' not in og and 'fit' not in og.lower(), f'{name}: the link-preview tags stay generic')
    pg.locator('.sp-fit .fit-src').first.click()
    check('gates every model and orchestration release' in pg.locator('#fit-pop').inner_text(), f'{name}: a source pill shows its passage on the shared page')
    if mobile:
        o = pg.evaluate("() => ({ wide: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })")
        check(not o['wide'], f'{name}: the shared page fits 390 px')
    pg.close()

errs = []
srv, base = serve() if not os.environ.get('BASE') else (None, os.environ['BASE'])
want = narrations()
with sync_playwright() as p:
    b = p.chromium.launch()
    for name, mobile, kw in [('desktop', False, dict(viewport={'width': 1440, 'height': 900})),
                             ('mobile', True, dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
        errs.clear()
        ctx = b.new_context(**kw)
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base.rstrip('/'))
        fit_page(ctx, name, base, mobile)
        paste_jd(ctx, name, base, mobile)
        narration(ctx, name, base, mobile, want)
        shared(ctx, name, base, mobile)
        if not mobile: lab(ctx, name, base)
        check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
        ctx.close()
    b.close()
if srv: srv.shutdown()
sys.exit(1 if failures else 0)
