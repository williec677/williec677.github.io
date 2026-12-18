#!/usr/bin/env python3
"""Tests for _tools/update_latest_video.py. Run: python3 -m unittest _tools/tests/test_update_latest_video.py"""
import os, sys, tempfile, unittest
import yaml

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import update_latest_video as u  # noqa: E402


def feed(entries):
    items = "".join(
        f"<entry><yt:videoId>{vid}</yt:videoId><title>{title}</title>"
        f"<published>{pub}</published><link rel='alternate' href='https://www.youtube.com/watch?v={vid}'/></entry>"
        for vid, title, pub in entries)
    return ("<?xml version='1.0'?><feed xmlns='http://www.w3.org/2005/Atom' "
            "xmlns:yt='http://www.youtube.com/xml/schemas/2015'>" + items + "</feed>").encode()


def shorts_page(vid):
    return f'<html><head><link rel="canonical" href="https://www.youtube.com/shorts/{vid}"></head></html>'.encode()


def long_redirect(vid, host="https://www.youtube.com"):
    return 303, f"{host}/watch?v={vid}", b""


class FakeYouTube:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def __call__(self, vid):
        self.calls.append(vid)
        r = self.responses[vid]
        if isinstance(r, Exception):
            raise r
        return r


S1, S2, S3 = "x8v51erJsag", "4JQNK7tZWUk", "E_UyOWA2A0I"
L1, L2 = "mpI9U1YDYE0", "FxmkC8lMI2c"


class ClassifyTests(unittest.TestCase):
    def test_long_only_on_youtube_watch_redirect_with_same_id(self):
        self.assertEqual(u.classify(L1, 303, f"https://www.youtube.com/watch?v={L1}", b""), u.LONG)
        self.assertEqual(u.classify(L1, 302, f"https://www.youtube.com/watch?v={L1}&feature=x", b""), u.LONG)
        self.assertEqual(u.classify(L1, 303, f"https://www.youtube.com/watch?v={L2}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, f"https://evil.example/watch?v={L1}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, f"https://consent.youtube.com/watch?v={L1}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, f"https://www.youtube.com/shorts/{L1}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, "", b""), u.UNKNOWN)

    def test_short_only_on_clear_shorts_page(self):
        self.assertEqual(u.classify(S1, 200, "", shorts_page(S1)), u.SHORT)
        self.assertEqual(u.classify(S1, 200, "", shorts_page(S2)), u.UNKNOWN)

    def test_consent_200_is_unknown(self):
        consent = b'<html><head><title>Before you continue to YouTube</title></head><body>consent.youtube.com</body></html>'
        self.assertEqual(u.classify(S1, 200, "", consent), u.UNKNOWN)

    def test_errors_are_unknown(self):
        for st in (404, 429, 500, 503):
            self.assertEqual(u.classify(L1, st, "", b""), u.UNKNOWN)


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.data = os.path.join(self.dir, "latest_video.yml")
        with open(self.data, "w") as f:
            f.write(u.render({"id": L2, "title": "Old long video", "published": "2026-12-12T15:30:21+00:00"}))

    def read(self):
        return yaml.safe_load(open(self.data).read())

    def run_update(self, entries, responses, dry_run=False):
        fake = FakeYouTube(responses)
        changed, vid = u.update(feed(entries), data_path=self.data, fetch=fake, dry_run=dry_run)
        return changed, vid, fake

    def test_several_shorts_in_a_row_then_long(self):
        entries = [(S1, "short one", "2026-12-17T17:00:06+00:00"),
                   (S2, "short two", "2026-12-17T00:00:04+00:00"),
                   (S3, "short three", "2026-12-16T17:00:23+00:00"),
                   (L1, "The Titanium Rolex", "2026-12-15T12:00:00+00:00"),
                   (L2, "Old long video", "2026-12-12T15:30:21+00:00")]
        resp = {S1: (200, "", shorts_page(S1)), S2: (200, "", shorts_page(S2)), S3: (200, "", shorts_page(S3)),
                L1: long_redirect(L1), L2: long_redirect(L2)}
        changed, vid, fake = self.run_update(entries, resp)
        self.assertTrue(changed)
        self.assertEqual(vid, L1)
        self.assertEqual(fake.calls, [S1, S2, S3, L1])
        d = self.read()
        self.assertEqual(d["id"], L1)
        self.assertEqual(d["url"], f"https://www.youtube.com/watch?v={L1}")
        self.assertEqual(d["thumbnail"], f"https://i.ytimg.com/vi/{L1}/hqdefault.jpg")

    def test_all_shorts_feed_leaves_file_unchanged(self):
        before = open(self.data).read()
        entries = [(S1, "a", "2026-12-17T17:00:06+00:00"), (S2, "b", "2026-12-17T00:00:04+00:00")]
        changed, vid, _ = self.run_update(entries, {S1: (200, "", shorts_page(S1)), S2: (200, "", shorts_page(S2))})
        self.assertFalse(changed)
        self.assertIsNone(vid)
        self.assertEqual(open(self.data).read(), before)

    def test_consent_200_is_skipped_and_no_change_when_nothing_long(self):
        before = open(self.data).read()
        consent = b"<html><title>Before you continue to YouTube</title></html>"
        changed, vid, _ = self.run_update([(L1, "t", "2026-12-17T22:00:12+00:00")], {L1: (200, "", consent)})
        self.assertFalse(changed)
        self.assertEqual(open(self.data).read(), before)

    def test_unknown_newest_is_skipped_and_older_long_used(self):
        entries = [(S1, "maybe", "2026-12-17T23:00:00+00:00"), (L1, "Titanium", "2026-12-17T22:00:12+00:00")]
        changed, vid, _ = self.run_update(entries, {S1: (429, "", b""), L1: long_redirect(L1)})
        self.assertTrue(changed)
        self.assertEqual(vid, L1)

    def test_404_and_429_and_network_error_leave_file_unchanged(self):
        before = open(self.data).read()
        for resp in ((404, "", b""), (429, "", b""), OSError("network down")):
            changed, vid, _ = self.run_update([(L1, "t", "2026-12-17T22:00:12+00:00")], {L1: resp})
            self.assertFalse(changed)
            self.assertEqual(open(self.data).read(), before)

    def test_malicious_title_is_stored_as_plain_string(self):
        evil = 'x" , url: "https://evil.example\ninjected: true\n- item: !!python/object/apply:os.system ["id"]'
        entries = [(L1, evil.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;"), "2026-12-17T22:00:12+00:00")]
        changed, vid, _ = self.run_update(entries, {L1: long_redirect(L1)})
        self.assertTrue(changed)
        text = open(self.data).read()
        d = yaml.safe_load(text)
        self.assertIsInstance(d, dict)
        self.assertEqual(set(d), {"id", "title", "url", "thumbnail", "published"})
        self.assertEqual(d["title"], evil)
        self.assertEqual(d["url"], f"https://www.youtube.com/watch?v={L1}")

    def test_invalid_ids_are_skipped_and_rejected(self):
        before = open(self.data).read()
        bad = "../../evil1"
        changed, vid, fake = self.run_update([(bad, "t", "2026-12-18T00:00:00+00:00")], {})
        self.assertFalse(changed)
        self.assertEqual(fake.calls, [])
        self.assertEqual(open(self.data).read(), before)
        with self.assertRaises(ValueError):
            u.render({"id": "abc", "title": "t", "published": "p"})

    def test_dry_run_does_not_write(self):
        before = open(self.data).read()
        changed, vid, _ = self.run_update([(L1, "Titanium", "2026-12-17T22:00:12+00:00")], {L1: long_redirect(L1)}, dry_run=True)
        self.assertTrue(changed)
        self.assertEqual(open(self.data).read(), before)

    def test_same_video_same_title_is_no_change(self):
        changed, vid, _ = self.run_update([(L2, "Old long video", "2026-12-12T15:30:21+00:00")], {L2: long_redirect(L2)})
        self.assertFalse(changed)


if __name__ == "__main__":
    unittest.main()
