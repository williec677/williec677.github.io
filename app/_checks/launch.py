"""Launch checks for the built Vault app using Python Playwright and local Chromium.

Run python app/_checks/launch.py /path/to/jekyll/build [--screens /path/to/output].
The Android pass uses a 412 × 892 CSS pixel viewport at 3.5 DPR. It does not install
on a physical device or validate the Android OS install sheet.
"""

import argparse
from contextlib import contextmanager
import importlib.util
import json
from pathlib import Path
import re
import shutil
import sys
import traceback

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    'vault_phase_checks', Path(__file__).resolve().parents[2] / '_tools/tests/vault-app-browser.py')
phase = importlib.util.module_from_spec(spec)
spec.loader.exec_module(phase)
expect = phase.expect
WIDTH, HEIGHT = 412, 892
ANDROID = ('Mozilla/5.0 (Linux; Android 15; SM-S938U) AppleWebKit/537.36 '
           '(KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36')
REF = 'H69439931'


def phone(browser, origin, height=HEIGHT):
    context = browser.new_context(viewport={'width': WIDTH, 'height': height}, device_scale_factor=3.5,
                                  is_mobile=True, has_touch=True, user_agent=ANDROID,
                                  accept_downloads=True)
    context.route(re.compile(r'^https?://(?!' + re.escape(phase.urlsplit(origin).netloc) + r'/)'),
                  lambda route: route.abort())
    return context


@contextmanager
def install_profile(browser, origin):
    with phase.TemporaryDirectory(dir=phase.StaticBuild.directory.parent) as profile:
        with browser.browser_type.launch_persistent_context(
                profile, executable_path=shutil.which('chromium'),
                viewport={'width': WIDTH, 'height': HEIGHT}, device_scale_factor=3.5,
                is_mobile=True, has_touch=True, user_agent=ANDROID,
                args=['--bypass-app-banner-engagement-checks']) as context:
            context.route(re.compile(r'^https?://(?!' + re.escape(phase.urlsplit(origin).netloc) + r'/)'),
                          lambda route: route.abort())
            context.add_init_script("""window.addEventListener('beforeinstallprompt', event => {
                if (!event.isTrusted) return;
                event.preventDefault();
                event.stopImmediatePropagation();
            });""")
            yield context


def capture(page, output, name):
    if output:
        page.screenshot(path=str(output / (name + '.png')), animations='disabled', scale='css')


def tab(page, name):
    page.locator('nav').get_by_role('button', name=name, exact=True).click()


def add_owned(page, reference=REF):
    tab(page, 'Add')
    row = phase.quick_result(page, reference)
    row.locator('.quick-add').click()
    expect(row.locator('.owned-badge')).to_be_visible()
    tab(page, 'Collection')


def edit_owned(page):
    page.locator('#view-content').get_by_role('button', name='Edit', exact=True).click()


def discovery(browser, origin, output):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        context.set_offline(True)
        page.reload()
        page.locator('#onboarding-add').tap()
        filters = page.locator('#facets')
        for label, value in [('Brand', 'Hamilton'), ('Metal', 'Steel'), ('Dial', 'Black'), ('Case size', '38 mm')]:
            filters.get_by_label(label, exact=True).select_option(value)
        row = phase.quick_result(page, REF)
        expect(page.locator('#brand-progress progress')).to_have_attribute('value', '0')
        page.locator('[data-save=wishlist]').tap()
        expect(page.locator('#query')).to_have_value(REF)
        row.locator('.quick-add').tap()
        expect(page.locator('#wanted-watches')).to_contain_text(REF)
        expect(page.locator('#brand-progress progress')).to_have_attribute('value', '0')
        page.locator('[data-save=collection]').tap()
        row.locator('.quick-add').tap()
        expect(row.locator('.owned-badge')).to_be_visible()
        expect(page.locator('#brand-progress progress')).to_have_attribute('value', '1')
        phase.check_layout(page, WIDTH, HEIGHT)
        capture(page, output, 's25-owned')
        row.locator('.tile-main').tap()
        expect(page.locator('#preview-dialog progress')).to_have_attribute('value', '1')
        page.get_by_role('button', name='Close', exact=True).tap()
        page.locator('#reset-facets').tap()
        expect(page.locator('#query')).to_have_value(REF)
        page.locator('#query').fill('')
        expect(page.locator('[data-brand=Hamilton] progress')).to_have_attribute('value', '1')
        page.reload()
        expect(page.locator('#collection-progress progress')).to_have_attribute('value', '1')

        # Two variants share a reference. Each uses only its own exact variant price.
        tab(page, 'Add')
        filters.get_by_label('Brand', exact=True).select_option('Rolex')
        page.locator('#query').fill('126710BLNR')
        jubilee = page.locator('#results li').filter(has_text='M126710BLNR · 0002')
        oyster = page.locator('#results li').filter(has_text='M126710BLNR · 0003')
        expect(jubilee).to_contain_text('$12,000')
        expect(jubilee).not_to_contain_text('$11,800')
        expect(oyster).to_contain_text('$11,800')
        expect(oyster).not_to_contain_text('$12,000')
        expect(page.locator('#results')).not_to_contain_text(re.compile(r'[-–—]'))
        jubilee.locator('.quick-add').tap()
        expect(jubilee.locator('.quick-add')).to_have_text('✓')
        expect(oyster.locator('.quick-add')).to_have_text('Add')
        expect(page.locator('#total')).to_have_text('$12,000')
        oyster.locator('.quick-add').tap()
        expect(page.locator('#brand-progress progress')).to_have_attribute('value', '2')
        expect(page.locator('#total')).to_have_text('$23,800')
        phase.check_layout(page, WIDTH, HEIGHT)
        capture(page, output, 's25-variants')
        page.locator('#snackbars').get_by_role('button', name='Undo').tap()
        expect(page.locator('#brand-progress progress')).to_have_attribute('value', '1')
        expect(oyster.locator('.quick-add')).to_have_text('Add')
        expect(page.locator('#total')).to_have_text('$12,000')


def phone_layout(browser, origin, output):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        phase.check_layout(page, WIDTH, HEIGHT)
        assert page.evaluate('devicePixelRatio') == 3.5
        capture(page, output, 's25-collection')
        tab(page, 'Wishlist')
        opener = page.locator('#manual-wanted')
        assert opener.evaluate("node => getComputedStyle(node).webkitTapHighlightColor") == 'rgba(0, 0, 0, 0)'
        opener.tap()
        editor = page.get_by_role('dialog', name='Add to Wishlist')
        brand = editor.get_by_label('Brand (optional)')
        long_brand = 'IndependentWatchmaker' * 5
        brand.fill(long_brand)
        expect(brand).to_have_value(long_brand)
        assert brand.evaluate("""field => field.scrollWidth <= field.clientWidth &&
          field.scrollHeight <= field.clientHeight + 1 &&
          field.clientHeight > 2 * parseFloat(getComputedStyle(field).lineHeight)""")
        for field in (brand, editor.get_by_label('Target price (USD, optional)')):
            assert field.evaluate("node => getComputedStyle(node).webkitTapHighlightColor") == 'rgba(0, 0, 0, 0)'
        model = editor.get_by_label('Model', exact=True)
        name = 'UnbrokenModel' * 12
        model.fill(name)
        expect(model).to_have_value(name)
        assert model.evaluate("""input => input.tagName === 'TEXTAREA' &&
            input.scrollWidth <= input.clientWidth && input.scrollHeight <= input.clientHeight + 1 &&
            input.clientHeight > 2 * parseFloat(getComputedStyle(input).lineHeight)
        """)
        editor.get_by_label('Target price (USD, optional)').fill('1234.50')
        capture(page, output, 's25-wishlist-editor')
        # Shrink the layout viewport to exercise the available height with a keyboard open.
        context.new_cdp_session(page).send('Emulation.setDeviceMetricsOverride', {
            'width': WIDTH, 'height': 480, 'deviceScaleFactor': 3.5, 'mobile': True})
        editor.get_by_role('button', name='Save watch').tap()
        expect(page.locator('#wanted-watches')).to_contain_text('$1,234.50')
        page.get_by_role('button', name='Edit ' + long_brand + ' ' + name).tap()
        expect(page.get_by_role('dialog').get_by_label('Model', exact=True)).to_have_value(name)
        expect(page.get_by_role('dialog').get_by_label('Brand (optional)')).to_have_value(long_brand)
        page.get_by_role('dialog').get_by_role('button', name='Cancel', exact=True).tap()
        page.wait_for_function('!history.state?.vaultDialog')
        phase.check_layout(page, WIDTH, 480)
        tab(page, 'More')
        phase.check_layout(page, WIDTH, 480)
        assert page.evaluate("document.querySelector('meta[name=viewport]').content.includes('interactive-widget=resizes-content')")
        page.get_by_role('button', name='Import backup').scroll_into_view_if_needed()
        assert page.get_by_role('button', name='Import backup').bounding_box()['y'] < page.locator('nav').bounding_box()['y']


def pwa(browser, origin, output):
    with install_profile(browser, origin) as context:
        page = context.pages[0]
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        phase.goto_app(page, origin)
        cdp = context.new_cdp_session(page)
        manifest = cdp.send('Page.getAppManifest')
        assert not manifest['errors'], manifest
        eligibility = cdp.send('Page.getInstallabilityErrors')
        assert not eligibility['installabilityErrors'], eligibility
        response = page.request.get(origin + '/app/manifest.webmanifest')
        assert response.headers['content-type'].split(';')[0] == 'application/manifest+json'
        data = response.json()
        assert (data['id'], data['start_url'], data['scope'], data['display']) == ('/app/', '/app/', '/app/', 'standalone')
        for icon in data['icons']:
            width, height = map(int, icon['sizes'].split('x'))
            asset = page.request.get(origin + icon['src'])
            data_png = asset.body()
            assert asset.ok and data_png[:8] == b'\x89PNG\r\n\x1a\n'
            assert (int.from_bytes(data_png[16:20]), int.from_bytes(data_png[20:24])) == (width, height)
        assert {icon['purpose'] for icon in data['icons']} == {'any', 'maskable'}
        tab(page, 'More')
        install = page.locator('#install-more').get_by_role('button', name='Install app')
        install.click()
        expect(page.locator('#install-steps')).to_contain_text('menu')
        page.locator('#close-install').click()
        capture(page, output, 's25-install-help')
        page.evaluate("""() => {
            window.promptCalls = 0;
            const event = new Event('beforeinstallprompt', {cancelable: true});
            event.prompt = async () => { window.promptCalls++; return {outcome: 'dismissed'}; };
            dispatchEvent(event);
        }""")
        install.click()
        expect(install).to_be_visible()
        assert page.evaluate('promptCalls') == 1
        manifest_id = origin + '/app/'
        cdp.send('PWA.install', {'manifestId': manifest_id, 'installUrlOrBundleUrl': manifest_id})
        try:
            assert cdp.send('PWA.getOsAppState', {'manifestId': manifest_id})['badgeCount'] == 0
            with context.expect_page() as app_window:
                assert cdp.send('PWA.launch', {'manifestId': manifest_id})['targetId']
            expect(app_window.value).to_have_url(manifest_id)
            app_window.value.close()
            # The protocol install registers the app without dispatching Android's
            # appinstalled event in this tab. Test the app's event handler separately.
            page.evaluate("dispatchEvent(new Event('appinstalled'))")
            expect(page.locator('#install-more')).to_be_hidden()
        finally:
            cdp.send('PWA.uninstall', {'manifestId': manifest_id})
        tab(page, 'Collection')
        context.set_offline(True)
        network = {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1}
        cdp.send('Network.enable')
        cdp.send('Network.emulateNetworkConditions', network)
        cdp.send('Network.overrideNetworkState', network)
        page.wait_for_function('navigator.onLine === false')
        assert page.evaluate("fetch('/collector-vault/', {cache:'no-store'}).then(() => false, () => true)")
        page.reload()
        expect(page.locator('#offline')).to_be_visible()
        add_owned(page, REF)
        expect(page.locator('#watches')).to_contain_text(REF)
        assert page.evaluate("navigator.serviceWorker.controller.scriptURL.endsWith('/app/sw.js')")
        assert not errors, errors


def updates(browser, origin, _):
    with phone(browser, origin) as context:
        one, two = context.new_page(), context.new_page()
        phase.goto_app(one, origin)
        phase.goto_app(two, origin)
        tab(two, 'Add')
        two.get_by_role('button', name='Add a watch manually').click()
        model = two.locator('#add-form').get_by_label('Model', exact=True)
        model.fill('Unfinished offline draft')
        tab(two, 'More')
        source = phase.StaticBuild.directory.joinpath('app/sw.js').read_text()
        version = int(re.search(r"const VERSION = ([0-9]+);", source)[1])
        phase.StaticBuild.updated_worker = source.replace(f"const VERSION = {version};", f"const VERSION = {version + 1};").encode()
        try:
            one.evaluate('navigator.serviceWorker.getRegistration().then(r => r.update())')
            with one.expect_navigation():
                one.get_by_role('button', name='Reload', exact=True).click()
            reload = two.get_by_role('button', name='Reload', exact=True)
            expect(reload).to_be_visible()
            reload.click()
            expect(two.locator('#status')).to_have_text('Finish editing before reloading.')
            tab(two, 'Add')
            expect(model).to_have_value('Unfinished offline draft')
            two.get_by_role('button', name='Back to search').click()
            with two.expect_navigation():
                reload.click()
            assert two.evaluate(f"""caches.keys().then(keys =>
                keys.includes('mrtictoctalk-vault-app-shell-{version + 1}') &&
                !keys.includes('mrtictoctalk-vault-app-shell-{version}'))""")
        finally:
            phase.StaticBuild.updated_worker = None


def select_backup(page, data, name='restore.json'):
    page.locator('#backup-file').set_input_files({'name': name, 'mimeType': 'application/json', 'buffer': data})
    page.get_by_role('button', name='Import backup', exact=True).click()


def backups(browser, origin, output):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        add_owned(page, REF)
        page.evaluate("""async () => {
          const { openCollection } = await import('/watch-search/collection-store.js');
          const { openExtras } = await import('/assets/js/vault-wear-log.js');
          const { openPhotoStore, preparePhoto } = await import('/assets/js/vault-photos.js');
          const [{id}] = openCollection().load().watches;
          openExtras().toggle('2025-02-03', id);
          openExtras().serial(id, 'LAUNCH-PRIVATE-123');
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 24;
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
          await openPhotoStore().set(id, await preparePhoto(blob));
        }""")
        tab(page, 'Wishlist')
        page.locator('#manual-wanted').click()
        editor = page.get_by_role('dialog')
        editor.get_by_label('Model', exact=True).fill('Speedmaster')
        editor.get_by_label('Target price (USD, optional)').fill('4000.25')
        editor.get_by_role('button', name='Save watch').click()
        tab(page, 'More')
        owned = phase.save_download(page, page.get_by_role('button', name='Export Collection Records Only'))
        wanted = phase.save_download(page, page.get_by_role('button', name='Export Wishlist (JSON)'))
        csv = phase.save_download(page, page.get_by_role('button', name='Export spreadsheet (CSV)'))
        assert REF.encode() in csv and b'Speedmaster' not in owned and b'Speedmaster' in wanted
        collection = json.loads(owned)
        [watch] = collection['watches']
        assert collection['vault_extras']['serials'][watch['id']] == 'LAUNCH-PRIVATE-123'
        assert collection['vault_extras']['wear']['2025-02-03'] == [watch['id']]
        assert watch['id'] in collection['vault_photos']['photos']

    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        context.set_offline(True)
        page.reload()
        tab(page, 'More')
        feedback = page.locator('#backup-feedback')
        select_backup(page, b'{"invalid": true}')
        expect(feedback).to_contain_text('could be read')
        page.get_by_role('button', name='Clear selection').click()
        expect(page.locator('#backup-file')).to_be_focused()
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, owned)
        expect(feedback).to_have_text('Backup imported.')
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, wanted)
        expect(feedback).to_contain_text('Wishlist backup imported.')
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, owned)
        expect(feedback).to_have_text('Backup imported.')
        incoming = json.loads(wanted)
        incoming['watches'][0]['target'] = 900
        incoming['watches'].append({'id': 'new-wanted', 'brand': '', 'model': 'Roadster', 'reference': '', 'target': 155000})
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, json.dumps(incoming).encode())
        expect(feedback).to_contain_text('For matching IDs, the saved Wishlist entry was kept.')
        capture(page, output, 's25-backups')
        page.reload()
        tab(page, 'Collection')
        expect(page.locator('#watches li')).to_have_count(1)
        expect(page.locator('#watches').get_by_alt_text('Owner photo')).to_be_visible()
        tab(page, 'Wishlist')
        expect(page.locator('#wanted-watches li')).to_have_count(2)
        expect(page.locator('#wanted-watches')).to_contain_text('$4,000.25')
        expect(page.locator('#wanted-watches')).to_contain_text('Roadster')
        tab(page, 'More')
        restored = json.loads(phase.save_download(page, page.get_by_role('button', name='Export Collection Records Only')))
        for field in ('watches', 'vault_extras', 'vault_photos'):
            assert collection[field] == restored[field], field
        page.evaluate("localStorage.setItem('mrtictoctalk:collection:v1', '{broken')")
        page.reload()
        tab(page, 'More')
        page.once('dialog', lambda dialog: dialog.dismiss())
        select_backup(page, owned)
        expect(feedback).to_have_text('Restore cancelled.')
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, owned)
        expect(feedback).to_contain_text('Backup imported.')
        tab(page, 'Collection')
        expect(page.locator('#watches li')).to_have_count(1)


def ownership_and_offline_management(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        tab(page, 'Add')
        page.get_by_role('button', name='Add a watch manually').click()
        form = page.locator('#add-form')
        expect(form.get_by_role('heading')).to_have_text('Enter watch details')
        form.get_by_label('Brand', exact=True).fill('Independent')
        form.get_by_label('Model', exact=True).fill('Workshop watch')
        form.get_by_label('Purchase price (USD, optional)').fill('$9,500')
        page.get_by_role('button', name='Add to My Collection').click()
        expect(page.locator('#total')).to_have_text('$9,500')
        add_owned(page, REF)
        expect(page.locator('#missing')).to_have_text('1 watch has no value yet. Add estimates')
        page.reload()
        expect(page.locator('#total')).to_have_text('$9,500')
        watch = page.get_by_role('button', name=re.compile('^Independent Workshop watch'))
        expect(watch).to_contain_text('Paid')
        watch.click()
        edit_owned(page)
        editor = page.get_by_role('dialog', name='Edit watch')
        expect(editor.get_by_label('Purchase price (USD)', exact=True)).to_have_value('9500')
        editor.get_by_role('button', name='Cancel', exact=True).click()
        context.set_offline(True)
        page.wait_for_function('!navigator.onLine')
        tab(page, 'More')
        expect(page.locator('#backup-help')).to_have_text('Merge keeps saved details and records conflicts. Replace saves a recovery copy of your current watch records. Wishlist imports always merge and keep saved matches.')
        expect(page.locator('#backup-reminder')).to_have_text('Your collection is due for a backup.')
        assert page.get_by_text('Keep a copy of your collection by exporting a backup.').count() == 0
        page.get_by_role('link', name='Open the full Vault').click()
        expect(page.locator('#more [data-vault-offline]')).to_contain_text('Reconnect and try again.')
        assert page.url == origin + '/app/'
        context.set_offline(False)
        page.wait_for_function('navigator.onLine')
        expect(page.locator('#more [data-vault-offline]')).to_be_empty()
        with page.expect_navigation(url=origin + '/collector-vault/'):
            page.get_by_role('link', name='Open the full Vault').click()


def history_navigation(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        tab(page, 'Wishlist')
        tab(page, 'More')
        page.go_back()
        expect(page.get_by_role('heading', name='Wishlist', exact=True)).to_be_visible()
        page.go_forward()
        expect(page.get_by_role('heading', name='More', exact=True)).to_be_visible()
        page.go_back()
        opener = page.locator('#manual-wanted')
        opener.tap()
        editor = page.get_by_role('dialog')
        expect(editor).to_be_visible()
        page.go_back()
        expect(editor).to_be_hidden()
        expect(opener).to_be_focused()
        opener.tap()
        page.keyboard.press('Escape')
        expect(editor).to_be_hidden()
        page.wait_for_function('!history.state?.vaultDialog')
        page.go_back()
        expect(page.get_by_role('heading', name='Home', exact=True)).to_be_visible()
        add_owned(page, REF)
        card = page.locator('#watches button').first
        card.tap()
        edit_owned(page)
        expect(editor).to_be_visible()
        page.go_back()
        expect(editor).to_be_hidden()
        expect(page.locator('#view-content').get_by_role('button', name='Edit', exact=True)).to_be_focused()
        page.go_back()
        expect(page.locator('#collection')).to_be_visible()
        assert page.url == origin + '/app/'


def offline_owned_edit_delete(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        add_owned(page)
        page.locator('#watches button').first.click()
        edit_owned(page)
        page.get_by_label('Purchase date', exact=True).fill('2025-02-03')
        page.locator('#value-form button[type=submit]').click()
        expect(page.locator('#value-dialog')).to_be_hidden()
        expect(page.locator('#total')).to_have_text('No value yet')
        page.evaluate("""async () => {
            const { openCollection } = await import('/watch-search/collection-store.js');
            const { openExtras } = await import('/assets/js/vault-wear-log.js');
            const [{id}] = openCollection().load().watches;
            openExtras().toggle('2025-02-03', id);
            openExtras().serial(id, 'OWNED-TEST-123');
        }""")
        context.set_offline(True)
        page.wait_for_function('!navigator.onLine')
        page.reload()
        tab(page, 'Collection')
        page.locator('#watches button').first.click()
        edit_owned(page)
        editor = page.get_by_role('dialog')
        fields = {'Brand': 'Independent', 'Model': 'Offline Model', 'Reference': 'OFFLINE-EDIT',
                  'Purchase price (USD)': '9500.25', 'Personal estimate (USD)': '10000.50',
                  'Notes': 'First line\nSecond line'}
        for label, value in fields.items():
            editor.get_by_label(label, exact=True).fill(value)
        editor.get_by_role('button', name='Save changes').click()
        expect(editor).to_be_hidden()
        expect(page.locator('#total')).to_have_text('$10,000.50')
        page.reload()
        row = page.locator('#watches button').filter(has_text='Offline Model')
        tab(page, 'Collection')
        expect(row).to_contain_text('OFFLINE · EDIT')
        row.click()
        expect(page.locator('#view-content')).to_contain_text('$9,500.25')
        edit_owned(page)
        for label, value in fields.items():
            expect(editor.get_by_label(label, exact=True)).to_have_value(value)
        editor.get_by_role('button', name='Delete watch', exact=True).click()
        expect(editor.get_by_role('heading')).to_have_text('Delete this watch?')
        editor.get_by_role('button', name='Keep watch').click()
        expect(editor.get_by_label('Notes', exact=True)).to_have_value(fields['Notes'])
        editor.get_by_role('button', name='Cancel').click()
        tab(page, 'More')
        before = json.loads(phase.save_download(page, page.get_by_role('button', name='Export Collection Records Only')))
        assert before['watches'][0]['purchase_date'] == '2025-02-03'
        assert before['watches'][0]['catalogue_id'] is None
        assert 'collection' not in before['watches'][0]
        tab(page, 'Collection')
        row.click()
        edit_owned(page)
        editor.get_by_role('button', name='Delete watch', exact=True).click()
        editor.get_by_role('button', name='Delete from collection').click()
        expect(editor).to_be_hidden()
        expect(page.locator('#total')).to_have_text('No value yet')
        page.reload()
        expect(page.locator('#watches li')).to_have_count(0)
        expect(page.locator('#total')).to_have_text('No value yet')
        tab(page, 'More')
        after = json.loads(phase.save_download(page, page.get_by_role('button', name='Export Collection Records Only')))
        assert after['watches'] == [] and 'vault_extras' not in after


def dirty_dialog_back(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        tab(page, 'Wishlist')
        page.locator('#manual-wanted').click()
        editor = page.get_by_role('dialog')
        model = editor.get_by_label('Model', exact=True)
        model.fill('Unsaved wishlist')
        prompts = []

        def reply(dialog, discard):
            prompts.append(dialog.message)
            dialog.accept() if discard else dialog.dismiss()

        page.once('dialog', lambda dialog: reply(dialog, False))
        page.go_back()
        expect(editor).to_be_visible()
        expect(model).to_have_value('Unsaved wishlist')
        page.once('dialog', lambda dialog: reply(dialog, True))
        page.go_back()
        expect(editor).to_be_hidden()
        expect(page.get_by_role('heading', name='Wishlist', exact=True)).to_be_visible()
        add_owned(page, REF)
        page.locator('#watches button').first.click()
        edit_owned(page)
        notes = editor.get_by_label('Notes')
        notes.fill('Unsaved notes')
        page.once('dialog', lambda dialog: reply(dialog, False))
        page.keyboard.press('Escape')
        expect(notes).to_have_value('Unsaved notes')
        page.once('dialog', lambda dialog: reply(dialog, True))
        page.keyboard.press('Escape')
        expect(editor).to_be_hidden()
        assert prompts == ['Discard changes?'] * 4
        edit_owned(page)
        expect(editor.get_by_label('Notes')).to_have_value('')


def immediate_dialog_reload(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        page.add_init_script("""(() => {
          const back = history.back.bind(history);
          history.back = () => {
            sessionStorage.setItem('unexpectedBack', '1');
            return back();
          };
          window.testBootId = crypto.randomUUID();
        })();""")
        phase.goto_app(page, origin)
        for attempt in range(15):
            tab(page, 'Wishlist')
            editor = page.get_by_role('dialog')
            removing = attempt % 2 == 1
            if removing:
                page.get_by_role('button', name='Edit Reload watch').click()
                editor.get_by_role('button', name='Remove watch', exact=True).click()
                submit = editor.get_by_role('button', name='Remove from Wishlist')
            else:
                page.locator('#manual-wanted').click()
                editor.get_by_label('Model', exact=True).fill('Reload watch')
                editor.get_by_label('Target price (USD, optional)').fill('5')
                submit = editor.get_by_role('button', name='Save watch')
            boot = page.evaluate('window.testBootId')
            assert boot
            page.evaluate("""() => {
                const dialog = document.getElementById('wanted-dialog');
                const observer = new MutationObserver(() => {
                    if (dialog.open) return;
                    observer.disconnect();
                    location.reload();
                });
                observer.observe(dialog, {attributes: true, attributeFilter: ['open']});
            }""")
            # Replacing history can satisfy wait-for-navigation without reloading.
            # Only a new document fires the load event.
            with page.expect_event('load', timeout=8000):
                submit.click()
            expect(page.get_by_role('heading', name='Home', exact=True)).to_be_visible()
            assert page.evaluate('window.testBootId') != boot, attempt
            assert page.evaluate("performance.getEntriesByType('navigation')[0].type") == 'reload', attempt
            assert page.evaluate("sessionStorage.getItem('unexpectedBack')") is None
            tab(page, 'Wishlist')
            expect(page.locator('#wanted-watches li')).to_have_count(0 if removing else 1)


def ownership_conflict_dismissal(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        tab(page, 'More')
        legacy = {'format': 'mrtictoctalk.collector-vault', 'version': 2, 'watches': [
            {'id': 'legacy-owned-watch', 'brand': 'Independent', 'model': 'Workshop watch', 'purchase': 950000}]}
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, json.dumps(legacy).encode())
        expect(page.locator('#backup-feedback')).to_have_text('Backup imported.')
        legacy['watches'][0]['purchase'] = 910000
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, json.dumps(legacy).encode())
        expect(page.locator('#backup-feedback')).to_have_text('Backup imported.')
        tab(page, 'Collection')
        notice = page.locator('#ownership-notice')
        expect(notice).to_be_visible()
        expect(page.locator('#total')).to_have_text('$9,500')
        page.get_by_role('button', name='Dismiss notice').click()
        expect(notice).to_be_hidden()
        page.reload()
        # Confirm a subsequent render processed the stored dismissal before creating a new conflict.
        page.wait_for_function("Boolean(localStorage.getItem('mrtictoctalk:app-dismissed-ownership:v1'))")
        tab(page, 'More')
        data = json.loads(phase.save_download(page, page.get_by_role('button', name='Export Collection Records Only')))
        assert [watch['purchase'] for watch in data['conflicts'][0]] == [950000, 910000]
        tab(page, 'Collection')
        expect(notice).to_be_hidden()
        tab(page, 'More')
        legacy['watches'][0]['purchase'] = 930000
        page.once('dialog', lambda dialog: dialog.accept())
        select_backup(page, json.dumps(legacy).encode())
        expect(page.locator('#backup-feedback')).to_have_text('Backup imported.')
        tab(page, 'Collection')
        expect(notice).to_be_visible()


def contrast(fg, bg):
    def luminance(color):
        channels = [int(color[index:index + 2], 16) / 255 for index in (1, 3, 5)]
        rgb = [x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in channels]
        return sum(x * weight for x, weight in zip(rgb, (.2126, .7152, .0722)))
    low, high = sorted((luminance(fg), luminance(bg)))
    return (high + .05) / (low + .05)


def axe_scan(page, script):
    if not script:
        return
    page.add_script_tag(path=str(script))
    issues = page.evaluate("""async () => (await axe.run({runOnly: {
      type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa']
    }})).violations.map(({id, nodes}) => ({id, nodes: nodes.map(node => node.target)}))""")
    assert not issues, issues


def accessibility(browser, origin, _, axe=None):
    with phone(browser, origin) as context:
        page = context.new_page()
        phase.goto_app(page, origin)
        assert page.locator('html').get_attribute('lang') == 'en'
        assert page.get_by_role('main').count() == 1
        axe_scan(page, axe)
        page.keyboard.press('Tab')
        skip = page.get_by_role('link', name='Skip to content')
        expect(skip).to_be_focused()
        page.keyboard.press('Enter')
        expect(page.get_by_role('main')).to_be_focused()
        wishlist = page.locator('nav').get_by_role('button', name='Wishlist')
        wishlist.focus()
        page.keyboard.press('Enter')
        expect(page.get_by_role('heading', name='Wishlist')).to_be_focused()
        expect(wishlist).to_have_attribute('aria-current', 'page')
        add = page.locator('#manual-wanted')
        add.focus()
        page.keyboard.press('Enter')
        modal = page.get_by_role('dialog', name='Add to Wishlist')
        expect(modal.get_by_label('Brand (optional)')).to_be_focused()
        axe_scan(page, axe)
        for _ in range(8):
            page.keyboard.press('Tab')
            assert page.evaluate("document.querySelector('#wanted-dialog').contains(document.activeElement)")
        page.keyboard.press('Escape')
        expect(add).to_be_focused()
        tab(page, 'More')
        expect(page.get_by_label('Restore a JSON backup')).to_be_visible()
        axe_scan(page, axe)
        assert page.evaluate("""() => [...document.querySelectorAll('input')].every(input => input.labels.length)""")
        palette = page.evaluate("""() => Object.fromEntries(['base', 'surface', 'text', 'muted', 'gold'].map(key =>
            [key, getComputedStyle(document.documentElement).getPropertyValue('--' + key).trim()]))""")
        for fg in ('text', 'muted', 'gold'):
            for bg in ('base', 'surface'):
                assert contrast(palette[fg], palette[bg]) >= 4.5, (fg, bg)
        assert contrast('#201a10', palette['gold']) >= 4.5


def speed(browser, origin, _):
    with phone(browser, origin) as context:
        page = context.new_page()
        cdp = context.new_cdp_session(page)
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
        cdp.send('Network.enable')
        cdp.send('Network.emulateNetworkConditions', {
            'offline': False, 'latency': 150, 'downloadThroughput': 200000, 'uploadThroughput': 90000})
        page.goto(origin + '/app/')
        expect(page.locator('#onboarding')).to_be_visible()
        page.wait_for_function("performance.getEntriesByName('first-contentful-paint').length > 0")
        stats = page.evaluate("""() => ({
          paint: performance.getEntriesByName('first-contentful-paint')[0].startTime,
          bytes: [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
            .reduce((sum, entry) => sum + entry.transferSize, 0),
          resources: performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname)
        })""")
        assert stats['paint'] < 3000 and stats['bytes'] < 300 * 1024, stats
        assert not any(path.startswith('/watch-search/data/') for path in stats['resources']), stats
        page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
        page.reload()
        expect(page.locator('#onboarding')).to_be_visible()
        page.wait_for_function("performance.getEntriesByName('first-contentful-paint').length > 0")
        warm = page.evaluate("performance.getEntriesByName('first-contentful-paint')[0].startTime")
        assert warm < 1500, warm
        print(f"  Cold FCP {stats['paint']:.0f} ms, {stats['bytes']/1024:.0f} KiB. Cached FCP {warm:.0f} ms.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('build', type=Path)
    parser.add_argument('--screens', type=Path)
    parser.add_argument('--axe', type=Path, help='Path to a local axe-core axe.min.js file')
    args = parser.parse_args()
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    phase.StaticBuild.directory = args.build.resolve()
    with phase.ThreadingHTTPServer(('127.0.0.1', 0), phase.partial(
            phase.StaticBuild, directory=args.build.resolve())) as server:
        phase.Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        with phase.sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=shutil.which('chromium'),
                                                 args=['--bypass-app-banner-engagement-checks'])
            failures = []
            for name, check in [
                ('Offline filters and ownership progress', discovery),
                ('Galaxy S25 Ultra layout', phone_layout), ('PWA eligibility, prompt handling and offline use', pwa),
                ('Update prompt and draft protection across tabs', updates), ('Backup export and offline restore', backups),
                ('Purchase, manual add, and offline watch management', ownership_and_offline_management),
                ('Tab and dialog Back and Forward history', history_navigation),
                ('Offline owned watch edit and confirmed delete', offline_owned_edit_delete),
                ('Discard confirmation on Back and Escape', dirty_dialog_back),
                ('Immediate reloading after Wishlist save and remove', immediate_dialog_reload),
                ('Older backup conflict dismissal', ownership_conflict_dismissal),
                ('Accessibility basics', phase.partial(accessibility, axe=args.axe)), ('Cold and cached startup', speed),
            ]:
                try:
                    check(browser, origin, args.screens)
                    print(f'PASS {name}', flush=True)
                except Exception:
                    failures.append(name)
                    print(f'FAIL {name}', flush=True)
                    traceback.print_exc()
            browser.close()
        server.shutdown()
    if failures:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
