"""Test a Jekyll production build with Python Playwright and Chromium.

Usage: python _tools/tests/collector-browser.py /path/to/built/site
The build is served in memory at the site's origin. All other origins are
intercepted so these checks cannot submit real forms or send GA4 events.
"""

import argparse
import csv
import io
import json
import mimetypes
import os
import re
import shutil
from collections import Counter
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright


ORIGIN = 'https://mrtictoctalk.com'
MARKET = ORIGIN + '/market-intelligence/'
VAULT = ORIGIN + '/collector-vault/'
WIDTHS = (320, 360, 390, 430, 768, 1024, 1440)
PRIVATE_MODEL = 'Collection fixture Quartz 581'
PRIVATE_BRAND = 'QA Independent 915'
PRIVATE_NOTES = 'Private browser fixture 4f19'
PRIVATE_REF = 'Private ref 0e31'
PURCHASE = '7123.45'
ESTIMATE = '8123.45'


class LocalBuild:
    def __init__(self, root):
        self.root = root.resolve()
        self.events = []
        self.requests = []
        self.errors = []
        self.missing = []

    def attach(self, context):
        def record(binding, event):
            self.events.append(event)

        context.expose_binding('recordCollectorCheck', record)
        # Observe the existing dataLayer, including queued events before the
        # remote tag loads. Keep its original behavior for the page.
        context.add_init_script("""
          (() => {
            const queue = window.dataLayer = window.dataLayer || [];
            const push = queue.push;
            queue.push = function (...entries) {
              for (const item of entries) {
                if (item && item[0] === 'event') {
                  window.recordCollectorCheck([item[1], item[2]]);
                }
              }
              return push.apply(this, entries);
            };
          })();
        """)
        context.on('page', lambda page: page.on('pageerror', lambda error: self.errors.append(str(error))))
        context.route('**/*', self.serve)

    def serve(self, route):
        req = route.request
        self.requests.append((req.method, req.url, req.post_data or '', req.headers.get('referer', '')))
        url = urlsplit(req.url)
        if url.netloc != 'mrtictoctalk.com':
            if req.resource_type == 'script':
                route.fulfill(content_type='application/javascript', body='')
            else:
                route.fulfill(status=204, body='')
            return

        file = (self.root / unquote(url.path.lstrip('/'))).resolve()
        if self.root not in (file, *file.parents):
            route.fulfill(status=404, body='')
            return
        if file.is_dir():
            file = file / 'index.html'
        if not file.is_file():
            self.missing.append(url.path)
            route.fulfill(status=404, body='Missing route')
            return
        route.fulfill(path=str(file), content_type=mimetypes.guess_type(file.name)[0] or 'application/octet-stream')

    def verify_privacy(self):
        private = (PRIVATE_MODEL, PRIVATE_BRAND, PRIVATE_REF, PRIVATE_NOTES, PURCHASE, ESTIMATE)
        traffic = unquote(json.dumps(self.requests + self.events)).lower()
        assert not any(value.lower() in traffic for value in private), 'Private fixture appeared in a request or event'
        allowed = {
            'collector_vault_view': {'page_type'},
            'vault_watch_add': {'feature_location'}, 'vault_watch_edit': {'feature_location'},
            'vault_watch_delete': {'feature_location'}, 'vault_service_add': {'feature_location'},
            'vault_chart_view': {'chart_type'}, 'vault_export': {'export_format'},
            'vault_import': {'import_status'}, 'vault_market_research_click': {'placement'},
            'ownership_calculator_click': {'source_page', 'placement'}
        }
        for event, params in self.events:
            if event.startswith('vault_') or event in ('collector_vault_view', 'ownership_calculator_click'):
                assert event in allowed and set(params) == allowed[event], (event, params)
        assert not self.errors, self.errors
        assert not self.missing, self.missing

    def event_count(self, event):
        return sum(name == event for name, _ in self.events)


def context_page(browser, build, width=1024, dark=False):
    context = browser.new_context(viewport={'width': width, 'height': 900},
                                  is_mobile=width < 600, has_touch=width < 600,
                                  color_scheme='dark' if dark else 'light',
                                  accept_downloads=True)
    build.attach(context)
    page = context.new_page()
    page.set_default_timeout(3500)
    return context, page


def assert_layout(page, width):
    measured = page.evaluate('''() => ({
       viewport:document.documentElement.clientWidth,
       scroll:document.documentElement.scrollWidth,
       offenders:[...document.querySelectorAll('main *')].filter(el => {
         const r=el.getBoundingClientRect();
         return r.width && r.right>document.documentElement.clientWidth + 1
       }).slice(0,6).map(el=>el.id || el.className || el.tagName)
    })''')
    assert measured['viewport'] == width and measured['scroll'] <= width, (page.url, width, measured)


def small_controls(page):
    # A label enclosing an input also activates the input, so measure
    # their combined clickable area for a native form control.
    return page.evaluate("""() => [...document.querySelectorAll(
      'header a, header summary, main a, main button, main input:not([type=hidden]), main select, main summary, main textarea, footer a'
    )].filter(el => !el.disabled && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))
    .map(el => {
      let rect = el.getBoundingClientRect();
      const label = el.closest('label');
      if (label && label.contains(el)) {
        const r = label.getBoundingClientRect();
        if (r.width >= rect.width && r.height >= rect.height) rect = r;
      }
      return {name:el.id || (el.innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0,50),
              width:Math.round(rect.width), height:Math.round(rect.height)};
    }).filter(r => r.width && r.height && (r.width < 44 || r.height < 44))""")


def responsive_checks(browser, build):
    for width in WIDTHS:
        for dark in (False, True):
            context, page = context_page(browser, build, width, dark)
            for route, heading in ((MARKET, 'Know the Watch. Understand the Value.'),
                                   (VAULT, 'Every Watch. Every Story. One Collection.')):
                assert page.goto(route).status == 200
                expect(page.get_by_role('heading', name=heading, exact=True)).to_be_visible()
                assert_layout(page, width)
                hero = page.locator('.desk-hero')
                credit = hero.locator('figcaption')
                expect(credit).to_have_text('Illustrative artwork')
                frame, caption = hero.bounding_box(), credit.bounding_box()
                for axis, size in (('x', 'width'), ('y', 'height')):
                    assert frame[axis] <= caption[axis]
                    assert caption[axis] + caption[size] <= frame[axis] + frame[size], (route, width)
                if width in (320, 1440):
                    failures = small_controls(page)
                    assert not failures, ('small tap targets', route, width, failures[:12])
                assert page.locator('link[rel=canonical]').get_attribute('href') == route
                if page.locator('.nav-toggle').is_visible():
                    page.locator('.nav-toggle').click()
                    expect(page.locator('.nav-mobile a', has_text="Collector's Vault")).to_be_visible()
                    assert_layout(page, width)
                    page.locator('.nav-toggle').click()
                else:
                    expect(page.locator('.nav-desktop')).to_be_visible()
            context.close()
        print('PASS responsive layouts and navigation at', width, 'px in light and dark', flush=True)


def check_market(browser, build):
    context, page = context_page(browser, build, 390)
    page.goto(MARKET)
    controls = page.locator('#market-controls')
    search = page.locator('#market-search')
    visible = page.locator('details.data-record[data-record-id]:visible')
    total = visible.count()
    assert total > 0, 'The published market dataset must have verified records'
    secret_query = 'Unrecorded private search 57f'
    search.fill(secret_query)
    expect(page.locator('#market-empty')).to_be_visible()
    expect(visible).to_have_count(0)
    assert_layout(page, 390)
    search.fill('')
    search.press('Enter')
    expect(visible).to_have_count(total)
    # On phones more filters live inside an expandable panel.
    details = controls.locator('details').first
    if details.count() and not details.evaluate('(details) => details.open'):
        details.locator('summary').click()
    reset = controls.locator('[type=reset]')
    expect(reset).to_be_hidden()
    for query, record_ids in (
        ('CASIO F91W1', ['retail-casio-f91w-1']),
        ('Tissot T1374071105100', ['retail-tissot-t1374071105100']),
        ('Grand Seiko Snowflake', ['retail-grand-seiko-sbga211']),
        ('Seiko 5KX', ['retail-seiko-srpd51', 'editorial-seiko-5-sports-srpd']),
        ('Rolex F91W1', []),
        ('Rolex coke gmt', []),
    ):
        search.fill(query)
        search.press('Enter')
        expect(visible).to_have_count(len(record_ids))
        assert visible.evaluate_all('(records) => records.map(record => record.dataset.recordId)') == record_ids
    search.fill('Rolex')
    search.press('Enter')
    expect(page.locator('#market-watches')).to_be_visible()
    expect(page.locator('#market-watches')).to_contain_text('Rolex')
    search.fill('Submariner')
    search.press('Enter')
    expect(page.locator('#market-watches')).to_contain_text('Submariner')
    search.fill('')
    search.press('Enter')
    expect(visible).to_have_count(total)
    casio = page.locator('[data-record-id="retail-casio-f91w-1"]')
    price_type = page.locator('#market-type')
    price_type.select_option(label='Listed US price')
    expect(casio).to_be_visible()
    expect(casio.locator('.market-price strong')).to_have_text('$29.95 USD')
    price_type.select_option(label='Official MSRP')
    expect(casio).to_be_hidden()
    expect(page.locator('[data-record-id="retail-grand-seiko-sbga211"] .market-price strong')).to_have_text('MSRP $6,900 USD')
    reset.click()
    history = page.locator('#market-history')
    for ref, expected_label in [('F 91W 1', 'Listed US price'), ('SBGA211', 'Historical official MSRP')]:
        option = history.locator('option').filter(has_text=ref)
        history.locator('select').select_option(option.get_attribute('value'))
        expect(history.locator('td').filter(has_text=re.compile('^' + expected_label + '$'))).to_be_visible()
    page.locator('#market-brands button[data-market-brand]:not([data-market-brand=""])').first.click()
    assert 0 < visible.count() <= total
    reset.click()
    expect(visible).to_have_count(total)
    if page.locator('#market-price option').count() > 1:
        price_filter = page.locator('#market-price')
        price_filter.select_option(price_filter.locator('option').nth(1).get_attribute('value'))
        assert visible.count() > 0
        expect(page.locator('details.data-record[data-type=editorial]:visible')).to_have_count(0)
        reset.click()
    page.locator('#market-sort').select_option('price-low')
    retail = page.locator('details.data-record[data-type=retail]:visible')
    assert retail.count() > 0
    prices = retail.locator('summary [data-usd]').evaluate_all('(nodes) => nodes.map(node=>Number(node.dataset.usd))')
    assert prices == sorted(prices), prices
    record = retail.first
    record.locator('summary').click()
    expect(record).to_have_js_property('open', True)
    source = record.locator('a[data-market-source]').first
    assert source.get_attribute('href').startswith('https://')
    source.evaluate("el=>el.addEventListener('click',e=>e.preventDefault(),{once:true})")
    source.click()
    expect(page.locator('script[data-uid="ec0751750b"]')).to_have_count(1)
    more = page.locator('.market-more > summary')
    if more.count():
        more.click()
        expect(more.locator('..')).to_have_js_property('open', True)
    assert_layout(page, 390)
    assert build.event_count('market_intelligence_view') == 1
    assert build.event_count('market_record_view') > 0 and build.event_count('market_source_click') > 0
    assert secret_query.lower() not in str(build.events).lower()
    assert secret_query.lower() not in unquote(str(build.requests)).lower()
    assert build.event_count('market_filter') > 0
    assert build.event_count('newsletter_signup') == 0
    hero = page.locator('.market-hero-photo img')
    expect(hero).to_have_attribute('alt', re.compile(r'illustrated diver'))
    assert hero.evaluate('(image) => image.complete && image.naturalWidth > 0')
    card = page.locator('#market-perspectives .card').filter(
        has=page.locator('.card-media img:not(.card-logo)')).first
    photo = card.locator('.card-media img')
    photo.scroll_into_view_if_needed()
    expect(photo).to_have_attribute('alt', re.compile(r'\S'))
    expect(photo).to_have_js_property('complete', True)
    assert photo.evaluate('(image) => image.naturalWidth > 0')
    page.route('**/market-test-unavailable.webp', lambda route: route.abort())
    photo.evaluate("(image) => image.src = '/market-test-unavailable.webp'")
    expect(card.locator('.card-media')).to_be_hidden()
    expect(card.locator('a')).to_be_visible()
    resources = page.get_by_role('navigation', name='Ownership resources')
    resources.get_by_role('link', name='Find a Watch').click()
    expect(page).to_have_url(ORIGIN + '/watch-search/')
    page.go_back()
    resources.get_by_role('link', name="Open Collector's Vault").click()
    expect(page).to_have_url(VAULT)
    print('PASS market search, charts, attribution, failed images, and resource links', flush=True)
    context.close()


def submit(form):
    form.locator('[type=submit]').click()


def fill(form, **values):
    for name, value in values.items():
        form.locator('[name="'+name+'"]').fill(value)


def perform_download(page, selector):
    with page.expect_download() as download:
        page.locator(selector).click()
    result = download.value
    assert result.failure() is None
    return Path(result.path()).read_bytes()


def confirm_next(page, yes):
    page.once('dialog', lambda d: d.accept() if yes else d.dismiss())


def show_details(button):
    button.evaluate("""el => {
      for (let node=el.parentElement; node; node=node.parentElement) {
        if (node.tagName === 'DETAILS') node.open = true;
      }
    }""")


def check_vault(browser, build):
    context, page = context_page(browser, build, 390)
    page.goto(VAULT)
    form = page.locator('#watch-entry')
    list_ = page.locator('#watch-list')
    expect(page.locator('#watch-count')).to_have_text('0')
    expect(page.locator('#collection-value')).to_have_text('Not entered')
    page.get_by_role('link', name='Add Your First Watch', exact=False).click()
    page.locator('#vault-manual').click()
    fill(form, brand=PRIVATE_BRAND, model=PRIVATE_MODEL, notes=PRIVATE_NOTES, reference=PRIVATE_REF,
         purchase=PURCHASE, valuation=ESTIMATE, purchaseDate='2021-03-04')
    submit(form)
    expect(page.locator('#watch-count')).to_have_text('1')
    expect(page.locator('#collection-value')).to_contain_text('8,123.45')
    page.reload()
    expect(list_).to_contain_text(PRIVATE_MODEL)
    edit = list_.locator('[data-action=edit]').first
    show_details(edit)
    edit.click()
    expect(form.locator('[name=notes]')).to_have_value(PRIVATE_NOTES)
    fill(form, notes=PRIVATE_NOTES+' updated')
    submit(form)
    expect(page.locator('#entry-title')).to_have_text('Add a watch')
    expect(page.locator('#watch-count')).to_have_text('1')
    # A watch without a personal estimate must not affect the paired return.
    page.locator('#vault-manual').click()
    fill(form, brand='Casio', model='Second browser fixture', reference='F-91W-1', purchase='9000')
    submit(form)
    expect(page.locator('#watch-count')).to_have_text('2')
    expect(page.locator('#collection-value')).to_contain_text('8,123.45')
    expect(page.locator('#gain-total')).to_contain_text('1,000.00')
    expect(page.locator('#gain-percent')).to_contain_text('14')
    expect(page.locator('#purchase-total')).to_contain_text('16,123.45')
    casio_price = list_.get_by_text(re.compile(r'Listed US price \$29\.95 USD'))
    show_details(casio_price)
    expect(casio_price).to_be_visible()
    page.locator('#watch-query').fill(PRIVATE_REF)
    expect(list_).to_contain_text(PRIVATE_MODEL)
    expect(list_).not_to_contain_text('Second browser fixture')
    page.locator('#reset-filters').click()
    expect(list_).to_contain_text('Second browser fixture')
    service = page.locator('#service-entry')
    watch_id = next(o.get_attribute('value') for o in service.locator('[name=watchId] option').all()
                    if PRIVATE_MODEL in o.inner_text())
    service.locator('[name=watchId]').select_option(watch_id)
    fill(service, date='2024-03-04', cost='90.25', description='Fixture service', nextDate='2024-09-04')
    submit(service)
    expect(page.locator('#service-total')).to_contain_text('90.25')
    expect(page.locator('#gain-total')).to_contain_text('1,000.00')
    page.locator('#status-filter').select_option('overdue')
    expect(list_).to_contain_text(PRIVATE_MODEL)
    expect(list_).not_to_contain_text('Second browser fixture')
    page.locator('#reset-filters').click()
    expect(page.locator('main')).to_contain_text(re.compile('overdue', re.I))
    expect(page.locator('#collection-value')).to_contain_text('8,123.45')
    assert_layout(page, 390)
    chosen = list_.locator('li[data-id]').filter(has_text=PRIVATE_MODEL)
    chosen.locator('[data-action=research]').click()
    expect(chosen).to_contain_text('Verified market research for this reference is not yet available.')
    chosen.locator('[data-action=calculator]').click()
    assert page.url == ORIGIN + '/tools/ownership-calculator/'
    expect(page.locator('#ownership-inputs [name=purchase]')).to_have_value(PURCHASE)
    expect(page.locator('#ownership-inputs [name=once]')).to_have_value('90.25')
    page.go_back()
    expect(list_).to_contain_text(PRIVATE_MODEL)
    chart_selector = page.locator('#vault-charts select')
    if chart_selector.count():
        for option in chart_selector.locator('option').all():
            chart_selector.select_option(option.get_attribute('value'))
            expect(page.locator('#vault-charts table').first).to_be_visible()
            assert_layout(page, 390)

    json_bytes = perform_download(page, '#export-json')
    backup = json.loads(json_bytes.decode('utf-8-sig'))
    assert PRIVATE_MODEL in str(backup)
    csv_bytes = perform_download(page, '#export-csv')
    csv_rows = list(csv.reader(io.StringIO(csv_bytes.decode('utf-8-sig'))))
    assert len(csv_rows) >= 3
    assert any(PRIVATE_MODEL in row for row in csv_rows)

    remove = list_.locator('[data-action=delete]').first
    show_details(remove)
    confirm_next(page, False)
    remove.click()
    expect(page.locator('#watch-count')).to_have_text('2')
    confirm_next(page, True)
    remove.click()
    expect(page.locator('#watch-count')).to_have_text('1')
    confirm_next(page, True)
    page.locator('#clear-vault').click()
    expect(page.locator('#watch-count')).to_have_text('0')
    upload = page.locator('#import-file')
    upload.set_input_files({'name':'watch-backup.json','mimeType':'application/json','buffer':json_bytes})
    page.locator('#import-mode').select_option('merge')
    page.locator('#import-apply').click()
    expect(page.locator('#watch-count')).to_have_text('2')
    expect(page.locator('#collection-value')).to_contain_text('8,123.45')
    upload.set_input_files({'name':'damaged.json','mimeType':'application/json','buffer':b'broken JSON'})
    if page.locator('#import-apply').is_enabled():
        page.locator('#import-apply').click()
    expect(page.locator('#watch-count')).to_have_text('2')
    expect(page.locator('#vault-newsletter')).to_have_count(0)
    expect(page.locator('#vault-newsletter-disclosure summary')).to_be_visible()
    frame = page.locator('#collector-metrics')
    expect(frame).to_have_attribute('sandbox', 'allow-scripts')
    expect(frame).to_have_attribute('referrerpolicy', 'no-referrer')
    expect(page.locator('script[src*="googletagmanager.com"]')).to_have_count(0)
    for name in ('collector_vault_view', 'vault_watch_add', 'vault_watch_edit', 'vault_watch_delete',
                 'vault_service_add', 'vault_import', 'vault_export', 'vault_market_research_click',
                 'ownership_calculator_click', 'vault_chart_view'):
        assert build.event_count(name) > 0, (name, Counter(n for n, _ in build.events))
    assert build.event_count('newsletter_signup') == 0
    assert build.event_count('vault_watch_add') == 2
    page.locator('#vault-newsletter-disclosure summary').click()
    expect(page.locator('#vault-newsletter')).to_have_count(1)
    assert 'allow-same-origin' not in page.locator('#vault-newsletter').get_attribute('sandbox').split()
    print('PASS Vault add/edit/delete, service, value coverage, persistence, backups, and local-first signup', flush=True)
    context.close()


def storage_failure(browser, root):
    for failure in ('denied','quota'):
        build = LocalBuild(root)
        context, page = context_page(browser, build)
        if failure == 'denied':
            context.add_init_script("""Object.defineProperty(window, 'localStorage', {
              get() { throw new DOMException('Blocked', 'SecurityError'); }});""")
        else:
            context.add_init_script("""Storage.prototype.setItem = () => {
              throw new DOMException('Full', 'QuotaExceededError'); };""")
        page.goto(VAULT)
        form = page.locator('#watch-entry')
        page.locator('#vault-manual').click()
        if form.is_visible() and form.locator('[name=brand]').is_enabled():
            fill(form, brand=PRIVATE_BRAND, model=PRIVATE_MODEL)
            submit(form)
        expect(page.locator('#vault-status')).to_contain_text(
            re.compile('storage|unavailable|saved|available space|quota|blocked|full', re.I))
        assert build.event_count('vault_watch_add') == 0
        build.verify_privacy()
        context.close()
    print('PASS storage denial and quota exhaustion without false success events', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('site',type=Path,help='directory containing the production Jekyll output')
    parser.add_argument('--chromium',default=os.getenv('CHROMIUM') or shutil.which('chromium'))
    parser.add_argument('--suite',choices=('all','layout','market','vault','storage'),default='all')
    args=parser.parse_args()
    if not (args.site/'market-intelligence/index.html').is_file():
        parser.error('Expected the rendered market-intelligence/index.html in site')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium)
        for suite, check in (('layout',responsive_checks),('market',check_market),('vault',check_vault)):
            if args.suite in ('all',suite):
                build=LocalBuild(args.site)
                check(browser, build)
                build.verify_privacy()
                print('PASS private input absent from captured network and analytics;',suite, flush=True)
        if args.suite in ('all','storage'):
            storage_failure(browser,args.site)
        browser.close()


if __name__ == '__main__':
    main()
