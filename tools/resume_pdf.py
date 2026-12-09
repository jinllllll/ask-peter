"""Prints the PDF résumé (resume.pdf) into a built site folder, from data/resume_pdf.md (the approved text, verbatim).

The layout follows Peter's own résumé, not the web Résumé page: the name centered (Bebas Neue, the site's font file),
the contact line, a bold title line and the summary; section headers in small caps over a thin rule; an accent navy on
the section headers, the employer and team lines and the links only; dates right-aligned; bullets led by a bold phrase.
US Letter, 0.6 in margins, body 10.5 pt. Chromium (Playwright) prints the page as a tagged PDF with real, selectable
text and link annotations; the document's Title and Author are then set in a standard incremental update.
Nothing listens on a port: the page and the font come from the folder under a made-up origin, and /api/* gets a 503.
The address joins the contact line only while js/config.js has DIRECT_EMAIL_LIVE on (read from the built folder's
config.js, so the source never holds it as one string).

Fails unless the PDF is at most 2 pages, page 2 (if any) is at least a quarter full, and every line of the source text
is in the PDF's text. If the text runs a little long on a machine with wider fonts, it is scaled down in small steps.

    python tools/resume_pdf.py <site-folder> [--out <file>]

The deploy (deploy/deploy-swa.ps1) and the CI e2e job run it after tools/build_dist.mjs and tools/stamp_dist.mjs, then
`node tools/build_dist.mjs --verify` checks it's there. resume.pdf is never committed (.gitignore).
"""
import html, io, json, os, re, sys, zlib
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SOURCE = os.path.join(ROOT, 'data', 'resume_pdf.md')
ORIGIN = 'http://resume.build'
PAGE = '/__resume_pdf.html'
MARGIN = {'top': '0.6in', 'bottom': '0.6in', 'left': '0.6in', 'right': '0.6in'}
CONTENT_PX = (11 - 1.2) * 96          # one page's printable height in CSS px
SCALES = (1, 0.98, 0.96)
MIN_LAST_PAGE = 0.25                  # page 2, when there is one, is at least this full
TITLE = 'Peter Jin (Peng Jin) – Résumé'
AUTHOR = 'Peter Jin'
ACCENT = '#1F3864'
LINKS = {'peterjin.dev': 'https://peterjin.dev/', 'linkedin.com/in/peter-jin-410a00200': 'https://www.linkedin.com/in/peter-jin-410a00200/',
         'github.com/jinllllll': 'https://github.com/jinllllll'}
TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml',
         '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.txt': 'text/plain'}
DATES = re.compile(r'^(.*?) · ((?:[A-Z][a-z]{2} )?\d{4} – (?:Present|(?:[A-Z][a-z]{2} )?\d{4}))$')


def page_count(pdf):
    """Pages in a PDF: pypdf if it's installed, else the /Type /Page objects (Chromium writes one per page)."""
    try:
        from pypdf import PdfReader
        return len(PdfReader(io.BytesIO(pdf)).pages)
    except ImportError:
        return len(re.findall(rb'/Type\s*/Page(?![a-zA-Z])', pdf))


def pdf_text(pdf):
    """The PDF's text: pypdf if it's installed, else a small reader for what Chromium writes (Type0 fonts with a
    ToUnicode map, hex glyph strings). Word spacing may differ between the two; compare with whitespace removed."""
    try:
        from pypdf import PdfReader
        return '\n'.join(p.extract_text() or '' for p in PdfReader(io.BytesIO(pdf)).pages)
    except ImportError:
        pass
    objs = {}
    ints = {k: int(v) for k, v in re.findall(rb'(\d+) 0 obj\s*(\d+)\s*endobj', pdf)}
    for m in re.finditer(rb'(\d+) 0 obj(.*?)endobj', pdf, re.S):
        body = m.group(2)
        s = re.search(rb'stream\r?\n', body)
        data = b''
        if s:
            # The stream's bytes by its /Length (direct or an indirect integer), read from the file itself: binary
            # data may hold "endstream"/"endobj"-like bytes or end in a CR.
            ln = re.search(rb'/Length\s+(\d+)(\s+0\s+R)?', body[:s.start()])
            n = (ints.get(ln.group(1)) if ln.group(2) else int(ln.group(1))) if ln else None
            start = m.start(2) + s.end()
            data = pdf[start:start + n] if n is not None else re.search(rb'(.*?)\r?\nendstream', pdf[start:], re.S).group(1)
            if b'/FlateDecode' in body[:s.start()]:
                data = zlib.decompressobj().decompress(data)
        objs[m.group(1).decode()] = (body[:s.start()] if s else body, data)

    def cmap(num):
        out, text = {}, objs.get(num, (b'', b''))[1].decode('latin-1')
        for block in re.findall(r'beginbfchar(.*?)endbfchar', text, re.S):
            for src, dst in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
                out[int(src, 16)] = bytes.fromhex(dst).decode('utf-16-be', 'replace')
        for block in re.findall(r'beginbfrange(.*?)endbfrange', text, re.S):
            for lo, hi, dst in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
                base = int(dst, 16)
                for k in range(int(lo, 16), int(hi, 16) + 1):
                    out[k] = chr(base + k - int(lo, 16))
        return out

    text = []
    for num, (d, _) in objs.items():
        if not re.search(rb'/Type\s*/Page(?![a-zA-Z])', d):
            continue
        fonts = {}
        fd = re.search(rb'/Font\s*<<(.*?)>>', d, re.S)
        for name, ref in re.findall(rb'/(\w+)\s+(\d+) 0 R', fd.group(1) if fd else b''):
            tu = re.search(rb'/ToUnicode\s+(\d+) 0 R', objs.get(ref.decode(), (b'', b''))[0])
            fonts[name.decode()] = cmap(tu.group(1).decode()) if tu else {}
        refs = re.search(rb'/Contents\s+(?:\[(.*?)\]|(\d+) 0 R)', d, re.S)
        streams = re.findall(rb'(\d+) 0 R', refs.group(1)) if refs and refs.group(1) else [refs.group(2)] if refs else []
        for ref in streams:
            cur = {}
            for tok in re.finditer(rb'/(\w+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f\s]*)>|\b(Td|TD|T\*|Tm|ET)\b', objs.get(ref.decode(), (b'', b''))[1]):
                if tok.group(1):
                    cur = fonts.get(tok.group(1).decode(), {})
                elif tok.group(2) is not None:
                    h = re.sub(rb'\s', b'', tok.group(2)).decode()
                    text.append(''.join(cur.get(int(h[i:i + 4], 16), '') for i in range(0, len(h) - 3, 4)))
                else:
                    text.append(' ')
    return ''.join(text)


def squash(s):
    return re.sub(r'\s+', '', s)


def serve(page, root, overrides=None):
    """Answers the page's requests from the folder. overrides maps a path suffix to a function that rewrites that text file."""
    root = os.path.abspath(root)
    csp = ''
    cfg = os.path.join(root, 'staticwebapp.config.json')
    if os.path.isfile(cfg):
        csp = json.load(open(cfg, encoding='utf-8')).get('globalHeaders', {}).get('Content-Security-Policy', '').replace('; upgrade-insecure-requests', '')

    def handle(route):
        path = unquote(urlparse(route.request.url).path)
        if path.startswith('/api/'):
            return route.fulfill(status=503, content_type='application/json', body='{}')
        rel = path.lstrip('/') or 'index.html'
        f = os.path.abspath(os.path.join(root, rel))
        if not f.startswith(root + os.sep) or not os.path.isfile(f):
            return route.fulfill(status=404, body='')
        body = open(f, 'rb').read()
        for suffix, fn in (overrides or {}).items():
            if rel.endswith(suffix):
                body = fn(body.decode('utf-8')).encode('utf-8')
        headers = {'Content-Security-Policy': csp} if csp else {}
        route.fulfill(status=200, headers=headers, content_type=TYPES.get(os.path.splitext(f)[1].lower(), 'application/octet-stream'), body=body)
    page.route(ORIGIN + '/**', handle)


def strip_marks(s):
    """The source text as it reads in the PDF: no ** or _ markers."""
    return re.sub(r'(?<!\w)_(.+?)_(?!\w)', r'\1', s.replace('**', ''))


def inline(s):
    s = html.escape(s, quote=False)
    s = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', s)
    return re.sub(r'(?<!\w)_(.+?)_(?!\w)', r'<em>\1</em>', s)


def parse(text):
    """data/resume_pdf.md as (head, sections). head: Name, Contact, Title, Summary. Each section: its title and blocks,
    each block (kind, text, date) with kind employer (###), role (the line under an employer), team (####), context
    (an _italic_ line), item (- ...; an indented line under it continues it) or line."""
    text = re.sub(r'<!--.*?-->', '', text, flags=re.S)
    head, sections = {}, []
    for raw in text.splitlines():
        line = raw.rstrip()
        if not line.strip():
            continue
        m = re.match(r'^(Name|Contact|Title|Summary): (.+)$', line)
        if m and not sections:
            head[m.group(1)] = m.group(2)
            continue
        if line.startswith('## '):
            sections.append({'title': line[3:].strip(), 'blocks': []})
            continue
        if not sections:
            raise SystemExit(f'resume_pdf: unexpected line before the first section in {os.path.relpath(SOURCE, ROOT)}')
        blocks = sections[-1]['blocks']
        dated = lambda s: (DATES.match(s).groups() if DATES.match(s) else (s, None))
        if line.startswith('#### '):
            blocks.append({'kind': 'team', 'text': dated(line[5:])[0], 'date': dated(line[5:])[1]})
        elif line.startswith('### '):
            blocks.append({'kind': 'employer', 'text': dated(line[4:])[0], 'date': dated(line[4:])[1]})
        elif line.startswith('- '):
            blocks.append({'kind': 'item', 'text': dated(line[2:])[0], 'date': dated(line[2:])[1], 'more': []})
        elif raw.startswith('  ') and blocks and blocks[-1]['kind'] == 'item':
            blocks[-1]['more'].append(line.strip())
        elif re.fullmatch(r'_(.+)_', line.strip()):
            blocks.append({'kind': 'context', 'text': line.strip()[1:-1], 'date': None})
        else:
            kind = 'role' if blocks and blocks[-1]['kind'] == 'employer' else 'line'
            blocks.append({'kind': kind, 'text': line.strip(), 'date': None})
    missing = [k for k in ('Name', 'Contact', 'Title', 'Summary') if k not in head]
    if missing or not sections:
        raise SystemExit(f'resume_pdf: {os.path.relpath(SOURCE, ROOT)} lacks {missing or "sections"}')
    return head, sections


def expected(head, sections):
    """Every piece of source text the PDF must hold (compared case-insensitively, whitespace removed)."""
    out = [head['Name'], head['Title'], head['Summary'], *head['Contact'].split(' · ')]
    for s in sections:
        out.append(s['title'])
        for b in s['blocks']:
            out += [strip_marks(b['text']), *(b['date'] and [b['date']] or []), *map(strip_marks, b.get('more', []))]
    return out


def name_html(name):
    """The name in Bebas; a trailing (alternate name) in the body font, smaller and grey, on the same baseline."""
    m = re.fullmatch(r'(.*?)\s*(\([^)]*\))', name)
    return f'{html.escape(m.group(1))}<span class="alt">{html.escape(m.group(2))}</span>' if m else html.escape(name)


def to_html(head, sections):
    contact = []
    for i, part in enumerate(head['Contact'].split(' · ')):
        item = f'<a href="{LINKS[part]}">{html.escape(part)}</a>' if part in LINKS else html.escape(part)
        contact.append(item + ('<span id="mail"></span>' if i == 0 else ''))
    row = lambda cls, b: (f'<div class="row {cls}"><span>{inline(b["text"])}</span>'
                          + (f'<span class="date">{html.escape(b["date"])}</span>' if b['date'] else '') + '</div>')
    body = []
    for s in sections:
        body.append(f'<section><h2>{html.escape(s["title"].title())}</h2>')
        open_list = False
        for b in s['blocks']:
            if b['kind'] != 'item' and open_list:
                body.append('</ul>'); open_list = False
            if b['kind'] == 'employer':
                body.append(row('employer', b))
            elif b['kind'] == 'team':
                body.append(row('team', b))
            elif b['kind'] == 'role':
                body.append(f'<div class="role">{inline(b["text"])}</div>')
            elif b['kind'] == 'context':
                body.append(f'<div class="context">{inline(b["text"])}</div>')
            elif b['kind'] == 'line':
                body.append(f'<p class="line">{inline(b["text"])}</p>')
            else:
                if not open_list:
                    body.append('<ul>'); open_list = True
                more = ''.join(f'<div class="more">{inline(m)}</div>' for m in b['more'])
                body.append(f'<li class="dated">{row("", b)}{more}</li>' if b['date'] else f'<li>{inline(b["text"])}{more}</li>')
        if open_list:
            body.append('</ul>')
        body.append('</section>')
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{html.escape(TITLE)}</title><style>
@font-face {{ font-family: "Bebas Neue"; font-weight: 400; src: url("/fonts/BebasNeue-Regular-latin.woff2") format("woff2"); }}
html {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
body {{ margin: 0; font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; font-size: 10.5pt; line-height: 1.25; color: #1a1a1a;
        font-variant-ligatures: none; font-feature-settings: "liga" 0, "clig" 0, "dlig" 0; }}
a {{ color: {ACCENT}; text-decoration: none; }}
p {{ margin: 0; }}
.name {{ font-family: "Bebas Neue", sans-serif; font-weight: 400; font-size: 27pt; line-height: 1; letter-spacing: .07em; text-align: center; margin: 0 0 4pt; color: #1a1a1a; }}
.name .alt {{ font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; font-size: 11pt; letter-spacing: 0; color: #6b6b6b; margin-left: .25em; }}
.contact {{ text-align: center; font-size: 10pt; margin-bottom: 6pt; }}
.title {{ text-align: center; font-weight: 700; font-size: 11pt; margin-bottom: 5pt; }}
h2 {{ font-variant: small-caps; font-size: 12.5pt; font-weight: 700; letter-spacing: .05em; color: {ACCENT}; border-bottom: .75pt solid {ACCENT};
      margin: 10pt 0 4pt; padding-bottom: 1pt; line-height: 1.1; break-after: avoid; }}
.row {{ display: flex; justify-content: space-between; align-items: baseline; gap: 12pt; }}
.date {{ flex: none; white-space: nowrap; font-weight: 400; color: #1a1a1a; }}
.employer {{ font-weight: 700; font-size: 11pt; color: {ACCENT}; margin-top: 5pt; break-after: avoid; }}
.role {{ font-weight: 700; margin-bottom: 1pt; break-after: avoid; }}
.team {{ font-weight: 700; color: {ACCENT}; margin-top: 6pt; break-after: avoid; }}
.context {{ font-style: italic; color: #333; break-after: avoid; }}
ul {{ margin: 2pt 0 0; padding-left: 13pt; }}
li {{ margin: 0 0 2pt; break-inside: avoid; }}
li.dated {{ list-style: none; margin-left: -13pt; }}
li.dated .row span:first-child {{ font-weight: 400; }}
.more {{ color: #333; }}
</style></head><body>
<header><h1 class="name">{name_html(head['Name'])}</h1>
<p class="contact">{' · '.join(contact)}</p>
<p class="title">{inline(head['Title'])}</p>
<p class="summary">{inline(head['Summary'])}</p></header>
{''.join(body)}
<script type="module">
import {{ DIRECT_EMAIL_LIVE, directEmail }} from '/js/config.js';
if (DIRECT_EMAIL_LIVE) {{
  const a = document.createElement('a');
  a.href = 'mailto:' + directEmail();
  a.textContent = directEmail();
  document.getElementById('mail').append(' · ', a);
}}
window.__ready = true;
</script></body></html>"""


def _pdf_string(s):
    return '<FEFF' + s.encode('utf-16-be').hex().upper() + '>'


def set_info(pdf, title=TITLE, author=AUTHOR):
    """Appends a standard incremental update whose /Info dictionary has the title and author (Chromium sets neither
    the author nor a title of our choosing). Earlier objects are untouched; readers take the newest trailer."""
    starts = re.findall(rb'startxref\s+(\d+)\s+%%EOF', pdf)
    trailers = re.findall(rb'trailer\s*<<(.*?)>>\s*startxref', pdf, re.S)
    if not starts or not trailers:
        raise SystemExit('resume_pdf: unexpected PDF structure (no classic trailer); cannot set the title and author')
    t = trailers[-1]
    size = int(re.search(rb'/Size\s+(\d+)', t).group(1))
    root = re.search(rb'/Root\s+(\d+\s+\d+\s+R)', t).group(1).decode()
    ident = re.search(rb'/ID\s*(\[.*?\])', t, re.S)
    out = pdf if pdf.endswith(b'\n') else pdf + b'\n'
    obj_at = len(out)
    out += f'{size} 0 obj\n<< /Title {_pdf_string(title)} /Author {_pdf_string(author)} >>\nendobj\n'.encode()
    xref_at = len(out)
    out += f'xref\n{size} 1\n{obj_at:010d} 00000 n \n'.encode()
    out += (f'trailer\n<< /Size {size + 1} /Root {root} /Info {size} 0 R /Prev {int(starts[-1])}'
            + (' /ID ' + ident.group(1).decode('latin-1') if ident else '') + f' >>\nstartxref\n{xref_at}\n%%EOF\n').encode('latin-1')
    return out


def pdf_info(pdf):
    """The newest trailer's /Info entries (text strings decoded), e.g. {'Title': ..., 'Author': ...}."""
    t = re.findall(rb'trailer\s*<<(.*?)>>\s*startxref', pdf, re.S)
    ref = re.search(rb'/Info\s+(\d+)\s+0\s+R', t[-1]) if t else None
    objs = re.findall(rb'(?:^|\s)' + ref.group(1) + rb' 0 obj\s*<<(.*?)>>\s*endobj', pdf, re.S) if ref else []
    out = {}
    for key, hexs, lit in re.findall(rb'/(\w+)\s*(?:<([0-9A-Fa-f]+)>|\(([^)]*)\))', objs[-1] if objs else b''):
        if hexs:
            b = bytes.fromhex(hexs.decode())
            out[key.decode()] = b[2:].decode('utf-16-be') if b[:2] == b'\xfe\xff' else b.decode('latin-1')
        else:
            out[key.decode()] = lit.decode('latin-1')
    return out


def link_uris(pdf):
    """The link annotations' targets."""
    return sorted({u.decode('latin-1') for u in re.findall(rb'/URI\s*\(([^)]*)\)', pdf)})


def render(root, overrides=None, source=SOURCE):
    """Prints the résumé from the source text. Returns (pdf bytes, info about what was printed)."""
    head, sections = parse(open(source, encoding='utf-8').read())
    doc = to_html(head, sections)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            page = browser.new_page(viewport={'width': round(7.3 * 96), 'height': 1000})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            serve(page, root, overrides)
            page.route(ORIGIN + PAGE, lambda r: r.fulfill(status=200, content_type='text/html', body=doc))
            page.emulate_media(media='print')
            page.goto(ORIGIN + PAGE)
            page.wait_for_function('window.__ready === true', timeout=30000)
            info = page.evaluate("""async () => {
              await document.fonts.ready;
              return { height: document.body.getBoundingClientRect().height, email: !!document.querySelector('#mail a'),
                       text: document.body.innerText, fonts: document.fonts.check('28pt "Bebas Neue"') };
            }""")
            if errors:
                raise SystemExit(f'resume_pdf: page errors: {errors[:3]}')
            if not info['fonts']:
                raise SystemExit('resume_pdf: Bebas Neue did not load from fonts/ in the site folder')
            for scale in SCALES:
                pdf = page.pdf(format='Letter', margin=MARGIN, print_background=True, scale=scale, tagged=True)
                pages = page_count(pdf)
                if pages <= 2:
                    break
            else:
                raise SystemExit(f'resume_pdf: the résumé runs to {pages} pages even at {int(SCALES[-1] * 100)}%: shorten {os.path.relpath(SOURCE, ROOT)}')
            fill = info['height'] * scale / CONTENT_PX - (pages - 1)
            if pages == 2 and fill < MIN_LAST_PAGE:
                raise SystemExit(f'resume_pdf: page 2 is only about {fill:.0%} full; tighten the layout so the résumé fits one page or fills more of two')
            return set_info(pdf), {**info, 'scale': scale, 'pages': pages, 'fill': fill, 'name': head['Name'], 'expected': expected(head, sections)}
        finally:
            browser.close()


def main(argv):
    args = list(argv)
    out = None
    if '--out' in args:
        i = args.index('--out')
        out = args[i + 1]
        del args[i:i + 2]
    if len(args) != 1 or not os.path.isfile(os.path.join(args[0], 'index.html')):
        raise SystemExit('usage: python tools/resume_pdf.py <built-site-folder> [--out <file>]')
    pdf, info = render(args[0])
    text = squash(pdf_text(pdf)).lower()
    missing = [s for s in info['expected'] if squash(s).lower() not in text]
    if missing:
        raise SystemExit(f'resume_pdf: {len(missing)} source lines are missing from the PDF text, e.g. {missing[0][:60]!r}')
    if not set(LINKS.values()) <= set(link_uris(pdf)):
        raise SystemExit(f'resume_pdf: the PDF lacks a link annotation for {sorted(set(LINKS.values()) - set(link_uris(pdf)))}')
    out = out or os.path.join(args[0], 'resume.pdf')
    with open(out, 'wb') as f:
        f.write(pdf)
    print(f'wrote {out}: {info["pages"]} page{"s" if info["pages"] > 1 else ""}'
          + (f' (page 2 about {info["fill"]:.0%} full)' if info['pages'] == 2 else '')
          + f', {len(pdf) / 1024:.0f} KB, scale {info["scale"]:.0%}, {len(info["expected"])} source lines present')


if __name__ == '__main__':
    main(sys.argv[1:])
