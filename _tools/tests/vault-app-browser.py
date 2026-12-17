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

from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright


VIEWPORTS = [(320, 740), (360, 800), (390, 844), (412, 915)]
REF = 'H69439931'
INSTALL = 'Install the Vault app'
SAFARI = ('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) '
          'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
CHROME = ('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 '
          '(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')


class StaticBuild(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.webmanifest': 'application/manifest+json', '.mjs': 'text/javascript'}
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


def mobile(chromium, width, height, origin, user_agent=CHROME):
    profile = TemporaryDirectory(dir=StaticBuild.workspace, ignore_cleanup_errors=True)
    context = chromium.launch_persistent_context(profile.name, executable_path=shutil.which('chromium'),
                                                 viewport={'width': width, 'height': height}, is_mobile=True,
                                                 has_touch=True, user_agent=user_agent, accept_downloads=True,
                                                 args=['--bypass-app-banner-engagement-checks'])
    context.on('close', lambda _: profile.cleanup())
    context.route(re.compile(r'^https?://(?!' + re.escape(urlsplit(origin).netloc) + r'/)'), lambda route:
                  route.fulfill(body='', content_type='text/javascript') if route.request.resource_type == 'script'
                  else route.fulfill(status=204, body=''))
    return context


def check_layout(page, width, height):
    measured = page.evaluate("""() => [
      document.documentElement.clientWidth, document.documentElement.scrollWidth,
      ...[...document.querySelectorAll('button, main a, input, textarea')].filter(node => node.getClientRects().length)
        .map(node => { const rect = node.getBoundingClientRect(); return Math.min(rect.width, rect.height); })
    ]""")
    assert measured[:2] == [width, width], measured
    assert all(size >= 48 for size in measured[2:]), measured
    assert page.locator('nav').bounding_box()['y'] + page.locator('nav').bounding_box()['height'] <= height


def capture(page, output, name):
    if output:
        page.screenshot(path=str(output / (name + '.png')), animations='disabled')


def goto_app(page, origin):
    response = page.goto(origin + '/app/')
    assert response.ok
    expect(page.get_by_role('heading', name='My Collection')).to_be_visible()
    page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
    assert page.evaluate('isSecureContext')
    assert page.evaluate('navigator.serviceWorker.controller.scriptURL') == origin + '/app/sw.js'
    expect(page.locator('meta[name=robots]')).to_have_attribute('content', 'noindex, nofollow')


def ensure_install_event(page):
    try:
        page.wait_for_function('Boolean(window.nativeInstallEvent)', timeout=1500)
        return 'native'
    except PlaywrightTimeout:
        page.evaluate('''() => {
          const event = new Event('beforeinstallprompt', {cancelable: true});
          window.nativeInstallEvent = event;
          dispatchEvent(event);
        }''')
        return 'simulated'


def choose_watch(page, reference=REF):
    page.get_by_role('button', name='Add', exact=True).click()
    expect(page.locator('#query')).to_be_focused()
    page.locator('#query').fill(reference)
    page.locator('#results button').filter(has_text=reference).first.click()
    expect(page.get_by_role('heading', name='Is this your watch?')).to_be_visible()


def save_download(page, control):
    with page.expect_download() as info:
        control.click()
    return info.value.path().read_bytes()


def add_wishlist_watch(page, width, height, output):
    owned = page.evaluate("localStorage.getItem('mrtictoctalk:collection:v1')")
    page.get_by_role('button', name='Wishlist', exact=True).click()
    expect(page.locator('#empty-wishlist')).to_be_visible()
    check_layout(page, width, height)
    page.get_by_role('button', name='Add to Wishlist', exact=True).click()
    editor = page.get_by_role('dialog', name='Add to Wishlist')
    editor.get_by_label('Brand (optional)').fill('Omega')
    editor.get_by_label('Model', exact=True).fill('Speedmaster')
    editor.get_by_label('Reference (optional)').fill('WISHLIST-FIXTURE')
    editor.get_by_label('Target price (USD)').fill('-4500')
    check_layout(page, width, height)
    editor.get_by_role('button', name='Save watch').click()
    expect(editor.get_by_role('alert')).to_contain_text('Enter an amount')
    editor.get_by_label('Target price (USD)').fill('4,500.25')
    editor.get_by_role('button', name='Save watch').click()
    card = page.get_by_role('button', name='Edit Omega Speedmaster WISHLIST-FIXTURE')
    expect(card).to_contain_text('$4,500.25')
    expect(page.locator('#empty-wishlist')).not_to_be_visible()
    assert page.evaluate("localStorage.getItem('mrtictoctalk:collection:v1')") == owned
    check_layout(page, width, height)
    capture(page, output, f'{width}-wishlist')
    card.click()
    expect(page.get_by_label('Target price (USD)')).to_have_value('4500.25')
    capture(page, output, f'{width}-wishlist-edit')
    page.get_by_role('button', name='Cancel', exact=True).click()


def edit_and_remove_offline(page, width, height):
    page.get_by_role('button', name='Wishlist', exact=True).click()
    card = page.get_by_role('button', name='Edit Omega Speedmaster WISHLIST-FIXTURE')
    expect(card).to_contain_text('$4,500.25')
    card.click()
    page.get_by_label('Target price (USD)').fill('4000.05')
    page.get_by_role('button', name='Save watch').click()
    expect(card).to_contain_text('$4,000.05')
    card.click()
    page.get_by_role('button', name='Remove watch', exact=True).click()
    check_layout(page, width, height)
    page.get_by_role('button', name='Keep watch').click()
    expect(page.get_by_label('Target price (USD)')).to_have_value('4000.05')
    page.get_by_role('button', name='Remove watch', exact=True).click()
    page.get_by_role('button', name='Remove from Wishlist').click()
    expect(page.locator('#empty-wishlist')).to_be_visible()
    page.reload()
    page.get_by_role('button', name='Wishlist', exact=True).click()
    expect(page.locator('#empty-wishlist')).to_be_visible()
    page.get_by_role('button', name='Collection', exact=True).click()
    expect(page.locator('#total')).to_have_text('$810.25')


def main_flow(browser, origin, width, height, output):
    context = mobile(browser, width, height, origin)
    page = context.new_page()
    errors, requests = [], []
    page.on('console', lambda item: errors.append(item.text) if item.type == 'error' else None)
    page.on('pageerror', lambda error: errors.append(str(error)))
    context.on('request', lambda request: requests.append((request.method, request.url, request.post_data or '')))
    page.add_init_script("""window.persistCalls = 0;
      navigator.storage.persisted = async () => false;
      navigator.storage.persist = async () => { window.persistCalls++; return true; };
      window.addEventListener('beforeinstallprompt', e => { if (e.isTrusted) window.nativeInstallEvent = e; });""")

    goto_app(page, origin)
    expect(page.get_by_role('heading', name='Your collection starts here')).to_be_visible()
    expect(page.locator('header img')).to_have_attribute('alt', 'MrTicTocTalk')
    assert page.locator('header nav, footer').count() == 0
    assert page.request.get(origin + '/app/manifest.webmanifest').headers['content-type'] == 'application/manifest+json'
    cdp = context.new_cdp_session(page)
    build_manifest = cdp.send('Page.getAppManifest')
    assert not build_manifest['errors'], build_manifest
    installability = cdp.send('Page.getInstallabilityErrors')
    assert not installability['installabilityErrors'], installability
    assert page.evaluate("navigator.serviceWorker.getRegistration('/collector-vault/').then(r => !r)")
    event_mode = ensure_install_event(page)
    print(f'{width}px install event: {event_mode}', flush=True)
    native_prompt = page.locator('#install-banner').get_by_role('button', name=INSTALL)
    expect(native_prompt).to_be_visible()
    check_layout(page, width, height)
    capture(page, output, f'{width}-install')
    page.locator('#install-banner').get_by_role('button', name='Dismiss').click()
    check_layout(page, width, height)
    capture(page, output, f'{width}-empty')

    page.reload()
    ensure_install_event(page)
    expect(native_prompt).not_to_be_visible()
    page.get_by_role('button', name='More', exact=True).click()
    more_prompt = page.locator('#install-more').get_by_role('button', name=INSTALL)
    expect(more_prompt).to_be_visible()
    # Instrument the dialog call. A true native event and Chrome's installability
    # checks above cover eligibility, while the operating system owns its UI.
    page.evaluate("""() => {
      window.promptCalls = 0;
      window.nativeInstallEvent.prompt = async () => { window.promptCalls++; };
    }""")
    more_prompt.click()
    assert page.evaluate('window.promptCalls') == 1
    page.evaluate("dispatchEvent(new Event('appinstalled'))")
    page.wait_for_function('window.persistCalls === 1')
    expect(more_prompt).not_to_be_visible()

    page.get_by_role('button', name='Add', exact=True).click()
    expect(page.locator('#query')).to_be_focused()
    for term in ['Hamilton', 'Khaki Field', 'Batman', REF]:
        page.locator('#query').fill(term)
        expect(page.locator('#results li').first).to_be_visible()
    check_layout(page, width, height)
    page.locator('#query').fill('Batman')
    expect(page.locator('#results button').filter(has_text='126710BLNR').first).to_be_visible()
    capture(page, output, f'{width}-add')
    page.locator('#query').fill(REF)
    page.locator('#results button').filter(has_text=REF).first.click()
    expect(page.get_by_role('heading', name='Is this your watch?')).to_be_visible()
    page.get_by_role('button', name='Add to My Collection').click()
    expect(page.locator('#total')).to_have_text('$675')
    expect(page.locator('#watches')).to_contain_text('Retail price')

    page.locator('#watches button').filter(has_text=REF).click()
    page.get_by_label('Personal estimate (USD)').fill('810.25')
    page.get_by_role('button', name='Save changes').click()
    expect(page.locator('#total')).to_have_text('$810.25')
    choose_watch(page)
    page.get_by_role('button', name='Add to My Collection').click()
    expect(page.get_by_role('alert')).to_have_text('Already in your collection. Add another?')
    expect(page.get_by_role('button', name='Add another')).to_be_visible()
    page.get_by_role('button', name='Back to search').click()
    page.get_by_role('button', name='Add a watch manually').click()
    page.locator('#add-form').get_by_label('Brand', exact=True).fill('Independent')
    page.locator('#add-form').get_by_label('Model', exact=True).fill('Private workshop piece')
    page.locator('#add-form').get_by_label('Reference', exact=True).fill('PRIVATE-FIXTURE')
    page.get_by_role('button', name='Add to My Collection').click()
    expect(page.locator('#watches')).to_contain_text('Add value')
    choose_watch(page, '124060')
    page.get_by_role('button', name='Add to My Collection').click()
    expect(page.locator('#missing')).to_have_text('2 of 3 watches have no value yet')
    expect(page.locator('#watches figcaption a').first).to_be_visible()
    check_layout(page, width, height)
    capture(page, output, f'{width}-home')
    add_wishlist_watch(page, width, height, output)

    if width == 390:
        # Use the production helpers to seed a private owner photo and Vault extras.
        page.evaluate("""async () => {
          const { openCollection } = await import('/watch-search/collection-store.js');
          const { openExtras } = await import('/assets/js/vault-wear-log.js');
          const { openPhotoStore, preparePhoto } = await import('/assets/js/vault-photos.js');
          const watch = openCollection().load().watches.find(w => w.reference === 'H69439931');
          const extras = openExtras();
          extras.toggle('2025-02-03', watch.id);
          extras.serial(watch.id, 'PRIVATE-SERIAL-123');
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 32;
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
          await openPhotoStore().set(watch.id, await preparePhoto(blob));
        }""")
        page.reload()
        expect(page.get_by_alt_text('Owner photo')).to_be_visible()

    page.get_by_role('button', name='More', exact=True).click()
    expect(page.locator('#backup-reminder')).to_be_visible()
    backup = save_download(page, page.get_by_role('button', name='Export backup (JSON)'))
    expect(page.locator('#backup-reminder')).not_to_be_visible()
    csv = save_download(page, page.get_by_role('button', name='Export spreadsheet (CSV)'))
    data = json.loads(backup)
    assert b'WISHLIST-FIXTURE' not in backup and b'WISHLIST-FIXTURE' not in csv
    watch = next(watch for watch in data['watches'] if watch['reference'] == REF)
    assert watch['estimate'] == 81025
    assert watch['vault']['estimateDate'] == datetime.date.today().isoformat()
    if width == 390:
        assert data['vault_extras']['wear']['2025-02-03'] == [watch['id']]
        assert data['vault_extras']['serials'][watch['id']] == 'PRIVATE-SERIAL-123'
        assert data['vault_photos']['photos'][watch['id']].startswith('data:image/jpeg;base64,')

    context.set_offline(True)
    network = {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1}
    cdp.send('Network.emulateNetworkConditions', network)
    cdp.send('Network.overrideNetworkState', network)
    page.wait_for_function('navigator.onLine === false')
    assert page.evaluate("fetch('/collector-vault/', {cache: 'no-store'}).then(() => false, () => true)")
    page.reload(wait_until='load')
    expect(page.locator('#offline')).to_be_visible()
    expect(page.locator('#total')).to_have_text('$810.25')
    expect(page.locator('#watches')).to_contain_text(REF)
    check_layout(page, width, height)
    capture(page, output, f'{width}-offline')
    edit_and_remove_offline(page, width, height)
    choose_watch(page)
    context.set_offline(False)
    network['offline'] = False
    cdp.send('Network.emulateNetworkConditions', network)
    cdp.send('Network.overrideNetworkState', network)
    # Chromium logs the intentionally failed, uncached network probe.
    errors[:] = [error for error in errors if 'net::ERR_INTERNET_DISCONNECTED' not in error]
    assert not errors, (width, errors)
    app_requests = requests[:]
    assert all(method == 'GET' and url.startswith(origin + '/') and not body
               for method, url, body in app_requests), app_requests
    for private in ('PRIVATE-FIXTURE', 'PRIVATE-SERIAL-123', 'Private workshop piece', '810.25', 'WISHLIST-FIXTURE', '4500.25', '4000.05'):
        assert private not in unquote(str(app_requests)), private

    vault = context.new_page()
    vault.goto(origin + '/collector-vault/')
    expect(vault.locator('#watch-list')).to_contain_text(REF)
    expect(vault.locator('#watch-list')).to_contain_text('$810.25')
    assert vault.evaluate('navigator.serviceWorker.controller === null')
    if width == 390:
        assert save_download(vault, vault.locator('#export-csv')) == csv
        assert json.loads(save_download(vault, vault.locator('#export-json'))) == data
        return context, backup
    context.close()
    return None


def round_trip(browser, origin, backup):
    context = mobile(browser, 390, 844, origin)
    vault = context.new_page()
    vault.goto(origin + '/collector-vault/')
    vault.locator('#import-file').set_input_files(
        {'name': 'app-backup.json', 'mimeType': 'application/json', 'buffer': backup})
    vault.locator('#import-apply').click()
    expect(vault.locator('#vault-status')).to_contain_text('1 photo restored')
    app = context.new_page()
    goto_app(app, origin)
    expect(app.get_by_alt_text('Owner photo')).to_be_visible()
    expect(app.locator('#total')).to_have_text('$810.25')
    vault.locator('.watch-record').filter(has_text=REF).get_by_role('button', name='Edit watch').click()
    vault.get_by_label('Personal estimate (USD)').fill('900.00')
    vault.get_by_role('button', name='Save watch').click()
    expect(app.locator('#total')).to_have_text('$900')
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
    expect(page.locator('#watches')).to_contain_text('Legacy edition')
    expect(page.locator('#total')).to_have_text('$425')
    assert page.evaluate('(key) => localStorage.getItem(key)', vault_key) == original
    assert page.evaluate("localStorage.getItem('mrtictoctalk:collection:v1') === null")
    context.close()


def install_ios(browser, origin, width, height):
    context = mobile(browser, width, height, origin, SAFARI)
    page = context.new_page()
    goto_app(page, origin)
    page.evaluate("""() => {
        const event = new Event('beforeinstallprompt', {cancelable: true});
        event.prompt = () => Promise.reject(new Error('iOS must use the Share menu'));
        dispatchEvent(event);
    }""")
    expect(page.locator('#install-banner').get_by_text('Tap Share, then Add to Home Screen.')).to_be_visible()
    page.locator('#install-banner').get_by_role('button', name='Dismiss').click()
    page.reload()
    expect(page.locator('#install-banner')).not_to_be_visible()
    page.get_by_role('button', name='More', exact=True).click()
    expect(page.locator('#install-more').get_by_text('Tap Share, then Add to Home Screen.')).to_be_visible()
    page.add_init_script("Object.defineProperty(navigator, 'standalone', {value: true});")
    page.reload()
    page.get_by_role('button', name='More', exact=True).click()
    expect(page.locator('#install-more')).not_to_be_visible()
    context.close()


def update_flow(browser, origin, source):
    context = mobile(browser, 390, 844, origin)
    page = context.new_page()
    goto_app(page, origin)
    page.get_by_role('button', name='Add', exact=True).click()
    page.get_by_role('button', name='Add a watch manually').click()
    page.locator('#add-form').get_by_label('Model', exact=True).fill('Unfinished entry')
    version = re.search(r"const VERSION = '([^']+)';", source)[1]
    StaticBuild.updated_worker = source.replace(f"const VERSION = '{version}';", "const VERSION = 'test';").encode()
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
    expect(page.get_by_role('heading', name='My Collection')).to_be_visible()
    assert page.evaluate("caches.keys().then(keys => keys.includes('mrtictoctalk-vault-app-shell-test')"
                         f" && !keys.includes('mrtictoctalk-vault-app-shell-{version}'))")
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('build', type=Path)
    parser.add_argument('--screens', type=Path)
    args = parser.parse_args()
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    StaticBuild.workspace = args.build.resolve().parent
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticBuild, directory=args.build.resolve())) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = 'http://127.0.0.1:' + str(server.server_port)
        with sync_playwright() as playwright:
            browser = playwright.chromium
            for width, height in VIEWPORTS:
                run = main_flow(browser, origin, width, height, args.screens if width != 320 else None)
                if run:
                    context, backup = run
                    context.close()
                    round_trip(browser, origin, backup)
                print(f'{width} × {height}: collection, offline Wishlist, installability and layout passed', flush=True)
            legacy_collection(browser, origin)
            for width, height in VIEWPORTS:
                install_ios(browser, origin, width, height)
                print(f'{width} × {height}: iOS install hint, dismissal and standalone mode passed', flush=True)
            update_flow(browser, origin, (args.build / 'app/sw.js').read_text())
            print('Backup restore, legacy storage, iOS hint, storage persistence request and safe update passed', flush=True)
        server.shutdown()


if __name__ == '__main__':
    main()
