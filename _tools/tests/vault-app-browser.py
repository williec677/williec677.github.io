"""Exercise the built Vault app against a real local server in mobile Chromium."""

import argparse
import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright


VIEWPORTS = [(412, 915), (320, 740), (360, 800), (390, 844)]
REF = 'H69439931'
INSTALL = 'Install app'
SAMSUNG = ('Mozilla/5.0 (Linux; Android 15; SM-S938U) AppleWebKit/537.36 '
           '(KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0 Mobile Safari/537.36')
SAFARI = ('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) '
          'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
CHROME = ('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 '
          '(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')


class StaticBuild(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.webmanifest': 'application/manifest+json', '.mjs': 'text/javascript',
                      '.webp': 'application/octet-stream'}
    updated_worker = None

    def log_message(self, *args):
        pass

    def do_GET(self):
        if urlsplit(self.path).path == '/app/sw.js' and self.updated_worker is not None:
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript')
            self.send_header('Content-Length', str(len(self.updated_worker)))
            self.end_headers()
            self.wfile.write(self.updated_worker)
        else:
            super().do_GET()


def isolate_external_resources(context, origin):
    context.route(re.compile(r'^https?://(?!' + re.escape(urlsplit(origin).netloc) + r'/)'), lambda route:
                  route.fulfill(body='', content_type='text/javascript') if route.request.resource_type == 'script'
                  else route.fulfill(status=204, body=''))


def mobile(chromium, width, height, origin, user_agent=CHROME):
    profile = TemporaryDirectory(dir=StaticBuild.workspace, ignore_cleanup_errors=True)
    context = chromium.launch_persistent_context(profile.name, executable_path=shutil.which('chromium'),
                                                 viewport={'width': width, 'height': height}, is_mobile=True,
                                                 has_touch=True, user_agent=user_agent, accept_downloads=True,
                                                 args=['--bypass-app-banner-engagement-checks'])
    context.on('close', lambda _: profile.cleanup())
    isolate_external_resources(context, origin)
    return context


def check_layout(page, width, height):
    measured = page.evaluate("""() => [
      document.documentElement.clientWidth, document.documentElement.scrollWidth,
      ...[...document.querySelectorAll('main, nav')].filter(node => node.getClientRects().length)
        .map(node => { const rect = node.getBoundingClientRect(); return Math.min(rect.width, rect.height); })
    ]""")
    assert measured[:2] == [width, width], measured
    assert page.locator('nav.tab-bar').bounding_box()['y'] + page.locator('nav.tab-bar').bounding_box()['height'] <= height


def capture(page, output, name):
    if output:
        page.screenshot(path=str(output / (name + '.jpg')), quality=88, animations='disabled')


def wait_for_controller(page):
    # Playwright's string polling uses eval, which the app CSP disallows.
    page.evaluate("""() => new Promise((resolve, reject) => {
        const worker = navigator.serviceWorker;
        if (worker.controller) return resolve();
        const timer = setTimeout(() => reject(Error('No service worker controller')), 30000);
        worker.addEventListener('controllerchange', () => {
            clearTimeout(timer);
            resolve();
        }, {once: true});
    })""")


def goto_app(page, origin):
    response = page.goto(origin + '/app/')
    assert response.ok
    expect(page.get_by_role('heading', name='Home', exact=True)).to_be_visible()
    wait_for_controller(page)
    assert page.evaluate('isSecureContext')
    assert page.evaluate('navigator.serviceWorker.controller.scriptURL') == origin + '/app/sw.js'
    expect(page.locator('meta[name=robots]')).to_have_attribute('content', 'index, follow')


def tab(page, name):
    page.get_by_role('navigation', name='Vault app').get_by_role('button', name=name, exact=True).click()


def save_download(page, control):
    with page.expect_download() as info:
        control.click()
    return info.value.path().read_bytes()


def quick_result(page, reference):
    page.locator('#query').fill(reference)
    row = page.locator('#results li').filter(has_text=reference).first
    expect(row).to_be_visible()
    return row


def restore(page, name, data):
    page.locator('#backup-file').set_input_files(
        {'name': name, 'mimeType': 'application/json', 'buffer': data})
    page.once('dialog', lambda dialog: dialog.accept())
    page.get_by_role('button', name='Import backup').click()
    expect(page.locator('#backup-feedback')).to_contain_text('imported')


def main_flow(browser, origin, width, height, output):
    context = mobile(browser, width, height, origin)
    page = context.new_page()
    page.set_default_timeout(7000)
    errors, requests = [], []
    page.on('console', lambda item: errors.append(item.text) if item.type == 'error' else None)
    page.on('pageerror', lambda error: (errors.append(str(error)), print(error, flush=True)))
    context.on('request', lambda request: requests.append((request.method, request.url, request.post_data or '')))
    page.add_init_script("""window.persistCalls = 0;
      navigator.storage.persisted = async () => false;
      navigator.storage.persist = async () => { window.persistCalls++; return true; };""")
    goto_app(page, origin)
    check_layout(page, width, height)
    expect(page.locator('#onboarding-title')).to_have_text('Track what your watches are worth')
    capture(page, output, '01-onboarding')
    page.locator('#onboarding-next').click()
    expect(page.locator('#onboarding-title')).to_contain_text('17,500+')
    capture(page, output, '01b-onboarding-catalogue')
    page.locator('#onboarding-next').click()
    expect(page.locator('#onboarding-title')).to_contain_text('Private')
    capture(page, output, '01c-onboarding-privacy')
    page.locator('#onboarding-skip').click()
    expect(page.locator('#empty')).to_be_visible()
    expect(page.locator('#chart-line')).to_have_attribute('points', '8,56 352,56')
    capture(page, output, '02-empty-home')
    assert page.request.get(origin + '/app/manifest.webmanifest').headers['content-type'] == 'application/manifest+json'
    cdp = context.new_cdp_session(page)
    manifest = cdp.send('Page.getAppManifest')
    assert not manifest['errors'], manifest
    installability = cdp.send('Page.getInstallabilityErrors')
    assert not installability['installabilityErrors'], installability
    assert page.evaluate("navigator.serviceWorker.getRegistration('/collector-vault/').then(r => !r)")

    page.locator('#install-banner').get_by_role('button', name='Dismiss').click()
    page.reload()
    expect(page.locator('#install-banner')).not_to_be_visible()
    expect(page.locator('#onboarding')).not_to_be_visible()
    if width == 412:
        page.evaluate("localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({onboarded:true, installDismissedAt:Date.now()-15*86400000}))")
        page.reload()
        expect(page.locator('#install-banner')).to_be_visible()
    tab(page, 'More')
    page.evaluate("""() => {
      window.promptCalls = 0;
      const event = new Event('beforeinstallprompt', {cancelable: true});
      event.prompt = async () => { window.promptCalls++; };
      dispatchEvent(event);
    }""")
    page.locator('#install-more').get_by_role('button', name=INSTALL).click()
    assert page.evaluate('window.promptCalls') == 1
    capture(page, output, '12-more')
    page.evaluate("dispatchEvent(new Event('appinstalled'))")
    page.wait_for_function('window.persistCalls === 1')
    expect(page.locator('#install-more')).not_to_be_visible()

    tab(page, 'Add')
    expect(page.locator('#query')).to_be_focused()
    expect(page.locator('#brand-tiles button').filter(has_text='Hamilton')).to_be_visible()
    capture(page, output, '05-browse-brands')
    page.locator('#manual').click()
    expect(page.locator('#add-form')).to_be_visible()
    capture(page, output, '05b-manual-add')
    page.get_by_role('button', name='Back to search').click()
    quick_result(page, '124060')
    assert not page.locator('#results figcaption').count()
    capture(page, output, '06-search')
    page.locator('#results .tile-main').filter(has_text='124060').first.click()
    preview = page.locator('#preview-dialog')
    expect(preview).to_be_visible()
    assert '124060' in preview.get_by_role('link', name='See current prices').get_attribute('href')
    expect(preview.locator('.market-prices')).to_contain_text('$10,050')
    expect(preview.locator('.tier-card')).to_have_count(3)
    expect(preview.locator('.tier-card').last).to_contain_text('No verified comps yet')
    assert preview.locator('.tier-grid').evaluate('node => node.scrollWidth <= node.clientWidth')
    expect(preview.locator('.market-prices a').first).to_have_attribute('href', 'https://www.rolex.com/en-us/watches/submariner/m124060-0001')
    capture(page, output, '07-preview')
    page.go_back()
    expect(preview).not_to_be_visible()
    for reference in ['124060', '126710BLNR', REF]:
        row = quick_result(page, reference)
        if reference == '126710BLNR':
            row = page.locator('#results li').filter(has_text='M126710BLNR · 0002')
            expect(row).to_contain_text('$12,000')
            expect(row).not_to_contain_text('$11,800')
            expect(page.locator('#results li').filter(has_text='M126710BLNR · 0003')).to_contain_text('$11,800')
        row.locator('.quick-add').click()
        expect(row.locator('.quick-add')).to_have_text('✓')
        expect(page.locator('#query')).to_have_value(reference)
    capture(page, output, '06b-quick-add-undo')
    page.locator('#snackbars .snackbar').last.get_by_role('button', name='Undo').click()
    expect(page.locator('#status')).to_have_text('Add undone.')
    row = quick_result(page, REF)
    row.locator('.quick-add').click()
    expect(row.locator('.quick-add')).to_have_text('✓')
    page.locator('#snackbars .snackbar').last.get_by_role('button', name='Add details').click()
    expect(page.locator('#value-dialog')).to_be_visible()
    page.get_by_label('Purchase price (USD)').fill('500')
    page.get_by_label('Purchase date', exact=True).fill('2025-01-03')
    page.get_by_label('Personal estimate (USD)').fill('810.25')
    capture(page, output, '08b-edit-watch')
    page.get_by_role('button', name='Save changes').click()
    expect(page.locator('#pushed-title')).to_have_text('Watch details')
    expect(page.locator('#view-content')).to_contain_text('$810.25')
    expect(page.locator('#view-content .price-empty')).to_have_text('No verified prices yet')
    expect(page.locator('#view-content')).to_contain_text('+$310.25')
    page.get_by_role('button', name='Back', exact=True).click()
    expect(page.locator('#add-title')).to_be_visible()
    expect(page.locator('#query')).to_have_value(REF)

    tab(page, 'Collection')
    expect(page.locator('#watches li')).to_have_count(3)
    expect(page.locator('#watches')).to_contain_text('Your estimate')
    check_layout(page, width, height)
    page.locator('#start-compare').click()
    cards = page.locator('#watches .tile-main')
    cards.first.click()
    expect(page.locator('#compare')).to_be_disabled()
    for index in (1, 2):
        cards.nth(index).click()
        page.locator('#compare').click()
        dialog = page.locator('#comparison')
        expect(dialog.locator('.compare-row').first.locator('span')).to_have_count(index + 1)
        assert dialog.evaluate('el => el.scrollWidth <= el.clientWidth')
        if index == 2:
            expect(dialog).to_contain_text('$10,050')
            expect(dialog).to_contain_text('$12,000')
            expect(dialog).not_to_contain_text('$11,800')
            expect(dialog).to_contain_text('No verified price for this variant yet')
            capture(page, output, '04b-compare')
        page.locator('#close-compare').click()
    page.locator('#select-watches').click()
    tab(page, 'Home')
    page.locator('#breakdown summary').click()
    totals = page.locator('#brand-values section').first
    expect(totals).to_contain_text('Paid · $500 (1 of 3)')
    expect(totals).to_contain_text('Verified · $22,050 (2 of 3)')
    page.locator('#breakdown summary').click()
    tab(page, 'Collection')
    capture(page, output, '04-collection')
    page.get_by_role('button', name='List view').click()
    expect(page.locator('#watches')).to_have_class('cards compact')
    capture(page, output, '04b-collection-list')
    page.get_by_role('button', name='Grid view').click()
    page.locator('#watch-sort').select_option('high')
    expect(page.locator('#watches li').first).to_contain_text('126710BLNR')
    page.locator('#owned-query').fill('124060')
    expect(page.locator('#watches li')).to_have_count(1)
    assert not page.locator('#watches figcaption').count()
    page.locator('#watches .tile-main').first.click()
    expect(page.locator('#view-content .photo-credit')).to_contain_text('Image:')
    photo = page.locator('#view-content input[type=file]')
    sample = (Path(__file__).resolve().parents[2] / 'assets/img/brand/logo-mark.png').read_bytes()
    photo.set_input_files({'name': 'sample.png', 'mimeType': 'image/png', 'buffer': sample})
    expect(page.locator('#view-content img[alt="Owner photo"]')).to_be_visible()
    expect(page.locator('#view-content .photo-credit')).to_have_count(0)
    previous = page.locator('#view-content img').get_attribute('src')
    photo.set_input_files({'name': 'replacement.png', 'mimeType': 'image/png', 'buffer': sample})
    expect(page.locator('#view-content img')).not_to_have_attribute('src', previous)
    page.once('dialog', lambda dialog: dialog.accept())
    page.get_by_role('button', name='Remove photo').click()
    expect(page.locator('#view-content img[alt="Owner photo"]')).to_have_count(0)
    expect(page.locator('#view-content .photo-credit')).to_be_visible()
    capture(page, output, '08-watch-detail')
    if output:
        page.locator('#view-content').get_by_role('heading', name='Specifications').scroll_into_view_if_needed()
        capture(page, output, '08c-watch-specifications')
    page.go_back()
    expect(page.locator('#collection-title')).to_be_visible()
    page.locator('#owned-query').fill('')

    page.get_by_role('button', name='+ New binder').click()
    page.get_by_label('Binder name').fill('Everyday')
    capture(page, output, '09b-create-binder')
    page.locator('#binder-dialog').get_by_role('button', name='Save').click()
    expect(page.locator('#pushed-title')).to_have_text('Everyday')
    page.go_back()
    page.get_by_role('button', name='Select', exact=True).click()
    page.locator('#watches button').filter(has_text=REF).click()
    page.locator('#move-selected').click()
    page.locator('#binder-form select').select_option(label='Everyday')
    page.locator('#binder-dialog').get_by_role('button', name='Save').click()
    page.get_by_role('button', name='Everyday', exact=True).click()
    expect(page.locator('#view-content')).to_contain_text('1 watch · $810.25')
    capture(page, output, '09-binder')
    page.get_by_role('button', name='More actions').click()
    page.get_by_role('button', name='Rename binder').click()
    page.get_by_label('Binder name').fill('Weekend')
    page.locator('#binder-dialog').get_by_role('button', name='Save').click()
    expect(page.locator('#pushed-title')).to_have_text('Weekend')

    tab(page, 'Home')
    page.evaluate("""() => {
      const key = 'mrtictoctalk:app-value-history:v1';
      const current = JSON.parse(localStorage.getItem(key));
      const point = (ago, cents) => {
        const date = new Date(); date.setDate(date.getDate() - ago);
        return {date: date.toISOString().slice(0,10), total_cents: cents, count:2};
      };
      localStorage.setItem(key, JSON.stringify([point(86,53000),point(63,65000),
        point(39,60000), point(16,75500), point(6,72250), ...current]));
    }""")
    page.reload()
    expect(page.locator('#value-change')).to_contain_text('since')
    expect(page.locator('#total')).to_have_text('$22,860.25')
    expect(page.locator('#coverage')).to_contain_text('3 of 3 valued · $22,050 from verified prices')
    capture(page, output, '03-portfolio')
    if output:
        page.locator('#home-binders').scroll_into_view_if_needed()
        capture(page, output, '03b-most-valuable-binders')
    page.get_by_role('button', name='1W', exact=True).click()
    expect(page.locator('#value-change')).to_contain_text('+$22,137.75')
    page.locator('#value-chart').focus()
    page.keyboard.press('ArrowLeft')
    expect(page.locator('#chart-readout')).to_contain_text('$722.50')

    tab(page, 'Wishlist')
    page.get_by_role('button', name='Add to Wishlist', exact=True).click()
    quick_result(page, '126710BLNR').locator('.quick-add').click()
    tab(page, 'Wishlist')
    card = page.locator('#wanted-watches li').first
    expect(card).to_contain_text('126710BLNR')
    expect(card).to_contain_text('No target set')
    card.locator('button[data-wanted]').click()
    expect(page.get_by_label('Target price (USD, optional)')).to_have_value('')
    page.get_by_label('Target price (USD, optional)').fill('12345.67')
    page.get_by_role('button', name='Save watch').click()
    expect(card).to_contain_text('$12,345.67')
    capture(page, output, '10-wishlist')
    card.locator('button[data-wanted]').click()
    capture(page, output, '11-wishlist-edit')
    page.get_by_role('button', name='Cancel', exact=True).click()

    tab(page, 'Collection')
    page.locator('#watches button').filter(has_text=REF).click()
    page.locator('#view-content input[type=file]').set_input_files(
        {'name': 'sample.png', 'mimeType': 'image/png', 'buffer': sample})
    expect(page.locator('#view-content img[alt="Owner photo"]')).to_be_visible()
    tab(page, 'Home')
    page.locator('#share-card summary').click()
    page.evaluate("() => { navigator.share = async ({text}) => { window.shared = text; }; }")
    include_paid = page.locator('#include-paid')
    include_values = page.locator('#include-values')
    expect(include_values).not_to_be_checked()
    expect(include_paid).not_to_be_checked()
    expect(page.locator('#share-summary')).to_have_text('Share collection text')
    # Purchase totals are shared only when collection values are also turned on.
    include_values.check()
    for show in [False, True, False]:
        include_paid.set_checked(show)
        page.locator('#share-summary').click()
        shared = page.evaluate('window.shared')
        assert shared == page.locator('#share-text').inner_text()
        assert ('Purchase total' in shared) == show
        assert ('$500' in shared) == show
    include_paid.check()
    include_values.uncheck()
    page.locator('#share-summary').click()
    shared = page.evaluate('window.shared')
    assert 'Purchase total' not in shared and '$500' not in shared and 'Verified value' not in shared, shared
    include_paid.uncheck()
    page.evaluate("delete navigator.share")
    page.locator('#share-card summary').click()
    tab(page, 'More')
    backup = save_download(page, page.get_by_role('button', name='Export Collection Records Only'))
    csv = save_download(page, page.get_by_role('button', name='Export spreadsheet (CSV)'))
    wanted = save_download(page, page.get_by_role('button', name='Export Wishlist (JSON)'))
    data = json.loads(backup)
    watch = next(watch for watch in data['watches'] if watch['reference'] == REF)
    assert watch['estimate'] == 81025 and watch['purchase_date'] == '2025-01-03'
    assert watch['vault']['estimateDate'] == datetime.date.today().isoformat()
    assert data['binders']['assign'][watch['id']] == data['binders']['binders'][0]['id']
    assert len(data['value_history']) >= 5
    assert data['vault_photos']['photos'][watch['id']].startswith('data:image/jpeg;base64,')
    assert b'12345.67' not in csv and json.loads(wanted)['watches'][0]['target'] == 1234567

    context.set_offline(True)
    network = {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1}
    cdp.send('Network.emulateNetworkConditions', network)
    cdp.send('Network.overrideNetworkState', network)
    page.reload()
    expect(page.locator('#offline')).to_be_visible()
    expect(page.locator('#total')).to_have_text('$22,860.25')
    expect(page.locator('#coverage')).to_contain_text('3 of 3 valued · $22,050 from verified prices')
    capture(page, output, '13-offline')
    tab(page, 'Collection')
    page.locator('#watches button').filter(has_text='124060').click()
    expect(page.locator('#view-content .photo-credit')).to_contain_text('Image: Rolex')
    expect(page.locator('#view-content .market-prices')).to_contain_text('$10,050')
    check_layout(page, width, height)
    tab(page, 'Add')
    quick_result(page, REF)
    tab(page, 'Wishlist')
    expect(card.locator('.shopping-offline')).to_be_visible()
    check_layout(page, width, height)
    assert not errors, (width, errors)
    assert all(method == 'GET' and url.startswith(origin + '/') and not body for method, url, body in requests)
    for private in ('810.25', '12345.67', watch['id'], 'Weekend'):
        assert private not in unquote(str(requests)), private
    context.close()
    return backup, wanted


def round_trip(browser, origin, backup, wanted):
    context = mobile(browser, 390, 844, origin)
    page = context.new_page()
    goto_app(page, origin)
    tab(page, 'More')
    old = json.loads(backup)
    old.pop('binders')
    old.pop('value_history')
    restore(page, 'pre-redesign.json', json.dumps(old).encode())
    restore(page, 'redesign.json', backup)
    restore(page, 'wishlist.json', wanted)
    tab(page, 'Collection')
    expect(page.locator('#watches img[alt="Owner photo"]')).to_be_visible()
    page.get_by_role('button', name='Weekend', exact=True).click()
    expect(page.locator('#view-content')).to_contain_text('1 watch · $810.25')
    page.get_by_role('button', name='More actions').click()
    page.once('dialog', lambda dialog: dialog.accept())
    page.get_by_role('button', name='Delete binder').click()
    expect(page.locator('#collection-title')).to_be_visible()
    expect(page.locator('#watches li')).to_have_count(3)
    assert page.evaluate("Object.keys(JSON.parse(localStorage.getItem('mrtictoctalk:app-binders:v1')).assign).length") == 0
    tab(page, 'Wishlist')
    expect(page.locator('#wanted-watches')).to_contain_text('$12,345.67')
    vault = context.new_page()
    vault.goto(origin + '/collector-vault/')
    expect(vault.locator('#watch-list')).to_contain_text(REF)
    expect(vault.locator('#watch-list')).to_contain_text('$810.25')
    assert vault.evaluate('navigator.serviceWorker.controller === null')
    for route in ['/', '/collector-vault/', '/watch-search/', '/links/']:
        vault.goto(origin + route)
        expect(vault.get_by_role('link', name="Get the Collector's Vault app")).to_have_attribute('href', '/app/')
    context.close()


def backup_with_photos_in_find(browser, origin, backup):
    with mobile(browser, 412, 915, origin) as context:
        page = context.new_page()
        assert {'binders', 'value_history', 'vault_photos'} <= json.loads(backup).keys()
        page.goto(origin + '/watch-search/')
        page.wait_for_function("Boolean(document.getElementById('mine')?.onclick)")
        page.locator('#mine').click()
        with page.expect_file_chooser() as chooser:
            page.get_by_role('button', name='Merge from a backup').click()
        chooser.value.set_files({'name': 'vault.json', 'mimeType': 'application/json', 'buffer': backup})
        expect(page.get_by_text('Backup merged into your collection.')).to_be_visible()
        expect(page.locator('#vault')).to_contain_text(REF)
        assert not page.evaluate("""async () => {
            const { openPhotoStore } = await import('/assets/js/vault-photos.js');
            const photos = openPhotoStore();
            await photos.init();
            return photos.count();
        }""")


def bulk_delete_cleanup(browser, origin, backup):
    with mobile(browser, 412, 915, origin) as context:
        page = context.new_page()
        goto_app(page, origin)
        tab(page, 'More')
        restore(page, 'redesign.json', backup)
        photo_id = next(watch['id'] for watch in json.loads(backup)['watches'] if watch['reference'] == REF)
        page.evaluate("""id => {
            const remove = IDBObjectStore.prototype.delete;
            IDBObjectStore.prototype.delete = function (key) {
                if (this.name === 'photos' && key === id) throw new Error('Simulated owner photo deletion failure');
                return remove.call(this, key);
            };
        }""", photo_id)
        tab(page, 'Collection')
        page.get_by_role('button', name='Select', exact=True).click()
        for reference in (REF, '124060'):
            page.locator('#watches button').filter(has_text=reference).click()
        page.once('dialog', lambda dialog: dialog.accept())
        page.locator('#delete-selected').click()
        expect(page.locator('#status')).to_have_text('2 watches deleted. Some linked data could not be cleared.')
        expect(page.locator('#watches li')).to_have_count(1)
        expect(page.locator('#watches li')).to_contain_text('126710BLNR')
        assert page.evaluate("""async id => {
            const { openPhotoStore } = await import('/assets/js/vault-photos.js');
            const photos = openPhotoStore();
            await photos.init();
            return photos.has(id);
        }""", photo_id)


def add_destination_history(browser, origin):
    with mobile(browser, 412, 915, origin) as context:
        page = context.new_page()
        goto_app(page, origin)
        tab(page, 'Collection')
        tab(page, 'Add')
        expect(page.locator('#add-title')).to_have_text('Add a watch')
        tab(page, 'Wishlist')
        page.get_by_role('button', name='Add to Wishlist', exact=True).click()
        expect(page.locator('#add-title')).to_have_text('Add to Wishlist')
        tab(page, 'Add')
        expect(page.locator('#add-title')).to_have_text('Add a watch')
        page.go_back()
        expect(page.locator('#add-title')).to_have_text('Add to Wishlist')
        expect(page.locator('#manual')).to_have_text('Add to Wishlist manually')
        page.go_back()
        expect(page.locator('#wishlist-title')).to_be_visible()
        page.go_back()
        expect(page.locator('#add-title')).to_have_text('Add a watch')
        row = quick_result(page, REF)
        row.locator('.quick-add').click()
        expect(row.locator('.quick-add')).to_have_text('✓')
        tab(page, 'Collection')
        expect(page.locator('#watches')).to_contain_text(REF)
        tab(page, 'Wishlist')
        expect(page.locator('#empty-wishlist')).to_be_visible()


def edit_history(browser, origin):
    context = mobile(browser, 412, 915, origin)
    page = context.new_page()
    goto_app(page, origin)
    prompts = []
    accept = False

    def answer(dialog):
        prompts.append(dialog.message)
        if accept:
            dialog.accept()
        else:
            dialog.dismiss()

    page.on('dialog', answer)
    tab(page, 'Add')
    quick_result(page, REF).locator('.quick-add').click()
    page.get_by_role('button', name='Add details').click()
    editor = page.locator('#value-dialog')
    detail = page.locator('#view-content')
    expect(editor.locator('#quick-edit-fields')).to_be_visible()
    editor.get_by_role('button', name='Cancel', exact=True).click()
    expect(editor).to_be_hidden()
    assert not prompts

    edit = detail.get_by_role('button', name='Edit', exact=True)
    for leave in (lambda: editor.get_by_role('button', name='Cancel', exact=True).click(),
                  lambda: page.keyboard.press('Escape'), page.go_back):
        edit.click()
        expect(editor).to_be_visible()
        leave()
        expect(editor).to_be_hidden()
        expect(page.locator('#pushed-title')).to_have_text('Watch details')
    assert not prompts

    edit.click()
    editor.get_by_label('Notes').fill('Unsaved notes')
    token = page.evaluate('history.state.vaultDialog')
    page.go_back()
    page.wait_for_function('(token) => history.state?.vaultDialog === token', arg=token)
    expect(editor.get_by_label('Notes')).to_have_value('Unsaved notes')
    assert prompts == ['Discard changes?']
    accept = True
    page.go_back()
    expect(editor).to_be_hidden()
    assert prompts == ['Discard changes?'] * 2
    page.get_by_role('button', name='Back', exact=True).click()
    expect(page.locator('#add-title')).to_be_visible()
    context.close()


def legacy_collection(browser, origin):
    context = mobile(browser, 390, 844, origin)
    page = context.new_page()
    vault_key = 'mrtictoctalk:/collector-vault/:v2'
    original = json.dumps({'version': 2, 'revision': 'legacy', 'watches': [{
        'id': 'legacy-watch', 'brand': 'Seiko', 'model': 'Legacy edition',
        'reference': 'VG21', 'valuation': 42500
    }]})
    page.add_init_script("localStorage.setItem(" + json.dumps(vault_key) + ", " + json.dumps(original) + ");")
    goto_app(page, origin)
    tab(page, 'Collection')
    expect(page.locator('#watches')).to_contain_text('Legacy edition')
    expect(page.locator('#total')).to_have_text('$425')
    assert page.evaluate('(key) => localStorage.getItem(key)', vault_key) == original
    assert page.evaluate("localStorage.getItem('mrtictoctalk:collection:v1') === null")
    context.close()


def install_steps(browser, origin, user_agent, step, image_name, output=None):
    context = mobile(browser, 412, 915, origin, user_agent)
    page = context.new_page()
    page.add_init_script("window.addEventListener('beforeinstallprompt', event => event.stopImmediatePropagation(), true)")
    goto_app(page, origin)
    page.locator("#onboarding-skip").click()
    install = page.locator('#install-banner').get_by_role('button', name=INSTALL)
    expect(install).to_be_visible()
    install.click()
    expect(page.locator('#install-steps')).to_contain_text(step)
    capture(page, output, image_name)
    page.go_back()
    expect(page.locator('#install-dialog')).not_to_be_visible()
    page.add_init_script("Object.defineProperty(navigator, 'standalone', {value: true});")
    page.reload()
    expect(install).not_to_be_visible()
    tab(page, 'More')
    expect(page.locator('#install-more')).not_to_be_visible()
    context.close()


def update_flow(browser, origin, source):
    context = mobile(browser, 390, 844, origin)
    page = context.new_page()
    goto_app(page, origin)
    page.get_by_role('button', name='Add', exact=True).click()
    page.get_by_role('button', name='Add a watch manually').click()
    page.locator('#add-form').get_by_label('Model', exact=True).fill('Unfinished entry')
    version = int(re.search(r"const VERSION = (\d+);", source)[1])
    next_version = version + 1
    StaticBuild.updated_worker = source.replace(f"const VERSION = {version};", f"const VERSION = {next_version};").encode()
    page.evaluate("navigator.serviceWorker.getRegistration().then(r => r.update())")
    reload = page.get_by_role('button', name='Reload', exact=True)
    expect(reload).to_be_visible()
    reload.click()
    expect(page.locator('#add-form').get_by_label('Model', exact=True)).to_have_value('Unfinished entry')
    expect(page.locator('#status')).to_have_text('Finish editing before reloading.')
    page.get_by_role('button', name='More', exact=True).click()
    reload.click()
    expect(page.locator('#status')).to_have_text('Finish editing before reloading.')
    page.get_by_role('button', name='Add', exact=True).click()
    expect(page.locator('#add-form').get_by_label('Model', exact=True)).to_have_value('Unfinished entry')
    page.get_by_role('button', name='Back to search').click()
    with page.expect_navigation():
        reload.click()
    expect(page.get_by_role('heading', name='Home', exact=True)).to_be_visible()
    assert page.evaluate(f"caches.keys().then(keys => keys.includes('mrtictoctalk-vault-app-shell-{next_version}')"
                         f" && !keys.includes('mrtictoctalk-vault-app-shell-{version}'))")
    context.close()


def summary_and_targets(browser, origin):
    for width in [320, 360, 390, 412, 1280]:
        context = browser.new_context(viewport={'width': width, 'height': 840}, is_mobile=width < 600,
                                      has_touch=width < 600)
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/')
                      else route.abort())
        page = context.new_page()
        page.add_init_script("Object.defineProperty(navigator, 'share', {value: ({text}) => window.shared = text})")
        goto_app(page, origin)
        tab(page, 'Add')
        page.locator('#query').fill('126710BLNR')
        priced = page.locator('#results li').filter(has_text='M126710BLNR · 0003')
        priced.locator('.quick-add').click()
        expect(priced.locator('.owned-badge')).to_be_visible()
        tab(page, 'More')
        backup = json.loads(save_download(page, page.locator('#export-json')))
        duplicate = dict(backup['watches'][0], id='another', purchase=250099, notes='private note')
        backup['watches'].append(duplicate)
        restore(page, 'pair.json', json.dumps(backup).encode())
        tab(page, 'Home')
        page.locator('#share-card summary').click()
        summary = page.locator('#share-text')
        for expected in ['Rolex · 2', '1 of ', 'unique variants']:
            expect(summary).to_contain_text(expected)
        # Money amounts stay off until the owner turns them on.
        expect(page.locator('#include-values')).not_to_be_checked()
        expect(summary).not_to_contain_text('Verified value')
        expect(summary).not_to_contain_text('$23,600')
        expect(page.locator('#include-paid')).not_to_be_checked()
        expect(summary).not_to_contain_text('Purchase total')
        expect(summary).not_to_contain_text('$2,500.99')
        page.locator('#include-values').check()
        expect(summary).to_contain_text('$23,600')
        page.locator('#include-paid').check()
        expect(summary).to_contain_text('$2,500.99')
        page.locator('#include-paid').uncheck()
        expect(summary).not_to_contain_text('$2,500.99')
        # Removing every purchase price resets the opt in, even after one is added back.
        page.locator('#include-paid').check()
        expect(summary).to_contain_text('$2,500.99')
        tab(page, 'More')
        page.locator('#restore-mode').select_option('replace')
        no_paid = dict(backup, watches=[dict(w, purchase=None) for w in backup['watches']])
        restore(page, 'no-paid.json', json.dumps(no_paid).encode())
        tab(page, 'Home')
        expect(page.locator('#include-paid')).not_to_be_checked()
        expect(page.locator('#include-paid')).to_be_disabled()
        tab(page, 'More')
        restore(page, 'pair.json', json.dumps(backup).encode())
        tab(page, 'Home')
        expect(page.locator('#include-paid')).to_be_enabled()
        expect(page.locator('#include-paid')).not_to_be_checked()
        expect(summary).not_to_contain_text('Purchase total')
        expect(summary).not_to_contain_text('$2,500.99')
        page.locator('#share-summary').click()
        assert page.evaluate('window.shared') == summary.text_content()
        assert 'private note' not in summary.text_content()
        check_layout(page, width, 840)
        tab(page, 'Wishlist')
        page.locator('#add-wanted').click()
        page.locator('#query').fill('126710BLNR')
        priced.locator('.quick-add').click()
        tab(page, 'Wishlist')
        card = page.locator('#wanted-watches li').first
        for amount in ['11799.99', '11800']:
            card.locator('button[data-wanted]').click()
            page.locator('#wanted-form input[name=target]').fill(amount)
            page.get_by_role('button', name='Save watch').click()
            expect(page.locator('#wanted-dialog')).to_be_hidden()
            expect(card.locator('.target-hit')).to_have_count(2 if amount == '11800' else 0)
        expect(card).to_contain_text('Official Retail')
        check_layout(page, width, 840)
        tab(page, 'More')
        page.locator('#restore-mode').select_option('replace')
        empty = json.dumps(dict(backup, watches=[])).encode()
        page.locator('#backup-file').set_input_files({'name':'empty.json', 'mimeType':'application/json', 'buffer':empty})
        page.once('dialog', lambda d: d.dismiss())
        page.locator('#import-backup').click()
        expect(page.locator('#backup-feedback')).to_have_text('Restore cancelled.')
        assert len(json.loads(save_download(page, page.locator('#export-json')))['watches']) == 2
        if width == 320:
            page.evaluate('''() => {
                const write = Storage.prototype.setItem;
                Storage.prototype.setItem = function(key, value) {
                    if (key.endsWith('before-replace:v1')) throw new DOMException('Full', 'QuotaExceededError');
                    write.call(this, key, value);
                };
                window.enableStorage = () => { Storage.prototype.setItem = write; };
            }''')
            page.once('dialog', lambda dialog: dialog.accept())
            page.locator('#import-backup').click()
            expect(page.locator('#backup-feedback')).to_contain_text('Your collection is unchanged')
            page.evaluate('enableStorage()')
            assert len(json.loads(save_download(page, page.locator('#export-json')))['watches']) == 2
        restore(page, 'empty.json', empty)
        assert not json.loads(save_download(page, page.locator('#export-json')))['watches']
        copy = save_download(page, page.locator('#recovery'))
        assert len(json.loads(copy)['watches']) == 2
        restore(page, 'recover.json', copy)
        check_layout(page, width, 840)
        context.close()
        print(f'PASS {width}px summary, exact target, cancel, replace and recovery', flush=True)



def wrist_and_brands(chromium, origin, width, height, exported):
    context = mobile(chromium, width, height, origin)
    if width >= 1280:
        context.close()
        profile = TemporaryDirectory(dir=StaticBuild.workspace, ignore_cleanup_errors=True)
        context = chromium.launch_persistent_context(profile.name, executable_path=shutil.which('chromium'),
                                                     viewport={'width': width, 'height': height}, accept_downloads=True)
        context.on('close', lambda _: profile.cleanup())
    with context:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on('console', lambda item: errors.append(item.text) if item.type == 'error' else None)
        page.on('pageerror', lambda error: errors.append(str(error)))
        goto_app(page, origin)
        page.locator('#onboarding-skip').click()
        tab(page, 'Add')
        for reference in ['124060', '126710BLNR', REF]:
            row = quick_result(page, reference)
            if reference == '126710BLNR':
                row = page.locator('#results li').filter(has_text='M126710BLNR · 0002')
            row.locator('.quick-add').click()
            expect(row.locator('.quick-add')).to_have_text('✓')
        tab(page, 'Collection')
        cards = page.locator('#watches li')
        expect(cards).to_have_count(3)
        expect(page.locator('#watches .worn-toggle')).to_have_count(3)
        card = cards.filter(has_text='124060')
        expect(card.locator('.wear-badge')).to_have_text('Not worn yet')
        toggle = card.locator('.worn-toggle')
        expect(toggle).to_have_text('Worn Today')
        toggle.click()
        toggle = page.locator('#watches li').filter(has_text='124060').locator('.worn-toggle')
        expect(toggle).to_have_text('Worn Today ✓')
        expect(toggle).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#watches li').filter(has_text='124060').locator('.wear-badge')).to_have_text('Worn 1× · Today')
        page.reload()
        expect(page.get_by_role('heading', name='Home', exact=True)).to_be_visible()
        tab(page, 'Collection')
        card = page.locator('#watches li').filter(has_text='124060')
        expect(card.locator('.worn-toggle')).to_have_text('Worn Today ✓')
        expect(card.locator('.wear-badge')).to_have_text('Worn 1× · Today')
        card.locator('.worn-toggle').click()
        card = page.locator('#watches li').filter(has_text='124060')
        expect(card.locator('.worn-toggle')).to_have_text('Worn Today')
        expect(card.locator('.worn-toggle')).to_have_attribute('aria-pressed', 'false')
        expect(card.locator('.wear-badge')).to_have_text('Not worn yet')
        page.reload()
        tab(page, 'Collection')
        expect(page.locator('#watches li').filter(has_text='124060').locator('.wear-badge')).to_have_text('Not worn yet')

        # Seed earlier Wrist Check days: 124060 worn 3 days, Hamilton once, BLNR never.
        ids = page.evaluate("""() => Object.fromEntries(JSON.parse(localStorage.getItem('mrtictoctalk:/collector-vault/:v2') || 'null')?.watches?.map(w => [w.reference, w.id]) ?? [])""")
        if not ids:
            ids = page.evaluate("""() => { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i);
              try { const data = JSON.parse(localStorage.getItem(key)); if (Array.isArray(data.watches)) return Object.fromEntries(data.watches.map(w => [w.reference, w.id])); } catch {} } return {}; }""")
        assert {'124060', '126710BLNR', REF} <= set(ids), ids
        today = datetime.date.today()
        day = lambda ago: (today - datetime.timedelta(days=ago)).isoformat()
        page.evaluate("""wear => localStorage.setItem('mrtictoctalk:vault-extras:v1', JSON.stringify(
            {format: 'mrtictoctalk.vault-extras', version: 1, wear, serials: {}}))""",
                      {day(0): [ids['124060']], day(2): [ids['124060'], ids[REF]], day(5): [ids['124060']]})
        page.reload()
        tab(page, 'Collection')
        expect(page.locator('#watches li').filter(has_text='124060').locator('.wear-badge')).to_have_text('Worn 3× · Today')
        expect(page.locator('#watches li').filter(has_text=REF).locator('.wear-badge')).to_have_text('Worn 1× · 2d ago')
        order = lambda: [next(ref for ref in ['124060', '126710BLNR', REF] if ref in text)
                         for text in page.locator('#watches li').all_inner_texts()]
        page.locator('#watch-sort').select_option('most-worn')
        assert order() == ['124060', REF, '126710BLNR'], order()
        page.locator('#watch-sort').select_option('least-worn')
        assert order() == ['126710BLNR', REF, '124060'], order()
        check_layout(page, width, height)

        # Detail view toggle.
        page.locator('#watch-sort').select_option('recent')
        page.locator('#watches li').filter(has_text=REF).locator('.tile-main').click()
        detail = page.locator('.detail-wrist')
        expect(detail.locator('.wear-badge')).to_have_text('Worn 1× · 2d ago')
        detail.locator('.worn-toggle').click()
        expect(page.locator('.detail-wrist .worn-toggle')).to_have_text('Worn Today ✓')
        expect(page.locator('.detail-wrist .wear-badge')).to_have_text('Worn 2× · Today')
        page.go_back()

        # Home brand progress.
        tab(page, 'Home')
        sets = page.locator('#brand-sets')
        expect(sets).to_be_visible()
        expect(sets.locator('.wear-stat')).to_contain_text('Wrist checks this month')
        expect(sets.locator('.wear-stat')).to_contain_text('Worn today: 2')
        labels = sets.locator('.brand-set-label').all_inner_texts()
        assert labels[0].startswith('Rolex · 2 of '), labels
        assert any(label.startswith('Hamilton · 1 of ') for label in labels), labels
        bars = sets.locator('.brand-set progress')
        assert bars.first.get_attribute('value') == '2'
        # Share Summary never includes Wrist Check data.
        page.locator('#share-card summary').click()
        share = page.locator('#share-text').inner_text()
        assert share and not re.search(r'worn|wrist', share, re.I), share
        page.locator('#share-card summary').click()

        # Duplicate copies of one catalogue variant count once, and unmatched manual watches are left out.
        tab(page, 'More')
        saved_backup = json.loads(save_download(page, page.locator('#export-json')))
        sub = next(watch for watch in saved_backup['watches'] if watch['reference'] == '124060')
        assert sub.get('catalogue_id'), sub
        extra = json.loads(json.dumps(saved_backup))
        extra['watches'].append(dict(sub, id='duplicate-sub'))
        extra['watches'].append({'id': 'manual-rolex', 'brand': 'Rolex', 'model': 'Handmade custom piece', 'reference': '',
                                 'era': 'unknown', 'source': 'manual', 'added_on': sub['added_on'],
                                 'purchase_date': '', 'purchase': None, 'estimate': None, 'last_service': '', 'next_service': '',
                                 'condition': '', 'box_papers': '', 'notes': ''})
        page.locator('#restore-mode').select_option('replace')
        restore(page, 'dedupe.json', json.dumps(extra).encode())
        tab(page, 'Collection')
        expect(page.locator('#watches li')).to_have_count(5)
        tab(page, 'Home')
        labels = sets.locator('.brand-set-label').all_inner_texts()
        assert labels[0].startswith('Rolex · 2 of '), labels
        assert any(label.startswith('Hamilton · 1 of ') for label in labels), labels
        assert bars.first.get_attribute('value') == '2'
        page.locator('#share-card summary').click()
        share = page.locator('#share-text').inner_text()
        assert 'Rolex · 4' in share and '3 of ' in share and not re.search(r'worn|wrist', share, re.I), share
        page.locator('#share-card summary').click()
        tab(page, 'More')
        page.locator('#restore-mode').select_option('replace')
        restore(page, 'original.json', json.dumps(saved_backup).encode())
        tab(page, 'Home')
        expect(sets.locator('.brand-set-label').first).to_contain_text('Rolex · 2 of ')
        check_layout(page, width, height)
        sets.locator('.brand-set').first.click()
        expect(page.locator('#query')).to_be_visible()
        brand_select = page.locator('#facets select').first
        expect(brand_select).to_have_value('Rolex')
        rows = page.locator('#results li')
        expect(rows.first).to_be_visible()
        makers = page.evaluate("""() => [...document.querySelectorAll('#results li .tile-copy strong')].map(n => n.textContent)""")
        assert makers and all(text.startswith('Rolex') for text in makers), makers
        check_layout(page, width, height)

        # Backup export carries the Wrist Check days.
        tab(page, 'More')
        backup = json.loads(save_download(page, page.locator('#export-json')))
        wear = backup['vault_extras']['wear']
        assert sorted(d for d, lst in wear.items() if ids['124060'] in lst) == sorted([day(0), day(2), day(5)]), wear
        assert day(0) in wear and ids[REF] in wear[day(0)], wear
        exported.append(backup)
        assert not errors, errors
    return backup


def wrist_restore(browser, origin, backup):
    with mobile(browser, 390, 844, origin) as context:
        page = context.new_page()
        errors = []
        page.on('console', lambda item: errors.append(item.text) if item.type == 'error' else None)
        page.on('pageerror', lambda error: errors.append(str(error)))
        goto_app(page, origin)
        tab(page, 'More')
        restore(page, 'wrist.json', json.dumps(backup).encode())
        tab(page, 'Collection')
        expect(page.locator('#watches li').filter(has_text='124060').locator('.wear-badge')).to_have_text('Worn 3× · Today')
        expect(page.locator('#watches li').filter(has_text='124060').locator('.worn-toggle')).to_have_text('Worn Today ✓')
        saved = page.evaluate("() => JSON.parse(localStorage.getItem('mrtictoctalk:vault-extras:v1')).wear")
        assert saved == backup['vault_extras']['wear'], (saved, backup['vault_extras']['wear'])
        # Merge keeps the restored days.
        tab(page, 'More')
        page.locator('#restore-mode').select_option('merge')
        restore(page, 'wrist.json', json.dumps(backup).encode())
        assert page.evaluate("() => JSON.parse(localStorage.getItem('mrtictoctalk:vault-extras:v1')).wear") == saved
        assert not errors, errors

def milestones_and_compare(chromium, origin, width, height):
    if width >= 1280:
        profile = TemporaryDirectory(dir=StaticBuild.workspace, ignore_cleanup_errors=True)
        context = chromium.launch_persistent_context(profile.name, executable_path=shutil.which('chromium'),
                                                     viewport={'width': width, 'height': height}, accept_downloads=True)
        isolate_external_resources(context, origin)
        context.on('close', lambda _: profile.cleanup())
    else:
        context = mobile(chromium, width, height, origin)
    with context:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors, loaded = [], []
        page.on('console', lambda item: errors.append(item.text) if item.type == 'error' else None)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: loaded.append(urlsplit(request.url).path))
        goto_app(page, origin)
        expect(page.locator('#onboarding')).to_be_visible()
        page.wait_for_timeout(800)
        for lazy in ['/app/milestones.js', '/app/compare.js', '/app/backup.js', '/app/discovery.js',
                     '/app/wishlist-view.js', '/assets/vendor/minisearch-7.2.0.mjs']:
            assert lazy not in loaded, (lazy, loaded)
        expect(page.locator('#milestones')).to_be_hidden()
        page.locator('#onboarding-skip').click()

        def badge(name):
            return page.locator('#milestones .milestone[data-badge="' + name + '"]')

        def owned(reference):
            tab(page, 'Add')
            quick_result(page, reference).locator('.quick-add').click()
            expect(quick_result(page, reference).locator('.quick-add')).to_have_text('✓')

        owned('124060')
        tab(page, 'Home')
        expect(page.locator('#milestones')).to_be_visible()
        expect(badge('multi-brand').locator('.milestone-progress')).to_have_text('1 of 3 brands')
        expect(page.locator('#milestones')).to_be_visible()
        assert '/app/milestones.js' in loaded
        expect(badge('first-watch')).to_have_attribute('data-unlocked', 'true')
        expect(badge('rotation')).to_have_attribute('data-unlocked', 'false')
        expect(badge('rotation').locator('.milestone-progress')).to_have_text('1 of 3 watches')
        expect(badge('backed-up')).to_have_attribute('data-unlocked', 'false')
        owned('310.30.42.50.01.002')
        owned(REF)
        tab(page, 'Home')
        expect(badge('rotation')).to_have_attribute('data-unlocked', 'true')
        expect(badge('multi-brand')).to_have_attribute('data-unlocked', 'true')
        expect(badge('wrist-regular')).to_have_attribute('data-unlocked', 'false')
        expect(badge('five-box').locator('.milestone-progress')).to_have_text('3 of 5 watches')
        check_layout(page, width, height) if width < 1280 else None

        ids = page.evaluate("""() => { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i);
          try { const data = JSON.parse(localStorage.getItem(key)); if (Array.isArray(data.watches)) return data.watches.map(w => w.id); } catch {} } return []; }""")
        assert len(ids) == 3, ids
        today = datetime.date.today()
        wear = {(today - datetime.timedelta(days=ago)).isoformat(): [ids[0]] for ago in (1, 3, 6)}
        page.evaluate("""wear => localStorage.setItem('mrtictoctalk:vault-extras:v1', JSON.stringify(
            {format: 'mrtictoctalk.vault-extras', version: 1, wear, serials: {}}))""", wear)
        page.reload()
        expect(badge('wrist-regular')).to_have_attribute('data-unlocked', 'true')

        # Wishlist target unlocks Wishlist Hunter, and Wishlist Compare opens pre-loaded.
        tab(page, 'Add')
        page.locator('[data-save="wishlist"]').click()
        quick_result(page, '126610LN').locator('.quick-add').click()
        tab(page, 'Wishlist')
        card = page.locator('#wanted-watches li').first
        expect(card.locator('.card-compare')).to_have_text('Compare')
        tab(page, 'Home')
        expect(badge('wishlist-hunter')).to_have_attribute('data-unlocked', 'false')
        tab(page, 'Wishlist')
        card.locator('button[data-wanted]').click()
        page.locator('#wanted-form input[name=target]').fill('9000')
        page.get_by_role('button', name='Save watch').click()
        expect(page.locator('#wanted-dialog')).to_be_hidden()
        tab(page, 'Home')
        expect(badge('wishlist-hunter')).to_have_attribute('data-unlocked', 'true')

        tab(page, 'Wishlist')
        page.locator('#wanted-watches li').first.locator('.card-compare').click()
        dialog = page.locator('#comparison')
        expect(dialog).to_be_visible()
        assert '/app/compare.js' in loaded
        expect(dialog.locator('.compare-row').nth(1)).to_contain_text('126610LN')
        expect(dialog.locator('.compare-row').first.locator('span')).to_have_count(1)
        expect(dialog).to_contain_text('Wishlist target')
        expect(dialog).to_contain_text('$9,000')
        page.locator('#compare-query').fill('124060')
        dialog.locator('#compare-results button').first.click()
        expect(dialog.locator('.compare-row').first.locator('span')).to_have_count(2)
        expect(dialog.locator('.compare-row').nth(1)).to_contain_text('124060')
        assert dialog.evaluate('el => el.scrollWidth <= el.clientWidth')
        page.locator('#close-compare').click()
        expect(dialog).to_be_hidden()

        tab(page, 'Collection')
        owned_card = page.locator('#watches li').filter(has_text='124060')
        owned_card.locator('.card-compare').click()
        expect(dialog).to_be_visible()
        expect(dialog.locator('.compare-row').nth(1)).to_contain_text('124060')
        expect(dialog.locator('.compare-row').first.locator('span')).to_have_count(1)
        expect(page.locator('#compare-pick')).to_be_visible()
        page.locator('#compare-query').fill('126710BLNR')
        dialog.locator('#compare-results button').first.click()
        expect(dialog.locator('.compare-row').first.locator('span')).to_have_count(2)
        expect(dialog.locator('.compare-row').nth(1)).to_contain_text('126710BLNR')
        expect(dialog).to_contain_text('Verified price')
        page.locator('#close-compare').click()
        expect(dialog).to_be_hidden()

        # Detail view Compare shortcut.
        page.locator('#watches li').filter(has_text=REF).locator('.tile-main').click()
        page.locator('#view-content .card-compare').click()
        expect(dialog).to_be_visible()
        expect(dialog.locator('.compare-row').nth(1)).to_contain_text(REF)
        page.locator('#close-compare').click()

        # Only a verified Full Vault export unlocks Vault Backed Up.
        tab(page, 'More')
        records = save_download(page, page.get_by_role('button', name='Export Collection Records Only'))
        assert '/app/backup.js' in loaded
        assert json.loads(records)['backed_up_on'] == ''
        tab(page, 'Home')
        expect(badge('backed-up')).to_have_attribute('data-unlocked', 'false')
        tab(page, 'More')
        restore(page, 'records.json', records)
        expect(page.locator('#backup-reminder')).to_be_visible()
        tab(page, 'Home')
        expect(badge('backed-up')).to_have_attribute('data-unlocked', 'false')
        tab(page, 'More')
        save_download(page, page.locator('#export-bundle'))
        expect(page.locator('.bundle-feedback')).to_contain_text('Backup generated')
        tab(page, 'Home')
        expect(badge('backed-up')).to_have_attribute('data-unlocked', 'true')
        tab(page, 'Add')
        page.locator('[data-save="collection"]').click()
        page.locator('#query').fill('')
        expect(page.locator('#brand-tiles .brand-tile').first).to_be_visible()
        assert '/app/discovery.js' in loaded and '/app/wishlist-view.js' in loaded
        assert not errors, errors

def insights_and_offline(chromium, origin, width, height):
    if width >= 1280:
        profile = TemporaryDirectory(dir=StaticBuild.workspace, ignore_cleanup_errors=True)
        context = chromium.launch_persistent_context(profile.name, executable_path=shutil.which('chromium'),
                                                     viewport={'width': width, 'height': height}, accept_downloads=True)
        context.on('close', lambda _: profile.cleanup())
    else:
        context = mobile(chromium, width, height, origin)
    with context:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors, loaded = [], []
        page.on('console', lambda item: errors.append(item.text) if item.type == 'error' else None)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: loaded.append(urlsplit(request.url).path))
        goto_app(page, origin)
        expect(page.locator('#onboarding')).to_be_visible()
        wait_for_controller(page)
        page.wait_for_timeout(800)
        assert '/app/insights.js' not in loaded, loaded
        assert page.locator('#insights').count() == 0
        page.locator('#onboarding-skip').click()

        def owned(reference):
            tab(page, 'Add')
            quick_result(page, reference).locator('.quick-add').click()
            expect(quick_result(page, reference).locator('.quick-add')).to_have_text('✓')

        def snapshot(selector):
            root = page.locator(selector)
            expect(root).to_be_visible()
            expect(root.get_by_role('heading', name='Collection Snapshot')).to_be_visible()
            return root.locator('.insights-grid > div')

        # Rolex 124060 ($10,050 official US MSRP, 41 mm) plus Hamilton H69439931 (no verified MSRP, 38 mm).
        owned('124060')
        owned(REF)
        tab(page, 'Home')
        cells = snapshot('#insights')
        assert '/app/insights.js' in loaded
        expect(cells.nth(0).locator('dt')).to_have_text('Official US MSRP')
        expect(cells.nth(0).locator('dd')).to_contain_text('$10,050')
        expect(cells.nth(0).locator('.insights-note')).to_have_text('1 of 2 watches priced')
        expect(cells.nth(1).locator('dd')).to_contain_text('2')
        expect(cells.nth(2).locator('dd')).to_contain_text('39.5 mm')
        tab(page, 'Collection')
        cells = snapshot('#collection-insights')
        expect(cells.nth(0).locator('dd')).to_contain_text('$10,050')
        box = page.locator('#collection-insights').bounding_box()
        assert box['x'] >= 0 and box['x'] + box['width'] <= width, box
        assert page.locator('#collection-insights').evaluate('el => el.scrollWidth <= el.clientWidth')
        if width < 1280:
            check_layout(page, width, height)

        # Adding the Omega Speedmaster prices a second watch.
        owned('310.30.42.50.01.002')
        tab(page, 'Home')
        cells = snapshot('#insights')
        expect(cells.nth(0).locator('dd')).to_contain_text('$19,050')
        expect(cells.nth(0).locator('.insights-note')).to_have_text('2 of 3 watches priced')
        expect(cells.nth(1).locator('dd')).to_contain_text('3')
        box = page.locator('#insights').bounding_box()
        assert box['x'] >= 0 and box['x'] + box['width'] <= width, box
        assert page.locator('#insights').evaluate('el => el.scrollWidth <= el.clientWidth')
        share = page.locator('#share-card')
        if share.count():
            assert 'Official US MSRP' not in share.text_content() and 'Collection Snapshot' not in share.text_content()
        text = page.locator('#insights').text_content()
        assert '\u2014' not in text and '\u2013' not in text and ' - ' not in text, text
        if width < 1280:
            check_layout(page, width, height)

        # Offline precache: every lazy module is in the v22 shell cache.
        keys = page.evaluate('caches.keys()')
        assert 'mrtictoctalk-vault-app-shell-22' in keys, keys
        assert not any(key.startswith('mrtictoctalk-vault-app-') and not key.endswith('-22') for key in keys), keys
        cached = page.evaluate("""caches.open('mrtictoctalk-vault-app-shell-22').then(cache =>
            cache.keys().then(requests => requests.map(request => new URL(request.url).pathname)))""")
        for asset in ['/app/insights.js', '/app/discovery.js', '/app/wishlist-view.js', '/app/milestones.js', '/app/compare.js',
                      '/app/wrist.js', '/app/backup.js', '/app/prices.mjs', '/app/price-search.mjs', '/watch-search/collection-actions.js',
                      '/watch-search/photos.js', '/watch-search/lookup.js', '/assets/vendor/minisearch-7.2.0.mjs',
                      '/assets/js/vault-photos.js', '/assets/js/vault-wear-log.js', '/app/observations.json']:
            assert asset in cached, (asset, cached)

        # Offline after the first visit: reload, snapshot and lazy modules still work.
        context.set_offline(True)
        page.reload()
        expect(page.get_by_role('heading', name='Home', exact=True)).to_be_visible()
        cells = snapshot('#insights')
        expect(cells.nth(0).locator('.insights-note')).to_have_text('2 of 3 watches priced')
        tab(page, 'Collection')
        expect(page.locator('#watches li')).to_have_count(3)
        snapshot('#collection-insights')
        tab(page, 'Add')
        page.locator('#query').fill('126610LN')
        expect(page.locator('#results li').first).to_be_visible()
        context.set_offline(False)
        assert not errors, errors

def stale_plain_tab(chromium, origin):
    with mobile(chromium, 390, 844, origin) as context:
        owner = context.new_page()
        owner.goto(origin + '/app/app.css')
        owner.evaluate("""async () => {
          window.vault = await import('/app/collection-store.js');
          vault.install();
          const {openCollection} = await import('/watch-search/collection-store.js');
          const db = openCollection();
          await db.add({brand:'Casio', model:'Original', reference:'F91'}, db.load().revision);
        }""")
        stale = context.new_page()
        # Hold the event until after the attempted save. The synchronous guard
        # must protect the write even before this tab hears about the change.
        stale.add_init_script("addEventListener('storage', e => e.stopImmediatePropagation(), true)")
        goto_app(stale, origin)
        assert not stale.evaluate("performance.getEntriesByType('resource').some(r => r.name.endsWith('/app/collection-store.js'))")
        await_enable = "() => vault.enableEncryption('synthetic browser passphrase')"
        owner.evaluate(await_enable)
        refused = stale.evaluate("""async () => {
          const {openCollection} = await import('/watch-search/collection-store.js');
          const db = openCollection();
          try {
            await db.add({brand:'Casio',model:'Stale',reference:'F92'}, db.load().revision);
            return false;
          } catch { return true; }
        }""")
        assert refused
        assert owner.evaluate("""async () => {
          await vault.lock();
          await vault.unlock('synthetic browser passphrase');
          const {openCollection} = await import('/watch-search/collection-store.js');
          return openCollection().load().watches.map(w => w.model);
        }""") == ['Original']


def backup_integrity(chromium, origin):
    with mobile(chromium, 390, 844, origin) as context:
        page = context.new_page()
        goto_app(page, origin)
        page.locator('#onboarding-skip').click()
        tab(page, 'Add')
        quick_result(page, '124060').locator('.quick-add').click()
        expect(quick_result(page, '124060').locator('.quick-add')).to_have_text('✓')
        tab(page, 'More')
        reminder = page.locator('#backup-reminder')
        records = json.loads(save_download(page, page.locator('#export-json')))
        assert records['backed_up_on'] == ''
        expect(reminder).to_be_visible()

        def full_backup():
            bundle = save_download(page, page.locator('#export-bundle'))
            expect(page.locator('.bundle-feedback')).to_contain_text('Backup generated')
            expect(reminder).to_be_hidden()
            return bundle

        full_backup()
        records['backed_up_on'] = datetime.date.today().isoformat()
        records['vault_extras'] = {'version': 1, 'wear': {}, 'serials': {records['watches'][0]['id']: 'TEST123'}}
        restore(page, 'records.json', json.dumps(records).encode())
        expect(reminder).to_be_visible()
        full_backup()
        wishlist = {'format': 'mrtictoctalk.app-wishlist', 'version': 1,
                    'watches': [{'id': 'wish1', 'brand': 'Casio', 'model': 'Digital', 'reference': 'F91', 'target': None}]}
        restore(page, 'wishlist.json', json.dumps(wishlist).encode())
        expect(reminder).to_be_visible()
        bundle = full_backup()
        restore(page, 'unchanged.json', json.dumps(wishlist).encode())
        expect(reminder).to_be_hidden()
        page.locator('#bundle-file').set_input_files({'name': 'full.json', 'mimeType': 'application/json', 'buffer': bundle})
        page.once('dialog', lambda dialog: dialog.accept())
        page.get_by_role('button', name='Import Full Vault Bundle', exact=True).click()
        expect(page.locator('.bundle-feedback')).to_contain_text('PASS')
        expect(reminder).to_be_hidden()
        page.reload()
        tab(page, 'More')
        expect(page.locator('#bundle-backup-status')).to_contain_text('Last complete Vault backup')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('build', type=Path)
    parser.add_argument('--screens', type=Path)
    parser.add_argument('--backup-only', action='store_true', help='Run the backup integrity flow')
    parser.add_argument('--milestones-only', action='store_true', help='Run the mobile and desktop badge and Compare flows')
    args = parser.parse_args()
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    StaticBuild.workspace = args.build.resolve().parent
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticBuild, directory=args.build.resolve())) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = 'http://127.0.0.1:' + str(server.server_port)
        with sync_playwright() as playwright:
            if args.backup_only or not args.milestones_only:
                backup_integrity(playwright.chromium, origin)
                print('Backup integrity passed', flush=True)
                stale_plain_tab(playwright.chromium, origin)
                print('Stale plain tab refused the save', flush=True)
                if args.backup_only and not args.milestones_only:
                    return
            if args.milestones_only:
                for width, height in [(390, 844), (1280, 800)]:
                    milestones_and_compare(playwright.chromium, origin, width, height)
                    print(f'{width} × {height}: milestones and Compare passed', flush=True)
                return
            desktop = playwright.chromium.launch(executable_path=shutil.which('chromium'))
            summary_and_targets(desktop, origin)
            desktop.close()
            browser = playwright.chromium
            for width, height in VIEWPORTS:
                backup, wanted = main_flow(browser, origin, width, height, args.screens if width == 412 else None)
                if width == 412:
                    round_trip(browser, origin, backup, wanted)
                    backup_with_photos_in_find(browser, origin, backup)
                    bulk_delete_cleanup(browser, origin, backup)
                print(f'{width} × {height}: catalogue, collection, offline Wishlist, installability and layout passed', flush=True)
            exported = []
            wrist_and_brands(browser, origin, 390, 844, exported)
            wrist_and_brands(browser, origin, 1280, 800, exported)
            wrist_restore(browser, origin, exported[0])
            milestones_and_compare(browser, origin, 390, 844)
            milestones_and_compare(browser, origin, 1280, 800)
            insights_and_offline(browser, origin, 390, 844)
            insights_and_offline(browser, origin, 1280, 800)
            print('Collection Snapshot, lazy insights and offline v22 precache on 390px and 1280px passed', flush=True)
            print('Collector Badges, card Compare shortcuts and lazy modules on 390px and 1280px passed', flush=True)
            print('Wrist Check, wear sorting, brand progress and wear backup on 390px and 1280px passed', flush=True)
            add_destination_history(browser, origin)
            edit_history(browser, origin)
            print('Add destination history, clean editor exits and repeated Back passed', flush=True)
            legacy_collection(browser, origin)
            install_steps(browser, origin, CHROME, 'Tap the ⋮ menu', '14-install-chrome', args.screens)
            install_steps(browser, origin, SAMSUNG, 'Tap Add page to.', '14b-install-samsung', args.screens)
            install_steps(browser, origin, SAFARI, 'Tap Add to Home Screen.', '14c-install-ios', args.screens)
            update_flow(browser, origin, (args.build / 'app/sw.js').read_text())
            print('Backup restore, legacy storage, install instructions, persistence and safe update passed', flush=True)
        server.shutdown()


if __name__ == '__main__':
    main()
