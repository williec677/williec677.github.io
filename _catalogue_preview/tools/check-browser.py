"""Exercise the local preview using Chromium and Playwright."""

import datetime
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4173/_preview/catalogue/"
assert urlsplit(URL).hostname == "127.0.0.1"
OYSTER = "Rolex GMT-Master II 126710BLNR, Oyster bracelet"
SECRET = "Synthetic notes kept within the tab"


def measurements(page):
    return page.evaluate("""() => {
      const colors = value => value.match(/\\d+/g).slice(0, 3).map(Number);
      const luminance = value => colors(value).map((component, i) => {
        const x = component / 255;
        return (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
      }).reduce((sum, channel) => sum + channel, 0);
      const ratio = (a, b) => {
        const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (values[0] + .05) / (values[1] + .05);
      };
      const root = getComputedStyle(document.documentElement);
      const white = root.backgroundColor;
      const targets = [...document.querySelectorAll('#brand, #query, #search button, #suggestions li, #results a, #results button, #clear:not([hidden])')];
      return {
        width: document.documentElement.scrollWidth,
        font: parseFloat(root.fontSize),
        text: ratio(root.color, white),
        controls: targets.map(element => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          const background = style.backgroundColor === 'rgba(0, 0, 0, 0)' ? white : style.backgroundColor;
          return [rect.width, rect.height, parseFloat(style.fontSize), ratio(style.color, background),
            style.borderTopWidth === '0px' ? null : ratio(style.borderTopColor, white)];
        })
      };
    }""")


def accessible(session, name, role):
    nodes = session.send("Accessibility.getFullAXTree")["nodes"]
    return [node for node in nodes if not node.get("ignored") and node.get("role", {}).get("value") == role
            and name in node.get("name", {}).get("value", "")]


def live_status(page, session, selector, message):
    status = page.locator(selector)
    expect(status).to_contain_text(message)
    expect(status).to_have_attribute("aria-live", "polite")
    assert accessible(session, message, "StaticText")
    assert any(item["name"] == "live" and item["value"]["value"] == "polite"
               for node in accessible(session, "", "status") for item in node.get("properties", []))


def layout(context, page, width, font, keyboard):
    requests = []
    errors = []
    page.on("request", lambda request: requests.append((request.method, request.url, request.post_data)))
    page.on("pageerror", lambda error: errors.append(str(error)))
    response = page.goto(URL)
    assert response.headers["x-robots-tag"] == "noindex, nofollow, noarchive"
    assert response.headers["cache-control"] == "no-store"
    assert page.locator('meta[name="robots"]').get_attribute("content") == "noindex,nofollow,noarchive"
    expect(page.locator('#brand option:not([value=""])')).to_have_count(207)
    assert page.locator("#brand option").first.text_content() == "Choose a brand"
    for name in ["Omega", "Rolex", "Casio", "Christopher Ward", "Direnzo"]:
        expect(page.locator("#brand option").filter(has_text=re.compile("^" + name + "$"))).to_have_count(1)
    for name in ["Baltic", "Bulova", "Mermont"]:
        expect(page.locator("#brand option").filter(has_text=re.compile("^" + name + "$"))).to_have_count(0)
    brand = page.get_by_role("combobox", name="Brand", exact=True)
    query = page.get_by_role("combobox", name="Model name or number")
    search = page.get_by_role("button", name="Search", exact=True)
    session = context.new_cdp_session(page)
    session.send("Accessibility.enable")
    assert accessible(session, "Brand", "combobox")
    assert accessible(session, "Model name or number", "combobox")
    assert accessible(session, "Search", "button")

    if keyboard:
        page.keyboard.press("Tab")
        expect(brand).to_be_focused()
        page.keyboard.press("r")
        for _ in range(20):
            if brand.input_value() == "Rolex":
                break
            page.keyboard.press("ArrowDown")
        expect(brand).to_have_value("Rolex")
        assert brand.evaluate("element => getComputedStyle(element).outlineWidth") == "3px"
        page.keyboard.press("Tab")
        expect(query).to_be_focused()
        page.keyboard.type("b")
    else:
        brand.select_option("Rolex")
        query.fill("b")
    options = page.get_by_role("option").filter(has_text="Matched your search for")
    expect(options).to_have_count(2)
    assert accessible(session, OYSTER, "option")
    live_status(page, session, "#suggestion-status", re.compile(r"\d suggestions\.").search(
        page.locator("#suggestion-status").text_content())[0])
    suggestion_sizes = measurements(page)
    if keyboard:
        page.keyboard.press("ArrowDown")
        expect(query).to_have_attribute("aria-activedescendant", "suggestion-0")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowUp")
        page.keyboard.press("Escape")
        expect(query).to_have_attribute("aria-expanded", "false")
        assert query.get_attribute("aria-activedescendant") is None
        page.keyboard.type("atman")
        expect(page.get_by_role("option", name=re.compile(OYSTER))).to_be_visible()
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")
        expect(query).to_have_value(OYSTER)
        page.keyboard.press("Tab")
        expect(search).to_be_focused()
        page.keyboard.press("Enter")
    else:
        option = page.get_by_role("option", name=re.compile(OYSTER))
        if page.evaluate("navigator.maxTouchPoints"):
            option.tap()
        else:
            option.click()
        expect(query).to_have_value(OYSTER)
        search.click()
    expect(page.locator("#results h3")).to_have_text(OYSTER)
    live_status(page, session, "#status", "We found 1 watch.")
    assert accessible(session, OYSTER, "heading")
    assert accessible(session, OYSTER, "image")
    assert page.locator("#results img").count() == 0
    assert all("index_omega.json" not in url and not url.endswith("/index.json") for _, url, _ in requests)
    result_sizes = measurements(page)

    if keyboard:
        page.keyboard.press("Tab")
        expect(page.get_by_role("link", name="Start over")).to_be_focused()
        page.keyboard.press("Enter")
    else:
        page.get_by_role("link", name="Start over").click()
    expect(brand).to_be_focused()
    expect(brand).to_have_value("")
    expect(query).to_have_value("")
    expect(page.locator("#results li")).to_have_count(0)
    expect(page.get_by_role("link", name="Start over")).to_be_hidden()
    search.click()
    live_status(page, session, "#status", "Please pick a brand.")
    query.fill("16710")
    query.press("Enter")
    live_status(page, session, "#status", "Please pick a brand.")
    expect(brand).to_be_focused()
    expect(page.locator("#results h3")).to_have_count(0)

    brand.select_option("Rolex")
    query.fill("16710")
    query.press("Enter")
    live_status(page, session, "#status", "Which one do you mean?")
    expect(page.locator("#results h3")).to_have_count(2)
    expect(page.get_by_role("heading", name="Journal articles")).to_be_visible()
    expect(page.get_by_role("button", name="Not sure, save what I know")).to_have_count(1)
    page.get_by_role("button", name=re.compile("Choose Rolex GMT-Master II 16710")).first.click()
    expect(page.locator("#results h3")).to_have_count(1)
    expect(page.get_by_text("Older model, no longer sold")).to_have_count(1)
    query.fill("Kermit")
    query.press("Enter")
    expected = "We could not find that watch yet. Try a shorter name, or the number printed on the watch papers."
    live_status(page, session, "#status", expected)
    expect(page.get_by_role("heading", name="Add a Watch")).to_have_count(0)
    expect(page.get_by_role("button", name="Find a match")).to_have_count(0)
    expect(page.get_by_role("button", name="Add manually")).to_have_count(0)
    expect(page.get_by_role("button", name="Try vintage identification")).to_have_count(0)
    expect(page.get_by_role("link", name="Add the watch yourself")).to_have_count(0)
    query.fill(SECRET)
    query.press("Enter")
    live_status(page, session, "#status", expected)
    assert all(method == "GET" and SECRET not in url and body is None for method, url, body in requests)
    assert page.evaluate("localStorage.length === 0 && sessionStorage.length === 0 && !location.hash")
    assert context.cookies() == []
    assert page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches && document.getAnimations().length === 0")
    assert not errors, errors

    for measured in (suggestion_sizes, result_sizes):
        assert measured["width"] == width, measured
        assert measured["font"] == font, measured
        assert measured["text"] >= 7, measured
        for w, h, size, text, border in measured["controls"]:
            assert w >= 48 and h >= 48 and size >= font and text >= 7, measured
            assert border is None or border >= 4.5, measured
    search_controls = page.locator("#search :is(select, input, button)")
    assert search_controls.count() == 3
    for control in search_controls.all():
        assert control.bounding_box()["height"] >= 64
    controls = suggestion_sizes["controls"] + result_sizes["controls"]
    print(f"PASS {width}px, {font}px text, minimum target {min(min(w, h) for w, h, *_ in controls):.0f}px, "
          f"text contrast {min(target[3] for target in controls):.2f}, "
          f"border contrast {min(target[4] for target in controls if target[4] is not None):.2f}", flush=True)


def cold(browser):
    context = browser.new_context(viewport={"width": 320, "height": 800})
    page = context.new_page()
    session = context.new_cdp_session(page)
    session.send("Network.enable")
    session.send("Network.setCacheDisabled", {"cacheDisabled": True})
    session.send("Network.emulateNetworkConditions", {
        "offline": False, "latency": 150, "downloadThroughput": 200000, "uploadThroughput": 200000
    })
    session.send("Emulation.setCPUThrottlingRate", {"rate": 4})
    sizes = {}
    page.on("response", lambda response: sizes.update({response.url.rsplit("/", 1)[-1]: int(response.headers["content-length"])})
            if response.url.endswith(".json") and response.ok else None)
    page.goto(URL)
    expect(page.locator('#brand option:not([value=""])')).to_have_count(207)
    page.locator("#brand").select_option("Rolex")
    page.locator("#query").evaluate("(input) => input.value = 'Batman'")
    page.evaluate("""() => {
      document.getElementById('search').addEventListener('submit', () => {
        const start = performance.now();
        const results = document.getElementById('results');
        const observer = new MutationObserver(() => {
          if (results.querySelector('h3')) {
            window.firstResultMilliseconds = performance.now() - start;
            observer.disconnect();
          }
        });
        observer.observe(results, { childList: true });
      }, { capture: true, once: true });
    }""")
    page.get_by_role("button", name="Search", exact=True).click()
    expect(page.locator("#results h3")).to_have_text(OYSTER)
    elapsed = page.evaluate("window.firstResultMilliseconds")
    print(f"COLD 320px: {elapsed:.0f} ms. JSON bytes {sizes}", flush=True)
    context.close()


def open_catalogue(browser):
    context = browser.new_context(viewport={"width": 320, "height": 800})
    page = context.new_page()
    session = context.new_cdp_session(page)
    session.send("Network.enable")
    session.send("Network.setCacheDisabled", {"cacheDisabled": True})
    session.send("Network.emulateNetworkConditions", {
        "offline": False, "latency": 150, "downloadThroughput": 200000, "uploadThroughput": 200000
    })
    session.send("Emulation.setCPUThrottlingRate", {"rate": 4})
    shards = {}
    sizes = {}

    def response_size(response):
        name = response.url.rsplit("/", 1)[-1]
        if re.fullmatch(r"open_\d+_\d+\.json", name):
            assert response.headers.get("content-encoding") == "gzip"
            shards[name] = int(response.headers["content-length"])
        if name == "open_directory.json":
            sizes[name] = int(response.headers["content-length"])

    page.on("response", response_size)
    page.goto(URL)
    expect(page.locator('#brand option:not([value=""])')).to_have_count(207)
    assert not shards
    page.locator("#brand").select_option("Omega")
    query = page.locator("#query")
    options = page.locator("#suggestions [role=option]")
    for term in ("seamaster", "constellation"):
        query.evaluate("""element => {
          element.addEventListener('input', () => {
            const start = performance.now();
            const list = document.getElementById('suggestions');
            const observer = new MutationObserver(() => {
              if (list.children.length === 8) {
                window.filterMilliseconds = performance.now() - start;
                observer.disconnect();
              }
            });
            observer.observe(list, { childList: true });
          }, { capture: true, once: true });
        }""")
        query.fill(term)
        expect(options).to_have_count(8)
        assert all(term.lower() in title.lower() for title in options.all_text_contents())
        assert all("open database, not yet checked against the maker" in title for title in options.all_text_contents())
        sizes[term] = round(page.evaluate("window.filterMilliseconds"))
    assert len(shards) > 1 and len({key.split("_")[1] for key in shards}) == 1, shards
    assert measurements(page)["width"] == 320
    query.press("Enter")
    expect(page.locator("#status")).to_contain_text("Which model do you mean?")
    expect(page.locator("#status")).to_contain_text("We found 975 watches in 2 models.")
    expect(page.locator("#status")).not_to_contain_text("Try a more specific search")
    expect(page.locator("#results h3")).to_have_count(2)
    expect(page.get_by_role("button", name="Choose Constellation", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Choose Constellation Observatory", exact=True)).to_be_visible()
    assert measurements(page)["width"] == 320
    page.get_by_role("button", name="Choose Constellation", exact=True).click()
    expect(page.locator("#status")).to_contain_text("Which reference do you mean?")
    expect(page.locator("#status")).to_contain_text("We found 966 watches in 966 references.")
    expect(page.locator("#status")).to_contain_text("Showing 20.")
    expect(page.locator("#status")).not_to_contain_text("Try a more specific search")
    expect(page.locator("#results h3")).to_have_count(20)
    expect(page.get_by_role("button", name="Show more")).to_be_visible()
    expect(page.get_by_role("link", name="Back")).to_be_visible()
    assert measurements(page)["width"] == 320
    page.locator("#results button").first.click()
    expect(page.locator("#results h3")).to_have_count(1)
    expect(page.get_by_text("open database, not yet checked against the maker")).to_have_count(1)
    assert measurements(page)["width"] == 320
    ids = set(shards)
    page.locator("#brand").select_option("")
    query.fill("watch")
    query.press("Enter")
    expect(page.locator("#status")).to_have_text("Please pick a brand.")
    assert set(shards) == ids
    print(f"PASS open catalogue at 320px. {len(shards)} Omega shards and {sum(shards.values()):,} gzip bytes. "
          f"Directory {sizes['open_directory.json']:,} gzip bytes. "
          f"Cold suggestions {sizes['seamaster']} ms, warm suggestions {sizes['constellation']} ms.", flush=True)
    context.close()


def maker_identities(browser):
    page = browser.new_page(viewport={"width": 320, "height": 800}, has_touch=True)
    page.goto(URL)
    brand = page.locator("#brand")
    query = page.locator("#query")
    results = page.locator("#results")
    brand.select_option("Christopher Ward")
    expected = "Christopher Ward C1 Moonphase 37 C01-37AMP2-S00B0-B1"
    for reference in ["C01-37AMP2-S00B0-B1", "C01-37AMP2-S00B0-MB", "C01-37AMP2-S00B0"]:
        query.fill(reference)
        query.press("Enter")
        expect(results.locator("h3")).to_have_text([expected])
        expect(results).to_contain_text("read from the maker's page on 2026-12-02, not yet human-reviewed")
        assert not results.locator("img").count()
        assert not re.search(r"\$|MSRP|37mm|Automatic|Leather|Bracelet|Aventurine", results.inner_text(), re.I)
        assert page.evaluate("document.documentElement.scrollWidth") == 320
    brand.select_option("Direnzo")
    query.fill("DRZ 02R Blue Date")
    query.press("Enter")
    expect(results.locator("h3")).to_have_text(["Direnzo DRZ 02R Blue Date"])
    print("PASS maker evidence, Christopher Ward variant searches and Direnzo selection at 320px", flush=True)
    page.close()


def collection(browser, width):
    """My Collection: two taps to save, reload, edit, delete, by-hand entry, backup and restore."""
    context = browser.new_context(viewport={"width": width, "height": 844}, has_touch=True, accept_downloads=True,
                                  reduced_motion="reduce")
    page = context.new_page()
    requests = []
    errors = []
    page.on("request", lambda request: requests.append((request.method, request.url, request.post_data)))
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(URL)
    expect(page.locator("#mine")).to_have_text("My Collection (0)")
    page.locator("#brand").select_option("Rolex")
    page.locator("#query").fill("126710BLNR")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_contain_text("We found 2 watches in 2 versions.")
    page.get_by_role("button", name=re.compile("^Choose .*Oyster bracelet")).tap()
    add = page.get_by_role("button", name="Add to My Collection")
    expect(add).to_have_count(1)
    add.tap()
    save = page.get_by_role("button", name="Save", exact=True)
    expect(save).to_be_focused()
    expect(page.locator(".vault-panel details")).not_to_have_attribute("open", "")
    save.dblclick()
    expect(page.locator(".vault-done")).to_contain_text("Saved to My Collection. You have 1 watch.")
    expect(page.locator(".vault-note")).to_contain_text("Clearing browser data")
    expect(page.locator("#mine")).to_have_text("My Collection (1)")
    expect(page.get_by_role("button", name="Add to My Collection")).to_have_count(0)
    expect(page.get_by_role("button", name="In My Collection \u2713 (View)")).to_have_count(1)
    page.get_by_role("button", name="Add another").tap()
    expect(page.get_by_text("Already in your collection. Add another?")).to_be_visible()
    page.get_by_role("button", name="Cancel").tap()
    expect(page.locator("#mine")).to_have_text("My Collection (1)")
    page.reload()
    expect(page.locator("#mine")).to_have_text("My Collection (1)")
    page.locator("#brand").select_option("Rolex")
    page.locator("#query").fill("126710BLNR")
    page.locator("#query").press("Enter")
    page.get_by_role("button", name=re.compile("^Choose .*Oyster bracelet")).tap()
    expect(page.get_by_role("button", name="In My Collection \u2713 (View)")).to_have_count(1)
    page.get_by_role("button", name="Add another").tap()
    page.get_by_role("button", name="Yes, add another").tap()
    expect(page.locator("#mine")).to_have_text("My Collection (2)")
    page.get_by_role("button", name="In My Collection \u2713 (View)").tap()
    expect(page.get_by_role("heading", name="My Collection")).to_be_focused()
    page.locator(".vault-list > li").nth(1).get_by_role("button").tap()
    page.get_by_role("button", name="Delete").tap()
    page.get_by_role("button", name="Yes, delete").tap()
    expect(page.locator("#vault [role=status]").first).to_have_text("Watch deleted.")
    expect(page.locator("#mine")).to_have_text("My Collection (1)")
    page.reload()

    page.locator("#by-hand").tap()
    expect(page.get_by_role("heading", name="Add a watch by hand")).to_be_focused()
    page.get_by_role("button", name="Save", exact=True).tap()
    expect(page.locator(".vault-done")).to_contain_text("You have 2 watches.")
    page.locator("#by-hand").tap()
    page.locator("#vault").get_by_label("Brand").fill("Omega")
    page.locator("#vault").get_by_label("Model or name").fill("Seamaster")
    page.get_by_text("Add optional details").tap()
    page.locator("#vault").get_by_label("Age of the watch").select_option("vintage")
    page.locator("#vault").get_by_label("Notes").fill(SECRET)
    page.get_by_role("button", name="Save", exact=True).tap()
    expect(page.locator(".vault-done")).to_contain_text("You have 3 watches.")

    page.locator("#mine").tap()
    expect(page.get_by_role("heading", name="My Collection")).to_be_focused()
    cards = page.locator(".vault-list > li")
    expect(cards).to_have_count(3)
    expect(cards.nth(1).get_by_role("button")).to_have_text("Unidentified watch")
    expect(cards.nth(1)).to_contain_text("Added by you. Not verified against manufacturer information.")
    expect(cards.nth(0)).not_to_contain_text("Added by you")
    cards.nth(2).get_by_role("button").tap()
    expect(page.locator(".vault-facts")).to_contain_text("Vintage (older)")
    page.get_by_role("button", name="Back to My Collection").tap()
    cards.nth(1).get_by_role("button").tap()
    page.get_by_role("button", name="Edit").tap()
    page.locator("#vault").get_by_label("Model or name").fill("Pocket watch from grandpa")
    page.get_by_role("button", name="Save changes").tap()
    expect(page.locator("#vault [role=status]").first).to_have_text("Changes saved.")
    expect(cards.nth(1).get_by_role("button")).to_have_text("Pocket watch from grandpa")

    with page.expect_download() as info:
        page.get_by_role("button", name="Download a backup").tap()
    backup = Path(tempfile.mkdtemp()) / "backup.json"
    info.value.save_as(backup)
    assert json.loads(backup.read_text())["format"] == "mrtictoctalk.my-collection"
    cards.nth(0).get_by_role("button").tap()
    page.get_by_role("button", name="Delete").tap()
    page.get_by_role("button", name="Yes, delete").tap()
    expect(cards).to_have_count(2)
    with page.expect_file_chooser() as chooser:
        page.get_by_role("button", name="Restore from a backup").tap()
    chooser.value.set_files(str(backup))
    expect(page.locator("#vault [role=status]").first).to_contain_text("Restored 1 watch. 2 already here were kept")
    expect(cards).to_have_count(3)

    sizes = page.evaluate("""() => [...document.querySelectorAll('#vault button, #vault input, #vault select, .vault-links button')]
      .filter(element => element.offsetParent).map(element => {
        const rect = element.getBoundingClientRect();
        return [rect.width, rect.height, parseFloat(getComputedStyle(element).fontSize)];
      })""")
    assert sizes and all(w >= 48 and h >= 48 and f >= 18 for w, h, f in sizes), sizes
    assert page.evaluate("document.documentElement.scrollWidth") == width
    assert all(SECRET not in (url + (body or "")) for _, url, body in requests)
    assert all(urlsplit(url).hostname == "127.0.0.1" for _, url, _ in requests if url.startswith("http"))
    assert context.cookies() == []
    assert not errors, errors
    context.close()
    print(f"PASS My Collection at {width}px: two-tap save, reload, by-hand, vintage, unidentified, edit, delete, "
          f"backup and restore, minimum target {min(min(w, h) for w, h, _ in sizes):.0f}px", flush=True)


def dashboard(browser, width):
    """The collection dashboard: empty state, totals with and without typed amounts, reminders, one watch, plain text only."""
    context = browser.new_context(viewport={"width": width, "height": 844}, has_touch=True, reduced_motion="reduce")
    page = context.new_page()
    requests = []
    errors = []
    page.on("request", lambda request: requests.append(request.url))
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: errors.append("dialog " + dialog.message))
    shots = os.environ.get("SHOTS")
    shot = lambda name: shots and page.screenshot(path=f"{shots}/dashboard-dec3-{width}-{name}.png", full_page=True)
    page.goto(URL)
    vault = page.locator("#vault")
    page.locator("#mine").tap()
    expect(vault.get_by_text("You have no watches saved yet. Tap Add a Watch to save your first one.")).to_be_visible()
    expect(vault.get_by_role("button", name="Add a Watch")).to_have_count(1)
    expect(vault.get_by_text("Total you paid")).to_have_count(0)
    expect(page.locator(".vault-note")).to_contain_text("Clearing browser data")
    shot("1-empty")
    requests.clear()

    def add(brand, model, details=None):
        page.locator("#mine").tap()
        vault.get_by_role("button", name="Add a Watch").tap()
        expect(page.get_by_role("heading", name="Add a Watch")).to_be_focused()
        vault.get_by_label("Brand").fill(brand)
        vault.get_by_label("Model or name").fill(model)
        if details:
            page.get_by_text("Add optional details").tap()
            for label, value in details.items():
                control = vault.get_by_label(label, exact=True)
                if label == "Age of the watch":
                    control.select_option(value)
                else:
                    control.fill(value)
        save = vault.get_by_role("button", name="Save", exact=True)
        save.dblclick()
        expect(page.locator(".vault-done")).to_be_visible()

    add("Tudor", "Black Bay")
    page.locator("#mine").tap()
    expect(page.locator(".vault-stat").nth(0)).to_contain_text("1")
    expect(page.locator(".vault-stat").nth(1)).to_have_text("Total you paid" + "Not entered")
    expect(page.locator(".vault-stat").nth(2)).to_have_text("Your own estimate" + "Not entered")
    expect(page.locator(".vault-due")).to_have_text("Nothing due")
    soon = (datetime.date.today() + datetime.timedelta(days=30)).isoformat()
    far = (datetime.date.today() + datetime.timedelta(days=400)).isoformat()
    add("Rolex", "Submariner", {"Price you paid in US dollars": "9,000", "What you think it is worth": "11000",
                                "Next service date": soon, "Last service date": "2021-06-01"})
    hostile = '<img src=x onerror=alert(1)> "Grandpa\'s" & <b>'
    add("Longines", hostile, {"Age of the watch": "vintage", "Price you paid in US dollars": "1200.50", "Next service date": far,
                              "Notes": "<script>alert(1)</script>\nSecond line"})
    expect(page.locator("#mine")).to_have_text("My Collection (3)")
    page.locator("#mine").tap()
    stats = page.locator(".vault-stat")
    expect(stats.nth(0)).to_have_text("Watches3")
    expect(stats.nth(1)).to_have_text("Total you paid$10,200.50From 2 of 3 watches.")
    expect(stats.nth(2)).to_have_text("Your own estimate$11,000From 1 of 3 watches.")
    due = page.locator(".vault-due li")
    expect(due).to_have_count(1)
    expect(due.first).to_contain_text("Rolex Submariner: service due ")
    items = page.locator(".vault-list > li")
    expect(items).to_have_count(3)
    expect(items.nth(2).get_by_role("button")).to_have_text("Longines " + hostile)
    assert page.locator("#vault img, #vault script, #vault b").count() == 0
    expect(vault.get_by_role("button", name="Add a Watch")).to_have_count(1)
    expect(page.locator(".vault-note")).to_contain_text("Clearing browser data")
    expect(vault.get_by_text("Price you paid")).to_have_count(0)
    shot("2-three-watches")
    sizes = page.evaluate("""() => [...document.querySelectorAll('#vault button, #vault input, #vault select, .vault-links button')]
      .filter(element => element.offsetParent).map(element => {
        const rect = element.getBoundingClientRect();
        return [rect.width, rect.height, parseFloat(getComputedStyle(element).fontSize)];
      })""")
    assert sizes and all(w >= 48 and h >= 48 and f >= 18 for w, h, f in sizes), sizes
    texts = page.evaluate("[...document.querySelectorAll('#vault p, #vault li, #vault span, #vault strong')].filter(e => e.offsetParent).map(e => parseFloat(getComputedStyle(e).fontSize))")
    assert texts and min(texts) >= 18, texts
    assert page.evaluate("document.documentElement.scrollWidth") == width

    items.nth(2).get_by_role("button").tap()
    expect(page.get_by_role("heading", name="Longines " + hostile)).to_be_focused()
    facts = page.locator(".vault-facts")
    expect(facts).to_contain_text("Vintage (older)")
    expect(facts).to_contain_text("$1,200.50")
    expect(facts).to_contain_text("<script>alert(1)</script>")
    expect(facts).not_to_contain_text("Your own estimate")
    assert page.locator("#vault img, #vault script, #vault b").count() == 0
    page.get_by_role("button", name="Back to My Collection").tap()
    items.nth(1).get_by_role("button").tap()
    expect(facts).to_contain_text("Price you paid$9,000")
    expect(facts).to_contain_text("Your own estimate$11,000")
    expect(facts).to_contain_text("Last serviceJune 1, 2021")
    shot("3-one-watch")
    assert page.evaluate("document.documentElement.scrollWidth") == width
    page.get_by_role("button", name="Back to My Collection").tap()
    expect(page.get_by_role("heading", name="My Collection")).to_be_focused()
    assert requests == [], requests
    assert not errors, errors
    context.close()
    print(f"PASS dashboard at {width}px: empty state, totals with and without amounts, reminders, one watch, "
          f"plain text only, no requests, minimum target {min(min(w, h) for w, h, _ in sizes):.0f}px", flush=True)


def evening_and_money(browser):
    """New York 8:30 PM Dec 3 is still Dec 3, money typos are refused, and a backup's unreadable records are kept aside."""
    context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, timezone_id="America/New_York")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.clock.set_fixed_time(datetime.datetime(2026, 12, 4, 1, 30, tzinfo=datetime.timezone.utc))
    page.goto(URL)
    vault = page.locator("#vault")
    page.locator("#mine").tap()
    vault.get_by_role("button", name="Add a Watch").tap()
    vault.get_by_label("Brand").fill("Rolex")
    vault.get_by_label("Model or name").fill("Submariner")
    page.get_by_text("Add optional details").tap()
    vault.get_by_label("Next service date").fill("2026-12-03")
    for bad in ("1,2,3", "$"):
        vault.get_by_label("Price you paid in US dollars").fill(bad)
        vault.get_by_role("button", name="Save", exact=True).tap()
        expect(vault.get_by_text("Enter an amount like 1200 or 1200.50.")).to_be_visible()
    vault.get_by_label("Price you paid in US dollars").fill("1,200.50")
    vault.get_by_role("button", name="Save", exact=True).tap()
    expect(page.locator(".vault-done")).to_be_visible()
    assert page.evaluate("JSON.parse(localStorage.getItem('mrtictoctalk:my-collection')).watches[0].added_on") == "2026-12-03"
    page.locator("#mine").tap()
    expect(page.locator(".vault-due li")).to_have_text("Rolex Submariner: service due December 3, 2026")
    expect(page.locator(".vault-stat").nth(1)).to_contain_text("$1,200.50")
    backup = Path(tempfile.mkdtemp()) / "held.json"
    backup.write_text(json.dumps({"format": "mrtictoctalk.my-collection", "version": 1,
                                  "watches": [{"id": "ok1", "brand": "Omega", "model": "Speedmaster"}, {"id": "bad1", "brand": "Seiko", "model": "Alpinist", "purchase": -1}],
                                  "held": [{"id": "old", "brand": "Tudor"}]}))
    with page.expect_file_chooser() as chooser:
        page.get_by_role("button", name="Restore from a backup").tap()
    chooser.value.set_files(str(backup))
    expect(page.locator("#vault [role=status]").first).to_contain_text("Restored 1 watch. 2 watches in the file could not be read. They are kept aside unchanged and included in your backups.")
    expect(page.locator("#vault [role=status]").first).to_contain_text("2 saved watches could not be read")
    assert page.evaluate("JSON.parse(localStorage.getItem('mrtictoctalk:my-collection')).held.length") == 2
    assert not errors, errors
    context.close()
    print("PASS New York evening is still today, money typos refused, restore keeps unreadable records aside", flush=True)


def vault_user(browser):
    """A Collector Vault user with long notes and one broken record still gets a working collection."""
    context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(URL)
    vault = {"version": 2, "revision": "r", "watches": [
        {"id": "w1", "brand": "Rolex", "model": "Submariner", "reference": "124060", "notes": "n" * 2500, "condition": "c" * 100,
         "services": [], "legacyName": "", "legacyExpenses": 0},
        {"id": "w2", "brand": "Omega", "model": "Speedmaster", "purchaseDate": "not a date"},
        {"id": "w3", "brand": "Tudor", "model": "Black Bay", "notes": "m" * 5000}]}
    page.evaluate("data => localStorage.setItem('mrtictoctalk:/collector-vault/:v2', JSON.stringify(data))", vault)
    page.reload()
    expect(page.locator("#mine")).to_have_text("My Collection (2)")
    page.locator("#mine").tap()
    expect(page.locator(".vault-list > li")).to_have_count(2)
    expect(page.locator("#vault")).to_contain_text("1 saved watch could not be read (Omega Speedmaster). It is still safe in the Collector Vault")
    expect(page.locator("#mine")).to_have_text("My Collection (2)")
    page.locator("#vault").get_by_role("button", name="Add a Watch").tap()
    assert page.locator("#vault datalist option").count() == 208
    page.get_by_role("button", name="Save", exact=True).tap()
    expect(page.locator("#mine")).to_have_text("My Collection (3)")
    assert len(json.loads(page.evaluate("localStorage.getItem('mrtictoctalk:/collector-vault/:v2')"))["watches"]) == 3
    page.reload()
    expect(page.locator("#mine")).to_have_text("My Collection (3)")
    page.locator("#mine").tap()
    expect(page.locator(".vault-list > li")).to_have_count(3)
    expect(page.locator("#vault")).to_contain_text("1 saved watch could not be read (Omega Speedmaster). It is kept aside unchanged")
    assert not errors, errors
    context.close()
    print("PASS Collector Vault user: long notes migrate, broken record kept aside and still reported after saving, counter matches the list", flush=True)


def numbers(browser):
    """C 1 and C-1 mean C1, partial numbers suggest while typing, and a missing number gets a number message."""
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.goto(URL)
    for text in ("C1", "C 1", "C-1"):
        page.locator("#brand").select_option("Christopher Ward")
        page.locator("#query").fill(text)
        page.locator("#query").press("Escape")
        page.locator("#query").press("Enter")
        expect(page.locator("#status")).to_contain_text("We found 20 watches in 10 models.")
        assert "C12" not in page.locator("#results").inner_text()
    for brand, text in (("Rolex", "1267"), ("Seiko", "srpd5"), ("Tudor", "m79"), ("Grand Seiko", "sbgm22")):
        page.locator("#brand").select_option(brand)
        page.locator("#query").fill(text)
        expect(page.locator("#suggestions li").first).to_be_visible()
    page.locator("#brand").select_option("Rolex")
    page.locator("#query").fill("1267")
    page.locator("#query").press("Escape")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text("We could not find that exact number. Type it all, as on the papers, or pick a suggestion.")
    page.close()
    print("PASS number searches: C 1 and C-1 mean C1, partial numbers suggest while typing, number message", flush=True)


def unavailable(browser):
    for version, publication in [(100, "local_sample"), (1, "public")]:
        page = browser.new_page()
        page.route("**/manifest.json", lambda route: route.fulfill(
            json={"schema_version": version, "publication": publication, "brands": []}))
        page.goto(URL)
        page.locator("#query").fill("Rolex")
        page.locator("#query").press("Enter")
        expect(page.locator("#status")).to_have_text("This catalogue version is unavailable.")
        expect(page.get_by_role("link", name="Add the watch yourself")).to_have_count(0)
        expect(page.get_by_role("heading", name="Add a Watch")).to_have_count(0)
        page.close()
    print("PASS unsupported schema and public manifest rejection", flush=True)


with sync_playwright() as playwright:
    executable = shutil.which("chromium") or shutil.which("google-chrome")
    browser = playwright.chromium.launch(executable_path=executable)
    for width in (320, 390, 768, 1280):
        context = browser.new_context(viewport={"width": width, "height": 820}, has_touch=width == 390,
                                      reduced_motion="reduce")
        layout(context, context.new_page(), width, 18, width == 320)
        context.close()
    cold(browser)
    open_catalogue(browser)
    maker_identities(browser)
    unavailable(browser)
    for width in (320, 390):
        collection(browser, width)
    for width in (320, 390):
        dashboard(browser, width)
    evening_and_money(browser)
    vault_user(browser)
    numbers(browser)
    browser.close()

    with tempfile.TemporaryDirectory() as directory:
        default = Path(directory) / "Default"
        default.mkdir()
        (default / "Preferences").write_text(json.dumps({"webkit": {"webprefs": {"default_font_size": 32}}}))
        context = playwright.chromium.launch_persistent_context(
            directory, executable_path=executable, viewport={"width": 320, "height": 820}, reduced_motion="reduce")
        layout(context, context.pages[0], 320, 36, False)
        context.close()
