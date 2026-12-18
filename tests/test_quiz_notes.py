"""Tests for the quiz and notes endpoints of gui/server.py (setup shared with test_server).

    python3 -m unittest discover -s tests -v
"""
import json
import os
import unittest

import test_server as ts


class QuizNotesTest(unittest.TestCase):
    # borrow the server fixture and helpers without re-running test_server's tests here
    setUp, tearDown, req, j = ts.ServerTest.setUp, ts.ServerTest.tearDown, ts.ServerTest.req, ts.ServerTest.j

    def test_quiz_retry_with_same_id_is_stored_once(self):
        s = {"id": "20261207-101500-a1b2c3", "who": "alan", "phase": "before",
             "answers": [{"key": "inat_1", "label": "A", "said": "A", "ms": 900}]}
        first = self.j("POST", "/api/runs/r1/quiz", s, expect=201)
        self.assertEqual(first["id"], s["id"])
        again = self.j("POST", "/api/runs/r1/quiz", s, expect=201)
        self.assertEqual(again, first)
        self.assertEqual([g["id"] for g in self.j("GET", "/api/runs/r1/quiz")], [s["id"]])

    def test_quiz_without_id_and_old_files_still_work(self):
        old = [{"id": "20251101-090000-abcdef", "who": "bea", "phase": "after", "answers": []},
               {"who": "no id at all", "answers": []}]
        with open(os.path.join(self.runs, "r1", "quiz.json"), "w") as f:
            json.dump(old, f)
        self.assertEqual(self.j("GET", "/api/runs/r1/quiz"), old)
        a = self.j("POST", "/api/runs/r1/quiz", {"who": "c"}, expect=201)
        b = self.j("POST", "/api/runs/r1/quiz", {"who": "c"}, expect=201)
        self.assertRegex(a["id"], r"^\d{8}-\d{6}-[0-9a-f]{6}$")
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(len(self.j("GET", "/api/runs/r1/quiz")), 4)

    def test_quiz_bad_id_refused(self):
        for bad in ("../x", 5, "2026-12-07", "20261207-101500-XYZ"):
            self.j("POST", "/api/runs/r1/quiz", {"id": bad, "who": "a"}, expect=400)
        self.assertEqual(self.j("GET", "/api/runs/r1/quiz"), [])


    def test_pin_goes_inside_the_pinned_section(self):
        self.j("PUT", "/api/runs/r1/notes", {"text": "# N\n\n## Pinned records\n\n- inat_1\n\n### sub\nx\n\n## Later\ny\n"})
        out = self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_2", "line": "- inat_2"})
        self.assertEqual(out["text"], "# N\n\n## Pinned records\n\n- inat_1\n\n### sub\nx\n- inat_2\n\n## Later\ny\n")
        self.j("PUT", "/api/runs/r1/notes", {"text": "## Pinned records\n## Later\n"})
        out = self.j("POST", "/api/runs/r1/notes/pin", {"key": "mo_3", "line": "- mo_3"})
        self.assertEqual(out["text"], "## Pinned records\n\n- mo_3\n\n## Later\n")

    def test_append_keeps_a_pin_made_meanwhile(self):
        self.j("PUT", "/api/runs/r1/notes", {"text": "# N\n"})
        self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_2", "line": "- inat_2"})
        out = self.j("POST", "/api/runs/r1/notes/append", {"text": "## Edit lab summary\n\nmoved\n"})
        self.assertEqual(out["text"], "# N\n\n## Pinned records\n\n- inat_2\n\n## Edit lab summary\n\nmoved\n")
        self.j("POST", "/api/runs/r1/notes/append", {"text": "  "}, expect=400)
        self.j("POST", "/api/runs/nope/notes/append", {"text": "a"}, expect=404)

    def test_put_with_stale_base_is_refused(self):
        self.j("PUT", "/api/runs/r1/notes", {"text": "a\n", "base": ""})   # base "" = no notes.md yet
        self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_2", "line": "- inat_2"})
        status, _, data = self.req("PUT", "/api/runs/r1/notes", {"text": "a b\n", "base": "a\n"})
        self.assertEqual(status, 409)
        self.assertIn("- inat_2", json.loads(data)["text"])
        cur = self.j("GET", "/api/runs/r1/notes")["text"]
        self.assertIn("- inat_2", cur)
        self.assertEqual(self.j("PUT", "/api/runs/r1/notes", {"text": "z", "base": cur})["text"], "z")
        self.assertEqual(self.j("PUT", "/api/runs/r1/notes", {"text": "y"})["text"], "y")   # no base: as before

    def test_closing_save_merges_instead_of_losing_a_pin(self):
        # the page's last save, sent as it closes: nobody is left to answer a 409
        self.j("PUT", "/api/runs/r1/notes", {"text": "# N\nold line\n", "base": ""})
        pinned = self.j("POST", "/api/runs/r1/notes/pin", {"key": "inat_2", "line": "- inat_2"})["text"]
        out = self.j("PUT", "/api/runs/r1/notes", {"text": "# N\nnew line\n", "merge": True, "gone": ["old line"]})
        self.assertEqual(out["text"], "# N\nnew line\n\n## Pinned records\n- inat_2\n")   # the pin kept, the deleted line not brought back
        self.assertEqual(self.j("GET", "/api/runs/r1/notes")["text"], out["text"])
        self.assertNotEqual(pinned, out["text"])
        # nothing changed elsewhere: the text as sent, whatever was deleted
        self.assertEqual(self.j("PUT", "/api/runs/r1/notes", {"text": "x\n", "merge": True, "gone": out["text"].split("\n")})["text"], "x\n")
        # the file holds the page's own save that was still out: its half-typed line is `gone` too
        self.j("PUT", "/api/runs/r1/notes", {"text": "x\nhel\n", "base": "x\n"})
        out = self.j("PUT", "/api/runs/r1/notes", {"text": "x\nhello\n", "merge": True, "gone": ["hel"]})
        self.assertEqual(out["text"], "x\nhello\n")
        # ... and a pin on top of that save is still kept, without the half-typed line
        self.j("PUT", "/api/runs/r1/notes", {"text": "x\nhel\n"})
        self.j("POST", "/api/runs/r1/notes/pin", {"key": "mo_3", "line": "- mo_3"})
        out = self.j("PUT", "/api/runs/r1/notes", {"text": "x\nhello\n", "merge": True, "gone": ["hel"]})
        self.assertEqual(out["text"], "x\nhello\n\n## Pinned records\n- mo_3\n")
        # a merge is never refused, even with a stale base (whose lines count as seen)
        out = self.j("PUT", "/api/runs/r1/notes", {"text": "y\n", "base": "x\nhello\n", "merge": True})
        self.assertEqual(out["text"], "y\n\n## Pinned records\n- mo_3\n")
        for bad in ({"text": "a", "merge": "yes"}, {"text": "a", "merge": True, "gone": "x"},
                    {"text": "a", "merge": True, "gone": [3]}, {"text": "a", "gone": ["x"]}):
            self.j("PUT", "/api/runs/r1/notes", bad, expect=400)
        self.assertEqual(self.j("GET", "/api/runs/r1/notes")["text"], out["text"])

    def test_identify_deleted_while_its_upload_was_read_is_not_saved(self):
        app = self.srv.app
        self.net.upload_answer = ts.answer(0.2, 0.6, 1, gate={"verdict": "fungus", "left_out": []})
        body, h = ts.ServerTest.multipart(self, {"experiment": "exp-1", "variant": "original"}, [("photos", "a.png", ts.png())])
        self.assertEqual(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[0], 200)
        real = ts.server.parse_multipart

        def slow(*a, **k):   # the DELETE lands while the upload is still being read and parsed
            app.delete_experiment("r1", "exp-1")
            return real(*a, **k)
        ts.server.parse_multipart = slow
        try:
            status, _, data = self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
        finally:
            ts.server.parse_multipart = real
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(data)["discarded"])
        self.assertEqual(self.j("GET", "/api/runs/r1/experiments"), [])
        # a call that comes in after the deletion is saved again
        self.assertNotIn("discarded", json.loads(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[2]))
        self.assertEqual(len(self.j("GET", "/api/runs/r1/experiments")), 1)

    def test_identify_out_during_delete_is_not_saved(self):
        app = self.srv.app
        self.net.upload_answer = ts.answer(0.2, 0.6, 1, gate={"verdict": "fungus", "left_out": []})
        body, h = ts.ServerTest.multipart(self, {"experiment": "exp-1", "variant": "original"}, [("photos", "a.png", ts.png())])
        self.assertEqual(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[0], 200)
        real = app.vision_identify

        def slow(*a, **k):   # the DELETE lands while this call is at Vision
            app.delete_experiment("r1", "exp-1")
            return real(*a, **k)
        app.vision_identify = slow
        status, _, data = self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(data)["discarded"])
        self.assertEqual(self.j("GET", "/api/runs/r1/experiments"), [])
        app.vision_identify = real   # a call begun after the deletion is saved again
        self.assertNotIn("discarded", json.loads(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[2]))
        self.assertEqual(len(self.j("GET", "/api/runs/r1/experiments")), 1)


if __name__ == "__main__":
    unittest.main()
