#!/usr/bin/env python3
"""Build local photos and credits from reviewed sources. Requires Pillow."""
from html import escape
import io
import json
import re
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "assets/img/models"
MANIFEST = ROOT / "_data/photo_manifest.json"
OUTPUT = ROOT / "watch-search/data/photos.json"
SOURCES = ROOT / "assets/img/IMAGE-SOURCES.md"
KINDS = {"own", "open_license", "brand_cleared", "brand_uncleared", "illustration"}
OPEN_LICENSES = {
    "CC0 1.0": "creativecommons.org/publicdomain/zero/",
    "Public Domain": "creativecommons.org/publicdomain/mark/",
    **{f"CC BY {version}": "creativecommons.org/licenses/by/" for version in ("2.0", "2.5", "3.0", "4.0")},
    **{f"CC BY-SA {version}": "creativecommons.org/licenses/by-sa/" for version in ("2.0", "2.5", "3.0", "4.0")},
}
LIMIT = 16 * 1024 * 1024
MARK = "<!-- BEGIN MODEL PHOTO CREDITS -->"


def host(url):
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.username or parsed.password:
        raise ValueError("Use an HTTPS source without credentials")
    return parsed.hostname


def relative(path):
    target = (ROOT / path.lstrip("/")).resolve()
    if not target.is_relative_to(ROOT):
        raise ValueError(f"Invalid local path: {path}")
    return target


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def fetch(url, domains):
    if host(url) not in domains:
        raise ValueError("Image source is outside the approved domains")
    from urllib.request import HTTPRedirectHandler, build_opener

    class ApprovedRedirect(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            if host(newurl) not in domains:
                raise ValueError("Image redirect is outside the approved domains")
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    with build_opener(ApprovedRedirect()).open(Request(url, headers={
        "User-Agent": "MrTicTocTalk photo build (https://mrtictoctalk.com/photo-credits/)"
    }), timeout=20) as response:
        data = response.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError("Source image exceeds the input limit")
    return io.BytesIO(data)


def validate(entry):
    kind, status = entry["kind"], entry["status"]
    if kind not in KINDS or status not in {"ok", "hold"}:
        raise ValueError(f"Unknown kind or status for {entry['id']}")
    if any(not entry.get(key) for key in ("license", "license_url", "author", "source_url", "checked_on")):
        raise ValueError(f"Incomplete photo credit for {entry['id']}")
    if kind == "open_license":
        prefix = OPEN_LICENSES.get(entry["license"])
        if not prefix or not entry["license_url"].startswith("https://" + prefix):
            raise ValueError("Only reviewed open licenses are accepted")
        if host(entry["source_url"]) != "commons.wikimedia.org" or not urlparse(entry["source_url"]).path.startswith("/wiki/File:"):
            raise ValueError("A Wikimedia Commons file page is required")
        if entry.get("commons_title") and entry["source_url"].split("/wiki/File:", 1)[1].replace("_", " ") != entry["commons_title"].replace("_", " "):
            raise ValueError("The Commons file title must match the reviewed file page")
    if kind in {"own", "illustration"} and (entry["author"] != "MrTicTocTalk" or entry["source_url"] != "MrTicTocTalk"):
        raise ValueError("Original assets must credit MrTicTocTalk")
    if kind == "brand_cleared" and status == "ok":
        if entry["maker"] == "Rolex":
            if host(entry["source_url"]) not in {"www.rolex.com", "rolex.com"} or entry["license"] != "Rolex photos approved by Will":
                raise ValueError("The Rolex source and approval are required")
        elif not entry.get("evidence") or not relative(entry["evidence"]).is_file():
            raise ValueError("Written evidence is required to activate this brand photo")
    if kind == "brand_uncleared" and status != "hold":
        raise ValueError("An uncleared brand photo must remain on hold")


def source(entry):
    if entry.get("local"):
        path = relative(entry["local"])
        if not path.is_relative_to(ROOT / "assets/img/watches") and not path.is_relative_to(ROOT / "photo-inbox"):
            raise ValueError("Read original images from the watch inventory or photo inbox")
        if entry["kind"] == "own" and not entry.get("serials_removed"):
            raise ValueError("Confirm that serial numbers are outside the crop")
        return path
    if entry["status"] != "ok":
        raise ValueError("A held entry must use an existing local file")
    if entry["kind"] == "open_license":
        from urllib.parse import quote
        return fetch("https://commons.wikimedia.org/wiki/Special:Redirect/file/" +
                     quote(entry["commons_title"]), {"commons.wikimedia.org", "upload.wikimedia.org"})
    if entry["kind"] == "brand_cleared":
        domains = {"media.rolex.com", "www.rolex.com"} if entry["maker"] == "Rolex" else {"www.omegawatches.com", "cdn.omegawatches.com"}
        return fetch(entry["image_url"], domains)
    raise ValueError("Only approved sources can be downloaded")


def encode(image, path, size, limit, quality):
    path.parent.mkdir(parents=True, exist_ok=True)
    scaled = ImageOps.pad(image, (size, size), Image.Resampling.LANCZOS, color=image.getpixel((0, 0)))
    for q in range(quality, 19, -4):
        result = io.BytesIO()
        scaled.save(result, "WEBP", quality=q, method=6)
        if result.tell() <= limit:
            path.write_bytes(result.getvalue())
            return
    raise ValueError(f"{path.name} exceeds its byte budget")


def build():
    manifest = json.loads(MANIFEST.read_text())
    previous = json.loads(OUTPUT.read_text()) if OUTPUT.exists() else {}
    result = {"format": "mrtictoctalk.watch-photos", "version": 1, "photos": {}, "matches": [],
              "brands": {}, "takedown": previous.get("takedown", [])}
    for entry in manifest:
        validate(entry)
        photo_id = entry["id"]
        if not re.fullmatch(r"[a-z0-9-]+", photo_id) or photo_id in result["photos"]:
            raise ValueError(f"Invalid or duplicate photo ID: {photo_id}")
        original = source(entry)
        image = ImageOps.exif_transpose(Image.open(original))
        if "crop" in entry:
            x0, y0, x1, y1 = entry["crop"]
            if not (0 <= x0 < x1 <= image.width and 0 <= y0 < y1 <= image.height):
                raise ValueError(f"Invalid crop for {photo_id}")
            image = image.crop(tuple(entry["crop"]))
        image = image.convert("RGB")
        folder = MODELS / slug(entry["maker"])
        stem = photo_id.removeprefix(slug(entry["maker"]) + "-")
        full, thumb = folder / f"{stem}.webp", folder / f"{stem}-thumb.webp"
        if isinstance(original, Path) and original.suffix == ".webp" and original.stat().st_size <= 90_000 and "crop" not in entry:
            full = original
            width, height = image.size
        else:
            encode(image, full, 640, 90_000, 78)
            width = height = 640
        encode(image, thumb, 320, 20_000, 70)
        meta = {key: entry[key] for key in ("alt", "credit", "author", "license", "license_url", "source_url",
                                           "kind", "status", "checked_on")}
        result["photos"][photo_id] = {
            "file": "/" + full.relative_to(ROOT).as_posix(), "thumb": "/" + thumb.relative_to(ROOT).as_posix(),
            "width": width, "height": height, **meta,
        }
        result["matches"].extend(dict(maker=entry["maker"], family=entry["family"], photo=photo_id, **match)
                                 for match in entry.get("matches", []))
        if entry.get("generic_brand"):
            result["brands"][entry["maker"]] = photo_id

    OUTPUT.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    (ROOT / "_data/model_photo_switches.json").write_text(json.dumps({
        "takedown": result["takedown"],
        "active": [key for key, photo in result["photos"].items() if photo["status"] == "ok"],
    }, indent=2) + "\n")
    credits = ROOT / "photo-credits/index.html"
    credits.parent.mkdir(exist_ok=True)
    entries = []
    for key, photo in result["photos"].items():
        if photo["status"] != "ok" or key in result["takedown"] or photo["credit"] in result["takedown"]:
            continue
        license_link = f'<a href="{escape(photo["license_url"])}">{escape(photo["license"])}</a>'
        source_link = f' <a href="{escape(photo["source_url"])}">Source</a>' if photo["source_url"].startswith("https://") else ""
        entries.append(f'<li id="{key}"><strong>{escape(photo["alt"])}</strong>. '
                       f'Image: {escape(photo["credit"])}. {license_link}.{source_link}</li>')
    credits.write_text("---\nlayout: default\ntitle: Watch Photo Credits\n"
                       "description: Sources and licenses for watch photos.\n---\n"
                       "<h1>Watch Photo Credits</h1>\n<p>Reduced copies retain the original license.</p>\n<ul>\n"
                       + "\n".join(entries) + "\n</ul>\n")

    lines = ["# Watch photo credits", "", "Only active photos appear in the watch tools. "
             "Reduced copies retain the original license.", ""]
    for key, photo in result["photos"].items():
        lines.append(f"- **{photo['alt']}** · {photo['author']} · [{photo['license']}]({photo['license_url']}) "
                     f"· {photo['status']} · checked {photo['checked_on']}.")
        if photo["source_url"].startswith("https://"):
            lines[-1] += f" [Source]({photo['source_url']})"
    text = "\n".join(lines) + "\n"
    (MODELS / "CREDITS.md").write_text(text)
    SOURCES.write_text(SOURCES.read_text().split(MARK)[0].rstrip() + "\n\n" + MARK + "\n\n" + text)


if __name__ == "__main__":
    build()
