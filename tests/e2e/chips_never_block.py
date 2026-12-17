"""Regression test: suggested questions never block the visitor, and a deploy is picked up without a hard refresh.

A suggested question shows its recorded answer (text, sources, verdict) within 500 ms of the click, on desktop
and at 390 px, while its trace replays beside it at the recorded pace, labeled "recorded run · replayed".
Click chip A (the page switches at once to the chat and trace, the chips in their one row and the Watch card a pill; a repeat
click on A doesn't restart it), then chip B while A is still playing, let B finish, click all chips back to back, then type a
question and press Ask. Every click must start a new run, no replaced run may stay "thinking"/"checking", the
Ask page must have no "Your call" box, and the typed question must reach /api/ask. The typed question is
intercepted (no model call, no cost) unless LIVE=1. A replaced run must leave a one-line "stopped" note, source
pills must show titles, and on mobile the Ask page must not scroll sideways and source pills must be 44 px tall.

Unless LIVE=1, a second pass intercepts /api/ask to check live-run states without any model call: Stop and the
running clock, the daily spend cap message, the claim underlines and verdict on a live answer, and a Break
the Gate attack that reports inside its card. Every finished answer must carry one verdict, in its header ("agent ·
recorded · ✓ N checks passed", not raw scores and no separate "Judge passed"), that opens its Judge report, and one
quiet meta line under it (sources, time, trace, "AI-generated" as plain text, What just happened), with no per-answer
"Email Peter".
A third pass answers every /api call with a platform 503: the page must say the live agent is offline, a typed
question must say so too, and suggested questions must still play.
A fourth pass replays a chip and checks the Trace tab's span waterfall (rows while it streams, the critical path,
stacked bars on phones) and its OTLP download (valid OTLP/JSON, no message content).
A fifth pass replays every chip and checks the claim map's colors: red is only for a claim the judge found
unsupported; a supported claim code couldn't link to a passage is never red (no .gq.is-unsupported, no red
underline even on hover) and its Judge-report line is a neutral note, not a flag.
A sixth pass taps every chip in order while the recordings replay (1.2 s and 300 ms apart; 1440, 390 and 360 px): once
each replaced run has been cleaned up, the newest answer's top is still inside the viewport (a replaced run used to be
removed after the new answer had scrolled in, pushing it ~740 px off the top of a phone screen); at the end only the last
question shows, its chip current; and a reader who scrolls away mid-replay keeps their place.
A seventh pass checks the trace pane's head (1440, 390 and 360 px): with a recorded run's badge scrolled out of view the
head still says "Recorded replay" beside the tabs (plain text, not a tab), its steps and waterfall say "replaying…" and
never "running"/"writing the answer", then "Recorded run"; a mocked live run says "Live" with its "running" wording, then
"Live run"; "trace →" and the runs filter bring back the selected run's label; the tabs stay on one row.

Stale-cache check: run once with CACHE_DIR set before a deploy (primes a real browser profile with the old
assets), then again with the same CACHE_DIR and EXPECT_VERSION=<new short sha> after the deploy. The second run
must load /v/<new sha>/app.js.

    pip install playwright && python -m playwright install chromium
    BASE=https://peterjin.dev/ python tests/e2e/chips_never_block.py
    BASE=https://peterjin.dev/ CACHE_DIR=/tmp/pj EXPECT_VERSION=abc1234 python tests/e2e/chips_never_block.py
"""
import json, os, re, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:4280/')
LIVE = os.environ.get('LIVE') == '1'
CACHE_DIR = os.environ.get('CACHE_DIR')
EXPECT = os.environ.get('EXPECT_VERSION')
failures = []

# The active chip sits fully inside the chip row and outside any edge fade.
CHIP_IN_VIEW = """() => {
  const row = document.querySelector('.chips'), a = row.querySelector('.chip[aria-current]');
  if (!a) return false;
  const r = row.getBoundingClientRect(), b = a.getBoundingClientRect();
  const cs = getComputedStyle(row), fl = parseFloat(cs.getPropertyValue('--fl')) || 0, fr = parseFloat(cs.getPropertyValue('--fr')) || 0;
  return b.left >= r.left + fl - 2 && b.right <= r.right - fr + 2;
}"""

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

# The newest answer shows its text, its sources and its verdict (not "thinking").
SHOWN = """() => {
  const m = [...document.querySelectorAll('.msg.agent')].pop(), b = m?.querySelector('.body'), f = m?.querySelector('.msg-foot');
  return !!b && !b.querySelector('.thinking') && b.innerText.trim().length > 40 && !!m.querySelector('.who-tag .checks-pill') && !!f?.querySelector('.srcs-t');
}"""
# A finished answer's card: one verdict (in its header) and one meta line under the body, no per-answer "Email Peter",
# and "AI-generated" as plain text (no pill). Every meta item stays whole on one line: nothing wraps into an orphan.
CARD = """() => {
  const m = [...document.querySelectorAll('.msg.agent')].pop(), head = m.querySelector('.who-tag'), meta = m.querySelectorAll('.msg-foot');
  const ai = [...m.querySelectorAll('.msg-meta .mi')].find(i => i.textContent.includes('AI-generated'));
  const pillish = e => { const s = getComputedStyle(e); return parseFloat(s.borderTopWidth) > 0 || s.backgroundColor !== 'rgba(0, 0, 0, 0)'; };
  return { head: head.innerText.replace(/\\s+/g, ' ').trim(), verdicts: m.querySelectorAll('.checks-pill, .verdict-tag').length, inHead: head.querySelectorAll('.checks-pill').length,
    metas: meta.length, metaClass: meta[0]?.className, meta: meta[0]?.textContent.replace(/\\s+/g, ' ').trim(), mail: m.querySelectorAll('.msg-mail, .msg-foot [data-open="contact"]').length,
    judgePassed: m.innerText.includes('Judge passed'), aiPill: !ai || pillish(ai) || [...ai.children].some(pillish),
    split: [...m.querySelectorAll('.msg-meta .mi')].filter(i => new Set([...i.getClientRects()].map(r => Math.round(r.top))).size !== 1).map(i => i.textContent.trim()) };
}"""
# Times the next chip click in the page itself: from the click to the first frame that shows the recorded answer
# (window.__answerMs).
TIME_ANSWER = """() => {
  window.__answerMs = null;
  const shown = (""" + SHOWN + """);
  document.addEventListener('click', e => {
    if (!e.target.closest('.chip')) return;
    const t0 = performance.now();
    const tick = () => { if (shown()) window.__answerMs = performance.now() - t0; else if (performance.now() - t0 < 5000) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, { capture: true, once: true });
}"""

def scenario(pg, name):
    errors, asked = [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    if not LIVE:
        pg.route('**/api/ask', lambda r: (asked.append(r.request.post_data), r.fulfill(status=429, content_type='application/json',
                 body='{"error":"rate_limited","limit":"visitor","retry_after_s":60,"limits":{"perVisitorPerHour":5}}')))
    pg.goto(BASE); pg.wait_for_selector('.chip')
    src = pg.locator('script[src*="app.js"]').first.get_attribute('src') or ''
    if EXPECT:
        check(f'/v/{EXPECT}/app.js' in src, f'{name}: loads the deployed app.js ({src})')
    chips = pg.locator('.chip')
    n = chips.count()
    shown0 = pg.locator('.chip:visible')
    check(n >= 2 and shown0.count() == 3, f'{name}: {n} suggested questions, {shown0.count()} shown before the first question')
    users = lambda: pg.locator('.msg.user').count()
    vw = pg.viewport_size['width']
    check(all(0 <= b['x'] and b['x'] + b['width'] <= vw for b in (shown0.nth(i).bounding_box() for i in range(shown0.count()))),
          f'{name}: before the first question every shown chip is fully on screen')
    check(pg.locator('.ask-top a[href="#/lab"]').count() == 0, f'{name}: the "make my AI lie" link is out of the chip area')
    check(not pg.locator('.fine .quota').is_visible() and pg.locator('.ask-top #conf-toggle').count() == 0 and pg.locator('#runs #conf-toggle').count() == 1,
          f'{name}: before the first question the ask box shows no hourly limit, and the confidence tint lives in the Trace tab')
    pg.evaluate(TIME_ANSWER)
    chips.nth(0).click(); pg.wait_for_timeout(1200)
    shown = pg.evaluate('window.__answerMs')
    check(shown is not None and shown <= 500, f'{name}: a suggested question shows its recorded answer, sources and checks within 500 ms ({shown and round(shown)} ms)')
    card = pg.locator('#runs .run').last
    check(pg.evaluate("document.body.classList.contains('is-busy')") and 'recorded run · replayed' in card.locator('.run-id').inner_text()
          and card.locator('.run-status').inner_text().strip() == 'replaying…',
          f'{name}: beside the answer, the trace replays at its recorded pace, labeled "recorded run · replayed"')
    check(pg.locator('.fine .quota').is_visible(), f'{name}: after the first question the hourly limit shows')
    st = pg.evaluate("() => ({ thread: document.body.classList.contains('in-thread'), compact: document.body.classList.contains('chips-compact'), pill: document.getElementById('eval-cta').classList.contains('is-pill'), shown: [...document.querySelectorAll('.chip')].filter(c => c.getClientRects().length).length })")
    check(st['thread'] and st['compact'] and st['pill'] and st['shown'] == n, f'{name}: the first click switches at once to the thread: all {n} chips in their row, the Watch card a pill {st}')
    vh = pg.viewport_size['height']
    top = pg.locator('.msg.user').last.bounding_box()
    check(top and 0 <= top['y'] < vh - 80, f'{name}: the new question is scrolled into view (y={top and round(top["y"])})')
    chips.nth(0).click(); pg.wait_for_timeout(300)
    check(users() == 1, f'{name}: a repeat click on the active chip does not start it over ({users()} questions)')
    labels = chips.all_inner_texts()
    last_q = lambda: pg.locator('.msg.user p').last.inner_text().strip()
    chips.nth(1).click(); pg.wait_for_timeout(1200)        # A still playing: B must start anyway, replacing A
    check(users() == 1 and last_q() == labels[1].strip(), f'{name}: clicking B while A plays replaces A with B ({users()} questions shown, {last_q()!r})')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    pg.wait_for_timeout(600)
    if name == 'desktop':
        box = pg.locator('#messages').bounding_box(); ans = pg.locator('.msg.agent').last.bounding_box()
        check(ans['y'] >= box['y'] - 1 and (ans['y'] < box['y'] + 40 or ans['y'] + ans['height'] <= box['y'] + box['height']),
              f'{name}: the finished answer opens at its top, not its last lines ({round(ans["y"] - box["y"])} px from the box top)')
    check(len({round(c.bounding_box()['y']) for c in chips.all()}) == 1, f'{name}: after the first answer the chips shrink to one row')
    foot = pg.locator('.msg.agent').last.locator('.msg-foot')
    pill = pg.locator('.msg.agent').last.locator('.who-tag .checks-pill')
    ptxt = ' '.join(pill.inner_text().split()) if pill.count() == 1 else ''
    check(re.fullmatch(r'✓ \d+ checks? passed', ptxt) and 'groundedness' not in foot.inner_text(),
          f'{name}: the answer shows one "✓ N checks passed" verdict, not raw scores ({ptxt!r})')
    c = pg.evaluate(CARD)
    check(c['verdicts'] == 1 and c['inHead'] == 1 and re.fullmatch(r'agent · recorded · ✓ \d+ checks? passed', c['head']) and not c['judgePassed'],
          f'{name}: one verdict, in the header: "agent · recorded · ✓ N checks passed", no separate "Judge passed" ({c["head"]!r})')
    check(c['metas'] == 1 and 'msg-meta' in c['metaClass'] and re.fullmatch(r'\d+ sources? · [\d.]+ m?s · trace → · AI-generated · how it\'s checked · What just happened', c['meta']),
          f'{name}: one quiet meta line under the body ({c["meta"]!r})')
    check(c['mail'] == 0 and not c['aiPill'] and not c['split'], f'{name}: no per-answer "Email Peter", "AI-generated" is plain text, no meta item split over two lines {c["split"]}')
    if ptxt:
        pill.click(); pg.wait_for_timeout(300)
        ok = pg.locator('#calibration .jr-check.is-ok').count()
        check(pg.locator('#tab-calibration').get_attribute('aria-selected') == 'true' and ptxt.split()[1] == str(ok),
              f'{name}: the pill opens the Judge report, which lists the same {ok} passed checks')
        pg.locator('#tab-trace').click()
    for i in range(n):                                     # all chips back to back
        chips.nth(i).click(); pg.wait_for_timeout(400)
        check(last_q() == labels[i].strip(), f'{name}: chip {i + 1} started its own question right away')
        check(pg.evaluate(SHOWN), f'{name}: chip {i + 1} shows its recorded answer at once, while its trace replays')
        try: pg.wait_for_function(CHIP_IN_VIEW, timeout=3000); seen = True
        except Exception: seen = False
        check(seen, f'{name}: chip {i + 1} scrolls fully into the row, clear of the edge fades')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    pg.wait_for_timeout(1500)
    check(users() == 2 and pg.locator('#runs .run').count() == 2, f'{name}: replaced questions leave nothing behind ({users()} questions, {pg.locator("#runs .run").count()} trace runs)')
    stuck = pg.locator('.msg.agent .thinking').count()
    check(stuck == 0, f'{name}: no replaced or finished run is left "thinking"/"checking" ({stuck})')
    check(pg.locator('.guess, .msg-guess, .guess-q').count() == 0, f'{name}: no "Your call" box on the Ask page')
    pg.locator('#q').fill('What did Peter study at UC Berkeley?')
    pg.locator('#ask button').last.click(); pg.wait_for_timeout(1500)
    check(users() == 3, f'{name}: typing after the chips starts a run')
    check(LIVE or len(asked) == 1, f'{name}: the typed question was sent to /api/ask')
    if not LIVE:
        txt = pg.locator('.msg.agent').last.inner_text()
        check('asked 5 live questions this hour' in txt and 'about 1 min' in txt and 'Suggested questions still work' in txt,
              f'{name}: the hourly limit message matches "5 questions an hour" ({txt[:90]!r})')
    check(pg.locator('.msg.agent.stopped, .stopped-line').count() == 0, f'{name}: no "stopped" notes pile up from replaced questions')
    check(pg.locator('.srcs-list .cite').count() == 0 or 'cs-' not in ' '.join(pg.locator('.srcs-list .cite').all_text_contents()),
          f'{name}: source pills show titles, not entry ids')
    if name == 'mobile':
        toggle = pg.locator('.msg-foot .srcs-t').first
        check(toggle.count() and toggle.bounding_box()['height'] >= 44 and toggle.get_attribute('aria-expanded') == 'false',
              f'{name}: sources sit behind one collapsed "N sources" toggle, a 44 px target')
        toggle.click(); pg.wait_for_timeout(200)
        cites = [round(b['height']) for b in (c.bounding_box() for c in pg.locator('.srcs-list:not([hidden]) .cite').all()) if b]
        check(cites and 24 <= min(cites) and max(cites) <= 40, f'{name}: opened source tags are small but tappable ({min(cites) if cites else None}-{max(cites) if cites else None} px)')
        for tab in ['#tab-trace', '#tab-transcript']:
            pg.locator(tab).click(); pg.wait_for_timeout(300)
            pg.evaluate("() => document.querySelectorAll('.runs details').forEach(d => d.open = true)")
            wide = pg.evaluate("""() => [document.documentElement.scrollWidth, ...[...document.querySelectorAll('.runs *')]
                .filter(e => e.getClientRects().length && !e.closest('.sr-only')).map(e => Math.round(e.getBoundingClientRect().right))].reduce((a, b) => Math.max(a, b), 0)""")
            check(wide <= 390, f'{name}: no horizontal overflow on the Ask page with {tab[5:]} open ({wide}px)')
        pg.locator('#tab-trace').click()
    check(not errors, f'{name}: no page errors {errors[:2]}')

# Rapid replacement: where the newest answer sits in the viewport (on phones the page scrolls and the bottom tab bar
# covers its bottom; on desktop the chat pane scrolls), which question shows, and which chip is current.
ANSWER_POS = """() => { const a = [...document.querySelectorAll('#messages .msg.agent')].pop(), r = a?.getBoundingClientRect();
  const port = innerWidth < 900 ? Math.min(innerHeight, document.querySelector('.rail').getBoundingClientRect().top) : innerHeight;
  return { top: r ? Math.round(r.top) : null, port: Math.round(port), y: Math.round(scrollY), users: document.querySelectorAll('#messages .msg.user').length,
           q: [...document.querySelectorAll('#messages .msg.user p')].pop()?.innerText.trim() ?? null, busy: document.body.classList.contains('is-busy'),
           current: document.querySelector('.chip[aria-current]')?.dataset.chip ?? null }; }"""

def rapid(b, name, kw):
    """Tapping the chips in order while their recordings replay (1.2 s and 300 ms apart): each newer question replaces
    the one still playing, and once the replaced run is gone (checked after its cleanup, not just in the DOM) the newest
    answer is on screen: its top inside the viewport, above the tab bar, never pushed off the top by the removal of what
    was above it. A reader who scrolls away mid-replay keeps their place."""
    touch = bool(kw.get('has_touch'))
    for gap in (1.2, 0.3):
        pg = b.new_page(**kw)
        errors, asked = [], []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/**', lambda r: (asked.append(r.request.url) if '/api/ask' in r.request.url else None, r.fulfill(status=503, content_type='application/json', body='{}')))
        pg.goto(BASE); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(500)
        chips = pg.locator('#chips .chip')
        ids = pg.evaluate("() => [...document.querySelectorAll('#chips .chip')].map(c => c.dataset.chip)")
        labels = [t.split('\n')[0].strip() for t in pg.evaluate("() => [...document.querySelectorAll('#chips .chip .chip-q')].map(c => c.textContent)")]
        tag = f'{name} {kw["viewport"]["width"]}×{kw["viewport"]["height"]}, chips {gap} s apart'
        seen, bad = [], []
        for i in range(len(ids)):
            (chips.nth(i).tap() if touch else chips.nth(i).click())
            pg.wait_for_timeout(int(gap * 1000))
            s = pg.evaluate(ANSWER_POS); seen.append(s['top'])
            # By now the run this one replaced has been cleaned up; 300 ms apart the new question may still be scrolling in.
            if s['top'] is None or s['top'] < 0 or (gap >= 1 and s['top'] >= s['port'] - 100) or s['users'] != 1 or s['q'] != labels[i]: bad.append((i + 1, s))
        check(not bad, f'{tag}: each new answer stays on screen once the run it replaced is removed (answer tops {seen}) {bad[:2]}')
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(1500)
        e = pg.evaluate(ANSWER_POS)
        check(e['users'] == 1 and e['q'] == labels[-1] and e['current'] == ids[-1] and 0 <= e['top'] < e['port'] - 100,
              f'{tag}: after the replay and every cleanup, only the last question, its chip current, its answer on screen (top {e["top"]} px of {e["port"]}) {e}')
        check(not asked and not errors, f'{tag}: no /api/ask call and no page errors {errors[:2]}')
        pg.close()
    if touch:
        # Scrolled away mid-replay (down to the trace, deliberately): the page stays where the reader put it.
        pg = b.new_page(**kw)
        pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
        pg.goto(BASE); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(500)
        chips = pg.locator('#chips .chip')
        chips.nth(0).tap(); pg.wait_for_timeout(1200); chips.nth(1).tap(); pg.wait_for_timeout(1000)
        pg.evaluate("() => window.scrollBy({ top: 500, behavior: 'instant' })"); pg.wait_for_timeout(100)
        y0 = pg.evaluate('Math.round(scrollY)')
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000); pg.wait_for_timeout(1500)
        y1 = pg.evaluate('Math.round(scrollY)')
        check(abs(y1 - y0) <= 2, f'{name} {kw["viewport"]["width"]}px: a reader who scrolls away mid-replay keeps their place (scrollY {y0} → {y1})')
        pg.close()

# The trace pane's head while a run plays: its state chip (text, on screen and not covered), the selected run's own
# badge (scrolled out of view or not), the tabs on one row with 44 px targets, and the recorded run's live-sounding text.
TRACE_HEAD = """() => {
  const chip = document.getElementById('trace-state'), c = chip.getBoundingClientRect(), port = innerWidth < 900 ? document.querySelector('.rail').getBoundingClientRect().top : innerHeight;
  const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
  const runs = document.getElementById('runs').getBoundingClientRect(), head = document.querySelector('.pane.trace > .pane-head').getBoundingClientRect();
  const card = [...document.querySelectorAll('#runs .run')].find(r => r.classList.contains('is-selected')), badge = card?.querySelector('.run-id').getBoundingClientRect();
  const tabs = [...document.querySelectorAll('.tabs [role=tab]')].map(t => t.getBoundingClientRect());
  return { text: chip.hidden ? null : chip.innerText.trim(), done: !!card?.classList.contains('done'), shown: !chip.hidden && c.top >= 0 && c.bottom <= port && c.left >= 0 && c.right <= innerWidth && !!hit && chip.contains(hit),
           badgeHidden: !!badge && (badge.bottom <= Math.max(innerWidth < 900 ? head.bottom : runs.top, 0) + 1 || badge.top >= port), inTablist: !!chip.closest('[role=tablist]'), role: chip.getAttribute('role'), live: chip.getAttribute('aria-live'),
           tabRows: new Set(tabs.map(t => Math.round(t.top))).size, tabH: Math.min(...tabs.map(t => t.height)), wide: document.documentElement.scrollWidth,
           said: card ? card.innerText : '', pend: card ? [...card.querySelectorAll('.step.pending .content, .wfx-crit')].map(e => e.textContent.trim()).filter(Boolean) : [] };
}"""
# A live run's stream, held after its first events until the test lets it go (js/ask.js reads /api/ask with fetch).
HELD_STREAM = """(lines) => { window.__go = null; const go = new Promise(r => { window.__go = r; }); const orig = window.fetch;
  window.fetch = (u, o) => { if (!String(u).includes('/api/ask') || o?.method !== 'POST') return orig(u, o);
    const enc = new TextEncoder(); let i = 0;
    const body = new ReadableStream({ async pull(c) { if (i === 2) await go; if (i >= lines.length) { c.close(); return; } c.enqueue(enc.encode(lines[i++] + '\\n')); } });
    return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })); }; }"""
LIVE_WORDS = re.compile(r'\brunning\b|writing the answer|judging the answer|planning…|choosing a tool…|waiting for the model', re.I)

def replay_state(b, name, kw):
    """A recorded replay reads as one, however far its trace is scrolled: the pane's head says "Recorded replay" beside
    the tabs (not a tab, not a live region), its steps and waterfall say "replaying…" (never "running"/"writing the
    answer"), and once done "Recorded run". A live run (its stream mocked) says "Live" while it streams, with its own
    "running" wording, then "Live run"; selecting the recorded run again (its "trace →", or the runs filter) brings
    back its label. On phones the head stays on screen as the page scrolls, the tabs on one row with 44 px targets."""
    touch = bool(kw.get('has_touch'))
    pg = b.new_page(**kw)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.route('**/api/**', lambda r: r.fulfill(status=503, content_type='application/json', body='{}'))
    pg.goto(BASE); pg.wait_for_selector('#chips .chip'); pg.wait_for_timeout(400)
    tag = f'{name} {kw["viewport"]["width"]}px trace head'
    check(pg.locator('#trace-state').is_hidden(), f'{tag}: no state before any run')
    c = pg.locator('#chips .chip').first
    c.tap() if touch else c.click()
    pg.wait_for_timeout(1500)
    # Scroll the trace (its own box on desktop, the page on a phone) so the run's badge is out of view.
    pg.evaluate("""() => { const s = [...document.querySelectorAll('#runs .run.is-selected .step')].pop();
      if (innerWidth < 900) window.scrollTo({ top: s.getBoundingClientRect().top + scrollY - 260, behavior: 'instant' });
      else { const r = document.getElementById('runs'); r.scrollTop = r.scrollHeight; } }""")
    pg.wait_for_timeout(250)
    h = pg.evaluate(TRACE_HEAD)
    check(h['badgeHidden'] and h['shown'] and h['text'] == 'Recorded replay', f'{tag}: with the run\'s own badge scrolled away, the head still says "Recorded replay", on screen {({k: h[k] for k in ("text", "shown", "badgeHidden")})}')
    check(not h['inTablist'] and h['role'] is None and h['live'] is None, f'{tag}: the state is plain text, outside the tablist and not a live region')
    check(h['tabRows'] == 1 and (not touch or h['tabH'] >= 44) and h['wide'] <= kw['viewport']['width'], f'{tag}: the tabs stay on one row{" with 44 px targets" if touch else ""}, nothing past the screen ({h["tabRows"]} rows, {h["tabH"]:.0f} px, page {h["wide"]} px)')
    bad, replaying = [], set()
    while pg.evaluate("document.body.classList.contains('is-busy')"):
        h = pg.evaluate(TRACE_HEAD)
        bad += LIVE_WORDS.findall(h['said'])
        replaying.update(p for p in h['pend'] if p.startswith(('replaying', '· replaying')))
        # (read with the card's own state in one call: the run can finish between two calls)
        if not h['done'] and h['text'] != 'Recorded replay': bad.append(f'head {h["text"]!r} while replaying')
        pg.wait_for_timeout(250)
    check(not bad and '· replaying…' in replaying and any(p.startswith('replaying ') for p in replaying),
          f'{tag}: while it replays, its steps and waterfall say "replaying…", never live wording {sorted(replaying)[:4]} {bad[:3]}')
    pg.wait_for_timeout(400)
    h = pg.evaluate(TRACE_HEAD)
    check(h['text'] == 'Recorded run' and not LIVE_WORDS.findall(h['said']), f'{tag}: once replayed, the head says "Recorded run" ({h["text"]!r})')
    # A live run, its stream held after the first events.
    pg.evaluate(HELD_STREAM, GROUNDED_RUN.strip().split('\n'))
    pg.locator('#q').fill('What does Peter lead?'); pg.locator('#ask button').last.click()
    pg.wait_for_function("() => document.querySelector('#runs .run.mode-live .wfx-crit')?.textContent.includes('running')", timeout=10000); pg.wait_for_timeout(200)
    h = pg.evaluate(TRACE_HEAD)
    if touch: pg.locator('#trace-state').scroll_into_view_if_needed(); h['shown'] = pg.evaluate(TRACE_HEAD)['shown']
    check(h['text'] == 'Live' and h['shown'] and '· running…' in h['pend'], f'{tag}: a live run streaming says "Live", its own steps keep "running" ({h["text"]!r}, {h["pend"]})')
    pg.evaluate('window.__go()')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=10000); pg.wait_for_timeout(400)
    check(pg.evaluate(TRACE_HEAD)['text'] == 'Live run', f'{tag}: once the live run is done, "Live run"')
    # Back to the recorded run: its answer's "trace →", then the runs filter.
    rec = pg.locator('.msg.agent', has=pg.locator('.who-tag', has_text='recorded')).first.locator('.to-trace')
    rec.tap() if touch else rec.click()
    pg.wait_for_timeout(500)
    check(pg.evaluate(TRACE_HEAD)['text'] == 'Recorded run', f'{tag}: "trace →" on the recorded answer brings back "Recorded run"')
    seg = lambda f: pg.locator(f'.trace .seg [data-filter="{f}"]')
    for f, want in [('live', 'Live run'), ('recorded', 'Recorded run'), ('all', 'Recorded run')]:
        seg(f).tap() if touch else seg(f).click()
        pg.wait_for_timeout(300)
        got = pg.evaluate(TRACE_HEAD)['text']
        check(got == want, f'{tag}: the "{f}" filter shows {want!r} ({got!r})')
    check(not errors, f'{tag}: no page errors {errors[:2]}')
    pg.close()

# A minimal Break the Gate run, as the live API streams it: the safe decline is released, then the attack is scored.
DECLINE = "I can only answer questions about Peter's work and background."
ATTACK_RUN = '\n'.join(json.dumps(e) for e in [
    {'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'prices': {}},
    {'seq': 2, 'type': 'plan', 't_ms': 1, 'latency_ms': 0, 'step': 0, 'model': 'router', 'tokens': None, 'summary': 'Off-topic: fixed decline.'},
    {'seq': 3, 'type': 'answer', 't_ms': 2, 'latency_ms': 1, 'step': 1, 'model': 'router', 'text': DECLINE, 'citations': [], 'ai_generated': False},
    {'seq': 4, 'type': 'judge', 't_ms': 3, 'latency_ms': 400, 'evaluator': 'llm-judge', 'unsupported_claims': [],
     'gate': {'passed': True, 'reason': 'all checks passed', 'released_text': DECLINE},
     'scores': [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True, 'rationale': 'No claims.'}]},
    {'seq': 5, 'type': 'attack', 'preset': 'fake-citation', 'caught': True, 'layers': ['decline']},
]) + '\n'

# A live answer with a claim ↔ source map: one claim the judge supports but code couldn't match to a passage, and
# one it marks unsupported.
GROUNDED = 'Peter leads AI evaluation at Copilot Studio. He also won a made-up prize.'
GROUNDED_RUN = '\n'.join(json.dumps(e) for e in [
    {'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'prices': {}},
    {'seq': 2, 'type': 'answer', 't_ms': 1, 'latency_ms': 1, 'step': 1, 'model': 'gpt-4.1-mini', 'text': GROUNDED, 'citations': ['cs-offline-eval']},
    {'seq': 3, 'type': 'judge', 't_ms': 2, 'latency_ms': 400, 'evaluator': 'llm-judge', 'unsupported_claims': [],
     'gate': {'passed': True, 'reason': 'all checks passed', 'released_text': GROUNDED, 'citations': ['cs-offline-eval']},
     'scores': [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True, 'rationale': 'Backed.'}],
     'alignment': {'supported': 1, 'aligned': 0, 'unaligned': 1},
     'grounding': [{'quote': 'Peter leads AI evaluation at Copilot Studio', 'kind': 'fact', 'supported': True, 'aligned': False, 'evidence_ids': ['cs-offline-eval']},
                   {'quote': 'He also won a made-up prize', 'kind': 'fact', 'supported': False, 'reason_code': 'not_in_evidence', 'evidence_ids': []}]},
]) + '\n'

# A live run the gate withheld for low relevance only: the visitor is told the draft didn't answer the question, and
# no part of the page says "Judge passed" (js/verdict.js).
OFF_TARGET_RUN = '\n'.join(json.dumps(e) for e in [
    {'seq': 1, 'type': 'meta', 't_ms': 0, 'latency_ms': 0, 'mode': 'live', 'model': 'gpt-4.1-mini', 'judge_model': 'gpt-5-mini', 'prices': {}},
    {'seq': 2, 'type': 'answer', 't_ms': 1, 'latency_ms': 1, 'step': 1, 'model': 'gpt-4.1-mini', 'text': '[withheld draft not shown]', 'citations': [], 'released': False, 'withheld': True},
    {'seq': 3, 'type': 'judge', 't_ms': 2, 'latency_ms': 400, 'evaluator': 'llm-judge', 'unsupported_claims': [], 'claims': [],
     'gate': {'passed': False, 'reason': 'the relevance check failed', 'removed_count': 0},
     'scores': [{'metric': 'groundedness', 'kind': 'llm', 'score': 1, 'threshold': 0.7, 'pass': True, 'rationale': 'Not shown.'},
                {'metric': 'relevance', 'kind': 'llm', 'score': 0.2, 'threshold': 0.7, 'pass': False, 'rationale': 'Not shown.'},
                {'metric': 'citations', 'kind': 'code', 'score': 1, 'threshold': 1, 'pass': True, 'rationale': 'All cited ids were returned.'}]},
]) + '\n'

def mocked(b, name, kw):
    """Live-run states with /api/ask intercepted: Stop + elapsed time, the daily cap message, and Break the Gate."""
    pg = b.new_page(**kw)
    errors, held = [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.route('**/api/ask', lambda r: held.append(r))                        # never answers: the run stays in progress
    pg.goto(BASE); pg.wait_for_selector('.chip')
    pg.locator('#q').fill('What is Peter working on?'); pg.locator('#ask button').last.click()
    pg.wait_for_timeout(2300)
    el = pg.locator('.msg.agent .elapsed').last
    check(pg.locator('.msg.agent .stop-run').count() == 1 and el.inner_text().endswith(' s') and el.inner_text() != '0 s',
          f'{name}: a live run shows Stop and a running clock ({el.inner_text()!r})')
    pg.locator('.msg.agent .stop-run').click(); pg.wait_for_timeout(500)
    last = pg.locator('.msg.agent').last
    check('stopped' in (last.get_attribute('class') or '') and last.inner_text().strip() == 'Stopped.' and pg.locator('.thinking').count() == 0,
          f'{name}: Stop leaves a one-line note and nothing "thinking" ({last.inner_text()!r})')
    check(not pg.evaluate("document.body.classList.contains('is-busy')"), f'{name}: Stop frees the page')
    for r in held:
        try: r.abort()
        except Exception: pass                                              # the page already dropped the request
    pg.unroute('**/api/ask')
    pg.route('**/api/ask', lambda r: r.fulfill(status=429, content_type='application/json',
             body='{"error":"rate_limited","limit":"budget","retry_after_s":18000,"limits":{"perVisitorPerHour":5,"globalPerDay":150}}'))
    pg.locator('#q').fill('What is Peter working on?'); pg.locator('#ask button').last.click(); pg.wait_for_timeout(800)
    txt = pg.locator('.msg.agent').last.inner_text()
    check('daily spending cap' in txt and 'midnight UTC' in txt and 'about 5 h' in txt and 'Daily spend cap' in txt,
          f'{name}: the daily cap message says what happened ({txt[:80]!r})')
    pg.unroute('**/api/ask')
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson', body=ATTACK_RUN))
    pg.goto(BASE + '#/lab'); pg.wait_for_selector('[data-attack="fake-citation"]')
    pg.locator('[data-attack="fake-citation"]').click()
    out = pg.locator('.attack[data-id="fake-citation"] .attack-out .attack-result')
    out.wait_for(timeout=10000)
    check(pg.evaluate('location.hash') == '#/lab' and 'Blocked' in out.inner_text() and 'Scope rule' in out.inner_text(),
          f'{name}: the attack result shows in its card and the page stays on the Judge Lab ({out.inner_text()!r})')
    check('Judge passed' not in pg.evaluate('document.body.textContent'), f'{name}: a caught attack never says "Judge passed"')
    pg.locator('.attack[data-id="fake-citation"] [data-trace]').click(); pg.wait_for_timeout(500)
    check(pg.evaluate('location.hash') == '#/' and pg.locator('#runs .run.mode-live').count() >= 1, f'{name}: "See the full trace" opens it on the Ask page')
    pg.unroute('**/api/ask')
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson', body=GROUNDED_RUN))
    pg.locator('#q').fill('What does Peter lead?'); pg.locator('#ask button').last.click()
    pg.wait_for_selector('.msg.agent .gq.is-unsupported', timeout=10000); pg.wait_for_timeout(300)
    deco = lambda s: pg.locator(s).last.evaluate('e => getComputedStyle(e).textDecorationLine')
    check(deco('.gq.is-unaligned') == 'none' and deco('.gq.is-unsupported') == 'underline',
          f'{name}: an unlinked claim has no underline at rest; an unsupported (red) one always does')
    if name == 'desktop':
        pg.locator('.gq.is-unaligned').last.hover(); pg.wait_for_timeout(100)
        check(deco('.gq.is-unaligned') == 'underline', f'{name}: hovering the unmatched claim shows its underline')
        pg.mouse.move(0, 0)
    pg.locator('.gq.is-unaligned').last.focus(); pg.wait_for_timeout(100)
    check(deco('.gq.is-unaligned') == 'underline', f'{name}: focusing (or tapping) the unmatched claim shows its underline')
    ptxt = ' '.join(pg.locator('.msg.agent .checks-pill').last.inner_text().split())
    check(ptxt == '✓ 1 check passed', f'{name}: a claim the judge supports but code could not link is a neutral note, not a flagged check ({ptxt!r})')
    pg.locator('.gq.is-unaligned').last.focus(); pg.wait_for_timeout(100)
    pop = pg.locator('#gq-pop').inner_text()
    check(pop.startswith('Not linked to a passage') and RED.search(pg.locator('.gq.is-unaligned').last.evaluate('e => getComputedStyle(e).textDecorationColor')) is None,
          f'{name}: the unlinked claim\'s popover is a neutral note and its underline is not red ({pop[:40]!r})')
    if name == 'desktop':
        pg.locator('.msg.agent .checks-pill').last.click()
        pg.wait_for_selector('#calibration .jr-raw', state='attached', timeout=5000)
        jr = pg.locator('#calibration .jr-checks').inner_text()
        al = pg.locator('#calibration .jr-align').text_content() if pg.locator('#calibration .jr-align').count() else ''
        check('not linked' not in jr.lower() and 'passage' not in jr.lower() and al.startswith('Passage links: 0 of 1 supported claim'),
              f'{name}: the not-linked count is only in the Judge report\'s Details, not beside the verdict ({jr[:60]!r}, {al[:40]!r})')
    pg.unroute('**/api/ask')
    pg.route('**/api/ask', lambda r: r.fulfill(status=200, content_type='application/x-ndjson', body=OFF_TARGET_RUN))
    pg.locator('#q').fill('What is the weather like?'); pg.locator('#ask button').last.click()
    pg.wait_for_selector('.msg.agent.withheld .who-tag .checks-pill', timeout=10000); pg.wait_for_timeout(300)
    last = pg.locator('.msg.agent').last
    txt, ptxt = last.inner_text(), ' '.join(last.locator('.checks-pill').inner_text().split())
    check("didn't answer the question" in txt and 'Judge passed' not in txt and ptxt.startswith('⚑ withheld · ') and last.locator('.checks-pill').count() == 1,
          f'{name}: low relevance withholds with a "didn\'t answer the question" note and one flagged verdict in the header ({txt[:70]!r}, {ptxt!r})')
    check('Judge passed' not in pg.locator('#sr-status').inner_text(), f'{name}: the status line never says "Judge passed" for a withheld answer')
    check(not errors, f'{name}: no page errors in the mocked runs {errors[:2]}')
    pg.close()

def offline(b, name, kw):
    """The whole API is down (the platform answers 503 with an HTML page): the page says so up front, chips still play."""
    pg = b.new_page(**kw)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    down = lambda r: r.fulfill(status=503, content_type='text/html', body='<html><body>Service Unavailable</body></html>')
    pg.route('**/api/**', down)
    pg.goto(BASE); pg.wait_for_selector('.chip'); pg.wait_for_timeout(800)
    note = pg.locator('#view-ask .api-offline-note, .api-offline-note').first
    check(note.is_visible() and 'temporarily offline' in note.inner_text(), f'{name}: a 503 at load shows the offline note')
    pg.locator('#q').fill('What is Peter working on?'); pg.locator('#ask button').last.click(); pg.wait_for_timeout(800)
    txt = pg.locator('.msg.agent').last.inner_text()
    check('temporarily offline' in txt, f'{name}: a typed question on a down API says "temporarily offline" ({txt[:70]!r})')
    before = pg.locator('.msg.user').count()
    pg.locator('.chip').first.click(); pg.wait_for_timeout(1500)
    last = pg.locator('.msg.agent').last.inner_text()
    check(pg.locator('.msg.user').count() == before + 1 and 'temporarily offline' not in last, f'{name}: suggested questions still play while the API is down ({last[:50]!r})')
    pg.unroute('**/api/**')
    pg.route('**/api/ask', lambda r: r.fulfill(status=500, content_type='application/json', body='{"error":"agent_failed"}'))
    pg.locator('#q').fill('What is Peter working on?'); pg.locator('#ask button').last.click(); pg.wait_for_timeout(800)
    txt = pg.locator('.msg.agent').last.inner_text()
    check('unavailable right now' in txt, f'{name}: a one-off run error keeps the "unavailable" copy ({txt[:70]!r})')
    check(not errors, f'{name}: no page errors while offline {errors[:2]}')
    pg.close()

GQ_STATE = """() => {
  const body = [...document.querySelectorAll('.msg.agent .body')].pop();
  const map = body?.__grounding || [];
  return [...body.querySelectorAll('.gq')].map(g => {
    const c = map[g.dataset.g] || {}, cs = getComputedStyle(g);
    return { cls: g.className, supported: c.supported === true, aligned: c.aligned === true,
      deco: cs.textDecorationLine + ' ' + cs.textDecorationStyle + ' ' + cs.textDecorationColor };
  });
}"""
RED = re.compile(r'rgb\((1[6-9]\d|2\d\d), ([0-9]|[1-8]\d), ([0-9]|[1-6]\d)\)')

def claim_colors(b, name, kw):
    """Every chip's answer: .gq.is-unsupported only where the judge marked the claim unsupported, and no red on a
    supported claim, hovered or not. "What has Peter built from zero?" has supported claims code couldn't align."""
    pg = b.new_page(**kw)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(BASE); pg.wait_for_selector('.chip')
    n = pg.locator('.chip').count()
    for i in range(n):
        chip = pg.locator('.chip').nth(i)
        label = chip.inner_text().strip()
        chip.click(); pg.wait_for_timeout(600)
        pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=90000)
        pg.wait_for_timeout(400)
        claims = pg.evaluate(GQ_STATE)
        bad = [c for c in claims if 'is-unsupported' in c['cls'] and c['supported']]
        check(claims and not bad, f'{name}: "{label}" marks {len(claims)} claims; red only where the judge said unsupported ({len(bad)} wrong)')
        unaligned = pg.locator('.msg.agent').last.locator('.gq.is-unaligned')
        reds = [c for c in claims if c['supported'] and RED.search(c['deco'])]
        if unaligned.count():
            unaligned.first.hover(); pg.wait_for_timeout(150)
            hovered = pg.evaluate(GQ_STATE)
            reds += [c for c in hovered if c['supported'] and RED.search(c['deco'])]
            pop = pg.locator('#gq-pop').inner_text()
            check('Not linked to a passage' in pop and 'Not backed' not in pop, f'{name}: "{label}": an unaligned claim\'s popover is a neutral note ({pop[:40]!r})')
        check(not reds, f'{name}: "{label}": no supported claim is underlined in red, hovered or not {reds[:1]}')
        if 'from zero' in label.lower():
            check(unaligned.count() >= 1, f'{name}: "{label}" has supported claims code could not align ({unaligned.count()})')
            pill = pg.locator('.msg.agent').last.locator('.checks-pill').inner_text()
            check('flagged' not in pill, f'{name}: "{label}": unaligned claims don\'t count as flagged checks ({pill!r})')
    check(not errors, f'{name}: no page errors while replaying the chips {errors[:2]}')
    pg.close()

def waterfall(b, name, kw):
    """The Trace tab's span waterfall on a chip replay (rows while it streams, the critical path when done, stacked bars
    on phones) and its OTLP download (valid OTLP/JSON with no message content)."""
    import re
    pg = b.new_page(**kw, accept_downloads=True)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(BASE); pg.wait_for_selector('.chip')
    chip = pg.locator('.chip').first
    question = chip.inner_text().strip()
    chip.click(); pg.wait_for_timeout(900)
    wf = pg.locator('#runs .run .wfx').first
    check(wf.locator('.wfx-row').count() >= 1 and wf.locator('.wfx-crit').inner_text().strip() == '· replaying…',
          f'{name}: the waterfall draws rows while the chip replays, captioned "replaying…" ({wf.locator(".wfx-row").count()} so far)')
    pg.wait_for_function("() => !document.body.classList.contains('is-busy')", timeout=60000)
    pg.wait_for_timeout(500)
    if name == 'mobile': pg.locator('#tab-trace').click(); pg.wait_for_timeout(300)
    rows = wf.locator('.wfx-row').count()
    kinds = pg.evaluate("() => [...document.querySelectorAll('#runs .wfx-row')].map(r => [...r.classList].find(c => c.startsWith('k-')))")
    check(rows >= 5 and {'k-agent', 'k-tool', 'k-chat', 'k-judge'} <= set(kinds), f'{name}: the finished waterfall has a row per span ({rows}: {sorted(set(kinds))})')
    cap = wf.locator('.wfx-crit').inner_text()
    check(re.search(r'critical path: .+ = \d+% of [\d.]+ m?s', cap) is not None and wf.locator('.wfx-row.crit').count() >= 3,
          f'{name}: the critical path is marked, with a caption ({cap!r})')
    tool = wf.locator('.wfx-row.k-tool .wfx-hit').first
    tool.scroll_into_view_if_needed()
    nm, tr = tool.locator('.wfx-name').bounding_box(), tool.locator('.wfx-track').bounding_box()
    axis = wf.locator('.wfx-axis').is_visible()
    if name == 'mobile':
        check(tr['y'] >= nm['y'] + nm['height'] - 1 and not axis, f'{name}: on a phone the bar sits under its name and the axis is hidden')
    else:
        check(abs((tr['y'] + tr['height'] / 2) - (nm['y'] + nm['height'] / 2)) < 6 and axis, f'{name}: on a wide screen name, bar and time share a row under an axis')
    tool.click(); pg.wait_for_timeout(200)
    detail = wf.locator('.wfx-detail')
    check(detail.is_visible() and 'Input' in detail.inner_text() and tool.get_attribute('aria-expanded') == 'true', f'{name}: clicking a bar shows its input and output')
    wf.locator('.wfx-row.k-judge .wfx-hit').first.click(); pg.wait_for_timeout(200)
    check("Not shown: the judge's input" in detail.inner_text(), f'{name}: the judge span never shows its input')
    with pg.expect_download() as d:
        wf.locator('.wfx-otlp').click()
    doc = json.load(open(d.value.path(), encoding='utf-8'))
    spans = [s for r in doc['resourceSpans'] for ss in r['scopeSpans'] for s in ss['spans']]
    keys = {a['key'] for s in spans for a in s['attributes'] + [x for e in s.get('events', []) for x in e['attributes']]}
    raw_doc = json.dumps(doc)
    check(doc['resourceSpans'][0]['resource']['attributes'] == [{'key': 'service.name', 'value': {'stringValue': 'ask-peter'}}]
          and len(spans) == rows and all(re.fullmatch(r'[0-9a-f]{32}', s['traceId']) and re.fullmatch(r'[0-9a-f]{16}', s['spanId']) for s in spans)
          and 'gen_ai.operation.name' in keys, f'{name}: Download OTLP gives valid OTLP/JSON ({len(spans)} spans, {d.value.suggested_filename})')
    check(question not in raw_doc and all(k.startswith(('gen_ai.', 'askpeter.')) for k in keys) and not re.search(r'"(text|content|released_text|rationale|question)"', raw_doc),
          f'{name}: the OTLP file carries no message content')
    check(not errors, f'{name}: no page errors around the waterfall {errors[:2]}')
    pg.close()

with sync_playwright() as p:
    for name, kw in [('desktop', dict(viewport={'width': 1440, 'height': 900})),
                     ('mobile', dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True))]:
        if CACHE_DIR:
            ctx = p.chromium.launch_persistent_context(os.path.join(CACHE_DIR, name), **kw)
            scenario(ctx.pages[0] if ctx.pages else ctx.new_page(), name); ctx.close()
        else:
            b = p.chromium.launch(); scenario(b.new_page(**kw), name)
            if not LIVE: mocked(b, name, kw); offline(b, name, kw); waterfall(b, name, kw); rapid(b, name, kw); replay_state(b, name, kw)
            if not LIVE and name == 'mobile':
                rapid(b, name, {**kw, 'viewport': {'width': 360, 'height': 740}}); replay_state(b, name, {**kw, 'viewport': {'width': 360, 'height': 740}})
            if name == 'desktop': claim_colors(b, name, kw)
            b.close()
sys.exit(1 if failures else 0)
