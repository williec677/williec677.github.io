"""Playwright checks for the public Find a Watch page in a built Jekyll site.

Usage: python check-public.py http://127.0.0.1:4190/watch-search/ [screenshot folder]
Serve the Jekyll output folder (for example `python -m http.server 4190 -d _site`) first.
"""
import re
import shutil
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4190/watch-search/"
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
# A reference that is, and will always be, absent from the catalogue, so later batches never change the not-found check.
BATCH_CHECKS = [
    ("277200", 6, ["277200", "Oyster Perpetual 31"], "batch2a-reference-277200"),
    ("Datejust 31", 30, ["Datejust 31"], "batch2a-model-datejust-31"),
    ("Datejust 36", 18, ["Datejust 36"], "batch2b-model-datejust-36"),
    ("126334", 3, ["126334", "Datejust 41"], "batch2b-reference-126334"),
    ("279171", 6, ["279171", "Lady-Datejust"], "batch2c-reference-279171"),
    ("Lady-Datejust", 56, ["Lady-Datejust"], "batch2d-model-lady-datejust"),
    ("279381RBR", 4, ["279381RBR", "Lady-Datejust"], "batch2d-reference-279381rbr"),
    ("128235", 2, ["128235", "Day-Date 36"], "batch3a-reference-128235"),
    ("Day-Date 36", 32, ["Day-Date 36"], "batch3a-model-day-date-36"),
    ("228235", 4, ["228235", "Day-Date 40"], "batch3b-reference-228235"),
    ("Day-Date 40", 24, ["Day-Date 40"], "batch3b-model-day-date-40"),
    ("336235", 3, ["336235", "Sky-Dweller"], "batch3c-reference-336235"),
    ("Sky-Dweller", 39, ["Sky-Dweller"], "batch3c-model-sky-dweller"),
    ("126500LN", 2, ["126500LN", "Cosmograph Daytona"], "batch3d-reference-126500ln"),
    ("Cosmograph Daytona", 47, ["Cosmograph Daytona"], "batch3d-model-cosmograph-daytona"),
]
OMEGA_CHECKS = [
    ("310.30.42.50.04.001", 1, ["Speedmaster Moonwatch Professional", "310.30.42.50.04.001", "Checked against the Omega website on December 3, 2026."], "reference-dotted"),
    ("31030425004001", 1, ["Speedmaster Moonwatch Professional", "310.30.42.50.04.001"], "reference-compact"),
    ("Moonwatch Professional", 24, ["Speedmaster Moonwatch Professional"], "model-moonwatch-professional"),
    ("Speedmaster '57", 8, ["Speedmaster '57"], "model-speedmaster-57"),
    ("Dark Side of the Moon", 8, ["Dark Side of the Moon"], "model-dark-side-of-the-moon"),
    ("Calibre 321", 4, ["Calibre 321"], "model-calibre-321"),
    ("First OMEGA in Space", 3, ["First OMEGA in Space"], "model-first-omega-in-space"),
    ("Anniversary Series", 1, ["Anniversary Series"], "model-anniversary-series"),
    ("Speedmaster 38", 11, ["Speedmaster 38"], "model-speedmaster-38"),
    ("324.30.38.50.01.002", 1, ["Speedmaster 38", "324.30.38.50.01.002"], "batch2-reference-dotted"),
    ("32430385001002", 1, ["Speedmaster 38", "324.30.38.50.01.002"], "batch2-reference-compact"),
    ("Constellation Observatory", 8, ["Constellation Observatory"], "model-observatory"),
    ("Ladymatic", 4, ["De Ville Ladymatic"], "model-ladymatic"),
    ("Tourbillon", 2, ["De Ville Tourbillon"], "model-tourbillon"),
    ("Planet Ocean 600M", 10, ["Seamaster Planet Ocean 600M"], "model-planet-ocean-600m"),
    ("Planet Ocean 6000M", 8, ["Seamaster Planet Ocean 6000M"], "model-planet-ocean-6000m"),
    ("217.32.42.21.01.001", 1, ["Seamaster Planet Ocean 600M", "217.32.42.21.01.001"], "batch3-reference-dotted"),
    ("21732422101001", 1, ["Seamaster Planet Ocean 600M", "217.32.42.21.01.001"], "batch3-reference-compact"),
    ("Diver 300M", 67, ["Seamaster Diver 300M"], "model-diver-300m"),
    ("Aqua Terra 150M", 74, ["Seamaster Aqua Terra 150M"], "model-aqua-terra-150m"),
    ("210.30.42.20.03.004", 1, ["Seamaster Diver 300M", "210.30.42.20.03.004"], "batch4-reference-dotted"),
    ("21030422003004", 1, ["Seamaster Diver 300M", "210.30.42.20.03.004"], "batch4-reference-compact"),
    ("220.10.41.21.01.002", 1, ["Seamaster Aqua Terra 150M", "220.10.41.21.01.002"], "batch5-reference-dotted"),
    ("22010412101002", 1, ["Seamaster Aqua Terra 150M", "220.10.41.21.01.002"], "batch5-reference-compact"),
    ("Aqua Terra Shades", 26, ["Seamaster Aqua Terra Shades"], "model-aqua-terra-shades"),
    ("220.10.38.20.13.003", 1, ["Seamaster Aqua Terra Shades", "220.10.38.20.13.003"], "batch6-reference-dotted"),
    ("22010382013003", 1, ["Seamaster Aqua Terra Shades", "220.10.38.20.13.003"], "batch6-reference-compact"),
    ("Ploprof 1200M", 1, ["Seamaster Ploprof 1200M", "55 x 45 mm"], "model-ploprof"),
    ("227.32.55.21.03.001", 1, ["Seamaster Ploprof 1200M", "227.32.55.21.03.001", "55 x 45 mm"], "batch6-ploprof-dotted"),
    ("Railmaster", 4, ["Seamaster Railmaster"], "model-railmaster"),
    ("De Ville Mini Trésor", 22, ["De Ville Mini Trésor"], "model-mini-tresor"),
    ("131.30.41.21.99.001", 1, ["Constellation", "131.30.41.21.99.001"], "batch7-constellation-dotted"),
    ("13130412199001", 1, ["Constellation", "131.30.41.21.99.001"], "batch7-constellation-compact"),
    ("428.17.26.60.04.008", 1, ["De Ville Mini Trésor", "428.17.26.60.04.008"], "batch7-mini-tresor-dotted"),
    ("435.13.40.22.01.001", 1, ["De Ville Trésor", "435.13.40.22.01.001"], "batch7-tresor-dotted"),
    ("210.32.42.20.10.001", 1, ["Seamaster Diver 300M", "210.32.42.20.10.001"], "batch7-diver-dotted"),
    ("21032422010001", 1, ["Seamaster Diver 300M", "210.32.42.20.10.001"], "batch7-diver-compact"),
    ("220.10.38.20.01.004", 1, ["Seamaster Aqua Terra 150M", "220.10.38.20.01.004"], "batch8-aqua-terra-dotted"),
    ("22010382003004", 1, ["Seamaster Aqua Terra 150M", "220.10.38.20.03.004"], "batch8-aqua-terra-compact"),
    ("220.20.34.20.10.002", 1, ["Seamaster Aqua Terra Shades", "220.20.34.20.10.002"], "batch8-shades-dotted"),
    ("210.92.44.20.01.003", 1, ["Seamaster Diver 300M", "210.92.44.20.01.003"], "batch8-diver-dotted"),
    ("21092442001003", 1, ["Seamaster Diver 300M", "210.92.44.20.01.003"], "batch8-diver-compact"),
    ("Constellation", 116, ["Constellation"], "model-constellation"),
    ("131.10.28.60.01.001", 1, ["Constellation", "131.10.28.60.01.001"], "batch9-constellation-dotted"),
    ("13123412110001", 1, ["Constellation", "131.23.41.21.10.001"], "batch9-constellation-compact"),
    ("215.30.40.20.03.002", 1, ["Seamaster Planet Ocean 600M", "215.30.40.20.03.002"], "batch9-planet-ocean-dotted"),
    ("21530402003002", 1, ["Seamaster Planet Ocean 600M", "215.30.40.20.03.002"], "batch9-planet-ocean-compact"),
    ("De Ville Prestige", 80, ["De Ville Prestige"], "model-de-ville-prestige"),
    ("131.10.29.20.52.001", 1, ["Constellation", "131.10.29.20.52.001"], "batch10-constellation-29-dotted"),
    ("13110256002002", 1, ["Constellation", "131.10.25.60.02.002"], "batch10-constellation-25-compact"),
    ("434.20.42.22.02.001", 1, ["De Ville Prestige", "434.20.42.22.02.001"], "batch10-prestige-dotted"),
    ("43420412102001", 1, ["De Ville Prestige", "434.20.41.21.02.001"], "batch10-prestige-compact"),
    ("434.23.41.21.02.001", 1, ["De Ville Prestige", "434.23.41.21.02.001"], "batch11-prestige-dotted"),
    ("43410402010001", 1, ["De Ville Prestige", "434.10.40.20.10.001"], "batch11-prestige-compact"),
    ("Speedmaster Chronoscope", 11, ["Speedmaster Chronoscope"], "model-speedmaster-chronoscope"),
    ("Speedmaster Pilot", 1, ["Speedmaster Pilot"], "model-speedmaster-pilot"),
    ("434.13.34.20.52.001", 1, ["De Ville Prestige", "434.13.34.20.52.001"], "batch12-prestige-dotted"),
    ("43410286009001", 1, ["De Ville Prestige", "434.10.28.60.09.001"], "batch12-prestige-compact"),
    ("428.55.36.60.99.003", 1, ["De Ville Trésor", "428.55.36.60.99.003"], "batch12-tresor-dotted"),
    ("33210415101002", 1, ["Speedmaster Pilot", "332.10.41.51.01.002"], "batch12-pilot-compact"),
    ("329.92.43.51.10.001", 1, ["Speedmaster Chronoscope", "329.92.43.51.10.001"], "batch12-chronoscope-dotted"),
    ("Speedmaster Super Racing", 1, ["Speedmaster Super Racing"], "model-speedmaster-super-racing"),
    ("522.30.43.51.02.001", 1, ["Speedmaster Chronoscope", "522.30.43.51.02.001"], "batch13-chronoscope-dotted"),
    ("52262435102001", 1, ["Speedmaster Chronoscope", "522.62.43.51.02.001"], "batch13-chronoscope-compact"),
    ("329.30.44.51.01.003", 1, ["Speedmaster Super Racing", "329.30.44.51.01.003"], "batch13-super-racing-dotted"),
    ("32930445101001", 1, ["Speedmaster Racing", "329.30.44.51.01.001"], "batch13-racing-compact"),
]
FAKE = "Zzzz 000000"
NOT_FOUND = "We haven't verified this watch yet. You can still add it manually to your collection."
MINE = "Added by you. Not verified against manufacturer information."
SECRET = "Private note kept in this browser"


def sizes(page):
    return page.evaluate("""() => [...document.querySelectorAll('.find button, .find input, .find select, .find a')]
      .filter(element => element.offsetParent).map(element => {
        const rect = element.getBoundingClientRect();
        return [element.tagName, rect.width, rect.height, parseFloat(getComputedStyle(element).fontSize), element.textContent.trim().slice(0, 30)];
      })""")


def check(browser, width):
    context = browser.new_context(viewport={"width": width, "height": 844}, has_touch=True, reduced_motion="reduce")
    page = context.new_page()
    requests = []
    errors = []
    page.on("request", lambda request: requests.append((request.url, request.post_data)))
    page.on("pageerror", lambda error: errors.append(str(error)))
    # Nothing leaves the local server during the check.
    page.route(re.compile(r"^https?://(?!127\.0\.0\.1)"), lambda route: route.abort())
    shot = lambda name: SHOTS and page.screenshot(path=f"{SHOTS}/find-a-watch-{width}-{name}.png", full_page=True)
    page.goto(URL)
    expect(page.get_by_role("heading", name="Find a Watch", exact=True)).to_be_visible()
    assert page.locator('a[href="/watch-search/"]', has_text="Find a Watch").count() >= 1
    assert page.locator('meta[name="robots"][content*="noindex"]').count() == 0
    # Alphabetical, Omega before Rolex, after the "Choose a brand" prompt; the control itself is unchanged.
    expect(page.locator("#brand option")).to_have_count(3)
    assert page.locator("#brand option").all_inner_texts() == ["Choose a brand", "Omega", "Rolex"], page.locator("#brand option").all_inner_texts()
    page.locator("#query").fill("126710BLNR")
    page.get_by_role("button", name="Search").tap()
    expect(page.locator("#status")).to_have_text("Choose a brand first.")
    page.locator("#query").fill("")
    expect(page.locator("#mine")).to_have_text("My Collection (0)")

    page.locator("#brand").select_option("Rolex")
    page.locator("#query").fill("126710BLNR")
    page.get_by_role("button", name="Search").tap()
    expect(page.locator("#status")).to_have_text("We found 2 watches.")
    cards = page.locator("#results .find-card")
    expect(cards).to_have_count(2)
    expect(cards.first).to_contain_text("GMT-Master II")
    expect(cards.first).to_contain_text("Checked against the Rolex website on December 3, 2026.")
    report = cards.first.get_by_role("link", name="Report an Error")
    expect(report).to_have_attribute("href", "/privacy/#changes-and-contact")
    source = cards.first.get_by_role("link", name="See it on the Rolex website")
    assert source.get_attribute("href").startswith("https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-")
    shot("1-search-success")
    cards.first.get_by_role("button", name="Add to My Collection").tap()
    page.get_by_role("button", name="Save", exact=True).dblclick()
    expect(page.locator(".vault-done")).to_contain_text("You have 1 watch.")
    expect(page.locator("#mine")).to_have_text("My Collection (1)")
    expect(page.get_by_role("button", name="In My Collection \u2713 (View)")).to_have_count(1)

    page.locator("#query").fill("52508 intense white leather")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text("We found 2 watches.")
    pair = page.locator("#results .find-card")
    expect(pair).to_have_count(2)
    text = pair.all_inner_texts()
    assert any("Leather strap, matt black alligator leather" in t for t in text), text
    assert any("Leather strap, matt brown alligator leather" in t for t in text), text
    assert all("Intense white" in t and "52508" in t for t in text), text
    shot("4-52508-two-cards")

    # Batch 1: a new reference, then a model name that several references share.
    page.locator("#query").fill("124200")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text("We found 5 watches.")
    five = page.locator("#results .find-card")
    expect(five).to_have_count(5)
    assert all("124200" in t and "Oyster Perpetual 34" in t for t in five.all_inner_texts()), five.all_inner_texts()
    expect(five.first.get_by_role("link", name="Report an Error")).to_have_attribute("href", "/privacy/#changes-and-contact")
    shot("5-batch1-reference-124200")
    page.locator("#query").fill("Oyster Perpetual 36")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text("We found 11 watches.")
    model = page.locator("#results .find-card")
    assert model.count() >= 1
    assert all("Oyster Perpetual 36" in t for t in model.all_inner_texts())
    shot("6-batch1-model-name")

    # Later batches: each is a reference or a model name, the exact count, and text every card must contain.
    for n, (query, count, words, name) in enumerate(BATCH_CHECKS, start=7):
        page.locator("#query").fill(query)
        page.locator("#query").press("Enter")
        expect(page.locator("#status")).to_have_text(f"We found {count} watches.")
        cards = page.locator("#results .find-card")
        expect(cards).to_have_count(min(count, 50))  # the page shows at most 50 cards and says so
        if count > 50: expect(page.locator("#results > li.hint")).to_have_text("Showing the first 50. Type more of the name or number to narrow it down.")
        assert all(all(w in t for w in words) for t in cards.all_inner_texts()), (query, cards.all_inner_texts()[:1])
        shot(f"{n}-{name}")

    # Omega Batch 1: the dotted reference and the compact one, then printed model names; Omega cards say Omega, never Rolex.
    measured_omega = []
    page.locator("#brand").select_option("Omega")
    for n, (query, count, words, name) in enumerate(OMEGA_CHECKS, start=30):
        page.locator("#query").fill(query)
        page.locator("#query").press("Enter")
        expect(page.locator("#status")).to_have_text("We found 1 watch." if count == 1 else f"We found {count} watches.")
        cards = page.locator("#results .find-card")
        expect(cards).to_have_count(min(count, 50))  # the page shows at most 50 cards and says so
        if count > 50: expect(page.locator("#results > li.hint")).to_have_text("Showing the first 50. Type more of the name or number to narrow it down.")
        assert all(all(w in t for w in words) and "Rolex" not in t for t in cards.all_inner_texts()), (query, cards.all_inner_texts()[:1])
        expect(cards.first.get_by_role("link", name="Report an Error")).to_have_attribute("href", "/privacy/#changes-and-contact")
        assert cards.first.get_by_role("link", name="See it on the Omega website").get_attribute("href").startswith("https://www.omegawatches.com/en-us/watch-omega-")
        shot(f"{n}-omega-{name}")
        if count == 1: measured_omega += sizes(page)
    # The Batch 2 FAIL (dial mismatch, held pending a corrected PASS) must not be listed, with or without dots.
    page.locator("#query").fill("140.53.39.21.99.002")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("38-omega-held-observatory-dotted")
    page.locator("#query").fill("14053392199002")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    page.locator("#query").fill("Numbered Edition")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("39-omega-numbered-edition-not-found")
    page.locator("#query").fill("Ultra Deep")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("40-omega-ultra-deep-not-found")
    page.locator("#query").fill("Ultra Deep Summer Blue")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("41-omega-ultra-deep-summer-blue-not-found")
    page.locator("#query").fill("James Bond Edition")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("42-omega-james-bond-edition-not-found")
    page.locator("#query").fill("Spectre Edition")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    page.locator("#query").fill("America's Cup")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("43-omega-americas-cup-not-found")
    page.locator("#query").fill("Summer Blue")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("44-omega-summer-blue-not-found")
    page.locator("#query").fill("Meteorite")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("45-omega-meteorite-not-found")
    # Batch 8: the Aqua Terra 150M whose dial is disputed is held, so it is not found with or without dots.
    page.locator("#query").fill("220.58.38.20.99.007")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("46-omega-held-disputed-dial-dotted")
    page.locator("#query").fill("22058382099007")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("47-omega-held-disputed-dial-compact")
    # Batch 9: the Constellation whose printed dial and hidden colour disagree is held, so it is not found with or without dots.
    page.locator("#query").fill("131.15.28.60.11.001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("48-omega-held-burgundy-red-dotted")
    page.locator("#query").fill("13115286011001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("49-omega-held-burgundy-red-compact")
    # Batch 10: the two Constellation rows whose printed Lilac dial disagrees with hidden Purple are held.
    page.locator("#query").fill("131.15.29.20.60.001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("50-omega-held-lilac-purple-steel-dotted")
    page.locator("#query").fill("13118292060001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("51-omega-held-lilac-purple-alligator-compact")

    # Batch 11: the Prestige row whose official tech sheet has no Dial color and no Strap type / Material stays held.
    page.locator("#query").fill("434.23.40.20.02.001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("52-omega-held-prestige-no-dial-strap-dotted")
    page.locator("#query").fill("43423402002001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("53-omega-held-prestige-no-dial-strap-compact")
    # Batch 12: the Prestige row whose printed Dial color (Silvery rose) disagrees with hidden structured data (Silver) stays held.
    page.locator("#query").fill("434.10.30.60.02.001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("54-omega-held-prestige-silvery-rose-dotted")
    page.locator("#query").fill("43410306002001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("55-omega-held-prestige-silvery-rose-compact")
    # Batch 13 published the 11 previously pending official pages. The Paris 2024 heading nickname stays internal and must not match.
    page.locator("#query").fill("Paris 2024")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("56-omega-paris-2024-not-found")

    # A Rolex reference under the Omega brand is not found, and Omega references are not found under Rolex.
    page.locator("#query").fill("126710BLNR")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    page.locator("#brand").select_option("Rolex")
    page.locator("#query").fill("310.30.42.50.04.001")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    page.locator("#query").fill("Moonwatch Professional")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)

    page.locator("#query").fill(FAKE)
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_have_text(NOT_FOUND)
    shot("2-not-found")
    page.get_by_role("button", name="Add it by hand").tap()
    vault = page.locator("#vault")
    expect(vault.get_by_label("Brand")).to_have_value("Rolex")
    expect(vault.get_by_label("Model or name")).to_have_value(FAKE)
    page.get_by_text("Add optional details").tap()
    vault.get_by_label("Notes").fill(SECRET)
    vault.get_by_role("button", name="Save", exact=True).tap()
    expect(page.locator(".vault-done")).to_contain_text("You have 2 watches.")
    page.locator("#mine").tap()
    items = page.locator(".vault-list > li")
    expect(items).to_have_count(2)
    expect(items.nth(0)).not_to_contain_text(MINE)
    expect(items.nth(1)).to_contain_text(MINE)
    items.nth(1).get_by_role("button").first.tap()
    expect(page.get_by_text(MINE, exact=True)).to_be_visible()
    shot("3-added-by-you")
    page.get_by_role("button", name="Back to My Collection").tap()
    items.nth(0).get_by_role("button").first.tap()
    expect(page.get_by_text(MINE, exact=True)).to_have_count(0)
    page.reload()
    expect(page.locator("#mine")).to_have_text("My Collection (2)")

    measured = sizes(page) + measured_omega
    page.locator("#brand").select_option("Rolex")
    page.locator("#query").fill("submariner")
    page.locator("#query").press("Enter")
    expect(page.locator("#status")).to_contain_text("We found")
    measured += sizes(page)
    small = [item for item in measured if item[1] < 48 or item[2] < 48 or item[3] < 18]
    assert not small, small
    text = page.evaluate("[...document.querySelectorAll('.find p, .find li, .find dd, .find dt, .find label')].filter(e => e.offsetParent).map(e => parseFloat(getComputedStyle(e).fontSize))")
    assert min(text) >= 18, min(text)
    assert page.evaluate("document.documentElement.scrollWidth") <= width
    local = [url for url, _ in requests if urlsplit(url).hostname == "127.0.0.1"]
    assert all(SECRET not in url + (body or "") for url, body in requests)
    data = [url for url in local if url.endswith(".json")]
    assert data and all("/watch-search/data/" in url for url in data), data
    assert not any("_preview" in url or "catalogue.json" in url for url in local)
    outside = sorted({urlsplit(url).hostname for url, _ in requests if urlsplit(url).hostname != "127.0.0.1"})
    assert not errors, errors
    context.close()
    print(f"PASS public Find a Watch at {width}px: search, report link, not-found message, add by hand with the Added by you label, "
          f"saved state, 18px text, smallest target {min(min(w, h) for _, w, h, _, _ in measured):.0f}px; outside hosts asked for (blocked): {outside or 'none'}", flush=True)


with sync_playwright() as playwright:
    chrome = shutil.which("chromium") or shutil.which("google-chrome")
    browser = playwright.chromium.launch(executable_path=chrome)
    for width in (320, 390):
        check(browser, width)
    browser.close()
