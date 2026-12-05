"""Exercise catalogue recovery in Chromium against a Jekyll production build.

Usage: python _catalogue_preview/find-search-browser.py /path/to/built/site
"""
from collections import Counter, deque
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
from urllib.parse import unquote_plus, urlsplit

from playwright.sync_api import expect, sync_playwright

support_path = Path(__file__).resolve().parent.parent / '_tools/tests/collector-browser.py'
spec = importlib.util.spec_from_file_location('collector_browser', support_path)
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)
FIND = support.ORIGIN + '/watch-search/'
DATA = '/watch-search/data/'
ERROR = "We couldn't load the watch information. Please try searching again."
NOT_FOUND = "We haven't verified this watch yet."
OMEGA = '210.30.42.20.01.001'
PRIVATE = 'Private search recovery fixture 48a017'


class CatalogueBuild(support.LocalBuild):
    def __init__(self, root):
        super().__init__(root)
        self.seen = Counter()
        self.actions = {}
        self.held = {}

    def next(self, file, *actions):
        self.actions[file] = deque(actions)

    def serve(self, route):
        request = route.request
        path = urlsplit(request.url).path
        if path.startswith(DATA):
            file = path.removeprefix(DATA)
            self.seen[file] += 1
            assert request.method == 'GET' and request.url == FIND + 'data/' + file
            assert request.post_data is None and 'cookie' not in request.headers
            if actions := self.actions.get(file):
                action = actions.popleft()
                if action == 'hold':
                    self.held[file] = route
                elif action == 'offline':
                    route.continue_()
                elif action == 'abort':
                    route.abort('aborted')
                elif isinstance(action, int):
                    route.fulfill(status=action, body='Unavailable')
                else:
                    route.fulfill(content_type='application/json', body=action)
                return
        super().serve(route)

    def release(self, page, file):
        with page.expect_event('requestfinished', predicate=lambda request: request.url == FIND + 'data/' + file):
            super().serve(self.held.pop(file))
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')


def submit(page):
    page.get_by_role('button', name='Search', exact=True).click()


def fill(page, maker, term):
    page.locator('#brand').select_option(maker)
    page.locator('#query').fill(term)


def assert_error(page):
    expect(page.locator('#status')).to_have_text(ERROR)
    expect(page.locator('#results li')).to_have_count(0)
    expect(page.get_by_role('button', name='Add it by hand')).to_have_count(0)


def assert_watch(page, text):
    expect(page.locator('#status')).to_contain_text('We found')
    expect(page.locator('#results')).to_contain_text(text)


def index_retry(page, site):
    site.next('index.json', 500, '{', '{"brands":[]}')
    page.goto(FIND)
    page.locator('#query').fill('124060')
    assert_error(page)
    for count in (2, 3):
        with page.expect_response(FIND + 'data/index.json'):
            submit(page)
        assert_error(page)
        assert site.seen['index.json'] == count

    submit(page)
    expect(page.locator('#status')).to_have_text('Choose a brand first.')
    expect(page.locator('#query')).to_have_value('124060')
    page.locator('#brand').select_option('Rolex')
    submit(page)
    assert_watch(page, '124060')
    assert site.seen['index.json'] == 4


def partial_retry(page, site):
    # The requested reference is in the first file. The search must still fail
    # while any other file is unavailable, and keep the two healthy files cached.
    first = json.loads((site.root / 'watch-search/data/omega-1.json').read_text())[0]['reference']
    site.next('omega-3.json', 404, '{', '[{"maker":"Omega"}]', 'abort')
    page.goto(FIND)
    fill(page, 'Omega', first)
    for attempt in range(1, 5):
        with page.expect_request(FIND + 'data/omega-3.json'):
            submit(page)
        assert_error(page)
        expect(page.locator('#brand')).to_have_value('Omega')
        expect(page.locator('#query')).to_have_value(first)
        assert site.seen['omega-3.json'] == attempt
    submit(page)
    assert_watch(page, first)
    assert [site.seen[f'omega-{i}.json'] for i in (1, 2, 3)] == [1, 1, 5]

    count = site.seen.copy()
    for term in (OMEGA, OMEGA.replace('.', '')):
        fill(page, 'Omega', term)
        submit(page)
        assert_watch(page, OMEGA)
    fill(page, 'Omega', 'zzzz definitely absent')
    submit(page)
    expect(page.locator('#status')).to_contain_text(NOT_FOUND)
    expect(page.get_by_role('button', name='Add it by hand')).to_be_visible()
    assert site.seen == count


def count_mismatch(page, site):
    file = 'omega-1.json'
    records = json.loads((site.root / 'watch-search/data' / file).read_text())
    site.next(file, json.dumps(records[1:]))
    page.goto(FIND)
    fill(page, 'Omega', OMEGA)
    submit(page)
    assert_error(page)
    submit(page)
    assert_watch(page, OMEGA)
    assert site.seen['index.json'] == site.seen[file] == 2


def offline_and_collection(page, site):
    page.goto(FIND)
    fill(page, 'Rolex', '124060')
    site.next('rolex-1.json', 'offline')
    page.context.set_offline(True)
    with page.expect_event('requestfailed', predicate=lambda request: request.url.endswith('/rolex-1.json')) as failed:
        submit(page)
    assert 'INTERNET_DISCONNECTED' in failed.value.failure
    assert_error(page)
    page.locator('#by-hand').click()
    page.locator('#vault [name=model]').fill(PRIVATE)
    page.locator('#vault summary').click()
    page.locator('#vault [name=notes]').fill(PRIVATE)
    page.locator('#vault').get_by_role('button', name='Save', exact=True).click()
    expect(page.locator('#mine')).to_have_text('My Collection (1)')
    page.locator('#mine').click()
    expect(page.locator('#vault')).to_contain_text(PRIVATE)
    assert_error(page)
    page.context.set_offline(False)
    submit(page)
    assert_watch(page, '124060')
    expect(page.locator('#mine')).to_have_text('My Collection (1)')
    assert PRIVATE.lower() not in unquote_plus(json.dumps(site.requests + site.events)).lower()


def timed_out_request(page, site):
    file = 'omega-3.json'
    # Keep a fetch pending until the real loader's timeout aborts its signal.
    page.add_init_script('''(() => {
      const fetch = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (url !== 'data/omega-3.json' || window.heldCatalogueFetch) return fetch(url, options);
        window.heldCatalogueFetch = true;
        return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
      };
    })()''')
    page.clock.install()
    page.goto(FIND)
    fill(page, 'Omega', OMEGA)
    submit(page)
    page.wait_for_function('window.heldCatalogueFetch')
    page.clock.fast_forward(15000)
    assert_error(page)
    submit(page)
    assert_watch(page, OMEGA)
    assert site.seen[file] == 1


def racing_manufacturers(page, site):
    file = 'omega-3.json'
    site.next(file, 'hold')
    page.goto(FIND)
    fill(page, 'Omega', OMEGA)
    with page.expect_request(FIND + 'data/' + file):
        submit(page)
    for _ in range(4):
        submit(page)
    expect(page.locator('#status')).to_have_text('Searching…')
    fill(page, 'Rolex', '124060')
    submit(page)
    assert_watch(page, '124060')
    site.release(page, file)
    assert_watch(page, '124060')
    expect(page.locator('#results')).not_to_contain_text(OMEGA)
    assert all(site.seen[f'omega-{i}.json'] == 1 for i in (1, 2, 3))


def racing_terms(page, site):
    file = 'omega-3.json'
    site.next(file, 'hold')
    page.goto(FIND)
    fill(page, 'Omega', 'zzzz definitely absent')
    with page.expect_request(FIND + 'data/' + file):
        submit(page)
    page.locator('#query').fill('another obsolete term')
    submit(page)
    page.locator('#query').fill(OMEGA)
    submit(page)
    site.release(page, file)
    assert_watch(page, OMEGA)
    assert all(site.seen[f'omega-{i}.json'] == 1 for i in (1, 2, 3))


def edited_without_submit(page, site):
    file = 'omega-3.json'
    site.next(file, 'hold')
    page.goto(FIND)
    fill(page, 'Omega', OMEGA)
    with page.expect_request(FIND + 'data/' + file):
        submit(page)
    page.locator('#query').fill('different term')
    site.release(page, file)
    expect(page.locator('#status')).to_be_empty()
    expect(page.locator('#results li')).to_have_count(0)


def viewport(page, site):
    site.next('rolex-1.json', 500)
    page.goto(FIND)
    fill(page, 'Rolex', '124060')
    submit(page)
    assert_error(page)
    expect(page.locator('#status')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth') <= page.viewport_size['width']
    submit(page)
    assert_watch(page, '124060')
    assert page.evaluate('document.documentElement.scrollWidth') <= page.viewport_size['width']


def run(browser, root, scenario, width=1440):
    site = CatalogueBuild(root)
    context, page = support.context_page(browser, site, width)
    requests = []
    context.on('request', lambda req: requests.append((req.url, req.post_data, req.headers)))
    try:
        scenario(page, site)
        assert PRIVATE.lower() not in unquote_plus(json.dumps(requests)).lower()
        site.verify_privacy()
        print(f'PASS {scenario.__name__} at {width}px', flush=True)
    finally:
        context.close()


def main():
    root = Path(sys.argv[1]).resolve()
    assert (root / 'watch-search/index.html').is_file()
    executable = os.environ.get('CHROMIUM_BIN') or shutil.which('chromium')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=executable, args=['--no-sandbox'])
        for scenario in (index_retry, partial_retry, count_mismatch, offline_and_collection,
                         timed_out_request, racing_manufacturers, racing_terms, edited_without_submit):
            run(browser, root, scenario)
        for width in (320, 390, 1440):
            run(browser, root, viewport, width)


if __name__ == '__main__':
    main()
