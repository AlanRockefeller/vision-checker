"""Tests for the merging writes in gui/server.py: POST …/views (a patch merged into views.json)
and POST …/notes/pin (one line appended to notes.md). Reuses test_server's fixture."""
import os
import unittest

import test_server as ts


class ViewsPinsTest(unittest.TestCase):
    # test_server.ServerTest's fixture and helpers, without collecting its tests twice
    setUp, tearDown = ts.ServerTest.setUp, ts.ServerTest.tearDown
    req, j = ts.ServerTest.req, ts.ServerTest.j

    def test_views_patch_merges(self):
        self.j("PUT", "/api/runs/r1/views", {"inat_1": {"0": "cap"}})
        # a second page's patch keeps the first page's tag
        out = self.j("POST", "/api/runs/r1/views", {"inat_2": {"1": "gills"}})
        self.assertEqual(out, {"inat_1": {"0": "cap"}, "inat_2": {"1": "gills"}})
        out = self.j("POST", "/api/runs/r1/views", {"inat_1": {"0": None, "3": "stem"}, "inat_2": {"1": None}})
        self.assertEqual(out, {"inat_1": {"3": "stem"}})
        self.assertEqual(self.j("GET", "/api/runs/r1/views"), out)
        self.assertEqual(ts.rj(os.path.join(self.runs, "r1", "views.json")), out)
        self.j("POST", "/api/runs/r1/views", {"inat_1": {"0": 5}}, expect=400)
        self.j("POST", "/api/runs/r1/views", {"../x": {"0": "cap"}}, expect=400)
        self.j("POST", "/api/runs/r1/views", [1], expect=400)
        self.assertEqual(self.j("GET", "/api/runs/r1/views"), out)

    def test_pin_appends_once(self):
        self.j("PUT", "/api/runs/r1/notes", {"text": "# Notes\nfirst"})
        out = self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_12", "line": "- inat_12 · a"})
        self.assertFalse(out["already"])
        self.assertEqual(out["text"], "# Notes\nfirst\n\n## Pinned records\n\n- inat_12 · a\n")
        out = self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_1", "line": "- inat_1 · b"})
        self.assertEqual(out["text"], "# Notes\nfirst\n\n## Pinned records\n\n- inat_12 · a\n- inat_1 · b\n")
        again = self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_1", "line": "- inat_1 · c"})
        self.assertTrue(again["already"])
        self.assertEqual(again["text"], out["text"])
        self.assertEqual(self.j("GET", "/api/runs/r1/notes")["text"], out["text"])
        self.j("POST", "/api/runs/r1/notes/pin", {"key": "x_1", "line": "- x"}, expect=400)
        self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_3", "line": "a\nb"}, expect=400)

    def test_pin_into_empty_notes(self):
        out = self.j("POST", "/api/runs/r1/notes/pin", {"key": "mo_7", "line": "- mo_7"})
        self.assertEqual(out["text"], "## Pinned records\n\n- mo_7\n")


if __name__ == "__main__":
    unittest.main()
