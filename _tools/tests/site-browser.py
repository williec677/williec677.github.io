"""Offline QA with Playwright, Chromium and lxml.

python _tools/tests/site-links.py /tmp/site /tmp/images.json
python _tools/tests/site-browser.py /tmp/site /tmp/images.json
"""
import argparse
import shutil
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from playwright.sync_api import sync_playwright, expect

family = '/watches/cartier/grain-de-cafe/'
pages = ['/', '/watches/', '/app/', '/strap-finder/', '/market-intelligence/',
         '/watch-search/', '/fake-rolex-tells/', '/watches/cartier/', family,
         family + 'hpi01888/', '/links/']


class Static(SimpleHTTPRequestHandler):
    def do_GET(self):
        try:
            super().do_GET()
        except (BrokenPipeError, ConnectionResetError):
            # Chromium cancels outstanding transfers when a tab closes.
            self.close_connection = True

    def log_message(self, *args):
        pass


def layout(p):
    excess = p.evaluate('document.documentElement.scrollWidth') - p.viewport_size['width']
    assert excess <= 0, f'overflow {excess}px'


def images(p):
    bad = p.evaluate("""async () => {
        const local = [...document.images].filter(i => new URL(i.src).origin === location.origin);
        return (await Promise.all(local.map(async i => {
            i.loading = 'eager';
            try { await i.decode(); if (i.naturalWidth) return null } catch {}
            return i.outerHTML.slice(0,160)
        }))).filter(Boolean)
    }""")
    assert not bad, bad[:3]


def exercise(p, path):
    find = p.locator
    for menu in ['.nav-wrap', '.header-lookup']:
        toggle = find(menu + ' > summary')
        if toggle.is_visible():
            toggle.click()
            expect(find(menu)).to_have_attribute('open', '')
            layout(p)
            toggle.click()
            assert not find(menu).evaluate('e=>e.open')
    if path == '/app/':
        find('#onboarding-next').click()
        find('#onboarding-skip').click()
        for tab in find('.tab-bar button').all():
            tab.click()
            expect(find('#' + tab.get_attribute('data-open'))).to_be_visible()
            layout(p)
        install = find('#install-more button[data-install]')
        if install.is_visible():
            install.click()
            expect(find('#install-dialog')).to_be_visible()
            find('#close-install').click()
            expect(find('#install-dialog')).to_be_hidden()
    elif path == '/strap-finder/':
        q = find('#sf-q')
        q.fill('Submariner')
        find('#sf-suggest [role=option]').first.click()
        expect(find('.sf-item:visible').first).to_be_visible()
        q.fill('')
        for chip in find('.sf-chip').all()[::-1]:
            chip.click()
            expect(chip).to_have_attribute('aria-pressed', 'true')
            layout(p)
    elif path == '/market-intelligence/':
        find('#market-filters summary').click()
        record = find('details.data-record:visible').first
        record.locator('summary').first.click()
        expect(record).to_have_attribute('open', '')
        layout(p)
    elif path == '/watch-search/':
        find('#query').fill('126610LN')
        find('#query').press('Enter')
        expect(find('#results')).to_contain_text('126610LN')
        images(p)
        find('#mine').click()
        expect(find('#vault')).to_be_visible()
        find('#by-hand').click()
        expect(find('#vault input:visible').first).to_be_visible()
    elif path == '/fake-rolex-tells/':
        for box in find('input[type=checkbox]').all():
            box.check()
            expect(box).to_be_checked()
            box.uncheck()
        p.evaluate('window.print = () => window.printCalled = true')
        find('#frt-print').click()
        assert p.evaluate('window.printCalled')
    elif path.startswith(family):
        expect(find('main')).to_contain_text('White gold / Yellow gold')
    for select in find('select:visible:enabled').all():
        if select.locator('option').count() > 1:
            old = select.input_value()
            select.select_option(index=1)
            layout(p)
            select.select_option(value=old)


def catalogue_and_nav(p, manifest):
    import json
    from pathlib import Path
    from urllib.parse import parse_qs, urlsplit

    p.goto(origin + '/watches/')
    sources = set(json.loads(Path(manifest).read_text()))
    photos = json.loads((Path(args.site) / 'watch-search/data/photos.json').read_text())
    for photo in photos['photos'].values():
        sources.update([photo['file'], photo['thumb']])
    assert sources and all(src.startswith('/') for src in sources)
    p.evaluate("""sources => Promise.all(sources.map(async src => {
        const img = new Image();
        img.src = src;
        await img.decode();
        if (!img.naturalWidth) throw Error(src);
    }))""", sorted(sources))
    print(len(sources), 'unique directory and catalogue image files decoded')
    for mobile in [True, False]:
        p.set_viewport_size(dict(width=320 if mobile else 1440, height=900))
        nav = '.nav-mobile' if mobile else '.nav-desktop'
        links = p.locator(nav + ' a')
        assert links.count()
        for i in range(links.count()):
            if mobile:
                p.locator('.nav-toggle').click()
            link = links.nth(i)
            dest = link.get_attribute('href')
            assert dest.startswith('/')
            link.click()
            expect(p).to_have_url(origin + dest)
            layout(p)
            print(nav, dest, 'opened')
            p.goto(origin + '/watches/')
    routes = set()
    for page in ['/watches/', '/watches/omega/', '/watches/rolex/']:
        p.goto(origin + page)
        routes.update(p.locator('a[href*="#style="]').evaluate_all('els=>els.map(e=>e.href)'))
    assert len(routes) >= 7
    for url in sorted(routes):
        p.goto(url)
        for key, value in parse_qs(urlsplit(url).fragment).items():
            expect(p.locator(f'[data-facet="{key}"] [aria-pressed=true]')).to_contain_text(value[0])
        expect(p.locator('#results')).not_to_be_empty()
        layout(p)
        images(p)
        print(urlsplit(url).fragment, 'selected')


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('site')
parser.add_argument('manifest')
parser.add_argument('--widths', type=int, nargs='+', default=[320, 360, 375, 390, 412, 1280, 1440])
args = parser.parse_args()
errors = []
external = set()
ThreadingHTTPServer.request_queue_size = 128
server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Static, directory=args.site))
Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'


def offline(route):
    if route.request.url.startswith(origin + '/'):
        return route.continue_()
    external.add(route.request.url)
    route.abort()


def monitor(p):
    p.route('**/*', offline)
    p.on('pageerror', lambda e: errors.append((label, str(e))))
    p.on('console', lambda m: errors.append((label, m.text, m.location['url']))
         if m.type == 'error' and m.location['url'] not in external else None)
    p.on('response', lambda r: errors.append((label, r.status, r.url))
         if r.status >= 400 and r.url.startswith(origin + '/') else None)


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which('chromium'),
                                 args=['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
    if 320 in args.widths:
        label = 'catalogue and navigation'
        p = browser.new_page(service_workers='block')
        monitor(p)
        catalogue_and_nav(p, args.manifest)
        p.close()
    for width in args.widths:
        for path in pages:
            label = f'{width} {path}'
            p = browser.new_page(viewport=dict(width=width, height=900), is_mobile=width < 600,
                                 has_touch=width < 600, service_workers='block')
            p.set_default_timeout(7000)
            monitor(p)
            try:
                assert p.goto(origin + path).ok
                images(p)
                layout(p)
                if path in ('/', '/links/', '/fake-rolex-tells/'):
                    expect(p.locator('a[href*="facebook.com"]').first).to_be_visible()
                for fb in p.locator('a[href*="facebook.com"]').all():
                    assert fb.get_attribute('href') == 'https://www.facebook.com/MrTicTocTalk'
                    # Price panels link "Report a bad price" to the same Facebook page; follow links must show the handle.
                    if fb.inner_text().strip() != 'Report a bad price':
                        assert 'MrTicTocTalk' in fb.inner_text(), fb.inner_text()
                exercise(p, path)
                layout(p)
                images(p)
                print(label, 'checked')
            except Exception as exc:
                print(label, 'FAILED', str(exc)[:350])
                errors.append((label, str(exc)[:180]))
            finally:
                p.close()
    browser.close()
server.shutdown()
print('Excluded external requests', sorted(external))
print('Errors', len(errors), errors[:15])
raise SystemExit(bool(errors))
