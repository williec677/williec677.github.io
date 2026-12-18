#!/usr/bin/env python3
"""Update _data/latest_video.yml to the newest long (non-Short) upload on the MrTicTocTalk YouTube channel.

Uses only public, keyless endpoints:
  * the channel RSS feed  https://www.youtube.com/feeds/videos.xml?channel_id=...
  * https://www.youtube.com/shorts/<id>  -> 200 when the id is a Short, 303 redirect to /watch?v=<id> when it is a long video

Writes the data file only when the newest long video changed. Exit codes: 0 ok (changed or not), 1 error.
Prints changed=true|false for the workflow.
"""
import sys, os, re, json, urllib.request, urllib.error
import xml.etree.ElementTree as ET

CHANNEL_ID = "UCg1L8ujPIAQz4OB1pCV5erg"  # @MrTicTocTalk
FEED = f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL_ID}"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "_data", "latest_video.yml")
UA = {"User-Agent": "Mozilla/5.0 (compatible; MrTicTocTalk-latest-video/1.0)"}
NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def get(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def is_short(video_id, feed_href):
    """Return True for a Short, False for a long video. Raises on an unclear answer."""
    opener = urllib.request.build_opener(NoRedirect)
    req = urllib.request.Request(f"https://www.youtube.com/shorts/{video_id}", headers=UA, method="GET")
    try:
        with opener.open(req, timeout=30) as r:
            status, loc = r.status, r.headers.get("Location", "")
    except urllib.error.HTTPError as e:
        status, loc = e.code, e.headers.get("Location", "") if e.headers else ""
    if status == 200:
        return True
    if status in (301, 302, 303, 307, 308) and "/watch" in loc:
        return False
    # Fall back to the feed's own link, which points at /shorts/<id> for Shorts.
    if status in (404,):
        raise RuntimeError(f"video {video_id} not found on YouTube (status {status})")
    if "/shorts/" in (feed_href or ""):
        return True
    raise RuntimeError(f"unclear Shorts check for {video_id}: status {status} location {loc!r}")


def newest_long_video(feed_xml):
    root = ET.fromstring(feed_xml)
    entries = []
    for e in root.findall("a:entry", NS):
        vid = e.find("yt:videoId", NS).text.strip()
        link = e.find("a:link", NS)
        entries.append({
            "id": vid,
            "title": (e.find("a:title", NS).text or "").strip(),
            "published": (e.find("a:published", NS).text or "").strip(),
            "href": link.get("href") if link is not None else "",
        })
    entries.sort(key=lambda x: x["published"], reverse=True)
    for x in entries:
        if not is_short(x["id"], x["href"]):
            return x
    return None


def yq(s):
    return json.dumps(s, ensure_ascii=False)  # JSON string is valid YAML double-quoted scalar


def render(v):
    return (
        '# Latest long YouTube video (Shorts excluded). Shown in the "Latest long video" spot on /links/.\n'
        "# Updated automatically by .github/workflows/latest-video.yml from the channel's public RSS feed.\n"
        "# Do not edit by hand unless the automation is paused.\n"
        f"id: {v['id']}\n"
        f"title: {yq(v['title'])}\n"
        f"url: {yq('https://www.youtube.com/watch?v=' + v['id'])}\n"
        f"thumbnail: {yq('https://i.ytimg.com/vi/' + v['id'] + '/hqdefault.jpg')}\n"
        f"published: {yq(v['published'])}\n"
    )


def current_id():
    try:
        m = re.search(r"^id:\s*(\S+)\s*$", open(DATA, encoding="utf-8").read(), re.M)
        return m.group(1) if m else None
    except FileNotFoundError:
        return None


def main():
    feed = open(sys.argv[1], "rb").read() if len(sys.argv) > 1 else get(FEED)
    v = newest_long_video(feed)
    if not v:
        print("No long video found in the feed; leaving the data file unchanged.", file=sys.stderr)
        print("changed=false")
        return 0
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", v["id"]):
        raise RuntimeError(f"bad video id {v['id']!r}")
    cur = current_id()
    if cur == v["id"]:
        # Same video: still refresh the title if the creator renamed it.
        old = open(DATA, encoding="utf-8").read()
        new = render(v)
        if old == new:
            print(f"Already current: {v['id']} {v['title']}")
            print("changed=false")
            return 0
    new = render(v)
    old = open(DATA, encoding="utf-8").read() if os.path.exists(DATA) else ""
    if old == new:
        print("changed=false")
        return 0
    open(DATA, "w", encoding="utf-8").write(new)
    print(f"Updated latest video: {cur} -> {v['id']} {v['title']}")
    print("changed=true")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(1)
