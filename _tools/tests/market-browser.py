"""Check the tier picker and reference pages using only local Jekyll output."""
import importlib.util
import shutil
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('collector_browser', Path(__file__).with_name('collector-browser.py'))
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=shutil.which('chromium'))
    build = support.LocalBuild(Path(sys.argv[1]))
    for width in (320, 360, 375, 390, 412):
        context, page = support.context_page(browser, build, width)
        for path in ('/market-intelligence/', '/watches/', '/watches/rolex/submariner/124060/'):
            page.goto(support.ORIGIN + path)
            cards = page.locator('.tier-card')
            if page.locator('#tier-watch').count():
                # The variant list loads lazily on first interaction with the picker.
                page.locator('#tier-watch').focus()
                expect(page.locator('#tier-watch option')).to_have_count(7046)
            expect(cards).to_have_count(3)
            if page.locator('#tier-watch').count():
                page.select_option('#tier-watch', 'rolex-m124060-0001')
            expect(cards.first).to_contain_text('$10,050')
            expect(cards.first.locator('a').first).to_have_attribute('href', 'https://www.rolex.com/en-us/watches/submariner/m124060-0001')
            expect(cards.nth(1)).to_contain_text('No verified comps yet')
            expect(cards.last).to_contain_text('No verified comps yet')
            assert not any(c in page.locator('.market-prices').inner_text() for c in '-–—')
            assert cards.evaluate_all('(nodes) => nodes.every(n => n.scrollWidth <= n.clientWidth)')
            support.assert_layout(page, width)
        page.goto(support.ORIGIN + '/market-intelligence/methodology/')
        expect(page.locator('h1')).to_contain_text('How we verify watch prices')
        support.assert_layout(page, width)
        context.close()
        print('PASS market cards and methodology', width, flush=True)
    # Scrolling alone must never request the lazy price data; only explicit picker interaction may.
    for width in (320, 360, 375, 390, 412):
        for path in ('/watches/', '/market-intelligence/'):
            context, page = support.context_page(browser, build, width)
            seen = []
            page.on('response', lambda resp: seen.append(resp) if '/app/observations.json' in resp.url else None)
            page.goto(support.ORIGIN + path)
            page.wait_for_load_state('networkidle')
            for _ in range(12):
                page.mouse.wheel(0, 900)
                page.wait_for_timeout(150)
            page.evaluate('window.scrollTo(0, document.body.scrollHeight)')
            page.wait_for_timeout(500)
            page.locator('#tier-watch').scroll_into_view_if_needed()
            page.wait_for_timeout(800)
            assert not seen, (path, width, 'scroll requested observations.json', [r.url for r in seen])
            assert 'IntersectionObserver' not in page.content()
            trigger = 'focus' if width in (320, 375, 412) else 'pointerdown'
            page.locator('#tier-watch').dispatch_event(trigger)
            expect(page.locator('#tier-watch option')).to_have_count(7046)
            page.wait_for_timeout(300)
            assert len(seen) == 1 and seen[0].status == 200, (path, width, trigger, [(r.url, r.status) for r in seen])
            page.select_option('#tier-watch', 'rolex-m124060-0001')
            expect(page.locator('.tier-card').first).to_contain_text('$10,050')
            context.close()
            print('PASS lazy scroll vs', trigger, path, width, flush=True)
    browser.close()
