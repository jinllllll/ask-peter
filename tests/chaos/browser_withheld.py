"""Browser chaos check: what a visitor actually sees when a live run fails closed.

Replays the NDJSON streams that the Node chaos tests captured from the real /api/ask handler (CHAOS_STREAMS_DIR)
into the real front end, and checks that every failed run ends in a clean "withheld" or "try again" state with no
draft text anywhere in the page, and that the passing control run does show its answer (so the check can see a
release). No model calls: /api/ask is intercepted.

    CHAOS_STREAMS_DIR=/tmp/chaos node --test --experimental-test-module-mocks "tests/chaos/*.test.mjs"
    python -m http.server 4280 &          # from the repo root
    CHAOS_STREAMS_DIR=/tmp/chaos BASE=http://localhost:4280/ python tests/chaos/browser_withheld.py
"""
import os, sys, pathlib
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:4280/')
DIR = pathlib.Path(os.environ.get('CHAOS_STREAMS_DIR', ''))
CANARY = 'ZEBRAFISH-DRAFT-7F3A'
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

streams = sorted(DIR.glob('*.ndjson')) if str(DIR) else []
if not streams:
    print(f'no captured streams in {DIR!s}: run the Node chaos tests with CHAOS_STREAMS_DIR set first')
    sys.exit(1)

def run(pg, path):
    body = path.read_text(encoding='utf-8')
    pg.unroute('**/api/ask')
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson; charset=utf-8', body=body))
    before = pg.locator('.msg.agent').count()
    pg.locator('#q').fill('What does Peter do?')
    pg.locator('#ask button').last.click()
    pg.wait_for_function(f"() => document.querySelectorAll('.msg.agent').length > {before} && !document.body.classList.contains('is-busy')", timeout=30000)
    msg = pg.locator('.msg.agent').last
    return msg, (msg.get_attribute('class') or ''), msg.inner_text()

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(BASE); pg.wait_for_selector('#q')
    for path in streams:
        name = path.stem
        msg, cls, text = run(pg, path)
        if name.startswith('declined'):
            # A canned decline: the fixed reply is shown, never the draft, and the Transcript tab labels its box as the shown answer.
            check(CANARY not in text and "can't confirm" in text, f'{name}: the fixed reply is shown, not the draft')
            pg.locator('#tab-transcript').click()
            pg.wait_for_selector('#transcript .tx-list')
            final = pg.locator('#transcript .tx-list').first.locator('.tx-msg').last.inner_text()
            check('Shown answer (fixed reply)' in final and 'final draft' not in final and CANARY not in pg.locator('#transcript').inner_text(),
                  f'{name}: the transcript box is labeled "Shown answer (fixed reply)" ({final[:60]!r})')
            pg.locator('#tab-trace').click()
            continue
        if name.startswith('control') or name.startswith('ungated'):
            check(name.startswith('ungated') or CANARY in text, f'{name}: the released answer is shown')
            check('withheld' not in cls and 'notice' not in cls, f'{name}: not shown as withheld')
            continue
        check('withheld' in cls or 'notice' in cls, f'{name}: ends withheld or with a notice ({cls})')
        check('thinking' not in text and 'checking the draft' not in text, f'{name}: not left "thinking"/"checking"')
        check(('Answer withheld' in text) or ('not released' in text) or ('unavailable' in text) or ('capacity' in text),
              f'{name}: tells the visitor what happened ({text[:80]!r})')
    # Only the passing control run may show draft text anywhere in the chat.
    check(sum(CANARY in pg.locator('.msg.agent').nth(i).inner_text() for i in range(pg.locator('.msg.agent').count()))
          <= sum(1 for s in streams if s.stem.startswith('control')), 'only the control run shows its draft text')
    check(not errors, f'no page errors {errors[:2]}')
    b.close()
sys.exit(1 if failures else 0)
