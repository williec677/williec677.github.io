"""Exercise both deployed routes against a local Jekyll build in Chromium."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('collector_browser', Path(__file__).with_name('collector-browser.py'))
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)
FIND = support.ORIGIN + '/watch-search/'
VAULT = support.VAULT
KEY = 'mrtictoctalk:collection:v1'
BACKUP_KEY = KEY + ':legacy-backup'
FIND_KEY = 'mrtictoctalk:my-collection'
VAULT_KEY = 'mrtictoctalk:/collector-vault/:v2'
PRIVATE = 'Private collection UI fixture 59e3dc'
OLD_VAULT = {'format': 'mrtictoctalk.collector-vault', 'version': 2, 'watches': [{
    'id': 'old-vault', 'brand': 'Independent', 'model': 'Earlier Vault Timepiece', 'notes': PRIVATE,
    'services': [{'date': '2024-01-02', 'description': PRIVATE, 'cost': 455433}]
}]}
OLD_FIND = {'format': 'mrtictoctalk.my-collection', 'version': 1, 'watches': [{
    'id': 'old-find', 'brand': 'Independent', 'model': 'Earlier Find Timepiece', 'notes': PRIVATE,
    'catalogue_id': 'unknown-preserved-id'
}]}


def saved_keys(page):
    return page.evaluate('keys => keys.map(key => localStorage.getItem(key))', [KEY, FIND_KEY, VAULT_KEY])


def seed(page):
    page.goto(support.ORIGIN + '/')
    vault = {'version': 2, 'revision': 'legacy-revision', 'watches': OLD_VAULT['watches']}
    page.evaluate('values => values.forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value)))',
                  [[VAULT_KEY, vault], [FIND_KEY, OLD_FIND]])


def search(page, brand, query):
    page.locator('#query').fill(brand + ' ' + query)
    page.locator('#query').press('Enter')


def file_data(value):
    buffer = value if isinstance(value, bytes) else json.dumps(value).encode()
    return {'name': 'collection.json', 'mimeType': 'application/json', 'buffer': buffer}


def prepare_replacement(page, confirmed):
    page.evaluate('answer => { window.restorePrompt = null; window.confirm = message => {'
                  ' window.restorePrompt = message; return answer; }; }', confirmed)


def expect_replacement(page):
    page.wait_for_function('window.restorePrompt?.includes("Replace all watches")')
    page.evaluate('delete window.confirm; delete window.restorePrompt;')


def import_find(find, value, replace=False, confirmed=True):
    if replace:
        prepare_replacement(find, confirmed)
    with find.expect_file_chooser() as chooser:
        find.get_by_role('button', name='Restore from a backup' if replace else 'Merge from a backup').click()
    chooser.value.set_files(file_data(value))
    if replace:
        expect_replacement(find)


def import_vault(vault, value, replace=False, confirmed=True):
    vault.locator('#import-mode').select_option('replace' if replace else 'merge')
    vault.locator('#import-file').set_input_files(file_data(value))
    if replace:
        prepare_replacement(vault, confirmed)
    vault.locator('#import-apply').click()
    if replace:
        expect_replacement(vault)


def measure(page, width, controls, body):
    page.set_viewport_size({'width': width, 'height': 900})
    assert page.evaluate('document.documentElement.scrollWidth') <= width
    for selector in controls:
        rect = page.locator(selector).first.bounding_box()
        assert rect['width'] >= 48 and rect['height'] >= 48, (width, selector, rect)
    for selector in body:
        assert page.locator(selector).first.evaluate('(el) => parseFloat(getComputedStyle(el).fontSize)') >= 18


def assert_count(find, vault, total):
    expect(find.locator('#mine')).to_have_text(f'My Collection ({total})')
    expect(vault.locator('#watch-count')).to_have_text(str(total))


def cross_page(context):
    find, vault = context.new_page(), context.new_page()
    seed(find)
    original = saved_keys(find)
    find.goto(FIND)
    vault.goto(VAULT)
    assert_count(find, vault, 2)
    find.locator('#mine').click()
    reminder = find.locator('#vault .vault-note')
    expect(reminder).to_be_visible()
    assert saved_keys(find) == original
    find.evaluate('''() => {
      window.createBackupUrl = URL.createObjectURL;
      URL.createObjectURL = () => { throw new Error('simulated export failure'); };
    }''')
    find.get_by_role('button', name='Download a backup').click()
    expect(find.locator('#vault .vault-status')).to_contain_text('could not be made')
    expect(reminder).to_be_visible()
    assert find.evaluate('key => localStorage.getItem(key)', BACKUP_KEY) is None
    find.evaluate('() => { URL.createObjectURL = window.createBackupUrl; }')
    before = support.perform_download(find, '#vault button:text-is("Download a backup")')
    expect(find.locator('#vault .vault-status')).to_have_text('Your backup is ready to download.')
    assert find.evaluate('key => localStorage.getItem(key)', BACKUP_KEY) is None
    expect(reminder).to_be_visible()
    support.perform_download(vault, '#export-json')
    expect(vault.locator('#vault-status')).to_contain_text('ready to download')
    expect(reminder).to_be_visible()
    assert vault.evaluate('key => localStorage.getItem(key)', BACKUP_KEY) is None
    assert saved_keys(find) == original, 'downloads must not create the shared key or change either legacy key'
    print('PASS successful and failed backup reminders and no migration on download', flush=True)

    search(find, 'Rolex', '124060')
    expect(find.locator('#results')).to_contain_text('Submariner')
    find.locator('#results').get_by_role('button', name='Add to My Collection').first.click()
    assert_count(find, vault, 3)
    search(find, 'Omega', '210.30.42.20.01.001')
    expect(find.locator('#results')).to_contain_text('Omega')
    find.locator('#results').get_by_role('button', name='Add to My Collection').first.click()
    assert_count(find, vault, 4)
    catalogue_ids = {w['catalogue_id'] for w in json.loads(saved_keys(find)[0])['watches']}
    assert 'rolex-m124060-0001' in catalogue_ids and any((w or '').startswith('omega-') for w in catalogue_ids)
    assert 'unknown-preserved-id' in catalogue_ids
    print('PASS Rolex and Omega verification search, add in Find, and live Vault update', flush=True)

    find.locator('#vault').get_by_role('button', name=re.compile('Earlier Vault')).click()
    expect(find.locator('#vault')).to_contain_text('Service record')
    vault_record = vault.locator('[data-id=old-vault]')
    vault_record.get_by_role('button', name='Edit watch').click()
    vault.locator('#watch-entry [name=notes]').fill(PRIVATE + ' revised')
    vault.locator('#watch-entry button[type=submit]').click()
    expect(find.locator('#vault')).to_contain_text(PRIVATE + ' revised')
    print('PASS Vault edit updates an open Find detail and service history remains visible', flush=True)

    find.locator('#vault').get_by_role('button', name='Edit', exact=True).click()
    find.locator('#vault [name=notes]').fill(PRIVATE + ' stale')
    vault_record.get_by_role('button', name='Edit watch').click()
    vault.locator('#watch-entry [name=notes]').fill(PRIVATE + ' newest')
    vault.locator('#watch-entry button[type=submit]').click()
    expect(vault.locator('#vault-status')).to_contain_text('Watch saved')
    find.get_by_role('button', name='Save changes').click()
    expect(find.locator('#vault .vault-status')).to_contain_text('changed in another tab')
    expect(find.locator('#vault [name=notes]')).to_have_value(PRIVATE + ' stale')
    assert 'newest' in saved_keys(vault)[0] and 'stale' not in saved_keys(vault)[0]
    print('PASS concurrent tab edit preserves the winning revision and the stale draft is retained', flush=True)

    find.locator('#mine').click()
    find.locator('#vault').get_by_role('button', name=re.compile('Earlier Find')).click()
    find.locator('#vault').get_by_role('button', name='Delete', exact=True).click()
    find.locator('#vault').get_by_role('button', name='Yes, delete').click()
    assert_count(find, vault, 3)
    support.confirm_next(vault, True)
    vault_record.get_by_role('button', name='Delete watch').click()
    assert_count(find, vault, 2)
    find.reload()
    vault.reload()
    assert_count(find, vault, 2)
    assert saved_keys(find)[1:] == original[1:]
    print('PASS each page can delete and legacy records stay deleted through reload', flush=True)

    find.locator('#mine').click()
    fail_before = saved_keys(find)
    import_find(find, b'invalid JSON')
    expect(find.locator('#vault .vault-status')).to_contain_text('Nothing was changed')
    import_vault(vault, b'invalid JSON')
    expect(vault.locator('#vault-status')).to_contain_text('Nothing was changed')
    assert saved_keys(find) == fail_before
    import_find(find, OLD_VAULT)
    assert_count(find, vault, 3)
    import_find(find, OLD_FIND)
    assert_count(find, vault, 4)
    import_vault(vault, OLD_VAULT, replace=True)
    assert_count(find, vault, 1)
    import_vault(vault, OLD_FIND)
    assert_count(find, vault, 2)

    raw = saved_keys(find)
    import_find(find, before, replace=True, confirmed=False)
    assert_count(find, vault, 2)
    assert saved_keys(find) == raw
    from_vault = support.perform_download(vault, '#export-json')
    expect(vault.locator('#vault-status')).to_contain_text('ready to download')
    import_find(find, from_vault, replace=True)
    expect(find.locator('#vault .vault-status')).to_contain_text('Collection restored')
    from_find = support.perform_download(find, '#vault button:text-is("Download a backup")')
    expect(find.locator('#vault .vault-status')).to_contain_text('ready to download')
    import_vault(vault, from_find, replace=True)
    expect(vault.locator('#vault-status')).to_contain_text('Backup imported')
    assert_count(find, vault, 2)
    assert json.loads(from_find)['watches'] == json.loads(from_vault)['watches']
    print('PASS both historical formats in both interfaces, invalid files, cancellation and cross-page unified round-trips', flush=True)

    vault.locator('#vault-manual').click()
    for width in (320, 390, 1440):
        measure(find, width, ['#query', '#mine', '#vault .vault-add'], ['.find > p', '#vault .vault-add'])
        measure(vault, width, ['#watch-entry button[type=submit]', '#export-json', '#import-mode', '#watch-entry [name=brand]', '#vault summary'], ['.product-note', '#watch-entry label', '.desk-hero p:not(.desk-eyebrow)'])
    print('PASS rendered mobile at 320 and 390 px and desktop at 1440 px', flush=True)
    return saved_keys(find)


def failure_paths(browser, root):
    context = browser.new_context()
    # Exercise the IndexedDB write gate in browsers without Web Locks.
    context.add_init_script('Object.defineProperty(navigator, "locks", { value: undefined });')
    site = support.LocalBuild(root)
    site.attach(context)
    page = context.new_page()
    seed(page)
    page.evaluate('''([find, vault]) => {
      const data = JSON.parse(localStorage.getItem(vault));
      data.watches[0].notes = 'n'.repeat(3500);
      data.watches.push({ id: 'damaged', purchase: -1 });
      localStorage.setItem(vault, JSON.stringify(data));
      localStorage.setItem(find, '{broken');
    }''', [FIND_KEY, VAULT_KEY])
    page.goto(FIND)
    page.locator('#mine').click()
    expect(page.locator('#vault .vault-status')).to_contain_text('preserved separately')
    expect(page.locator('#mine')).to_have_text('My Collection (1)')
    original = saved_keys(page)
    assert original[0] is None
    other = context.new_page()
    other.goto(VAULT)
    expect(other.locator('#watch-count')).to_have_text('1')
    expect(other.locator('#vault-status')).to_contain_text('preserved separately')
    notes = other.locator('#watch-entry [name=notes]')
    expect(notes).to_have_attribute('maxlength', '2000')
    for field, limit in [('brand', '120'), ('model', '120'), ('reference', '100'), ('condition', '80')]:
        expect(other.locator(f'#watch-entry [name={field}]')).to_have_attribute('maxlength', limit)
    other.locator('[data-id=old-vault]').get_by_role('button', name='Edit watch').click()
    expect(notes).to_have_value('n' * 3500)
    expect(notes).to_have_attribute('maxlength', '3500')
    other.locator('#watch-entry [name=purchase]').fill('42.10')
    other.locator('#watch-entry button[type=submit]').click()
    expect(other.locator('#vault-status')).to_contain_text('Watch saved')
    expect(notes).to_have_attribute('maxlength', '2000')
    expect(page.locator('#vault .vault-status')).to_contain_text('preserved separately')
    persisted = saved_keys(other)
    assert persisted[1:] == original[1:]
    assert json.loads(persisted[0])['watches'][0]['notes'] == 'n' * 3500
    assert len(json.loads(persisted[0])['held']) == 2
    print('PASS mixed damaged legacy recovery and original limits preserve an existing long note', flush=True)
    commits = page.evaluate('''async () => {
      const { openCollection } = await import('/watch-search/collection-store.js');
      const left = openCollection();
      const right = openCollection();
      const { revision } = left.load();
      const results = await Promise.allSettled([
        left.update({ id: 'old-vault', notes: 'First draft' }, revision),
        right.update({ id: 'old-vault', notes: 'Second draft' }, revision)
      ]);
      return results.map(result => result.status).sort();
    }''')
    assert commits == ['fulfilled', 'rejected']
    print('PASS IndexedDB fallback serializes competing writes', flush=True)

    page.evaluate('key => { const write = Storage.prototype.setItem; Storage.prototype.setItem = function (name, value) {'
                  ' if (name === key) throw new DOMException("Full", "QuotaExceededError");'
                  ' return write.call(this, name, value); }; }', KEY)
    before = saved_keys(page)
    page.locator('#vault').get_by_role('button', name='Add a Watch').click()
    page.locator('#vault [name=model]').fill('Uncommitted')
    page.locator('#vault').get_by_role('button', name='Save', exact=True).click()
    expect(page.locator('#vault .vault-status')).to_contain_text('was not saved')
    expect(page.locator('#vault [name=model]')).to_have_value('Uncommitted')
    expect(page.locator('#vault').get_by_role('button', name='Save', exact=True)).to_be_enabled()
    page.locator('#mine').click()
    page.locator('#vault').get_by_role('button', name=re.compile('Earlier Vault')).click()
    page.locator('#vault').get_by_role('button', name='Edit', exact=True).click()
    page.locator('#vault [name=notes]').fill('Uncommitted')
    page.get_by_role('button', name='Save changes').click()
    expect(page.locator('#vault .vault-status')).to_contain_text('was not saved')
    page.locator('#mine').click()
    page.locator('#vault').get_by_role('button', name=re.compile('Earlier Vault')).click()
    page.locator('#vault').get_by_role('button', name='Delete', exact=True).click()
    page.locator('#vault').get_by_role('button', name='Yes, delete').click()
    expect(page.locator('#vault .vault-status')).to_contain_text('was not saved')
    assert saved_keys(page) == before
    assert not site.errors, site.errors
    print('PASS corrupt legacy recovery and visible failed add, edit and delete without data loss', flush=True)
    context.close()


def restoration_paths(browser, root):
    context = browser.new_context()
    site = support.LocalBuild(root)
    site.attach(context)
    vault, find = context.new_page(), context.new_page()
    seed(vault)
    vault.goto(VAULT)
    find.goto(FIND)
    find.locator('#mine').click()
    vstatus = vault.locator('#vault-status')
    fstatus = find.locator('#vault .vault-status')
    entry = vault.locator('#watch-entry')
    save = entry.locator('button[type=submit]')
    notes = entry.locator('[name=notes]')
    restore = vault.locator('#import-apply')
    before = saved_keys(vault)

    quota = '''() => {
      window.write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('mrtictoctalk:collection:v1')) throw new DOMException('Private exception', 'QuotaExceededError');
        window.write.call(this, key, value);
      };
    }'''
    for page in (vault, find):
        page.evaluate(quota)
    with find.expect_download():
        find.get_by_role('button', name='Download a backup').click()
    expect(fstatus).to_have_text('Your backup is ready to download.')
    assert find.evaluate('key => localStorage.getItem(key)', BACKUP_KEY) is None
    expect(find.locator('#vault .vault-note')).to_be_visible()

    vault.locator('#vault-manual').click()
    entry.locator('[name=brand]').fill('Independent')
    entry.locator('[name=model]').fill('Unsaved watch')
    notes.fill(PRIVATE)
    save.click()
    expect(vstatus).to_contain_text('Your change was not saved')
    expect(notes).to_have_value(PRIVATE)
    expect(save).to_be_enabled()
    record = vault.locator('[data-id=old-vault]')
    record.get_by_role('button', name='Edit watch').click()
    notes.fill('Unsaved edit')
    save.click()
    expect(vstatus).to_contain_text('free up browser space')
    expect(notes).to_have_value('Unsaved edit')
    for control in (record.get_by_role('button', name='Delete watch'), vault.locator('#clear-vault')):
        support.confirm_next(vault, True)
        control.click()
        expect(vstatus).to_contain_text('Your change was not saved')
        expect(control).to_be_enabled()
    import_vault(vault, OLD_VAULT, replace=True)
    expect(vstatus).to_contain_text('Your change was not saved')
    expect(restore).to_be_enabled()
    expect(notes).to_have_value('Unsaved edit')
    import_find(find, OLD_FIND, replace=True)
    expect(fstatus).to_contain_text('Your change was not saved')
    expect(find.get_by_role('button', name='Restore from a backup')).to_be_enabled()
    assert saved_keys(vault) == before

    for page in (vault, find):
        page.evaluate('() => { Storage.prototype.setItem = window.write; }')
    vault.locator('#cancel-edit').click()
    vault.locator('#vault-manual').click()
    entry.locator('[name=brand]').fill('Independent')
    entry.locator('[name=model]').fill('One double-click save')
    save.evaluate('(button) => { button.click(); button.click(); }')
    assert_count(find, vault, 3)
    assert sum(w['model'] == 'One double-click save' for w in json.loads(saved_keys(vault)[0])['watches']) == 1

    # Hold file reading open so a second restore click and an edit can race with it.
    vault.evaluate('''() => {
      window.confirm = () => { window.prompts = (window.prompts || 0) + 1; return true; };
      const read = File.prototype.text;
      File.prototype.text = function () {
        return new Promise(resolve => { window.resumeRestore = () => resolve(read.call(this)); });
      };
    }''')
    vault.locator('#import-mode').select_option('replace')
    vault.locator('#import-file').set_input_files(file_data([]))
    restore.evaluate('(button) => { button.click(); button.click(); }')
    expect(restore).to_be_disabled()
    vault.wait_for_function('typeof window.resumeRestore === "function"')
    find.locator('#vault').get_by_role('button', name=re.compile('Earlier Find')).click()
    find.get_by_role('button', name='Edit', exact=True).click()
    find.locator('#vault [name=notes]').fill('Newer edit during restore')
    find.get_by_role('button', name='Save changes').click()
    expect(fstatus).to_contain_text('Changes saved')
    vault.evaluate('window.resumeRestore()')
    expect(vstatus).to_contain_text('changed in another tab')
    expect(restore).to_be_enabled()
    assert vault.evaluate('window.prompts') == 1
    assert 'Newer edit during restore' in saved_keys(vault)[0]
    assert_count(find, vault, 3)

    # A draft for a deleted watch must never attach to the first remaining watch.
    service = vault.locator('#service-entry')
    service.locator('[name=watchId]').select_option('old-vault')
    service.locator('[name=description]').fill('Unsaved service draft')
    service.locator('[name=date]').fill('2025-01-01')
    service.locator('[name=cost]').fill('20')
    import_find(find, OLD_FIND, replace=True)
    assert_count(find, vault, 1)
    persisted = saved_keys(vault)
    service.locator('button[type=submit]').click()
    expect(vstatus).to_contain_text('watch was removed')
    expect(service.locator('[name=description]')).to_have_value('Unsaved service draft')
    assert saved_keys(vault) == persisted

    # Exercise explicit recovery from a damaged shared key through each interface.
    for page, restore_backup, status, success in [
        (find, import_find, fstatus, 'Collection restored'),
        (vault, import_vault, vstatus, 'Backup imported'),
    ]:
        page.evaluate('key => localStorage.setItem(key, "{damaged")', KEY)
        page.reload()
        if page == find:
            page.locator('#mine').click()
        expect(status).to_contain_text('original data is preserved')
        restore_backup(page, OLD_VAULT, replace=True, confirmed=False)
        assert saved_keys(page)[0] == '{damaged'
        restore_backup(page, OLD_VAULT, replace=True)
        expect(status).to_contain_text(success)
        recovered = json.loads(saved_keys(page)[0])
        assert recovered['held'] == [{'key': KEY, 'raw': '{damaged'}]
        assert [w['id'] for w in recovered['watches']] == ['old-vault']
        assert saved_keys(page)[1:] == before[1:]

    import_vault(vault, [], replace=True)
    expect(vstatus).to_contain_text('Backup imported')
    assert_count(find, vault, 0)
    assert json.loads(saved_keys(vault)[0])['held']
    assert PRIVATE not in str(site.requests + site.events)
    assert not site.errors, site.errors
    print('PASS quota failures and draft retry, double clicks, stale restore, service target, and damaged and empty replacement', flush=True)
    context.close()


def shared_search(browser, root):
    context = browser.new_context()
    build = support.LocalBuild(root)
    build.attach(context)
    page = context.new_page()
    page.goto(support.ORIGIN + '/about/')
    assert not any('/watch-search/data/' in req[1] or req[1].endswith('/search.json') for req in build.requests)
    page.locator('.header-lookup summary').click()
    header = page.locator('#header-query')
    header.fill('Rolex')
    expect(page.locator('#header-query-options')).to_contain_text('Models')
    expect(page.locator('#header-query-options')).not_to_contain_text('References')
    header.press('ArrowDown')
    expect(header).to_have_attribute('aria-activedescendant', re.compile('.+'))
    header.press('Escape')
    expect(header).to_have_attribute('aria-expanded', 'false')
    page.locator('.header-lookup summary').click()
    header.fill('Private fixture query 0038902')
    header.press('Enter')
    expect(page).to_have_url(re.compile('/watch-search/#q='))
    expect(page.locator('#watch-notes')).to_contain_text("We don't have that watch yet.")
    assert '0038902' not in str(build.requests + build.events)
    journal = page.locator('#results').get_by_role('link', name=re.compile('Search the Journal'))
    journal.click()
    expect(page.locator('#search-input')).to_have_value('Private fixture query 0038902')
    assert '0038902' not in str(build.requests + build.events)

    page.goto(VAULT)
    expect(page.locator('#vault-add-title')).to_have_text('Add your first watch')
    page.locator('.vault-float').click()
    query = page.locator('#vault-query')
    query.fill('126610LN')
    option = page.locator('#vault-query-options').get_by_role('option', name=re.compile('126610LN'))
    option.click()
    panel = page.locator('#vault-easy-panel')
    expect(panel).to_contain_text('Rolex')
    expect(panel).to_contain_text('126610LN')
    panel.get_by_role('button', name='Add to My Collection').click()
    expect(page.locator('#watch-count')).to_have_text('1')
    assert json.loads(saved_keys(page)[0])['watches'][0]['catalogue_id'] == 'rolex-m126610ln-0001'
    page.locator('#vault-manual').click()
    form = page.locator('#watch-entry')
    form.locator('[name=brand]').fill('ROLEX')
    form.locator('[name=model]').fill('Manual fixture')
    form.get_by_role('button', name='Save watch').click()
    expect(page.locator('#watch-count')).to_have_text('2')
    assert {row['brand'] for row in json.loads(saved_keys(page)[0])['watches']} == {'Rolex'}

    page.goto(FIND)
    query = page.locator('#query')
    query.fill('Rolx')
    query.press('Enter')
    expect(page.locator('#watch-notes')).to_contain_text("Showing results for Rolex. Search for 'rolx' instead?")
    page.locator('#watch-notes').get_by_role('button', name="'rolx'").click()
    expect(page.locator('#watch-notes')).to_contain_text("We don't have that watch yet.")
    query.fill('Pepsi')
    query.press('Enter')
    expect(page.locator('#watch-notes')).to_contain_text("Pepsi is the fan name for Rolex GMT-Master II 126710BLRO.")
    expect(page.locator('#watch-notes').get_by_role('button', name='Add it yourself')).to_be_visible()
    query.fill('126610LN')
    query.press('Enter')
    expect(page.locator('#results').get_by_role('button', name='In My Collection ✓ (View)')).to_be_visible()
    page.locator('#results').get_by_role('button', name='Add what you paid').click()
    page.locator('#results [name=purchase]').fill('5200')
    page.locator('#results').get_by_role('button', name='Save changes').click()
    expect(page.locator('#results')).to_contain_text('Saved to My Collection.')
    assert '5200' not in str(build.events)
    page.locator('#results').get_by_role('button', name='Add another').click()
    page.locator('#results').get_by_role('button', name='Yes, add another').click()
    expect(page.locator('#mine')).to_have_text('My Collection (3)')
    assert not build.errors, build.errors
    print('PASS shared header and Vault search, local navigation and recents, keyboard, correction, canonical brands and catalogue details', flush=True)
    context.close()


def browse_directory(browser, root, base_root=None):
    if not (root / 'watches/index.html').is_file():
        return
    context = browser.new_context(viewport={'width': 360, 'height': 800}, is_mobile=True, has_touch=True)
    site = support.LocalBuild(root)
    site.attach(context)
    page = context.new_page()
    page.goto(support.ORIGIN + '/')
    page.locator('.nav-wrap > summary').click()
    page.locator('.nav-mobile').get_by_role('link', name='Watches', exact=True).click()
    expect(page.locator('main h1')).to_have_text('Watch Brands')
    assert page.evaluate('document.documentElement.scrollWidth') == 360
    page.locator('main').get_by_role('link', name=re.compile('^Rolex')).first.click()
    expect(page.locator('main h1')).to_have_text('Rolex')
    page.get_by_role('link', name=re.compile('^Submariner')).click()
    expect(page.locator('main h1')).to_have_text('Rolex Submariner')
    manifest = json.loads((root / 'watch-search/data/index.json').read_text())
    rolex = next(entry for entry in manifest['brands'] if entry['name'] == 'Rolex')
    records = [record for file in rolex['files'] for record in json.loads((root / 'watch-search/data' / file).read_text())]
    family = [record for record in records if record['collection'] == 'Submariner']
    expect(page.locator('.directory-reference-list .directory-row')).to_have_count(len(family))
    page.get_by_role('link', name='126610LN', exact=True).click()
    expect(page.locator('main h1')).to_have_text('Rolex Submariner 126610LN')
    page.get_by_role('button', name='Add to My Collection').click()
    expect(page.get_by_role('button', name='In My Collection ✓ (View)')).to_be_visible()
    page.reload()
    expect(page.get_by_role('button', name='In My Collection ✓ (View)')).to_be_visible()
    many = [record for record in records if record['reference'] == '126000']
    page.goto(support.ORIGIN + '/watches/rolex/oyster-perpetual/126000/')
    expect(page.locator('.directory-spec')).to_have_count(len(many))
    assert page.evaluate('document.documentElement.scrollWidth') <= 360
    assert not site.errors, site.errors
    context.close()
    print('PASS phone navigation, static model list, variant specifications and persistent Add on Reference pages', flush=True)

    context = browser.new_context(java_script_enabled=False)
    support.LocalBuild(root).attach(context)
    page = context.new_page()
    page.goto(support.ORIGIN + '/watches/omega/seamaster/')
    expect(page.locator('.directory-row').first).to_be_visible()
    page.get_by_role('link', name='Next page').click()
    expect(page).to_have_url(support.ORIGIN + '/watches/omega/seamaster/page/2/')
    expect(page.locator('.directory-row').first).to_be_visible()
    page.goto(support.ORIGIN + '/watches/rolex/oyster-perpetual/126000/')
    expect(page.locator('.directory-spec')).to_have_count(len(many))
    expect(page.locator('footer.site-footer')).to_be_visible()
    context.close()
    affiliate_referrer(browser, root, '/watches/rolex/submariner/')
    print('PASS model pagination and every reference variant render without JavaScript', flush=True)

    if base_root:
        backups = []
        for build in (support.LocalBuild(base_root), support.LocalBuild(root)):
            context = browser.new_context(accept_downloads=True)
            build.attach(context)
            page = context.new_page()
            seed(page)
            page.goto(VAULT)
            exported_json = support.perform_download(page, '#export-json')
            exported_csv = support.perform_download(page, '#export-csv')
            backups.append((json.loads(exported_json), exported_csv))
            context.close()
        assert backups[0] == backups[1], 'Search and browse must preserve the legacy JSON and CSV exports'
        print('PASS prechange and postchange JSON and CSV exports match for identical legacy records', flush=True)


def affiliate_referrer(browser, root, path='/rolex-sea-dweller-vs-submariner/'):
    context = browser.new_context()
    site = support.LocalBuild(root)
    site.attach(context)
    page = context.new_page()
    page.goto(support.ORIGIN + path + '?q=private-referrer-test#q=private-fragment-test')
    affiliate = page.locator('a[href^="https://www.ebay.com/"][rel~="sponsored"]').first
    with context.expect_event('request', predicate=lambda request: request.url.startswith('https://www.ebay.com/')) as event:
        affiliate.click()
    assert event.value.header_value('referer') == support.ORIGIN + '/'
    assert all('private-fragment-test' not in request[1] + request[3] for request in site.requests)
    context.close()
    print('PASS affiliate navigation retains the site origin and excludes the search URL', flush=True)


def main():
    root = Path(sys.argv[1])
    executable = os.environ.get('CHROMIUM_BIN') or shutil.which('chromium')
    args = {'executable_path': executable, 'args': ['--no-sandbox']}
    with sync_playwright() as playwright, tempfile.TemporaryDirectory() as profile:
        context = playwright.chromium.launch_persistent_context(profile, **args)
        site = support.LocalBuild(root)
        site.attach(context)
        before = cross_page(context)
        assert PRIVATE not in str(site.requests + site.events)
        assert '455433' not in str(site.requests + site.events)
        assert not site.errors, site.errors
        print('PASS no private fixture values in requests or analytics', flush=True)
        context.close()

        context = playwright.chromium.launch_persistent_context(profile, **args)
        support.LocalBuild(root).attach(context)
        find, vault = context.new_page(), context.new_page()
        find.goto(FIND)
        vault.goto(VAULT)
        assert_count(find, vault, 2)
        assert saved_keys(find) == before
        print('PASS browser process restart preserves byte-for-byte collection data', flush=True)
        if len(sys.argv) > 2:
            # Emulate reverting the code while retaining the same origin and browser data.
            base = support.LocalBuild(Path(sys.argv[2]))
            context.route('**/*', base.serve)
            find.reload()
            vault.reload()
            assert_count(find, vault, 2)
            assert saved_keys(find) == before
            context.unroute('**/*', base.serve)
            find.reload()
            vault.reload()
            assert_count(find, vault, 2)
            assert saved_keys(find) == before
            print('PASS rolling back the search code preserves the shared collection', flush=True)
        context.close()

        browser = playwright.chromium.launch(**args)
        shared_search(browser, root)
        browse_directory(browser, root, Path(sys.argv[2]) if len(sys.argv) > 2 else None)


        affiliate_referrer(browser, root)
        failure_paths(browser, root)
        restoration_paths(browser, root)
        browser.close()


if __name__ == '__main__':
    main()
