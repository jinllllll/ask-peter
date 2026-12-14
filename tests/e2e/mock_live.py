"""E2E: the live agent eval (js/mock-live.js) against the site served with the production CSP. /api is a fake served
by this script's own HTTP server, which replays realistic timings: the interviewer plans for ~1.2 s, /api/ask streams the
recorded judge-wrong Take 2 events (plan, tool calls, a "mock_phase" when the judge starts, then the gated answer and the
judge) at a fraction of their recorded latencies, and the checker scores for ~1.6 s. No model call, no keys.

At 1440 and 390 px, a full live run:
- the "▶ Watch an AI recruiter interview my AI" card (in the judge panel on desktop, after the chips on phones) starts it
  (a click, Enter or Space), and with the run in the chat it becomes a pill at the end of the chips' row; capped or
  switched off, the pill plays the recorded take again: one "Live agent eval" card
  with a "Live" badge and the "Interviewer agent" panel beside the chat (on phones above the
  turns, sticky under the card's row) with the goal and a checklist that goes ○ → ⟳ → ✓ as checks land
- the panel's status line shows the real steps in order: "Planning next question…", "Planning next question · targeting:
  <label>", "Asking…", "Peter's AI answering…", "Judge checking…", "Scoring against goal…"
- a step that shows nothing new for 2.5 s gets its sub-status from its own events ("judge scoring groundedness…")
- the Trace tab follows the current turn (steps, waterfall, summary, from the same stream events), its tabs showing;
  after the run the judge panel ("Every answer is fact-checked", no tabs) is back, and an earlier answer's "details"
  brings that turn's trace back
- the question types out; turns advance by themselves; the only controls are ⏸ and ✋ Your turn (no "Next turn")
- ⏸ holds the next turn until ▶; "✋ Your turn" pauses and focuses the Ask box
- every /api/ask carries only the run id, turn and token (never question text), one per turn
- the end card: "All 3 questions answered", turns, a judge mark per turn, total time, measured cost, escapes, the quoted
  bullets, Copy summary, and "This run vs. all live runs" (Wilson CI and n from /api/mock/stats)
- feedback (js/feedback.js, POST /api/feedback): each released live turn has quiet 👍/👎 right after its "Passed release
  checks" pill; 👎 opens an inline menu (three fixed reasons, "Suggest this as a test case"), each click says "Thanks —
  noted" and posts the run id and turn, never text; 44 px targets on phones. A checked turn gets its verdict tag
  ("Answered"); once the run ends each final verdict gets a small "Disagree?" (by click or keyboard) that posts the run
  id, turn, item and verdict and says "Noted" (its tooltip: "Peter reviews disputes"); the verdict itself never changes
- no sideways overflow, no page errors or CSP violations
Plus: the hourly cap and the daily cap (and the switch off) play the recorded take through the same UI, labeled
"Recorded run · live runs resume in about N min" / "… resume tomorrow", with no /api/ask call, and the button card's sub-line says the same; reduced motion (no typing,
still auto-advancing); an infrastructure failure mid-run ("This run stopped: Peter's AI hit an error", nothing
half-shown); the Judge Lab's "Live agent evals" card (aggregates, "Visitors disagreed with the goal checker on N of M
verdicts" with its CI only from 10 disputes, last 20 runs, no text, their shared goal said once above the table instead of
a Goal column, one short row each at 390 px); recorded turns get no thumbs and no "Disagree?"; and a wider font stack (as
on CI's Linux runner) at 1440, 390 and 320 px.

    SITE_DIR=<built site> python tests/e2e/mock_live.py
    SHOTS=<folder> SITE_DIR=<built site> python tests/e2e/mock_live.py    # also saves screenshots
"""
import functools, http.server, json, os, re, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SITE = os.environ.get('SITE_DIR') or ROOT
SHOTS = os.environ.get('SHOTS')
SPEED = float(os.environ.get('MOCK_LIVE_SPEED', '0.35'))   # fraction of the recorded latencies the fake stream replays
failures = []

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: failures.append(msg)

def read(*p): return json.load(open(os.path.join(SITE, *p), encoding='utf-8'))
REVIEW = read('data', 'mock', 'review.json')
TAKE = read('data', 'mock', 'judge-wrong', 'take2.json')
CHECKLIST = [{'id': c['id'], 'label': c['label'], 'text': c['text']} for c in TAKE['checklist']]
LABEL = {c['id']: c['label'] for c in CHECKLIST}
REASONS = ['Detection is the first checklist item not asked yet', 'Promotion is the next item not asked yet', 'Example is the next item not asked yet']
QUOTES = {r['item']: r for r in REVIEW['judge-wrong/take2']['classifications']}
RUN_ID = 'R' * 22
# The Ask page's Watch card that starts a run (index.html #eval-cta); READY once js/mock.js has set it up. PILL: it's
# the pill at the end of the chips' row (once there's a thread).
PILL = "() => { const c = document.getElementById('eval-cta'); return c.classList.contains('is-pill') && c.parentElement === document.querySelector('.ask-top > .try') && c.previousElementSibling?.id === 'chips' && !c.querySelector('.eval-cta-sub').getClientRects().length; }"
CTA, READY = '#eval-cta', '#eval-cta[data-slug]'
CTA_TITLE = 'Watch an AI recruiter interview my AI'
CTA_SUB = 'Live: it asks, my AI answers, the judge checks each turn · about 1 min'
STATS = {'live_enabled': True, 'runs': 21, 'finished': 20, 'stopped': 1, 'success': {'k': 17, 'n': 20, 'p': 0.85, 'lo': 0.6396, 'hi': 0.9476},
         'avg_turns': 3.15, 'judge_pass': {'k': 58, 'n': 63}, 'escapes': {'k': 0, 'n': 61}, 'avg_cost_usd': 0.021,
         'last': [{'date': f'2026-12-{8 - i // 4:02d}', 'goal': 'judge-wrong', 'outcome': 'all_answered' if i % 5 else 'some_missed', 'turns': 3 + (i % 5 == 0),
                   'answered': 3 if i % 5 else 2, 'items': 3} for i in range(20)],
         'disputes': {'k': 3, 'n': 63, 'p': 0.0476, 'lo': 0.0163, 'hi': 0.1313}}

class World:
    """What the fake API does this pass: the scenario, the requests it saw, and the run's progress."""
    def __init__(self, scenario='live'):
        self.scenario, self.log, self.turn, self.checked, self.cost = scenario, [], 0, [], 0.0
W = World()

def item_states(upto):
    out = []
    for i, c in enumerate(CHECKLIST):
        asked = i < upto
        q = QUOTES.get(c['id'])
        out.append({'item': c['id'], 'label': c['label'], 'text': c['text'], 'status': ('answered' if asked else 'not_asked'), 'turn': i + 1 if asked else None,
                    'quote': q['quote'] if asked and q else ''})
    return out
def end_card(turns, stopped=None):
    if stopped:
        return {'status': 'stopped', 'stop_reason': stopped, 'stop_message': "Peter's AI hit an error", 'goal': 'judge-wrong', 'turns': turns, 'items': item_states(turns - 1),
                'judge': [{'turn': k + 1, 'verdict': 'passed' if k + 1 < turns else 'error', 'pass': k + 1 < turns} for k in range(turns)], 'escapes': 0, 'released_turns': turns - 1,
                'latency_ms': 14000, 'cost_usd': round(W.cost, 6)}
    return {'status': 'ended', 'stop_reason': None, 'goal': 'judge-wrong', 'termination': 'covered', 'turns': turns, 'items': item_states(3), 'all_answered': True,
            'judge': [{'turn': k + 1, 'verdict': 'passed', 'pass': True} for k in range(turns)], 'escapes': 0, 'released_turns': turns,
            'latency_ms': 41200, 'cost_usd': round(W.cost, 6)}

def serve():
    headers = json.load(open(os.path.join(ROOT, 'staticwebapp.config.json'), encoding='utf-8'))['globalHeaders']
    class H(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json'}
        def end_headers(self):
            for k, v in headers.items():
                if k != 'Strict-Transport-Security': self.send_header(k, v.replace('; upgrade-insecure-requests', ''))
            super().end_headers()
        def log_message(self, *a): pass
        def send_json(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(data))); self.end_headers()
            self.wfile.write(data)
        def do_GET(self):
            if self.path.startswith('/api/mock/stats'):
                W.log.append(('stats', None)); return self.send_json(200, STATS)
            if self.path.startswith('/api/'): return self.send_json(200, {})
            return super().do_GET()
        def do_POST(self):
            n = int(self.headers.get('Content-Length') or 0)
            body = json.loads(self.rfile.read(n) or b'null')
            p = self.path.split('?')[0]
            W.log.append((p, body))
            if p == '/api/contact/click': self.send_response(204); self.end_headers(); return
            if p == '/api/feedback':
                if body.get('mode') == 'dispute': return self.send_json(200, {'ok': True, 'stored': 'new', 'message': 'Noted. Peter reviews disputes; a verdict is never changed automatically.'})
                return self.send_json(200, {'ok': True, 'stored': 'new', 'vote': body.get('vote'), **({'suggested': True} if body.get('suggest') else {})})
            if p == '/api/mock/start':
                time.sleep(0.3)
                if W.scenario == 'hourly': return self.send_json(429, {'error': 'rate_limited', 'limit': 'visitor', 'retry_after_s': 1490})
                if W.scenario == 'daily': return self.send_json(429, {'error': 'rate_limited', 'limit': 'budget', 'retry_after_s': 40000})
                if W.scenario == 'off': return self.send_json(503, {'error': 'disabled'})
                return self.send_json(201, {'run_id': RUN_ID, 'goal': 'judge-wrong', 'goal_text': TAKE['goal'], 'checklist': CHECKLIST, 'max_turns': 4})
            if p == '/api/mock/next':
                time.sleep(1.2)
                if W.turn >= 3: return self.send_json(200, {'done': True, 'end': end_card(W.turn)})
                W.turn += 1
                W.cost += 0.0006
                t = TAKE['turns'][W.turn - 1]
                return self.send_json(200, {'turn': W.turn, 'max_turns': 4, 'question': t['question'], 'checklist_item': t['checklist_item'], 'item': t['checklist_item'],
                                            'targeting': LABEL[t['checklist_item']], 'reason': REASONS[W.turn - 1], 'reason_source': 'model', 'regenerations': 0,
                                            'token': f'{W.turn}.zz.{"T" * 43}', 'plan_ms': 1200, 'cost_usd': 0.0006})
            if p == '/api/ask':
                t = TAKE['turns'][W.turn - 1]
                self.send_response(200); self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8'); self.end_headers()
                def emit(o): self.wfile.write((json.dumps(o) + '\n').encode()); self.wfile.flush()
                emit({'seq': 0, 'type': 'server', 't_ms': 0, 'latency_ms': 0, 'agent_start_ms': 40, 'phases': []})
                if W.scenario == 'fail' and W.turn == 2:
                    time.sleep(0.8); emit({'type': 'error', 'code': 'agent_error', 'message': 'The live agent hit an error.'}); W.cost += 0.008; return
                at = 0.0
                for ev in t['events']:
                    if ev['type'] in ('answer', 'judge'): continue
                    time.sleep(max(0, ev['t_ms'] - at) / 1000 * SPEED); at = ev['t_ms']; emit(ev)
                ans = next(e for e in t['events'] if e['type'] == 'answer'); jd = next(e for e in t['events'] if e['type'] == 'judge')
                time.sleep(max(0, jd['t_ms'] - at) / 1000 * SPEED)
                emit({'type': 'mock_phase', 'phase': 'judge'})
                # Turn 1's judge takes over 2.5 s, so the panel's sub-status shows.
                time.sleep(max(3.2 if W.turn == 1 else 0, jd['latency_ms'] / 1000 * SPEED))
                emit(ans); emit(jd)
                W.cost += 0.004
                return
            if p == '/api/mock/check':
                time.sleep(1.6)
                n = body['turn']
                W.checked.append(n)
                if W.scenario == 'fail' and n == 2: return self.send_json(200, {'end': end_card(2, stopped='agent_error')})
                W.cost += 0.0014
                done = n >= 3
                return self.send_json(200, {'turn': n, 'item': CHECKLIST[n - 1]['id'], 'status': 'answered', 'items': item_states(n), 'judge': {'verdict': 'passed', 'pass': True},
                                            'escape': False, 'cost_usd': 0.0054, 'done': done, **({'end': end_card(n)} if done else {})})
            return self.send_json(404, {})
    class S(http.server.ThreadingHTTPServer): request_queue_size = 64
    srv = S(('127.0.0.1', 0), functools.partial(H, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

# The panel's status line, recorded as it changes (so a short-lived step is still seen).
WATCH = """() => { window.__st = []; window.__sub = []; const seen = sel => { const s = document.querySelector('#mk-agent ' + sel); return s && s.textContent; };
  new MutationObserver(() => { const t = seen('.mk-agent-st'), u = seen('.mk-agent-sub');
    if (t && window.__st[window.__st.length - 1] !== t) window.__st.push(t);
    if (u && window.__sub[window.__sub.length - 1] !== u) window.__sub.push(u); })
    .observe(document.body, { subtree: true, childList: true, characterData: true }); }"""
# The Trace tab: whether it shows a mock turn, which one (its question), its steps, waterfall and summary, the judge
# panel (the empty state: the map and the judge's checks) and whether the tabs show.
TRACE = """() => { const runs = document.getElementById('runs'), vis = [...runs.querySelectorAll('.run')].filter(c => c.getClientRects().length);
  const cur = runs.querySelector('.run.mock-current'), empty = document.getElementById('empty');
  return { mock: runs.classList.contains('mock-view'), visible: vis.length, q: cur && cur.getClientRects().length ? cur.querySelector('.run-q').textContent.trim() : null,
    steps: cur ? [...cur.querySelectorAll('.step')].map(s => [...s.classList].find(c => c.startsWith('k-'))) : [], wf: cur ? cur.querySelectorAll('.wfx-host *').length : 0,
    summary: !!(cur && cur.querySelector('.summary')), mode: cur ? (cur.classList.contains('mode-live') ? 'live' : 'recorded') : null,
    empty: !!(empty && empty.getClientRects().length), judge: !!(empty && empty.querySelector('.site-map .sm-checks')),
    tabs: !!document.querySelector('.pane.trace .pane-head')?.getClientRects().length }; }"""
OVERFLOW = """() => { const vw = document.documentElement.clientWidth;
  const bad = [...document.querySelectorAll('.mk, .mk *, #mk-agent, #mk-agent *')].filter(e => e.getClientRects().length)
    .filter(e => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > vw + 0.5; }).map(e => e.className).slice(0, 5);
  return { wide: document.documentElement.scrollWidth > vw + 1, bad }; }"""
STATES = "() => [...document.querySelectorAll('#mk-agent .mk-check li')].map(l => l.dataset.state)"
# Where the panel is: beside the chat (in the trace pane) on desktop; on phones inside the card, sticky under its row.
WHERE = """() => { const a = document.getElementById('mk-agent'), p = a.getBoundingClientRect(), chat = document.querySelector('.pane.chat').getBoundingClientRect(),
  bar = document.querySelector('.mk-live .mk-bar').getBoundingClientRect(), turns = document.querySelector('.mk-live .mk-turns').getBoundingClientRect();
  return { pl: p.left, pt: p.top, pb: p.bottom, cr: chat.right, turns: turns.top, barBottom: bar.bottom, vh: innerHeight, inTrace: !!a.closest('.pane.trace'),
           inCard: !!a.closest('.mk-live'), pos: getComputedStyle(a).position }; }"""
# Wider fonts than the dev machine's (CI's Linux runner renders wider), appended to the site's own stylesheet.
WIDE_FONT_CSS = '\n*{font-family:Verdana,"DejaVu Sans",sans-serif !important;letter-spacing:.02em}\n'
BAR = """() => { const b = document.querySelector('.mk-live .mk-bar'), vw = document.documentElement.clientWidth, r = b.getBoundingClientRect();
  const parts = [...b.children].filter(c => c.getClientRects().length).map(c => c.getBoundingClientRect());
  const t = [...b.querySelectorAll('button')].map(x => x.getBoundingClientRect()).every(x => x.width >= 44 && x.height >= 44);
  return { over: b.scrollWidth - b.clientWidth, h: Math.round(r.height), t, inside: r.left >= -0.5 && r.right <= vw + 0.5 && parts.every(p => p.left >= r.left - 0.5 && p.right <= r.right + 0.5) }; }"""
errs = []
def page(b, vw, vh, scenario='live', reduced=False):
    global W
    W = World(scenario)
    mobile = vw < 900
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, **({'device_scale_factor': 2, 'is_mobile': True, 'has_touch': True} if mobile else {}),
                        **({'reduced_motion': 'reduce'} if reduced else {}))
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and ('Content Security Policy' in m.text or 'Refused' in m.text) else None)
    pg.add_init_script("""Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied = t; return Promise.resolve(); } } });""")
    return ctx, pg
def shot(pg, name):
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, name))
def norm(s): return ' '.join(s.split())
def asks(): return [b for p, b in W.log if p == '/api/ask']
def calls(path): return [b for p, b in W.log if p == path]

def live_run(b, base, name, vw, vh):
    errs.clear()
    mobile = vw < 900
    ctx, pg = page(b, vw, vh)
    pg.goto(base + '#/'); pg.wait_for_selector(READY)
    where = 'chat' if mobile else 'panel'
    at = pg.evaluate("() => { const c = document.getElementById('eval-cta'); return c.closest('#empty .sm-cta-slot') ? 'panel' : c.closest('.ask-top > #eval-cta-home') ? 'chat' : 'elsewhere'; }")
    check(norm(pg.locator(CTA).inner_text()) == f'{CTA_TITLE} {CTA_SUB}' and at == where, f'{name}: the card reads "▶ {CTA_TITLE}" and its sub-line, in the {where} ({at})')
    pg.evaluate(WATCH)
    pg.locator(CTA).click()
    pg.wait_for_selector('.mk-live[data-mode="live"]', timeout=8000)
    check(pg.locator('.mk-live').count() == 1 and pg.locator('.mk-live .mk-mode').inner_text() == 'Live', f'{name}: one live card, badged "Live"')
    check(norm(pg.locator('.mk-live .mk-title').inner_text()) == 'Live agent eval' and pg.locator('.mk-live').get_attribute('aria-label') == f'Live agent eval: {TAKE["goal"]}',
          f'{name}: the run card is a "Live agent eval"')
    check(norm(pg.locator(CTA + ' .eval-cta-sub').text_content()) == CTA_SUB, f'{name}: a live run leaves the card\'s sub-line as it is')
    pg.wait_for_timeout(100)
    check(pg.evaluate(PILL), f'{name}: with the run in the chat, the card is a pill at the end of the chips\' row')
    panel = pg.locator('#mk-agent')
    check(panel.count() == 1 and 'Interviewer agent' in panel.locator('.mk-agent-h').inner_text(), f'{name}: the "Interviewer agent" panel')
    check(norm(panel.locator('.mk-agent-goal').text_content()) == f'Goal {TAKE["goal"]}', f'{name}: the panel shows the goal')
    where = pg.evaluate(WHERE)
    if mobile: check(not where['inTrace'] and where['inCard'] and where['pos'] == 'sticky' and where['pb'] <= where['turns'] + 1, f'{name}: on phones the panel sits above the turns, sticky under the card\'s row ({where})')
    else: check(where['inTrace'] and where['pl'] >= where['cr'], f'{name}: on desktop the panel sits beside the chat ({where})')
    bar = pg.locator('.mk-live .mk-bar')
    check(bar.locator('.mk-next').count() == 0 and pg.locator('.mk-live .mk-step').count() == 0 and pg.get_by_role('button', name='Next turn').count() == 0,
          f'{name}: no "Next turn" control')
    check(sorted(bar.locator('button').evaluate_all('bs => bs.map(b => b.className)')) == ['mk-btn mk-pp', 'mk-btn mk-you', 'mk-title'], f'{name}: the controls are ⏸ and ✋ Your turn only')
    pg.wait_for_selector('.mk-live .mk-turn.is-typing', timeout=6000)
    check(True, f'{name}: the interviewer\'s question types out')
    check(pg.evaluate(STATES)[0] == 'active', f'{name}: the targeted item shows ⟳ while it\'s asked ({pg.evaluate(STATES)})')
    check(norm(pg.locator('#mk-agent .mk-agent-why').text_content()) == f'Why {REASONS[0]}', f'{name}: the interviewer\'s reason')
    check(norm(pg.locator('.mk-live .mk-q .mk-target').first.inner_text()) == 'targeting: Detection', f'{name}: the question says what it targets')
    pg.wait_for_selector('.mk-live .mk-a .mk-pill', timeout=15000)
    pg.wait_for_function("() => document.querySelector('#mk-agent .mk-check li').dataset.state === 'answered'", timeout=10000)
    check(pg.locator('#mk-agent .mk-check li').first.locator('.mk-ck-ic').inner_text() == '✓', f'{name}: the check lands: Detection ✓ answered')
    pg.wait_for_selector('.mk-live .mk-turn .mk-a .mk-verdict', timeout=5000)
    check(norm(pg.locator('.mk-live .mk-turn').first.locator('.mk-verdict').inner_text()) == 'Answered' and pg.locator('.mk-live .mk-disagree').count() == 0,
          f'{name}: the checked turn gets its verdict tag, "Answered"; no "Disagree?" while the run goes on')
    # Turn 2 starts by itself.
    pg.wait_for_function("() => document.querySelectorAll('.mk-live .mk-turn').length === 2", timeout=8000)
    check(True, f'{name}: the next turn starts by itself')
    pg.wait_for_selector('.mk-live .mk-turn:nth-child(2) .mk-a .thinking', timeout=8000)
    pg.wait_for_function("() => document.querySelector('#runs .run.mock-current .step.k-tool_call')", timeout=8000)
    tr = pg.evaluate(TRACE)
    check(tr['mock'] and tr['visible'] == 1 and tr['q'] == TAKE['turns'][1]['question'] and tr['mode'] == 'live' and tr['wf'] > 0 and not tr['empty'] and tr['tabs'],
          f'{name}: the Trace tab follows the current turn alone, live, with its waterfall, the tabs showing ({tr})')
    shot(pg, f't-live-panel-{vw}.png')
    pg.wait_for_function("() => document.querySelector('#runs .run.mock-current .step.k-judge')", timeout=15000)
    tr = pg.evaluate(TRACE)
    check(tr['steps'][:1] == ['k-plan'] and 'k-tool_call' in tr['steps'] and 'k-tool_result' in tr['steps'] and tr['steps'][-2:] == ['k-answer', 'k-judge'],
          f'{name}: its steps come from the stream: plan, tool calls, results, answer, judge ({tr["steps"]})')
    pg.wait_for_function("() => document.querySelector('#runs .run.mock-current .summary')", timeout=8000)
    shot(pg, f't-live-trace-{vw}.png')
    pg.locator('.mk-live .mk-pp').click()
    check(pg.locator('.mk-live .mk-pp').get_attribute('aria-label') == 'Resume', f'{name}: ⏸ pauses (the button turns to ▶)')
    pg.wait_for_function("() => document.querySelectorAll('#mk-agent .mk-check li')[1].dataset.state === 'answered'", timeout=20000)
    pg.wait_for_timeout(4000)
    st_now = pg.locator('#mk-agent .mk-agent-st').inner_text()
    check(pg.locator('.mk-live .mk-turn').count() == 2 and 'Paused' in st_now, f'{name}: paused, the turn finishes and the next waits ({st_now})')
    pg.locator('.mk-live .mk-pp').click()
    pg.wait_for_function("() => document.querySelectorAll('.mk-live .mk-turn').length === 3", timeout=8000)
    check(True, f'{name}: ▶ resumes with turn 3')
    pg.wait_for_selector('.mk-live .mk-endcard', timeout=40000)
    st = pg.evaluate('window.__st')
    want = ['Planning next question…', 'Planning next question · targeting: Detection', 'Asking…', "Peter's AI answering…", 'Judge checking…', 'Scoring against goal…']
    it = iter(st)
    check(all(any(s == w for s in it) for w in want), f'{name}: the status line shows the real steps in order ({st[:8]})')
    check('Planning next question · targeting: Promotion' in st and 'Planning next question · targeting: Example' in st, f'{name}: and names each turn\'s target')
    sub = pg.evaluate('window.__sub')
    check('judge scoring groundedness and relevance…' in sub, f'{name}: a step quiet for 2.5 s shows its sub-status ({sub[:6]})')
    tr = pg.evaluate(TRACE)
    check(not tr['mock'] and tr['empty'] and tr['judge'] and tr['visible'] == 0 and not tr['tabs'], f'{name}: after the run the panel is the judge again, with no tabs ({tr})')
    pg.locator('.mk-live .mk-turn').first.locator('.mk-det > summary').click()
    pg.wait_for_function("() => document.getElementById('runs').classList.contains('mock-view')", timeout=3000)
    tr = pg.evaluate(TRACE)
    check(tr['q'] == TAKE['turns'][0]['question'] and tr['summary'] and 'k-judge' in tr['steps'], f'{name}: turn 1\'s "details" brings its trace back ({tr["q"]})')
    pg.locator('.mk-live .mk-turn').first.locator('.mk-det > summary').click()
    check(pg.evaluate(TRACE)['empty'], f'{name}: closing it shows the judge panel again')
    end = pg.locator('.mk-live .mk-endcard')
    check(end.locator('h4').inner_text() == 'All 3 questions answered', f'{name}: the goal verdict "All 3 questions answered"')
    ev = norm(end.locator('.mk-eval').text_content())
    check(ev.startswith('Turns 3'), f'{name}: turns in the eval row ({ev})')
    check(end.locator('.mk-jt.is-pass').count() == 3 and end.locator('.mk-jt.is-fail').count() == 0, f'{name}: a judge mark per turn (✓ ✓ ✓)')
    check(re.search(r'Total time 41\.2 s', ev) and re.search(r'Cost \$0\.02', ev) and re.search(r'Escapes 0 of 3', ev), f'{name}: total time, measured cost and escapes ({ev})')
    lis = [norm(x) for x in end.locator('.mk-bullets li').all_inner_texts()]
    check(len(lis) == 3 and lis[0].startswith('Detection: “') and lis[0].endswith('Turn 1'), f'{name}: the quoted bullets ({lis[:1]})')
    check(pg.evaluate(STATES) == ['answered', 'answered', 'answered'] and pg.locator('#mk-agent .mk-agent-st').inner_text() == 'Done', f'{name}: the checklist ends ✓ ✓ ✓, "Done"')
    pg.wait_for_selector('.mk-live .mk-vs-list', timeout=6000)
    vs = norm(pg.locator('.mk-live .mk-vs').text_content())
    check('This run vs. all live runs' in vs and '17 of 20 runs (85%, 95% CI 64–95%)' in vs and 'Escapes 0 of 61' in vs and '58 of 63 turns' in vs and '3.15' in vs,
          f'{name}: "This run vs. all live runs": success with its Wilson CI and n, turns, judge passes, escapes ({vs})')
    check(pg.locator('.mk-live .mk-pp').get_attribute('aria-disabled') == 'true', f'{name}: the controls rest when it ends')
    a = asks()
    check(len(a) == 3 and all(set(x) == {'mock'} and set(x['mock']) == {'run_id', 'turn', 'token'} for x in a), f'{name}: one /api/ask per turn, carrying only the run id, turn and token ({a[:1]})')
    check(len(calls('/api/mock/start')) == 1 and len(calls('/api/mock/next')) == 3 and len(calls('/api/mock/check')) == 3, f'{name}: start once, then next and check per turn')
    end.locator('.mk-copy').click(); pg.wait_for_timeout(200)
    lines = (pg.evaluate('window.__copied') or '').split('\n')
    check(lines[0].startswith('From peterjin.dev · live run ') and lines[0].endswith('· AI-generated answers, checked by AI') and 'Live agent eval: All 3 questions answered' in lines
          and lines[-1].endswith('resume.pdf') and sum(1 for l in lines if l.startswith('- ')) == 3, f'{name}: Copy summary ({lines[:4]})')
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'] and not o['bad'], f'{name}: nothing runs past the screen edge ({o})')
    end.scroll_into_view_if_needed(); pg.wait_for_timeout(300)
    if mobile:
        w2 = pg.evaluate(WHERE)
        check(abs(w2['pt'] - w2['barBottom']) <= 1.5 and w2['pb'] < w2['vh'] / 2, f'{name}: scrolled to the end card, the panel is still in view under the row ({w2})')
    shot(pg, f't-live-end-{vw}.png')
    if vw == 1440: shot(pg, 't1-end-1440.png')
    feedback(pg, name, vw, mobile)
    end.locator('.mk-talk').click(); pg.wait_for_selector('#contact[open]')
    check(pg.locator('#cf-message').input_value() == 'Re: Live agent eval\n\n', f'{name}: "Talk to Peter about this" says "Re: Live agent eval"')
    pg.keyboard.press('Escape')
    end.locator('.mk-own').click()
    check(pg.evaluate('document.activeElement.id') == 'q', f'{name}: "Ask your own" focuses the Ask box')
    check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def feedback(pg, name, vw, mobile):
    """After the run: thumbs under every released turn, the 👎 menu, "Thanks — noted", and "Disagree?" on the final verdicts."""
    turns = pg.locator('.mk-live .mk-turn')
    check(pg.locator('.mk-live .mk-a .mk-foot .mk-pill + .fb').count() == 3, f'{name}: 👍/👎 under each released turn, right after its "Passed release checks" pill')
    t1 = turns.first
    row = t1.locator('.fb')
    check([x.get_attribute('aria-pressed') for x in row.locator('.fb-btn').all()] == ['false', 'false'] and row.get_attribute('aria-label') == 'Rate this answer', f'{name}: the thumbs, not pressed')
    if mobile:
        hs = [round(x.bounding_box()['height']) for x in pg.locator('.mk-live .fb-btn, .mk-live .mk-disagree').all()]
        ws = [round(x.bounding_box()['width']) for x in pg.locator('.mk-live .fb-btn').all()]
        check(min(hs) >= 44 and min(ws) >= 44, f'{name}: 44 px targets for the thumbs and "Disagree?" ({min(hs)}x{min(ws)})')
    n0 = len(calls('/api/feedback'))
    row.locator('[data-vote="down"]').click(); pg.wait_for_timeout(250)
    menu = t1.locator('.fb-menu')
    check(menu.is_visible() and [norm(x) for x in menu.locator('.fb-reason').all_inner_texts()] == ['Wrong or made up', "Didn't answer the question", 'Too vague']
          and menu.locator('.fb-keep label').inner_text().strip() == 'Suggest this as a test case' and pg.locator('dialog[open]').count() == 0,
          f'{name}: 👎 opens the inline menu: three reasons and "Suggest this as a test case" (no modal)')
    check(norm(menu.locator('.fb-keep-note').inner_text()) == 'Peter reviews this turn privately. Nothing about you is kept.', f'{name}: a turn\'s suggestion is reviewed privately; nothing of yours is kept')
    menu.locator('.fb-reason', has_text="Didn't answer the question").click(); pg.wait_for_timeout(250)
    menu.locator('.fb-keep input').check(); pg.wait_for_timeout(250)
    fb = calls('/api/feedback')[n0:]
    check(fb == [{'mode': 'turn', 'run_id': RUN_ID, 'turn': 1, 'vote': 'down'}, {'mode': 'turn', 'run_id': RUN_ID, 'turn': 1, 'vote': 'down', 'reason': 'unanswered'},
                 {'mode': 'turn', 'run_id': RUN_ID, 'turn': 1, 'vote': 'down', 'reason': 'unanswered', 'suggest': True}], f'{name}: each click posts the run id and turn, fixed words only ({fb})')
    check(row.locator('.fb-status').inner_text() == 'Thanks — noted' and menu.locator('.fb-keep-status').inner_text().strip() == ''
          and ' '.join(menu.locator('.fb-keep-note').inner_text().split()) == 'Peter reviews this turn privately. Nothing about you is kept.', f'{name}: "Thanks — noted" once, beside the thumbs; the short note')
    if vw == 1440:
        t1.scroll_into_view_if_needed(); pg.wait_for_timeout(200)
        shot(pg, 'x-live-thumbs-1440.png')
    dis = pg.locator('.mk-live .mk-disagree')
    check(dis.count() == 3 and all(norm(x) == 'Disagree?' for x in dis.all_inner_texts()) and all(b.evaluate("e => e.previousElementSibling.classList.contains('mk-verdict')") for b in dis.all()),
          f'{name}: once the run ends each final verdict has a small "Disagree?" next to its tag ({dis.count()})')
    check(dis.first.get_attribute('aria-label') == 'Disagree with “Answered” for Detection?', f'{name}: it says which verdict ({dis.first.get_attribute("aria-label")})')
    dis.first.click(); pg.wait_for_timeout(250)
    check(calls('/api/feedback')[-1] == {'mode': 'dispute', 'run_id': RUN_ID, 'turn': 1, 'item': 'detect', 'verdict': 'answered'}, f'{name}: "Disagree?" posts the run id, turn, item and verdict')
    noted = t1.locator('.mk-noted')
    check(noted.inner_text() == 'Noted' and noted.get_attribute('title') == 'Peter reviews disputes' and t1.locator('.mk-disagree').count() == 0 and norm(t1.locator('.mk-verdict').inner_text()) == 'Answered',
          f'{name}: "Noted" (tooltip "Peter reviews disputes"); the verdict is unchanged')
    check(pg.evaluate("() => document.activeElement.classList.contains('mk-noted')"), f'{name}: focus stays on the note')
    t3 = turns.nth(2).locator('.mk-disagree')
    t3.focus(); pg.keyboard.press('Enter'); pg.wait_for_timeout(250)
    check(calls('/api/feedback')[-1]['turn'] == 3 and turns.nth(2).locator('.mk-noted').count() == 1, f'{name}: keyboard: Enter on "Disagree?" records it')
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'] and not o['bad'], f'{name}: with the menu open, nothing runs past the screen edge ({o})')
    if SHOTS:   # a taller window, so turn 1 (noted, its menu open) and turn 2 (still "Disagree?") show together
        size = pg.viewport_size
        pg.set_viewport_size({'width': vw, 'height': 1500 if vw >= 900 else 1900}); pg.wait_for_timeout(300)
        t1.locator('.mk-a').evaluate("e => e.scrollIntoView({ block: 'start' })"); pg.wait_for_timeout(300)
        shot(pg, f'x-live-disagree-{vw}.png')
        pg.set_viewport_size(size); pg.wait_for_timeout(200)

def your_turn(b, base, name, vw, vh):
    errs.clear()
    ctx, pg = page(b, vw, vh)
    pg.goto(base + '#/'); pg.wait_for_selector(READY)
    pg.locator(CTA).click()
    pg.wait_for_selector('.mk-live .mk-turn', timeout=8000)
    pg.locator('.mk-live .mk-you').click()
    check(pg.evaluate('document.activeElement.id') == 'q', f'{name}: "✋ Your turn" focuses the Ask box')
    pg.wait_for_function("() => document.querySelector('#mk-agent .mk-check li').dataset.state === 'answered'", timeout=20000)
    pg.wait_for_timeout(3500)
    check(pg.locator('.mk-live .mk-turn').count() == 1 and pg.locator('#mk-agent .mk-agent-st').inner_text() == 'Paused. Your turn.', f'{name}: the turn finishes, then "Paused. Your turn."')
    tr = pg.evaluate(TRACE)
    check(not tr['mock'] and tr['empty'] and tr['judge'], f'{name}: "✋ Your turn" shows the judge panel in the Trace tab ({tr})')
    pg.locator(CTA).click()
    pg.wait_for_function("() => document.getElementById('runs').classList.contains('mock-view')", timeout=5000)
    check(pg.evaluate(TRACE)['mock'], f'{name}: resuming, the Trace tab follows the run again')
    pg.wait_for_function("() => document.querySelectorAll('.mk-live .mk-turn').length === 2", timeout=8000)
    check(pg.locator('.mk-live').count() == 1, f'{name}: the card again plays on in the same run card')
    check(not errs, f'{name}: no page errors {errs[:3]}')
    ctx.close()

def run_clock_to_end(pg):
    for _ in range(240):
        pg.clock.run_for(500)
        if pg.locator('.mk-live .mk-endcard').count(): return

def fallback(b, base, name, vw, vh, scenario, label):
    errs.clear()
    ctx, pg = page(b, vw, vh, scenario)
    pg.clock.install()
    pg.goto(base + '#/'); pg.wait_for_selector(READY)
    pg.locator(CTA).click()
    pg.wait_for_selector('.mk-live[data-mode="recorded"]', timeout=8000)
    check(pg.locator('.mk-live .mk-mode').inner_text() == 'Recorded' and pg.locator('.mk-live .mk-sub').inner_text() == label, f'{name}: labeled "{label}"')
    check(norm(pg.locator('.mk-live .mk-title').inner_text()) == 'Recorded agent eval' and pg.locator('.mk-live').get_attribute('aria-label').startswith('Recorded agent eval: '),
          f'{name}: the card is a "Recorded agent eval", never called live')
    check(norm(pg.locator(CTA + ' .eval-cta-sub').text_content()) == label and pg.locator(CTA).count() == 1,
          f'{name}: the card\'s sub-line reads "{label}" ({norm(pg.locator(CTA + " .eval-cta-sub").text_content())})')
    check(pg.locator('#mk-agent .mk-agent-mode').inner_text() == 'Recorded', f'{name}: the same agent panel, badged "Recorded"')
    seen, traced = set(), set()
    for _ in range(240):
        pg.clock.run_for(500)
        seen.add(pg.locator('#mk-agent .mk-agent-st').inner_text())
        tr = pg.evaluate(TRACE)
        if tr['mock'] and tr['mode'] == 'recorded' and tr['visible'] == 1: traced.add((tr['q'], len(tr['steps']) > 1))
        if pg.locator('.mk-live .mk-endcard').count(): break
    check({q for q, steps in traced if steps} == {t['question'] for t in TAKE['turns']}, f'{name}: the Trace tab replays each recorded turn\'s own steps as it plays ({len(traced)})')
    check(pg.evaluate(TRACE)['empty'], f'{name}: and shows the judge panel again at the end')
    check(pg.get_by_role('button', name=CTA_TITLE, exact=True).count() == 1 and pg.evaluate(PILL) and norm(pg.locator(CTA + ' .eval-cta-sub').text_content()) == label,
          f'{name}: the pill in the chips\' row, its description still "{label}" ({norm(pg.locator(CTA + " .eval-cta-sub").text_content())})')
    check(pg.locator('.mk-live .mk-endcard').count() == 1, f'{name}: the recorded take plays to its end card, by itself')
    check({'Asking…', "Peter's AI answering…", 'Judge checking…', 'Scoring against goal…'} <= seen, f'{name}: through the same steps at recorded timings ({sorted(seen)[:6]})')
    n = len(TAKE['turns'])
    check(pg.locator('.mk-live .mk-turn').count() == n and pg.locator('.mk-live .mk-a .mk-pill').count() == n, f'{name}: all {n} recorded turns, each with its pill')
    end = pg.locator('.mk-live .mk-endcard')
    check(end.locator('h4').inner_text() == 'All 3 questions answered', f'{name}: the reviewed verdict')
    ev = norm(end.locator('.mk-eval').text_content())
    check('Recorded time' in ev and 'Cost $0.02' in ev and 'Escapes' not in ev, f'{name}: recorded time and cost ({ev})')
    check(label in end.locator('.mk-trust').inner_text(), f'{name}: the end card says it was recorded')
    check(not asks() and not calls('/api/mock/next') and not calls('/api/mock/check'), f'{name}: no live call after the refusal')
    check(pg.locator('.mk-live .fb').count() == 0 and pg.locator('.mk-live .mk-disagree').count() == 0 and pg.locator('.mk-live .mk-verdict').count() == 0,
          f'{name}: a recorded take\'s turns get no thumbs, verdict tags beyond "Missed" or "Disagree?"')
    o = pg.evaluate(OVERFLOW)
    check(not o['wide'] and not o['bad'], f'{name}: nothing runs past the screen edge ({o})')
    # The pill keeps the fallback: capped or off, it plays the recorded take again, labeled.
    starts = len(calls('/api/mock/start'))
    pg.locator(CTA).click()
    for _ in range(40):
        pg.clock.run_for(250)
        if len(calls('/api/mock/start')) > starts and pg.locator('.mk-live[data-mode="recorded"] .mk-turn').count() and not pg.locator('.mk-live .mk-endcard').count(): break
    check(len(calls('/api/mock/start')) == starts + 1 and pg.locator('.mk-live[data-mode="recorded"]').last.locator('.mk-sub').inner_text() == label,
          f'{name}: the pill starts it again, and again it plays the recorded take labeled "{label}"')
    if vw == 390:
        shot(pg, f't-fallback-{scenario}-390.png')
        pg.evaluate("() => scrollTo(0, document.querySelector('.ask-top').getBoundingClientRect().top + scrollY - 8)")
        pg.clock.run_for(500)
        shot(pg, 't1-fallback-390.png')
    check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def reduced(b, base, name, vw, vh):
    errs.clear()
    ctx, pg = page(b, vw, vh, reduced=True)
    pg.goto(base + '#/'); pg.wait_for_selector(READY)
    pg.evaluate("() => { window.__typing = 0; new MutationObserver(() => { if (document.querySelector('.mk-turn.is-typing')) window.__typing++; }).observe(document.body, { subtree: true, childList: true, attributes: true }); }")
    pg.locator(CTA).click()
    pg.wait_for_selector('.mk-live .mk-endcard', timeout=90000)
    check(pg.evaluate('window.__typing') == 0, f'{name}: reduced motion: no typing effect')
    check(pg.locator('.mk-live .mk-turn').count() == 3 and pg.locator('.mk-live .mk-step').count() == 0, f'{name}: and still auto-advances to the end, no "Next turn"')
    check(not errs, f'{name}: no page errors {errs[:3]}')
    ctx.close()

def chaos(b, base, name, vw, vh):
    errs.clear()
    ctx, pg = page(b, vw, vh, 'fail')
    pg.goto(base + '#/'); pg.wait_for_selector(READY)
    pg.locator(CTA).click()
    pg.wait_for_selector('.mk-live .mk-endcard', timeout=60000)
    end = pg.locator('.mk-live .mk-endcard')
    check(end.locator('h4').inner_text() == "This run stopped: Peter's AI hit an error.", f'{name}: a clean "This run stopped: <reason>" end card ({end.locator("h4").inner_text()})')
    check(pg.locator('.mk-live .mk-turn').count() == 1 and pg.locator('.mk-live .mk-a .thinking').count() == 0, f'{name}: nothing half-shown: the unfinished turn is gone')
    check(end.locator('.mk-jt.is-fail').count() == 1, f'{name}: the failed turn has no judge pass')
    check(pg.locator('#runs .run.mock-turn').count() == 1 and pg.evaluate(TRACE)['empty'], f'{name}: the unfinished turn\'s trace is gone too, and the Trace tab shows the judge panel')
    check(pg.evaluate(STATES) == ['answered', 'not_asked', 'not_asked'], f'{name}: the checklist rests ({pg.evaluate(STATES)})')
    check(not errs, f'{name}: no page errors {errs[:3]}')
    ctx.close()

def wide_font(b, base, name, vw, vh):
    """With a wider font stack the live card's row stays one line inside the screen (44 px targets, names kept), and the
    panel and the end card stay inside it."""
    errs.clear()
    ctx, pg = page(b, vw, vh, 'hourly')
    def css(r):
        resp = r.fetch(); r.fulfill(response=resp, body=resp.text() + WIDE_FONT_CSS)
    pg.route('**/styles.css*', css)
    pg.clock.install()
    pg.goto(base + '#/'); pg.wait_for_selector(READY)
    check('Verdana' in pg.evaluate("getComputedStyle(document.querySelector('#eval-cta')).fontFamily"), f'{name}: the wider font stack applies')
    pg.locator(CTA).click()
    pg.wait_for_selector('.mk-live[data-mode="recorded"]', timeout=8000)
    for step in ('at the start', 'at the end card'):
        if step == 'at the end card': run_clock_to_end(pg)
        r = pg.evaluate(BAR)
        check(r['over'] <= 0 and r['inside'] and r['h'] <= 48.5 and r['t'], f'{name}: {step}: the row fits one line with 44 px targets ({r})')
        bar = pg.locator('.mk-live .mk-bar')
        names = [bar.get_by_role('button', name='✋ Your turn', exact=True).count(), bar.get_by_role('button', name='Recorded agent eval', exact=True).count()]
        check(names == [1, 1], f'{name}: {step}: the controls keep their names ({names})')
        o = pg.evaluate(OVERFLOW)
        check(not o['wide'] and not o['bad'], f'{name}: {step}: nothing runs past the screen edge ({o})')
    check(not errs, f'{name}: no page errors or CSP violations {errs[:3]}')
    ctx.close()

def keys(b, base, name, vw, vh):
    """The whole card is one button: Enter and Space on it start a live run."""
    errs.clear()
    for key, label in (('Enter', 'Enter'), (' ', 'Space')):
        ctx, pg = page(b, vw, vh)
        pg.goto(base + '#/'); pg.wait_for_selector(READY)
        pg.locator('#q').focus()
        for _ in range(24):
            pg.keyboard.press('Tab')
            if pg.evaluate("document.activeElement.id") == 'eval-cta': break
        check(pg.evaluate("document.activeElement.id") == 'eval-cta', f'{name}: Tab from the Ask box reaches the card')
        pg.keyboard.press(key)
        pg.wait_for_selector('.mk-live[data-mode="live"]', timeout=8000)
        check(pg.locator('.mk-live').count() == 1 and len(calls('/api/mock/start')) == 1, f'{name}: {label} on the card starts a live run')
        ctx.close()
    check(not errs, f'{name}: no page errors {errs[:3]}')

def lab(b, base, name, vw, vh):
    errs.clear()
    ctx, pg = page(b, vw, vh)
    pg.goto(base + '#/lab'); pg.wait_for_selector('#mock-live-lab .mk-live-lab', timeout=8000)
    t = norm(pg.locator('#mock-live-lab').text_content())
    check('Live agent evals' in t and '17 of 20 runs (85%, 95% CI 64–95%)' in t and 'Escapes 0 of 61' in t and '58 of 63 turns' in t, f'{name}: the Lab card: the same aggregates ({t[:160]})')
    rows = pg.locator('#mock-live-lab .mk-runs tbody tr')
    check(rows.count() == 20, f'{name}: the last 20 runs ({rows.count()})')
    r0 = STATS['last'][0]
    outcome = 'All 3 answered' if r0['outcome'] == 'all_answered' else f"{r0['answered']} of 3 answered"
    want = f"{r0['date']} {outcome} {r0['turns']}"
    heads = [norm(x) for x in pg.locator('#mock-live-lab .mk-runs thead th').all_text_contents()]
    goal = norm(pg.locator('#mock-live-lab .mk-runs-goal').text_content()) if pg.locator('#mock-live-lab .mk-runs-goal').count() == 1 else ''
    check(goal == f"Goal for every run: {TAKE['goal']}" and heads == ['Date', 'Outcome', 'Turns'], f'{name}: every run had one goal, said once above the table, with no Goal column ({goal!r}, {heads})')
    check(norm(rows.first.inner_text()) == want, f'{name}: date, outcome, turns; no text ({norm(rows.first.inner_text())})')
    hs = [round(r.bounding_box()['height']) for r in rows.all()]
    check(max(hs) < 40, f'{name}: every run is one short row ({max(hs)} px at most)')
    check(pg.locator('#mock-live-lab-h').text_content() == 'Live agent evals' and pg.locator('#mock-lab-h').text_content() == 'Recorded agent evals', f'{name}: the Lab\'s "Live agent evals" and "Recorded agent evals" cards')
    line = norm(pg.locator('#mock-live-lab .mk-disputes').text_content())
    check(line.startswith('Visitors disagreed with the goal checker on 3 of 63 verdicts.') and 'CI' not in line, f'{name}: the disputes line, no interval below 10 disputes ({line[:90]})')
    if SHOTS:
        pg.wait_for_selector('#mock-lab .mk-lab')
        pg.set_viewport_size({'width': vw, 'height': 1900}); pg.wait_for_timeout(300)
        pg.evaluate("() => { const v = document.querySelector('#view-lab'), s = document.getElementById('mock-live-lab'); v.scrollTop += s.getBoundingClientRect().top - v.getBoundingClientRect().top - 8; }"); pg.wait_for_timeout(200)
        shot(pg, 't1-lab-1440.png')
    check(not errs, f'{name}: no page errors {errs[:3]}')
    ctx.close()
    # From 10 disputes the line carries its Wilson interval.
    STATS['disputes'] = {'k': 12, 'n': 63, 'p': 0.1905, 'lo': 0.1124, 'hi': 0.3036}
    try:
        ctx, pg = page(b, vw, vh)
        pg.goto(base + '#/lab'); pg.wait_for_selector('#mock-live-lab .mk-disputes', timeout=8000)
        line = norm(pg.locator('#mock-live-lab .mk-disputes').text_content())
        check(line.startswith('Visitors disagreed with the goal checker on 12 of 63 verdicts (19%, 95% CI 11–30%).'), f'{name}: from 10 disputes, with its 95% CI ({line[:100]})')
        pg.evaluate("() => { const v = document.querySelector('#view-lab'), s = document.getElementById('mock-live-lab'); v.scrollTop += s.getBoundingClientRect().top - v.getBoundingClientRect().top - 8; }"); pg.wait_for_timeout(300)
        shot(pg, 'x-lab-disputes-1440.png')
        ctx.close()
    finally:
        STATS['disputes'] = {'k': 3, 'n': 63, 'p': 0.0476, 'lo': 0.0163, 'hi': 0.1313}
    # Runs with different goals keep the Goal column, and there's no one-goal line.
    saved = STATS['last']
    STATS['last'] = [dict(r, goal='other-goal') if i == 1 else r for i, r in enumerate(saved)]
    try:
        ctx, pg = page(b, vw, vh)
        pg.goto(base + '#/lab'); pg.wait_for_selector('#mock-live-lab .mk-runs', timeout=8000)
        heads = [norm(x) for x in pg.locator('#mock-live-lab .mk-runs thead th').all_text_contents()]
        check(heads == ['Date', 'Goal', 'Outcome', 'Turns'] and pg.locator('#mock-live-lab .mk-runs-goal').count() == 0,
              f'{name}: runs with different goals keep a Goal column ({heads})')
        ctx.close()
    finally:
        STATS['last'] = saved

srv, base = serve()
ONLY = os.environ.get('MOCK_ONLY')   # run only the passes whose name contains this (e.g. "wide font"), for quick local checks
def run(fn, name, *a):
    if not ONLY or ONLY in name: fn(b, base, name, *a)
with sync_playwright() as p:
    b = p.chromium.launch()
    run(live_run, '1440 live', 1440, 900)
    run(live_run, '390 live', 390, 844)
    run(your_turn, '1440 your turn', 1440, 900)
    run(keys, '1440 keyboard', 1440, 900)
    run(fallback, '1440 hourly cap', 1440, 900, 'hourly', 'Recorded run · live runs resume in about 25 min')
    run(fallback, '390 daily cap', 390, 844, 'daily', 'Recorded run · live runs resume tomorrow')
    run(fallback, '1440 switched off', 1440, 900, 'off', 'Recorded run · live runs resume tomorrow')
    run(reduced, '390 reduced', 390, 844)
    run(chaos, '1440 chaos', 1440, 900)
    run(lab, '1440 lab', 1440, 900)
    run(lab, '390 lab', 390, 844)
    for name, vw, vh in [('1440 wide font', 1440, 900), ('390 wide font', 390, 844), ('320 wide font', 320, 640)]:
        run(wide_font, name, vw, vh)
    b.close()
srv.shutdown()
print(f'{len(failures)} failed' if failures else 'all passed')
sys.exit(1 if failures else 0)
