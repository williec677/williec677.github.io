#!/usr/bin/env python3
"""Update _data/latest_video.yml to the newest long (non-Short) upload on the MrTicTocTalk YouTube channel.

Run locally on a schedule (see _tools/run_latest_video_update.sh). Uses only public, keyless endpoints:
  * the channel RSS feed  https://www.youtube.com/feeds/videos.xml?channel_id=...
  * https://www.youtube.com/shorts/<id>, requested WITHOUT following redirects:
      LONG     a 3xx whose Location parses to host youtube.com (or www.youtube.com), path /watch, query v=<id>
      SHORT    a 200 whose body is clearly the Shorts page for <id> (canonical or og:url = .../shorts/<id>)
      UNKNOWN  anything else (consent or bot page, 404, 429, 5xx, network error, odd redirect)

Unknown entries are skipped. If no entry is definitely LONG, the data file is left unchanged.
The url and thumbnail are always rebuilt from the validated id. The file is written with yaml.safe_dump.

Usage: update_latest_video.py [--feed FILE] [--data FILE] [--dry-run]
Prints changed=true|false and video_id=<id>. Exit codes: 0 ok (changed or not), 1 error.
"""
import sys, os, re, argparse, urllib.request, urllib.error
from urllib.parse import urlsplit, parse_qs, urljoin
import xml.etree.ElementTree as ET
import yaml

CHANNEL_ID = "UCg1L8ujPIAQz4OB1pCV5erg"  # @MrTicTocTalk
FEED = f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL_ID}"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "_data", "latest_video.yml")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9"}
NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com"}
QUOTE_CLASS = "[" + chr(34) + chr(39) + "]"
HEADER = (
    '# Latest long YouTube video (Shorts excluded). Shown in the "Latest long video" spots on the homepage and /links/.\n'
    "# Updated by _tools/run_latest_video_update.sh from the channel's public RSS feed.\n"
    "# The url and thumbnail are rebuilt from the id.\n"
)

LONG, SHORT, UNKNOWN = "long", "short", "unknown"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects; the 3xx response itself is returned to the caller."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_shorts(video_id, timeout=30):
    """Return (status, location, body) for https://www.youtube.com/shorts/<id> without following redirects."""
    opener = urllib.request.build_opener(NoRedirect)
    req = urllib.request.Request(f"https://www.youtube.com/shorts/{video_id}", headers=UA)
    try:
        with opener.open(req, timeout=timeout) as r:
            return r.status, r.headers.get("Location", "") or "", r.read(2_000_000)
    except urllib.error.HTTPError as e:
        body = b""
        try:
            body = e.read(2_000_000)
        except Exception:
            pass
        return e.code, (e.headers.get("Location", "") if e.headers else "") or "", body


def classify(video_id, status, location, body):
    if not ID_RE.match(video_id or ""):
        return UNKNOWN
    if status in (301, 302, 303, 307, 308):
        if not location:
            return UNKNOWN
        target = urlsplit(urljoin(f"https://www.youtube.com/shorts/{video_id}", location.strip()))
        if (target.scheme == "https" and (target.hostname or "").lower() in YOUTUBE_HOSTS
                and target.path == "/watch" and parse_qs(target.query).get("v") == [video_id]):
            return LONG
        return UNKNOWN
    if status == 200:
        text = body.decode("utf-8", "replace") if isinstance(body, bytes) else (body or "")
        marker = re.compile(
            r"""(?:<link[^>]+rel=["']canonical["'][^>]+href=["']|<meta[^>]+property=["']og:url["'][^>]+content=["'])"""
            r'https://(?:www\.)?youtube\.com/shorts/' + re.escape(video_id) + QUOTE_CLASS,
            re.I)
        if marker.search(text):
            return SHORT
        return UNKNOWN
    return UNKNOWN


def parse_feed(feed_xml):
    root = ET.fromstring(feed_xml)
    entries = []
    for e in root.findall("a:entry", NS):
        vid_el = e.find("yt:videoId", NS)
        vid = (vid_el.text or "").strip() if vid_el is not None else ""
        entries.append({
            "id": vid,
            "title": (e.findtext("a:title", default="", namespaces=NS) or "").strip(),
            "published": (e.findtext("a:published", default="", namespaces=NS) or "").strip(),
        })
    entries.sort(key=lambda x: x["published"], reverse=True)
    return entries


def newest_long_video(entries, fetch=fetch_shorts, log=sys.stderr):
    """First entry (newest first) that is definitely LONG. Unknown entries are skipped."""
    for x in entries:
        if not ID_RE.match(x["id"]):
            print(f"skip {x['id']!r}: invalid video id", file=log)
            continue
        try:
            status, location, body = fetch(x["id"])
        except Exception as e:
            print(f"skip {x['id']}: request failed ({type(e).__name__})", file=log)
            continue
        kind = classify(x["id"], status, location, body)
        if kind == LONG:
            return x
        if kind == UNKNOWN:
            print(f"skip {x['id']}: Shorts check unclear (status {status})", file=log)
    return None


def render(v):
    vid = v["id"]
    if not ID_RE.match(vid):
        raise ValueError(f"bad video id {vid!r}")
    data = {
        "id": vid,
        "title": str(v["title"]),
        "url": f"https://www.youtube.com/watch?v={vid}",
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        "published": str(v["published"]),
    }
    return HEADER + yaml.safe_dump(data, allow_unicode=True, default_flow_style=False, sort_keys=False, width=1000)


def read_current(path):
    try:
        with open(path, encoding="utf-8") as f:
            loaded = yaml.safe_load(f.read())
        return loaded if isinstance(loaded, dict) else {}
    except FileNotFoundError:
        return {}


def update(feed_xml, data_path=DATA, fetch=fetch_shorts, dry_run=False, out=sys.stdout):
    entries = parse_feed(feed_xml)
    v = newest_long_video(entries, fetch=fetch)
    if not v:
        print("No entry was definitely a long video; leaving the data file unchanged.", file=sys.stderr)
        print("changed=false", file=out)
        return False, None
    new = render(v)
    cur = read_current(data_path)
    same = (cur.get("id") == v["id"] and cur.get("title") == v["title"]
            and cur.get("url") == f"https://www.youtube.com/watch?v={v['id']}"
            and cur.get("thumbnail") == f"https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg")
    if os.path.exists(data_path):
        with open(data_path, encoding="utf-8") as f:
            old_text = f.read()
    else:
        old_text = ""
    if same or old_text == new:
        print(f"Already current: {v['id']} {v['title']}", file=out)
        print("changed=false", file=out)
        print(f"video_id={v['id']}", file=out)
        return False, v["id"]
    if not dry_run:
        tmp = data_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(new)
        os.replace(tmp, data_path)
    print(f"Updated latest video: {cur.get('id')} -> {v['id']} {v['title']}", file=out)
    print("changed=true", file=out)
    print(f"video_id={v['id']}", file=out)
    return True, v["id"]


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("feed_file", nargs="?", help="optional local feed file (testing)")
    ap.add_argument("--feed")
    ap.add_argument("--data", default=DATA)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    feed_file = a.feed or a.feed_file
    feed = open(feed_file, "rb").read() if feed_file else urllib.request.urlopen(
        urllib.request.Request(FEED, headers=UA), timeout=30).read()
    update(feed, data_path=a.data, dry_run=a.dry_run)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(1)
