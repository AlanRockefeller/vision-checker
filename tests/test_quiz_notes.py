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


if __name__ == "__main__":
    unittest.main()
