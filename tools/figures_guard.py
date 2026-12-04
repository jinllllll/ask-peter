"""Fails if a precise figure the owner asked to keep off the site appears in what the site serves or the repo holds.

Scans a built site folder (every text file, and the text of resume.pdf) and, with --tracked, every file git tracks in a
repo checkout (the repo is public, so its whole current tree counts, not only what the site serves). The figures are never committed: they are regexes, one
per line, in a local file named by --list or FIGURES_DENYLIST (case-insensitive, matched with whitespace collapsed and
JSON \\uXXXX escapes decoded). Findings name the file, line and the pattern's line number in the list, never the text.

    python tools/figures_guard.py <site-folder> [--tracked <repo>] [--list <file>] [--require]

Without a list it skips (CI has none) unless --require is given; deploy/deploy-swa.ps1 always passes --require.
"""
import os, re, subprocess, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
TEXT = {'.html', '.js', '.mjs', '.json', '.css', '.txt', '.md', '.svg', '.xml', '.webmanifest'}
BINARY = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.pdf', '.zip', '.gz'}


def load(path):
    pats = []
    for n, line in enumerate(open(path, encoding='utf-8').read().splitlines(), 1):
        if line.strip() and not line.lstrip().startswith('#'):
            pats.append((n, re.compile(line.strip(), re.I)))
    return pats


def clean(s):
    s = re.sub(r'\\u([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), s)
    return re.sub(r'\s+', ' ', s)


def scan_text(name, text, pats):
    out = []
    for i, line in enumerate(text.splitlines() or [text], 1):
        c = clean(line)
        out += [f'{name}:{i}: matches denylist line {n}' for n, p in pats if p.search(c)]
    return out


def files(site, repo):
    for root, _, names in os.walk(site):
        for f in names:
            p = os.path.join(root, f)
            if os.path.splitext(f)[1].lower() in TEXT:
                yield os.path.relpath(p, site).replace(os.sep, '/'), p
    if repo:
        tracked = subprocess.run(['git', '-C', repo, 'ls-files', '-z'], capture_output=True, check=True).stdout.decode('utf-8').split('\0')
        for rel in tracked:
            p = os.path.join(repo, rel)
            if rel and os.path.splitext(rel)[1].lower() not in BINARY and os.path.isfile(p):
                yield f'(repo) {rel}', p


def main(argv):
    args = list(argv)
    opt = lambda k: (args.pop(args.index(k) + 1), args.remove(k))[0] if k in args else None
    repo, lst, require = opt('--tracked'), opt('--list') or os.environ.get('FIGURES_DENYLIST'), '--require' in args
    if require: args.remove('--require')
    if len(args) != 1 or not os.path.isdir(args[0]):
        raise SystemExit('usage: python tools/figures_guard.py <site-folder> [--tracked <repo>] [--list <file>] [--require]')
    site = args[0]
    if not lst or not os.path.isfile(lst):
        if require: raise SystemExit('figures_guard: no denylist (--list or FIGURES_DENYLIST); the deploy requires one')
        print('figures_guard: skipped (no local denylist)'); return
    pats = load(lst)
    hits = []
    for name, p in files(site, repo):
        hits += scan_text(name, open(p, encoding='utf-8', errors='replace').read(), pats)
    pdf = os.path.join(site, 'resume.pdf')
    if os.path.isfile(pdf):
        from resume_pdf import pdf_text
        hits += scan_text('resume.pdf (text)', pdf_text(open(pdf, 'rb').read()), pats)
    if hits:
        print('figures_guard: FAILED'); print('\n'.join(hits[:80])); raise SystemExit(1)
    print(f'figures_guard: clean ({len(pats)} patterns; site{", every tracked file" if repo else ""}{" and resume.pdf" if os.path.isfile(pdf) else ""})')


if __name__ == '__main__':
    main(sys.argv[1:])
