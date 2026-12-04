"""Saves the Résumé page's one-page print layout as resume.pdf in a built site folder.

Opens the built site's #/resume in Chromium (Playwright) with print media, waits for the print layout (.rp in
js/resume.js: data/resume.json as data/resume_view.json presents it, so the same top projects and wording as the page)
and its fonts, and prints it to a US Letter PDF. Nothing listens on a port: requests to the page's made-up origin are
answered from the folder with the production CSP, and /api/* gets a 503 (the résumé needs no API).
Fails unless the PDF is exactly one page and holds the name and every top-project title. If the layout runs a little
long on a machine with wider fonts, it is scaled down in small steps (to 84% at most) before failing.

    python tools/resume_pdf.py <site-folder> [--out <file>]

The deploy (deploy/deploy-swa.ps1) and the CI e2e job run it after tools/build_dist.mjs and tools/stamp_dist.mjs, then
`node tools/build_dist.mjs --verify` checks it's there. resume.pdf is never committed (.gitignore).
"""
import io, json, os, re, sys, zlib
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright

ORIGIN = 'http://resume.build'
MARGIN = {'top': '0.5in', 'bottom': '0.5in', 'left': '0.55in', 'right': '0.55in'}   # the same as @page in styles.css
SCALES = (1, 0.96, 0.92, 0.88, 0.84)
TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml',
         '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.txt': 'text/plain'}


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
    for m in re.finditer(rb'(\d+) 0 obj(.*?)endobj', pdf, re.S):
        body = m.group(2)
        s = re.search(rb'stream\r?\n(.*?)\r?\nendstream', body, re.S)
        data = s.group(1) if s else b''
        if s and b'/FlateDecode' in body[:s.start()]:
            data = zlib.decompress(data)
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


def render(root, overrides=None):
    """Prints the one-page résumé. Returns (pdf bytes, info about what was printed)."""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
            serve(page, root, overrides)
            page.emulate_media(media='print')
            page.goto(ORIGIN + '/#/resume')
            page.wait_for_selector('.rp .rp-projects li', state='attached', timeout=30000)
            info = page.evaluate("""async () => {
              await document.fonts.ready;
              const rp = document.querySelector('.rp');
              return { name: rp.querySelector('.rp-name').childNodes[0].textContent.trim(), role: rp.querySelector('.rp-role').textContent.trim(),
                       titles: [...rp.querySelectorAll('.rp-projects > li > strong')].map(e => e.textContent.trim()),
                       text: rp.innerText, fonts: document.fonts.check('27pt "Bebas Neue"') };
            }""")
            if errors:
                raise SystemExit(f'resume_pdf: page errors: {errors[:3]}')
            for scale in SCALES:
                pdf = page.pdf(format='Letter', margin=MARGIN, print_background=True, scale=scale)
                pages = page_count(pdf)
                if pages == 1:
                    return pdf, {**info, 'scale': scale, 'pages': pages}
            raise SystemExit(f'resume_pdf: the résumé runs to {pages} pages even at {int(SCALES[-1] * 100)}%: shorten the print layout (.rp in js/resume.js)')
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
    text = squash(pdf_text(pdf))
    missing = [t for t in [info['name'], *info['titles']] if squash(t) not in text]
    if len(info['titles']) != 5 or not info['name'] or missing:
        raise SystemExit(f'resume_pdf: expected the name and 5 top projects in the PDF; printed {info["name"]!r} and {info["titles"]}, missing {missing}')
    out = out or os.path.join(args[0], 'resume.pdf')
    with open(out, 'wb') as f:
        f.write(pdf)
    print(f'wrote {out}: 1 page, {len(pdf) / 1024:.0f} KB, scale {info["scale"]:.0%}, {len(info["titles"])} top projects')


if __name__ == '__main__':
    main(sys.argv[1:])
