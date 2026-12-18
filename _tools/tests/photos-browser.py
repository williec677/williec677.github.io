"""Check watch photos and easy add against a production build in Chromium."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('collector_browser', Path(__file__).with_name('collector-browser.py'))
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)
KEY = 'mrtictoctalk:collection:v1'
OLD = 'mrtictoctalk:/collector-vault/:v2'
ORIGIN = support.ORIGIN
SIZE = {'width': 360, 'height': 800}


def capture(page, destination, name):
    if destination:
        destination.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=destination / (name + '.jpg'), quality=80, animations='disabled')


def image(locator, part):
    node = locator.locator('img').first
    expect(node).to_have_attribute('src', re.compile(part))
    node.evaluate('img => img.scrollIntoView({block: "nearest"})')
    expect(node).to_have_js_property('complete', True)
    assert node.evaluate('img => img.naturalWidth > 0')
    return node


def seed(page, watches):
    page.evaluate('([key, old, watches]) => { localStorage.removeItem(key); localStorage.setItem(old, JSON.stringify({'
                  'version: 2, revision: "legacy", watches })); }', [KEY, OLD, watches])
    page.reload()


def no_button_clears_float(page, card):
    no = card.get_by_role('button', name='No', exact=True)
    float_button = page.locator('.vault-float')
    for bottom_offset in range(22, 151, 8):
        no.evaluate('''(button, offset) => {
            const rect = button.getBoundingClientRect();
            window.scrollBy(0, rect.top + rect.height / 2 - innerHeight + offset);
        }''', bottom_offset)
        expect(float_button).to_be_visible()
        assert no.evaluate('''button => {
            const rect = button.getBoundingClientRect();
            const y = rect.top + rect.height / 2;
            return y > 0 && y < innerHeight &&
              button.contains(document.elementFromPoint(rect.left + rect.width / 2, y));
        }'''), bottom_offset
    no.click(trial=True)


def add_flow(browser, root, screenshots):
    build = support.LocalBuild(root)
    context = browser.new_context(viewport=SIZE)
    build.attach(context)
    page = context.new_page()
    page.goto(support.VAULT)
    assert not any(req[1].endswith('/data/photos.json') for req in build.requests)
    expect(page.locator('#watch-entry')).to_be_hidden()
    page.locator('.vault-float').click()
    query = page.get_by_role('combobox', name='Add a watch', exact=True)
    options = page.locator('#vault-query-options').get_by_role('option')
    query.fill('Seadweller')
    first = options.first
    expect(first).to_contain_text('Rolex Sea-Dweller')
    expect(first).to_contain_text('126600')
    assert first.count() and options.count() <= 6
    assert first.bounding_box()['height'] >= 44
    expect(image(first, r'^/assets/img/models/rolex/sea-dweller-126600-thumb\.webp$')).to_have_attribute('alt', 'Rolex Sea-Dweller 126600 in Oystersteel with a black dial, black bezel and Oyster bracelet')
    capture(page, screenshots, 'add-watch')
    first.click()
    panel = page.locator('#vault-easy-panel')
    add = panel.get_by_role('button', name='Add to My Collection')
    expect(add).to_be_visible()
    assert add.bounding_box()['height'] >= 44
    expect(panel).to_contain_text('Image: Rolex')
    panel.evaluate('panel => window.scrollBy(0, panel.getBoundingClientRect().top - 150)')
    capture(page, screenshots, 'confirm-watch')
    add.click()
    expect(page.get_by_role('status').filter(has_text='Added: Rolex Sea-Dweller 126600')).to_be_visible()
    record = page.locator('.watch-record').first
    image(record, r'^blob:')
    watch = page.evaluate('key => JSON.parse(localStorage.getItem(key)).watches[0]', KEY)
    assert (watch['brand'], watch['reference'], watch['photo_id']) == ('Rolex', '126600', 'rolex-sea-dweller-126600')
    assert watch['catalogue_id'] and watch['specs']['size'] == '43 mm'

    for query_text, name, reference in [
        ('sea dwellr', 'Sea-Dweller', '126600'), ('submarinr', 'Submariner', ''),
        ('dayttona', 'Daytona', ''), ('pepsi', 'GMT-Master II', '126710BLRO'),
        ('batman', 'GMT-Master II', '126710BLNR'), ('126600', 'Sea-Dweller', '126600')
    ]:
        query.fill(query_text)
        expect(first).to_contain_text(name)
        if reference:
            expect(first).to_contain_text(reference)
        expect(first.locator('img')).to_have_count(1)
    query.fill('Rolex')
    expect(first).to_be_visible()
    options.filter(has_text='Datejust').first.click()
    expect(panel.locator('.vault-reference-tiles button')).to_have_count(6)
    panel.get_by_role('button', name='Show more').click()
    assert panel.locator('.vault-reference-tiles button').count() > 6
    query.focus()
    query.fill('Unlisted Testpiece')
    expect(first).to_contain_text('Add Unlisted Testpiece anyway')
    first.click()
    expect(page.locator('.watch-record').first).to_contain_text('Unlisted Testpiece')

    legacy = {'id': 'will', 'brand': 'Rolex', 'model': 'Seadweller'}
    conflicting = dict(legacy, reference='126600', collection='Deepsea', photo_id='rolex-sea-dweller',
                       dial_color='Blue', strap='Rubber', specs={'metal': 'Yellow Rolesor', 'dial': 'D-blue'})
    seed(page, [conflicting, {'id': 'datejust', 'brand': 'Rolex', 'model': 'Datejust'}, {'id': 'omega', 'brand': 'Omega', 'model': 'Seamaster Aqua Terra'},
                {'id': 'unknown', 'brand': 'Unknown Brand', 'model': 'Thing'}])
    card = page.locator('.watch-record[data-id=will]')
    page.locator("#register").evaluate("section => section.scrollIntoView()")
    expect(card).to_contain_text('Is this your watch? Rolex Sea-Dweller 126600')
    image(card, 'silhouette')
    datejust = page.locator('.watch-record[data-id=datejust]')
    expect(datejust).to_contain_text(re.compile(r'Is this your watch\? Rolex Datejust \d'))
    expect(image(datejust, 'silhouette')).to_have_attribute('alt', '')
    assert page.locator('.watch-record:not(:has(img))').count() == 0
    assert page.locator('.watch-record img[src$="logo-mark.png"]').count() == 0
    unknown = page.locator('.watch-record[data-id=unknown]')
    expect(image(unknown, 'silhouette')).to_have_attribute('alt', '')
    expect(unknown).not_to_contain_text('Is this your watch?')
    datejust.evaluate('card => window.scrollBy(0, card.getBoundingClientRect().top - 85)')
    expect(page.locator('.vault-float')).to_be_visible()
    capture(page, screenshots, 'my-watches')
    no_button_clears_float(page, datejust)
    page.locator('#manage').evaluate('section => section.scrollIntoView()')
    expect(page.locator('.vault-float')).to_be_visible()
    card.get_by_role('button', name="Yes, that's mine").click()
    expect(card).not_to_contain_text('Is this your watch?')
    saved = page.evaluate('key => JSON.parse(localStorage.getItem(key)).watches.find(w => w.id === "will")', KEY)
    assert (saved['model'], saved['reference'], saved['matched_by']) == ('Sea-Dweller', '126600', 'you')
    assert saved['collection'] == 'Sea-Dweller' and saved['product_code'] == 'M126600-0002'
    assert saved['specs']['metal'] == 'Oystersteel' and saved['specs']['dial'] == 'Intense black'
    assert not any(field in saved for field in ('photo_id', 'dial_color', 'strap'))
    assert saved['vault']['specs'] == saved['specs'] and 'photo_id' not in saved['vault']
    image(card, r'^blob:')
    seed(page, [legacy])
    page.locator("#register").evaluate("section => section.scrollIntoView()")
    card.get_by_role('button', name='No', exact=True).click()
    page.reload()
    page.locator("#register").evaluate("section => section.scrollIntoView()")
    image(card, 'silhouette')
    expect(card).not_to_contain_text('Is this your watch?')
    assert page.evaluate('document.documentElement.scrollWidth') <= SIZE['width']
    for _, url, _, referrer in build.requests:
        parsed = urlsplit(url)
        if parsed.netloc == 'www.googletagmanager.com':
            assert parsed.path == '/gtag/js' and not referrer
            continue
        assert parsed.netloc == 'mrtictoctalk.com', url
        if parsed.path.endswith('-thumb.webp'):
            assert (root / parsed.path.lstrip('/')).stat().st_size <= 20_000
            if '/collector-vault/' in referrer:
                raise AssertionError('Saved thumbnail request sent a referrer')
    assert any(urlsplit(url).netloc == 'www.googletagmanager.com' for _, url, _, _ in build.requests)
    assert 'Seadweller' not in str(build.requests)
    assert not build.errors, build.errors
    context.close()


def photo_layout(browser, root):
    context = browser.new_context(viewport=SIZE)
    build = support.LocalBuild(root)
    build.attach(context)
    pending = []
    context.route('**/*-thumb.webp', lambda route: pending.append(route))
    page = context.new_page()
    page.goto(support.VAULT)
    seed(page, [{'id': 'layout', 'brand': 'Rolex', 'model': 'Sea-Dweller', 'reference': 'M126600-0002'}])
    page.locator('#register').evaluate('node => node.scrollIntoView()')
    card = page.locator('.watch-record[data-id=layout]')
    expect(card).to_contain_text('M126600-0002')
    picture = card.locator('.watch-record-heading img')
    expect(picture).to_have_attribute('src', re.compile('silhouette'))
    before = picture.bounding_box()
    page.evaluate("""
        window.photoShifts = 0;
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.photoShifts += entry.value;
        }).observe({ type: 'layout-shift' });
    """)
    for route in pending:
        build.serve(route)
    expect(picture).to_have_attribute('src', re.compile('^blob:'))
    after = picture.bounding_box()
    assert before == after, (before, after)
    assert page.evaluate('window.photoShifts') <= 0.05
    context.close()


def app_views(browser, root):
    build = support.LocalBuild(root)
    context = browser.new_context(viewport=SIZE, service_workers='block')
    build.attach(context)
    page = context.new_page()
    page.goto(ORIGIN + '/app/')
    saved = {'brand': 'Rolex', 'model': 'Sea-Dweller', 'reference': '126600'}
    seed(page, [
        dict(saved, id='exact', catalogue_id='rolex-m126600-0002', photo_id='rolex-sea-dweller'),
        dict(saved, id='contradiction', catalogue_id='rolex-m126603-0001'),
        dict(saved, id='bad-dial', product_code='M126600-0002', dial_color='Royal blue'),
    ])
    page.get_by_role('navigation', name='Vault app').get_by_role('button', name='Collection').click()
    exact = page.locator('#collection [data-watch=exact]')
    expect(image(exact, r'^blob:')).to_have_attribute('alt', re.compile('126600 in Oystersteel'))
    for id in ('contradiction', 'bad-dial'):
        image(page.locator('#collection [data-watch=' + id + ']'), 'silhouette')
    page.locator('#collection [data-watch=contradiction]').click()
    image(page.locator('#view-content .detail-photo'), 'silhouette')
    expect(page.locator('#view-content')).not_to_contain_text('Yellow Rolesor')
    context.close()


def public_views(browser, root, screenshots):
    build = support.LocalBuild(root)
    context = browser.new_context(viewport=SIZE)
    build.attach(context)
    page = context.new_page()
    page.goto(ORIGIN + '/watch-search/#q=Rolex')
    tiles = page.locator('#results .watch-tile')
    expect(tiles.first).to_be_visible()
    assert tiles.locator('img').count() == tiles.count()
    query = page.locator('#query')
    query.fill('126600')
    options = page.locator('#query-options').get_by_role('option')
    expect(options.first).to_be_visible()
    assert options.locator('img').count() == options.count()
    query.press('Enter')
    result = page.locator('#results .find-card')
    expect(result.first).to_be_visible()
    assert result.locator('img').count() == result.count()
    page.goto(ORIGIN + '/photo-credits/')
    rolex = page.locator('#rolex-datejust')
    expect(rolex).to_contain_text(re.compile(r'Rolex Datejust 41 126334 .*Oyster bracelet\. Image: Rolex\.'))
    expect(rolex.get_by_role('link', name='Source')).to_have_attribute('href', 'https://www.rolex.com/en-us/watches/datejust/m126334-0033')
    page.goto(support.MARKET)
    explorer = page.locator('#editorial-rolex-explorer-1016')
    explorer.locator('summary').click()
    image(explorer, 'silhouette')
    expect(explorer).not_to_contain_text('Image: Rolex')
    capture(page, screenshots, 'market-record')
    for maker in ['Hamilton', 'Tissot', 'Seiko']:
        record = page.locator('.data-record').filter(has_text=maker).first
        record.locator('summary').click()
        expect(image(record, 'silhouette')).to_have_attribute('alt', '')
    assert not build.errors, build.errors
    context.close()

    context = browser.new_context(viewport=SIZE, java_script_enabled=False)
    context.route('**/*', build.serve)
    page = context.new_page()
    page.goto(ORIGIN + '/watches/rolex/')
    families = page.locator('.watch-grid a[href^="/watches/rolex/"]')
    assert families.count() > 15 and families.locator('img').count() == families.count()
    page.goto(ORIGIN + '/watches/rolex/sea-dweller/')
    image(page.locator('.directory-photo'), 'silhouette')
    assert page.locator('.directory-photo figcaption').count() == 0
    image(page.locator('#rolex-m126600-0002'), 'sea-dweller-126600-thumb')
    image(page.locator('#rolex-m126603-0001'), 'sea-dweller-thumb')
    capture(page, screenshots, 'browse-family')
    context.close()


if __name__ == '__main__':
    root = Path(sys.argv[1])
    screenshots = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),
                                             args=['--no-sandbox'])
        add_flow(browser, root, screenshots)
        photo_layout(browser, root)
        app_views(browser, root)
        public_views(browser, root, screenshots)
        browser.close()
    print('PASS easy add, matching, thumbnails, privacy, mobile and static directory in Chromium')
