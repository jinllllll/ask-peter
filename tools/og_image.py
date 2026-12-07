"""Renders the link-preview image (og.png, 1200×630) into a built site folder.

Opens tools/og/og.html in Chromium (Playwright) against the built site: the template fills itself from the site's own
files (the header's name and role line in index.html, the Ask outcome lines from data/resume.json via
js/resume-facts.js, logo.svg and the Bebas Neue font), so the image is rebuilt on every deploy and never goes stale.
Nothing listens on a port: requests to a made-up origin are answered from the folder (and /__og/* from tools/og/).
Fails on a page error, a missing name, role or tile, an unloaded font, or an image that isn't 1200×630.

    python tools/og_image.py <site-folder> [--out <file>]

The deploy (deploy/deploy-swa.ps1) and the CI e2e job run it after tools/resume_pdf.py; then
`node tools/build_dist.mjs --verify` checks it's there. og.png is never committed (.gitignore).
"""
import os, struct, sys
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from resume_pdf import ORIGIN, TYPES, serve  # noqa: E402

WIDTH, HEIGHT = 1200, 630
TEMPLATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'og')


def png_size(png):
    """(width, height) from a PNG's IHDR chunk."""
    if png[:8] != b'\x89PNG\r\n\x1a\n' or png[12:16] != b'IHDR':
        raise ValueError('not a PNG')
    return struct.unpack('>II', png[16:24])


def render(site):
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            page = browser.new_page(viewport={'width': WIDTH, 'height': HEIGHT}, device_scale_factor=1)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            serve(page, site)

            def template(route):
                name = os.path.basename(unquote(urlparse(route.request.url).path))
                f = os.path.join(TEMPLATE, name)
                if not os.path.isfile(f):
                    return route.fulfill(status=404, body='')
                route.fulfill(status=200, content_type=TYPES.get(os.path.splitext(f)[1].lower(), 'application/octet-stream'), body=open(f, 'rb').read())
            page.route(ORIGIN + '/__og/**', template)   # registered last, so it wins over the site's handler
            page.goto(ORIGIN + '/__og/og.html')
            page.wait_for_function("() => document.body.dataset.ready || document.body.dataset.error", timeout=30000)
            failed = page.evaluate('document.body.dataset.error || null')
            if failed or errors:
                raise SystemExit(f'og_image: {failed or errors[:3]}')
            info = page.evaluate("""() => {
              const over = [];
              for (const e of document.querySelectorAll('.og *')) { const b = e.getBoundingClientRect(); if (b.right > innerWidth + .5 || b.bottom > innerHeight + .5) over.push(`frame: .${e.className || e.tagName}`); }
              for (const li of document.querySelectorAll('.og-tiles li')) for (const c of li.children) if (c.getBoundingClientRect().right > li.getBoundingClientRect().right + .5) over.push(`tile: ${c.textContent}`);
              for (const e of document.querySelectorAll('.og-outcome')) if (e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) * 2.5) over.push(`3+ lines: ${e.textContent}`);
              return { name: document.querySelector('.og-name').textContent, tiles: document.querySelectorAll('.og-tiles li').length, over };
            }""")
            if info['over']:
                raise SystemExit(f'og_image: past the 1200×630 frame, out of a tile or past two lines: {info["over"]}; shorten the template (tools/og/)')
            return page.screenshot(clip={'x': 0, 'y': 0, 'width': WIDTH, 'height': HEIGHT}, type='png'), info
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
        raise SystemExit('usage: python tools/og_image.py <built-site-folder> [--out <file>]')
    png, info = render(args[0])
    if png_size(png) != (WIDTH, HEIGHT):
        raise SystemExit(f'og_image: the image is {png_size(png)}, not {WIDTH}×{HEIGHT}')
    out = out or os.path.join(args[0], 'og.png')
    with open(out, 'wb') as f:
        f.write(png)
    print(f'wrote {out}: {WIDTH}×{HEIGHT}, {len(png) / 1024:.0f} KB, {info["name"]}, {info["tiles"]} outcome lines')


if __name__ == '__main__':
    main(sys.argv[1:])
