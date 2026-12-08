"""The edit lab asks the run's own model: a run pinned to v2 uploads with model=v2 and its
saved results say which model answered. Reuses test_server's fakes and fixtures.

    python3 -m unittest discover -s tests -v
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_server as ts  # noqa: E402

vc = ts.vc


class LabModelTest(unittest.TestCase):
    setUp = ts.ServerTest.setUp
    tearDown = ts.ServerTest.tearDown
    req = ts.ServerTest.req
    j = ts.ServerTest.j
    multipart = ts.ServerTest.multipart

    def upload(self, run, variant="original"):
        self.net.upload_answer = ts.answer(0.2, 0.6, 1, gate={"verdict": "fungus", "left_out": []})
        body, h = self.multipart({"experiment": "exp-1", "variant": variant, "source_name": "cap.jpg"},
                                 [("photos", "a.png", ts.png())])
        status, _, data = self.req("POST", f"/api/runs/{run}/identify", raw=body, headers=h)
        self.assertEqual(status, 200, data)
        return json.loads(data)

    def test_run_pinned_to_v2_sends_and_records_v2(self):
        d = ts.make_run(self.runs, "r2")
        run = ts.rj(os.path.join(d, "run.json"))
        vc.save(os.path.join(d, "run.json"), dict(run, model=ts.V2))
        out = self.upload("r2")
        self.assertIn(b'name="model"\r\n\r\nv2\r\n', self.net.last_upload[1])
        self.assertEqual(out["model"]["id"], "v2")
        saved = self.j("GET", "/api/runs/r2/experiments")[0]["variants"][0]
        self.assertEqual(saved["model"]["id"], "v2")
        self.assertEqual(saved["model"]["version"], ts.MODEL["version"])   # as Vision answered

    def test_run_without_model_id_sends_none(self):
        out = self.upload("r1")       # r1's run.json model has no id: Vision's default
        self.assertNotIn(b'name="model"', self.net.last_upload[1])
        self.assertIn(b'name="top_k"\r\n\r\n10\r\n', self.net.last_upload[1])
        self.assertIsNone(out["model"]["id"])
        self.assertEqual(out["model"]["label"], ts.MODEL.get("label"))

    def test_bad_model_id_refused(self):
        d = ts.make_run(self.runs, "r3")
        run = ts.rj(os.path.join(d, "run.json"))
        vc.save(os.path.join(d, "run.json"), dict(run, model=dict(ts.V2, id="v2\r\nx")))
        body, h = self.multipart({"experiment": "exp-1", "variant": "original"}, [("photos", "a.png", ts.png())])
        self.assertEqual(self.req("POST", "/api/runs/r3/identify", raw=body, headers=h)[0], 409)
        self.assertNotIn("/identify", " ".join(u for m, u in self.net.calls))


if __name__ == "__main__":
    unittest.main()
