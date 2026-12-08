"""Tests for gui/server.py. No network: Vision and iNat are fakes behind
vision_checker.http_open, and the runs are small synthetic folders in a temp dir.

    python3 -m unittest discover -s tests -v
"""
import contextlib
import http.client
import io
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import zlib
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "gui"))
import vision_checker as vc  # noqa: E402
import server  # noqa: E402

A, B = "Pluteus cervinus", "Pluteus hongoi"
SECRET = "tok-SECRET-9f8e7d6c5b4a"
MODEL = {"name": "MycoMap Vision", "version": "test-1", "default": True,
         "data": {"snapshot": "2026-10-13"}}
V1 = {**MODEL, "label": "MycoMap Vision v1", "id": "v1", "answers_version": "av1-new"}
V2 = {"name": "MycoMap Vision v2 (beta)", "label": "MycoMap Vision v2 (beta)", "id": "v2",
      "version": None, "data": None, "default": False, "answers_version": "av2"}


def png(w=4, h=4):
    """A tiny valid PNG, made with zlib and struct (no imaging library needed)."""
    raw = b"".join(b"\x00" + bytes([200, 120, 40] * w) for _ in range(h))
    chunk = lambda t, d: (struct.pack(">I", len(d)) + t + d    # noqa: E731
                          + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def spec(name, source, sid, sim=0.75, q=0):
    return {"observation_id": sid, "name": name, "species": name, "similarity": sim,
            "matched_query_photo": q, "photo_url": None, "photo_owner": None,
            "photo_withheld": True, "source": source, "source_id": str(sid),
            "record_url": f"https://www.inaturalist.org/observations/{sid}"}


def answer(pa, pb, n_photos=2, specimens=(), ref=True, gate=None, photo_types=None,
           per_photo_extra=None):
    ranks = sorted([{"name": A, "confidence": pa, "score": 0.7},
                    {"name": B, "confidence": pb, "score": 0.69},
                    {"name": "Pluteus exilis", "confidence": 0.05, "score": 0.6},
                    {"name": "Pluteus primus", "confidence": 0.04, "score": 0.5},
                    {"name": "Pluteus petasatus", "confidence": 0.03, "score": 0.4},
                    {"name": "Pluteus romellii", "confidence": 0.02, "score": 0.3}],
                   key=lambda r: -r["confidence"])
    per = []
    for i in range(n_photos):
        p = {"photo": i, "ranks": {"species": [{"name": B, "confidence": 0.6},
                                               {"name": A, "confidence": 0.2}]},
             "overall_top": {}, "specimens": [spec(s["name"], s["source"], s["source_id"])
                                              for s in specimens[:1]]}
        p.update((per_photo_extra or {}).get(i, {}))
        per.append(p)
    return {"model": MODEL, "photos": n_photos, "ranks": {"species": ranks},
            "specimens": list(specimens), "per_photo": per, "gate": gate,
            "photo_types": photo_types, "answer": {"rank": "genus", "name": "Pluteus",
                                                   "confidence": 0.99},
            "excluded_reference": {"source": "inat", "source_id": "x"} if ref else None,
            "observation": {"photos_shown": None}, "usage": {"used": 1}}


def obs(oid, n_photos, login="someone", lon=-122.0, month=10, desc="on alder"):
    return {"id": oid, "location": f"47.0,{lon}", "observed_on": f"2025-{month:02d}-03",
            "observed_on_details": {"month": month, "year": 2025},
            "user": {"login": login}, "created_at": "2025-10-04T00:00:00Z",
            "description": desc, "place_guess": "Somewhere, WA",
            "ofvs": [{"name": "Substrate", "value": "wood"}, {"name": "Other", "value": "x"}],
            "photos": [{"id": oid * 10 + i, "license_code": "cc-by",
                        "attribution": f"(c) {login}, some rights reserved (CC BY)",
                        "url": f"https://inaturalist-open-data.s3.amazonaws.com/photos/{oid * 10 + i}/square.jpg"}
                       for i in range(n_photos)]}


def make_run(root, name, species=(A, B), top_k=10):
    """A small run: inat_1 (A, 3 Vision photos / 4 on iNat, photo 1 left out by photo type),
    inat_2 (B, photo 0 gated not_fungus), inat_3 (B), mo_4 (A), inat_5 (error answer),
    plus labels, seeds, meta."""
    d = os.path.join(root, name)
    os.makedirs(os.path.join(d, "answers"))
    vc.save(os.path.join(d, "run.json"), {"species": list(species), "held": {A: 9, B: 8},
                                          "use_place": False, "use_date": False,
                                          "top_k": top_k, "model": MODEL, "started": "2026-11-10T00:00:00Z"})
    labels = {"inat_1": A, "inat_2": B, "inat_3": B, "mo_4": A, "inat_5": B}
    vc.save(os.path.join(d, "labels.json"), labels)
    ans = {
        "inat_1": answer(0.6, 0.2, 3, [spec(B, "inat", "2"), spec(A, "inat", "11")],
                         photo_types={"left_out": [1], "included": [], "kept_all": False},
                         per_photo_extra={1: {"photo_type": {"type": "micrograph", "p": 0.9,
                                                             "left_out": True}}}),
        "inat_2": answer(0.1, 0.7, 2, [spec(B, "inat", "12"), spec(A, "mo", "13")],
                         gate={"verdict": "fungus", "left_out": [0]},
                         per_photo_extra={0: {"gate": {"verdict": "not_fungus", "p_fungus": 0.01}}}),
        "inat_3": answer(0.3, 0.3, 1, [spec("Pluteus exilis", "inat", "14")]),
        "mo_4": answer(0.5, 0.0, 2, []),
        "inat_5": {"error": 404, "body": "observation_not_found"},
    }
    for k, a in ans.items():
        vc.save(os.path.join(d, "answers", f"{k}.json"), a)
    vc.save(os.path.join(d, "inat_meta.json"), [obs(1, 4, "ann"), obs(2, 2, "bob", month=6),
                                                obs(3, 1, "cy", desc="under pine")])
    with open(os.path.join(d, "seeds.tsv"), "w") as f:
        f.write(f"inat\t1\t{A}\tpicked\n")
    return d


def rj(path):
    with open(path) as f:
        return json.load(f)


class FakeNet:
    """Stands in for vision_checker.http_open: Vision and iNat, no network."""

    def __init__(self):
        self.calls, self.lock = [], threading.Lock()
        self.active = self.max_active = 0
        self.graph = {}                 # "inat_1" -> answer for identify-by-observation
        self.block = None               # an Event identify-by-observation waits on
        self.in_flight = threading.Event()
        self.upload_answer = None
        self.inat_results = []
        self.auth_seen = []
        self.models = [MODEL]           # GET /models
        self.bodies = []                # identify-by-observation request bodies, parsed

    def __call__(self, req, timeout):
        url = req.full_url
        auth = req.get_header("Authorization")
        with self.lock:
            self.calls.append((req.get_method(), url))
            if auth:
                self.auth_seen.append(auth)
        if url.startswith(vc.INAT):
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            ids = q.get("id", [""])[0].split(",")
            res = [o for o in self.inat_results if str(o["id"]) in ids] if "id" in q else self.inat_results
            return io.BytesIO(json.dumps({"results": res, "total_results": len(res)}).encode())
        assert url.startswith(vc.API), url
        with self.lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            time.sleep(0.02)            # long enough for overlapping calls to show
            path = url[len(vc.API):]
            if path == "/models":
                return io.BytesIO(json.dumps({"models": self.models}).encode())
            if path == "/taxon-counts":
                return io.BytesIO(json.dumps({"species": {A: 9, B: 8, "Pluteus exilis": 3,
                                                          "Amanita muscaria": 50}}).encode())
            m = re.fullmatch(r"/identify/(inat|mo)/(\d+)", path)
            if m:
                self.bodies.append((f"{m.group(1)}_{m.group(2)}", json.loads(req.data)))
                self.in_flight.set()
                if self.block:
                    self.block.wait(5)
                a = self.graph.get(f"{m.group(1)}_{m.group(2)}")
                if a is None:
                    raise urllib.error.HTTPError(url, 404, "nf", {}, io.BytesIO(b'{"code":"observation_not_found"}'))
                return io.BytesIO(json.dumps(a).encode())
            if path == "/identify":
                self.last_upload = (req.get_header("Content-type"), req.data)
                return io.BytesIO(json.dumps(self.upload_answer).encode())
            raise AssertionError(path)
        finally:
            with self.lock:
                self.active -= 1


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vc-gui-test-")
        self.runs = os.path.join(self.tmp, "runs")
        os.makedirs(self.runs)
        self.static = os.path.join(self.tmp, "static")
        os.makedirs(os.path.join(self.static, "tabs"))
        for f, body in {"index.html": "<!doctype html><title>t</title>", "app.js": "export {}",
                        "style.css": "body{}", "tabs/x.svg": "<svg/>", "d.json": "{}"}.items():
            with open(os.path.join(self.static, f), "w") as fh:
                fh.write(body)
        with open(os.path.join(self.tmp, "outside.txt"), "w") as fh:
            fh.write("outside")
        self.token_file = os.path.join(self.tmp, "vis")
        with open(self.token_file, "w") as fh:
            fh.write(f"VISION_TOKEN={SECRET}\n")
        self.env_token = os.environ.pop("VISION_TOKEN", None)
        self.net = FakeNet()
        self.saved = (vc.http_open, vc.INAT_PAUSE)
        vc.http_open, vc.INAT_PAUSE = self.net, 0
        self.stderr = io.StringIO()
        self._err = contextlib.redirect_stderr(self.stderr)
        self._err.__enter__()
        make_run(self.runs, "r1")
        self.srv = server.make_server(0, self.token_file, runs_root=self.runs,
                                      static_root=self.static,
                                      cache_root=os.path.join(self.tmp, "cache"))
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()
        self.seen = []

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        for j in self.srv.app.jobs.values():
            j.cancel.set()
            if j.thread:
                j.thread.join(5)
        self._err.__exit__(None, None, None)
        vc.http_open, vc.INAT_PAUSE = self.saved
        if self.env_token is not None:
            os.environ["VISION_TOKEN"] = self.env_token
        # the token is never in a response, the log, or any file the server wrote
        for status, headers, body in self.seen:
            self.assertNotIn(SECRET.encode(), body)
            self.assertNotIn(SECRET, json.dumps(headers))
        self.assertNotIn(SECRET, self.stderr.getvalue())
        for dirpath, _, files in os.walk(self.tmp):
            for f in files:
                p = os.path.join(dirpath, f)
                if p != self.token_file:
                    with open(p, "rb") as fh:
                        self.assertNotIn(SECRET.encode(), fh.read(), p)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # -- helpers

    def req(self, method, path, body=None, headers=None, raw=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        h = dict(headers or {})
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            h.setdefault("Content-Type", "application/json")
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        out = (r.status, dict(r.getheaders()), r.read())
        c.close()
        self.seen.append(out)
        return out

    def j(self, method, path, body=None, expect=200, **kw):
        status, headers, data = self.req(method, path, body, **kw)
        self.assertEqual(status, expect, data[:300])
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        return json.loads(data)

    def wait_job(self, run="r1", timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            job = self.j("GET", f"/api/runs/{run}/job")
            if job and job["state"] != "running":
                return job
            time.sleep(0.05)
        self.fail("job did not finish")

    def multipart(self, fields, files):
        b = "testboundary123"
        out = []
        for k, v in fields.items():
            out.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        for k, name, data in files:
            out.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\n'
                       f'Content-Type: image/png\r\n\r\n'.encode() + data + b"\r\n")
        out.append(f"--{b}--\r\n".encode())
        return b"".join(out), {"Content-Type": f"multipart/form-data; boundary={b}"}

    # -- app

    def test_binds_127_0_0_1_only(self):
        self.assertEqual(self.srv.server_address[0], "127.0.0.1")
        self.assertEqual(server.HOST, "127.0.0.1")
        with self.assertRaises(TypeError):
            server.make_server(0, self.token_file, host="0.0.0.0")   # no way to ask for another

    def test_status_and_species(self):
        st = self.j("GET", "/api/status")
        self.assertEqual(st, {"token": True, "model": MODEL, "vision_ok": True, "error": None,
                              "models": []})       # MODEL predates public ids
        sp = self.j("GET", "/api/species?q=PLUT&limit=2")
        self.assertEqual([s["name"] for s in sp], [A, B])
        self.assertEqual(sp[0]["records"], 9)
        sp = self.j("GET", "/api/species?q=us")      # names starting with q first (none), substring
        self.assertIn({"name": "Amanita muscaria", "records": 50}, sp)
        n = sum(1 for m, u in self.net.calls if u.endswith("/taxon-counts"))
        self.j("GET", "/api/species?q=am")
        self.assertEqual(sum(1 for m, u in self.net.calls if u.endswith("/taxon-counts")), n)  # cached
        self.assertTrue(os.path.exists(os.path.join(self.tmp, "cache", "taxon-counts.json")))

    def test_status_without_token(self):
        os.remove(self.token_file)
        st = self.j("GET", "/api/status")
        self.assertFalse(st["token"])
        self.assertFalse(st["vision_ok"])
        self.assertIsNone(st["model"])

    # -- runs

    def test_runs_list_and_create(self):
        runs = self.j("GET", "/api/runs")
        self.assertEqual(len(runs), 1)
        r = runs[0]
        self.assertEqual(r["name"], "r1")
        self.assertEqual(r["species"], [A, B])
        self.assertEqual(r["records"], {"A": 2, "B": 3})
        self.assertEqual(r["answers"], 5)
        self.assertTrue(r["has_meta"])
        self.assertIsNone(r["job"])
        new = self.j("POST", "/api/runs", {"name": "new-run", "species": [A, "Pluteus exilis"]}, expect=201)
        self.assertEqual(new["held"], {A: 9, "Pluteus exilis": 3})
        run = rj(os.path.join(self.runs, "new-run", "run.json"))
        self.assertEqual(run["species"], [A, "Pluteus exilis"])
        self.assertEqual(run["model"], MODEL)
        self.j("POST", "/api/runs", {"name": "new-run", "species": [A, B]}, expect=409)
        self.j("POST", "/api/runs", {"name": "Bad Name", "species": [A, B]}, expect=400)
        self.j("POST", "/api/runs", {"name": "x", "species": [A, A]}, expect=400)

    # -- seeds

    def test_seeds_from_pasted_items(self):
        out = self.j("POST", "/api/runs/r1/seeds", {"items": [
            {"source": "inat", "id": "1", "label": A, "tag": None},          # already a seed
            {"source": "inat", "id": "77", "label": "B", "tag": "from\tpaste"},
            {"source": "mo", "id": "88", "label": A, "tag": None},
            {"source": "mo", "id": "88", "label": A, "tag": None}]})          # twice in one paste
        self.assertEqual(out["added"], 2)
        self.assertIn({"source": "inat", "id": "77", "label": B, "tag": "from paste"}, out["seeds"])
        self.assertEqual(self.j("GET", "/api/runs/r1/seeds"), out["seeds"])
        self.j("POST", "/api/runs/r1/seeds", {"items": [{"source": "gbif", "id": "1", "label": A}]}, expect=400)
        self.j("POST", "/api/runs/r1/seeds", {"items": [{"source": "inat", "id": "1x", "label": A}]}, expect=400)
        self.j("POST", "/api/runs/r1/seeds", {"items": [{"source": "inat", "id": "2", "label": "Other"}]}, expect=400)
        self.j("POST", "/api/runs/r1/seeds", {"nothing": 1}, expect=400)

    def test_seeds_from_inat_field(self):
        self.net.inat_results = [dict(obs(31, 1), taxon={"name": A},
                                      ofvs=[{"name": "Pluteus cervinus group", "value": "dark"}])]
        out = self.j("POST", "/api/runs/r1/seeds", {"inat_field": "Pluteus cervinus group", "value": None})
        self.assertEqual(out["added"], 1)
        self.assertIn({"source": "inat", "id": "31", "label": A, "tag": "dark"}, out["seeds"])
        ua = [u for m, u in self.net.calls if u.startswith(vc.INAT)]
        self.assertTrue(ua and "field%3APluteus+cervinus+group" in ua[0])

    def test_seeds_from_runs_copies_cached_answers(self):
        self.j("POST", "/api/runs", {"name": "r2", "species": [A, B]}, expect=201)
        out = self.j("POST", "/api/runs/r2/seeds", {"from_runs": True})
        keys = {f"{s['source']}_{s['id']}": s["label"] for s in out["seeds"]}
        # r1's references labelled A/B (inat_1, inat_2, inat_3 have excluded_reference) and the
        # A/B specimens its answers list (inat_11, inat_12, mo_13); not P. exilis (inat_14)
        self.assertEqual(keys, {"inat_1": A, "inat_2": B, "inat_3": B, "mo_4": A,
                                "inat_11": A, "inat_12": B, "mo_13": A})
        self.assertEqual(out["added"], 7)
        # cached answers asked with the same options came along (not the error one)
        got = sorted(os.listdir(os.path.join(self.runs, "r2", "answers")))
        self.assertEqual(got, ["inat_1.json", "inat_2.json", "inat_3.json", "mo_4.json"])
        self.assertEqual(out["copied"], 4)
        again = self.j("POST", "/api/runs/r2/seeds", {"from_runs": True})
        self.assertEqual((again["added"], again["copied"]), (0, 0))

    def test_seeds_from_runs_skips_answers_with_other_options(self):
        make_run(self.runs, "r3", top_k=5)
        self.j("POST", "/api/runs", {"name": "r4", "species": [A, B]}, expect=201)
        shutil.rmtree(os.path.join(self.runs, "r1"))
        out = self.j("POST", "/api/runs/r4/seeds", {"from_runs": True})
        self.assertEqual(out["copied"], 0)
        self.assertEqual(out["added"], 7)

    # -- jobs

    def graph(self):
        g = self.net.graph
        g["inat_1"] = answer(0.6, 0.2, 2, [spec(B, "inat", "2"), spec(A, "inat", "3")])
        g["inat_2"] = answer(0.2, 0.6, 2, [spec(B, "inat", "4"), spec(A, "mo", "5")])
        g["inat_3"] = answer(0.6, 0.2, 1, [])
        g["inat_4"] = answer(0.3, 0.5, 1, [spec("Pluteus exilis", "inat", "6")])
        g["mo_5"] = answer(0.6, 0.1, 1, [])

    def fresh_run(self, name="c1"):
        self.j("POST", "/api/runs", {"name": name, "species": [A, B]}, expect=201)
        self.j("POST", f"/api/runs/{name}/seeds", {"items": [{"source": "inat", "id": "1", "label": "A"}]})

    def test_collect_job_runs_to_done(self):
        self.graph()
        self.fresh_run()
        job = self.j("POST", "/api/runs/c1/job", {"step": "collect", "limit": None}, expect=202)
        self.assertEqual(job["step"], "collect")
        self.assertEqual(job["state"], "running")
        self.j("POST", "/api/runs/c1/job", {"step": "collect"}, expect=409)      # one per run
        self.j("POST", "/api/runs/r1/job", {"step": "collect"}, expect=409)      # one collect at a time
        job = self.wait_job("c1")
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["asked"], 5)
        self.assertEqual(job["known"], {"A": 3, "B": 2})
        self.assertEqual(job["queued"], 0)
        self.assertTrue(any(line.startswith("finished: 5 asked") for line in job["log"]))
        labels = rj(os.path.join(self.runs, "c1", "labels.json"))
        self.assertEqual(labels, {"inat_1": A, "inat_2": B, "inat_3": A, "inat_4": B, "mo_5": A})
        self.assertEqual(len(os.listdir(os.path.join(self.runs, "c1", "answers"))), 5)
        self.assertEqual(self.net.max_active, 1)
        self.assertTrue(all(a == f"Bearer {SECRET}" for a in self.net.auth_seen))
        rows = self.j("GET", "/api/runs/c1/rows")["rows"]
        self.assertEqual(len(rows), 5)
        runs = {r["name"]: r for r in self.j("GET", "/api/runs")}
        self.assertEqual(runs["c1"]["job"]["state"], "done")
        self.assertIsNone(runs["r1"]["job"])

    def test_collect_job_cancelled(self):
        self.graph()
        self.fresh_run()
        self.net.block = threading.Event()
        self.j("POST", "/api/runs/c1/job", {"step": "collect", "limit": 3}, expect=202)
        self.assertTrue(self.net.in_flight.wait(5))
        job = self.j("POST", "/api/runs/c1/job/cancel")
        self.net.block.set()
        job = self.wait_job("c1")
        self.assertEqual(job["state"], "cancelled")
        self.assertEqual(job["asked"], 1)                   # stopped after the current call
        self.assertEqual(sum(1 for m, u in self.net.calls if "/identify/" in u), 1)
        self.assertIsNotNone(job["finished"])

    def test_collect_needs_token_and_valid_step(self):
        self.j("POST", "/api/runs/r1/job", {"step": "dance"}, expect=400)
        self.j("POST", "/api/runs/r1/job", {"step": "collect", "limit": -1}, expect=400)
        self.j("POST", "/api/runs/r1/job/cancel", expect=404)
        os.remove(self.token_file)
        self.j("POST", "/api/runs/r1/job", {"step": "collect"}, expect=503)

    def test_collect_job_without_seeds_fails(self):
        self.j("POST", "/api/runs", {"name": "empty", "species": [A, B]}, expect=201)
        self.j("POST", "/api/runs/empty/job", {"step": "collect"}, expect=202)
        job = self.wait_job("empty")
        self.assertEqual(job["state"], "failed")
        self.assertTrue(job["log"][-1].startswith("No seeds"))

    def test_meta_job(self):
        self.graph()
        self.fresh_run()
        self.j("POST", "/api/runs/c1/job", {"step": "collect"}, expect=202)
        self.wait_job("c1")
        self.net.inat_results = [obs(i, 1) for i in (1, 2, 3, 4)]
        self.j("POST", "/api/runs/c1/job", {"step": "meta"}, expect=202)
        job = self.wait_job("c1")
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["asked"], 4)
        meta = rj(os.path.join(self.runs, "c1", "inat_meta.json"))
        self.assertEqual(sorted(o["id"] for o in meta), [1, 2, 3, 4])
        self.assertTrue(job["log"][0].startswith("metadata for 4 iNat observations"))

    def test_vision_calls_are_one_at_a_time(self):
        self.graph()
        self.fresh_run()
        self.net.upload_answer = answer(0.5, 0.5, 1, [spec(A, "inat", "1", 0.8)])
        self.j("POST", "/api/runs/c1/job", {"step": "collect"}, expect=202)
        body, h = self.multipart({"experiment": "e1", "variant": "original"}, [("photos", "a.png", png())])
        threads = [threading.Thread(target=self.req, args=("POST", "/api/runs/c1/identify"),
                                    kwargs={"raw": body, "headers": h}) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(20)
        self.wait_job("c1")
        self.assertEqual(self.net.max_active, 1)

    # -- records

    def test_rows_shape(self):
        out = self.j("GET", "/api/runs/r1/rows")
        self.assertEqual(out["species"], [A, B])
        self.assertEqual(out["held"], {A: 9, B: 8})
        self.assertEqual(out["model"], MODEL)
        rows = {r["key"]: r for r in out["rows"]}
        self.assertEqual(set(rows), {"inat_1", "inat_2", "inat_3", "mo_4"})     # error answer left out
        base = {r["key"]: r for r in vc.build_rows(os.path.join(self.runs, "r1"), A, B)}
        for k, r in rows.items():
            for f, v in base[k].items():
                self.assertEqual(r[f], v, (k, f))                                # all of build_rows
        r = rows["inat_1"]
        self.assertAlmostEqual(r["lean"], 0.2 / 0.8)
        self.assertEqual(r["url"], "https://www.inaturalist.org/observations/1")
        self.assertEqual(r["place"], "Somewhere, WA")
        self.assertEqual(r["observed_on"], "2025-10-03")
        self.assertEqual(r["top5"], [{"name": A, "confidence": 0.6}, {"name": B, "confidence": 0.2},
                                     {"name": "Pluteus exilis", "confidence": 0.05},
                                     {"name": "Pluteus primus", "confidence": 0.04},
                                     {"name": "Pluteus petasatus", "confidence": 0.03}])
        self.assertTrue(r["photo_mismatch"])                                    # 3 scored, 4 on iNat
        pl = r["photo_list"]
        self.assertEqual([p["i"] for p in pl], [0, 1, 2])
        self.assertEqual([p["left_out"] for p in pl], [False, True, False])
        self.assertEqual(pl[1]["photo_type"], "micrograph")
        self.assertAlmostEqual(pl[0].pop("lean"), 0.75)
        self.assertEqual(pl[0], {"i": 0, "p_a": 0.2, "p_b": 0.6, "top": B,
                                 "photo_type": None, "left_out": False,
                                 "medium": "https://inaturalist-open-data.s3.amazonaws.com/photos/10/medium.jpg",
                                 "large": "https://inaturalist-open-data.s3.amazonaws.com/photos/10/large.jpg",
                                 "attribution": "(c) ann, some rights reserved (CC BY)",
                                 "license": "cc-by"})
        r2 = rows["inat_2"]
        self.assertFalse(r2["photo_mismatch"])
        self.assertEqual([p["left_out"] for p in r2["photo_list"]], [True, False])
        self.assertEqual(rows["inat_3"]["lean"], 0.5)
        mo = rows["mo_4"]
        self.assertEqual(mo["url"], "https://mushroomobserver.org/obs/4")
        self.assertFalse(mo["photo_mismatch"])
        self.assertTrue(all(p["medium"] is None and p["large"] is None and p["attribution"] is None
                            for p in mo["photo_list"]))
        self.assertEqual(len(mo["photo_list"]), 2)

    def test_rows_follow_file_changes(self):
        self.assertEqual(len(self.j("GET", "/api/runs/r1/rows")["rows"]), 4)
        d = os.path.join(self.runs, "r1")
        labels = rj(os.path.join(d, "labels.json"))
        labels["inat_9"] = B
        vc.save(os.path.join(d, "labels.json"), labels)
        vc.save(os.path.join(d, "answers", "inat_9.json"), answer(0.1, 0.8, 1))
        self.assertEqual(len(self.j("GET", "/api/runs/r1/rows")["rows"]), 5)

    def test_record(self):
        r = self.j("GET", "/api/runs/r1/record/inat_1")
        self.assertEqual(r["key"], "inat_1")
        self.assertEqual(r["description"], "on alder")
        self.assertEqual(r["fields"], [{"name": "Substrate", "value": "wood"}, {"name": "Other", "value": "x"}])
        self.assertEqual(r["specimens"][0], {"name": B, "similarity": 0.75, "source": "inat", "source_id": "2",
                                             "record_url": "https://www.inaturalist.org/observations/2",
                                             "photo_url": None, "matched_query_photo": 0})
        self.assertIn("photo_list", r)
        self.j("GET", "/api/runs/r1/record/inat_404", expect=404)
        self.j("GET", "/api/runs/r1/record/gbif_1", expect=400)

    # -- what people add

    def test_views_round_trip(self):
        self.assertEqual(self.j("GET", "/api/runs/r1/views"), {})
        v = {"inat_1": {"0": "cap", "2": "gills"}, "mo_4": {"1": "stem"}}
        self.assertEqual(self.j("PUT", "/api/runs/r1/views", v), v)
        self.assertEqual(self.j("GET", "/api/runs/r1/views"), v)
        self.assertEqual(rj((os.path.join(self.runs, "r1", "views.json"))), v)
        self.j("PUT", "/api/runs/r1/views", {"../x": {"0": "cap"}}, expect=400)
        self.j("PUT", "/api/runs/r1/views", {"inat_1": {"0": 5}}, expect=400)
        self.j("PUT", "/api/runs/r1/views", [1, 2], expect=400)

    def test_notes_round_trip(self):
        self.assertEqual(self.j("GET", "/api/runs/r1/notes"), {"text": "", "saved": None})
        out = self.j("PUT", "/api/runs/r1/notes", {"text": "# Notes\n\nhongoi is *paler*. ü"})
        self.assertEqual(out["text"], "# Notes\n\nhongoi is *paler*. ü")
        self.assertRegex(out["saved"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        self.assertEqual(self.j("GET", "/api/runs/r1/notes"), out)
        with open(os.path.join(self.runs, "r1", "notes.md"), encoding="utf-8") as f:
            self.assertEqual(f.read(), out["text"])
        self.j("PUT", "/api/runs/r1/notes", {"text": 3}, expect=400)

    def test_quiz_round_trip(self):
        self.assertEqual(self.j("GET", "/api/runs/r1/quiz"), [])
        s = {"who": "alan", "phase": "before", "started": "2026-11-11T10:00:00Z",
             "answers": [{"key": "inat_1", "label": "A", "said": "B", "ms": 1200}], "extra": [1]}
        out = self.j("POST", "/api/runs/r1/quiz", s, expect=201)
        self.assertTrue(out["id"])
        self.assertIn("saved", out)
        self.assertEqual({k: out[k] for k in s}, s)
        self.j("POST", "/api/runs/r1/quiz", dict(s, who="bea"), expect=201)
        got = self.j("GET", "/api/runs/r1/quiz")
        self.assertEqual([g["who"] for g in got], ["alan", "bea"])
        self.assertNotEqual(got[0]["id"], got[1]["id"])

    # -- the edit lab

    def test_identify_with_fake_vision(self):
        self.net.upload_answer = answer(0.2, 0.6, 1, [spec(B, "inat", "2", 0.981), spec(A, "inat", "3", 0.7)],
                                        gate={"verdict": "fungus", "left_out": []})
        body, h = self.multipart({"experiment": "exp-1", "variant": "original", "source_name": "cap.jpg",
                                  "params": json.dumps({"crop": None}), "thumb": "data:image/jpeg;base64,AAAA"},
                                 [("photos", "a.png", png()), ("photos", "b.png", png(2, 2))])
        status, _, data = self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
        self.assertEqual(status, 200, data)
        out = json.loads(data)
        self.assertEqual(out["experiment"], "exp-1")
        self.assertEqual(out["variant"], "original")
        self.assertEqual((out["p_a"], out["p_b"]), (0.2, 0.6))
        self.assertAlmostEqual(out["lean"], 0.75)
        self.assertEqual(out["top5"][0], {"name": B, "confidence": 0.6, "score": 0.69})
        self.assertEqual(out["gate"], "fungus")
        self.assertEqual(out["max_similarity"], 0.981)
        self.assertTrue(out["self_match"])
        self.assertEqual(out["nearest"][0], {"name": B, "similarity": 0.981,
                                             "record_url": "https://www.inaturalist.org/observations/2"})
        self.assertNotIn("thumb", out)
        # forwarded as multipart: top_k=10, both photos, no place or date
        ctype, sent = self.net.last_upload
        self.assertTrue(ctype.startswith("multipart/form-data; boundary="))
        self.assertIn(b'name="top_k"\r\n\r\n10\r\n', sent)
        self.assertEqual(sent.count(b'name="photos"'), 2)
        self.assertIn(png(), sent)
        for f in (b"latitude", b"longitude", b"observed_on", b"cap.jpg", b"exp-1"):
            self.assertNotIn(f, sent)
        # a second variant, not a self-match
        self.net.upload_answer = answer(0.5, 0.1, 1, [spec(A, "inat", "3", 0.8)])
        body, h = self.multipart({"experiment": "exp-1", "variant": "grayscale", "source_name": "cap.jpg"},
                                 [("photos", "a.png", png())])
        out2 = json.loads(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[2])
        self.assertFalse(out2["self_match"])
        ex = self.j("GET", "/api/runs/r1/experiments")
        self.assertEqual(len(ex), 1)
        self.assertEqual(ex[0]["experiment"], "exp-1")
        self.assertEqual(ex[0]["source_name"], "cap.jpg")
        self.assertEqual([v["variant"] for v in ex[0]["variants"]], ["original", "grayscale"])
        self.assertEqual(ex[0]["variants"][0]["thumb"], "data:image/jpeg;base64,AAAA")
        with open(os.path.join(self.runs, "r1", "experiments.json"), "rb") as f:
            stored = f.read()
        self.assertNotIn(png(), stored)

    def test_identify_refusals(self):
        self.net.upload_answer = answer(0.5, 0.5, 1)
        ok = [("photos", "a.png", png())]
        for fields, files, code in [
                ({"experiment": "Bad_ID", "variant": "x"}, ok, 400),
                ({"experiment": "e", "variant": "x"}, [], 400),
                ({"experiment": "e", "variant": "x"}, ok * 11, 400),
                ({"experiment": "e", "variant": "x"}, [("photos", "a.txt", b"hello")], 400),
                ({"experiment": "e", "variant": "x", "params": "{nope"}, ok, 400),
                ({"experiment": "e", "variant": "x", "thumb": "data:image/jpeg;base64," + "A" * 50000}, ok, 400)]:
            body, h = self.multipart(fields, files)
            status, _, data = self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
            self.assertEqual(status, code, (fields.get("experiment"), data))
        self.assertEqual(self.req("POST", "/api/runs/r1/identify", {"a": 1})[0], 415)
        os.remove(self.token_file)
        body, h = self.multipart({"experiment": "e", "variant": "x"}, ok)
        self.assertEqual(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[0], 503)
        self.assertNotIn("/identify", " ".join(u for m, u in self.net.calls))

    def test_body_limits(self):
        body, h = self.multipart({"experiment": "e", "variant": "x"},
                                 [("photos", "big.png", png() + b"\0" * server.IDENTIFY_LIMIT)])
        status, _, data = self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
        self.assertEqual(status, 413, data)
        status, _, _ = self.req("PUT", "/api/runs/r1/notes", raw=b"x" * (server.JSON_LIMIT + 1),
                                headers={"Content-Type": "application/json"})
        self.assertEqual(status, 413)
        self.assertNotIn("/identify", " ".join(u for m, u in self.net.calls))

    def test_experiments_delete(self):
        self.net.upload_answer = answer(0.5, 0.5, 1)
        for e in ("e1", "e2"):
            body, h = self.multipart({"experiment": e, "variant": "original"}, [("photos", "a.png", png())])
            self.assertEqual(self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)[0], 200)
        self.assertEqual([g["experiment"] for g in self.j("GET", "/api/runs/r1/experiments")], ["e1", "e2"])
        self.assertEqual(self.j("DELETE", "/api/runs/r1/experiments/e1"), {"deleted": 1, "experiment": "e1"})
        self.assertEqual([g["experiment"] for g in self.j("GET", "/api/runs/r1/experiments")], ["e2"])
        self.j("DELETE", "/api/runs/r1/experiments/e1", expect=404)
        self.j("DELETE", "/api/runs/r1/experiments/E..1", expect=400)

    # -- safety

    def test_path_tricks_rejected(self):
        for path in ["/api/runs/..%2f..%2fetc/rows", "/api/runs/R1/rows", "/api/runs/r1%00/rows",
                     "/api/runs/" + "a" * 61 + "/rows", "/api/runs/r1/record/inat_1%2f..%2f..",
                     "/api/runs/r1/record/..", "/api/runs/r1/experiments/..%2f..%2fx"]:
            status, _, data = self.req("GET" if "experiments" not in path else "DELETE", path)
            self.assertIn(status, (400, 404), path)
            self.assertIn(b'"error"', data)
        self.assertEqual(self.req("GET", "/api/runs/nope/rows")[0], 404)
        for path in ["/../outside.txt", "/%2e%2e/outside.txt", "/static/../../outside.txt",
                     "/..%2foutside.txt", "/tabs/../../outside.txt", "/%00"]:
            status, _, data = self.req("GET", path)
            self.assertEqual(status, 404, path)
            self.assertNotIn(b"outside", data)

    def test_static_files(self):
        for path, ctype in [("/", "text/html"), ("/index.html", "text/html"), ("/app.js", "text/javascript"),
                            ("/style.css", "text/css"), ("/tabs/x.svg", "image/svg+xml"),
                            ("/d.json", "application/json"), ("/static/app.js", "text/javascript")]:
            status, h, _ = self.req("GET", path)
            self.assertEqual(status, 200, path)
            self.assertTrue(h["Content-Type"].startswith(ctype), (path, h["Content-Type"]))
            self.assertEqual(h["Cache-Control"], "no-store")
        self.assertEqual(self.req("GET", "/missing.js")[0], 404)
        shutil.rmtree(self.static)
        self.assertEqual(self.req("GET", "/")[0], 404)                 # no static folder: a 404

    def test_other_sites_cannot_drive_it(self):
        self.assertEqual(self.req("GET", "/api/status", headers={"Host": "evil.example:8765"})[0], 403)
        status, _, _ = self.req("PUT", "/api/runs/r1/notes", {"text": "x"},
                                headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        status, _, _ = self.req("PUT", "/api/runs/r1/notes", {"text": "x"},
                                headers={"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertEqual(status, 200)

    def test_token_never_in_responses(self):
        self.graph()
        self.fresh_run()
        self.net.upload_answer = answer(0.5, 0.5, 1)
        paths = ["/api/status", "/api/species?q=p", "/api/runs", "/api/runs/r1/rows",
                 "/api/runs/r1/record/inat_1", "/api/runs/r1/seeds", "/api/runs/r1/job",
                 "/api/runs/r1/views", "/api/runs/r1/notes", "/api/runs/r1/quiz",
                 "/api/runs/r1/experiments", "/api/nothing", "/"]
        for p in paths:
            self.req("GET", p)
        self.j("POST", "/api/runs/c1/job", {"step": "collect"}, expect=202)
        self.wait_job("c1")
        body, h = self.multipart({"experiment": "e", "variant": "v"}, [("photos", "a.png", png())])
        self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
        # a Vision failure is reported without the token
        def failing(req, timeout):
            raise urllib.error.HTTPError(req.full_url, 401, "no", {}, io.BytesIO(b'{"code":"unauthorized"}'))
        vc.http_open = failing
        status, _, data = self.req("POST", "/api/runs/r1/identify", raw=body, headers=h)
        self.assertEqual(status, 502)
        self.assertIn(b"Vision answered 401", data)
        self.assertTrue(len(self.seen) > 15)
        # (tearDown checks every response, the server's log and every file it wrote)


    def test_models_status_lists_models(self):
        self.net.models = [V1, V2]
        st = self.j("GET", "/api/status")
        self.assertEqual(st["model"], V1)
        self.assertEqual(st["models"], [{"id": "v1", "label": "MycoMap Vision v1", "default": True},
                                        {"id": "v2", "label": "MycoMap Vision v2 (beta)", "default": False}])

    def test_models_v2_run_asks_v2(self):
        self.net.models = [V1, V2]
        self.graph()
        self.j("POST", "/api/runs", {"name": "c2", "species": [A, B], "model": "V2"}, expect=201)
        self.assertEqual(rj(os.path.join(self.runs, "c2", "run.json"))["model"]["id"], "v2")
        self.j("POST", "/api/runs/c2/seeds", {"items": [{"source": "inat", "id": "1", "label": "A"}]})
        self.j("POST", "/api/runs/c2/job", {"step": "collect"}, expect=202)
        self.assertEqual(self.wait_job("c2")["state"], "done")
        self.assertTrue(self.net.bodies)
        self.assertTrue(all(b.get("model") == "v2" and "rerun" not in b for _, b in self.net.bodies))
        runs = {r["name"]: r for r in self.j("GET", "/api/runs")}
        self.assertEqual(runs["c2"]["model"], "MycoMap Vision v2 (beta)")

    def test_models_unknown_model_refused(self):
        self.net.models = [V1, V2]
        out = self.j("POST", "/api/runs", {"name": "c3", "species": [A, B], "model": "v9"}, expect=400)
        self.assertIn("v1, v2", out["error"])
        self.assertFalse(os.path.exists(os.path.join(self.runs, "c3")))

    def test_models_a_run_keeps_its_model(self):
        self.net.models = [V1, V2]
        self.fresh_run("c4")
        d = os.path.join(self.runs, "c4")
        with self.assertRaises(vc.ModelError):
            vc.collect(SECRET, d, [A, B], model="v2", log=lambda s: None)
        # a run made before models had ids is a v1 run: naming v2 on it is refused too
        with self.assertRaises(vc.ModelError):
            vc.collect(SECRET, os.path.join(self.runs, "r1"), [A, B], model="v2", log=lambda s: None)

    def test_models_rerun_asks_stale_answers_again(self):
        self.net.models = [V1, V2]
        self.graph()
        self.fresh_run("c5")
        d = os.path.join(self.runs, "c5")
        vc.save(os.path.join(d, "answers", "inat_1.json"),
                {**answer(0.9, 0.0, 2, [spec(B, "inat", "2")]), "model": {**V1, "answers_version": "old"}})
        vc.collect(SECRET, d, [A, B], log=lambda s: None)
        self.assertNotIn("inat_1", [k for k, _ in self.net.bodies])   # kept as it is
        self.net.bodies.clear()
        self.net.graph["inat_1"]["model"] = V1
        vc.collect(SECRET, d, [A, B], rerun=True, log=lambda s: None)
        asked = dict(self.net.bodies)
        self.assertEqual(asked["inat_1"], {"top_k": 10, "use_place": False, "use_date": False,
                                           "model": "v1", "rerun": True})
        self.assertEqual(rj(os.path.join(d, "answers", "inat_1.json"))["model"]["answers_version"], "av1-new")
        # a re-ask that fails keeps the answer the run had
        vc.save(os.path.join(d, "answers", "inat_1.json"),
                {**answer(0.9, 0.0, 2, []), "model": {**V1, "answers_version": "old"}})
        del self.net.graph["inat_1"]
        vc.collect(SECRET, d, [A, B], rerun=True, log=lambda s: None)
        self.assertEqual(rj(os.path.join(d, "answers", "inat_1.json"))["model"]["answers_version"], "old")

    def test_models_from_runs_copies_only_the_same_model(self):
        self.net.models = [V1, V2]
        self.j("POST", "/api/runs", {"name": "c6", "species": [A, B], "model": "v2"}, expect=201)
        out = self.j("POST", "/api/runs/c6/seeds", {"from_runs": True})
        self.assertEqual((out["added"], out["copied"]), (7, 0))      # r1's answers are v1's

    def test_models_photos_matched_by_photos_shown(self):
        self.net.models = [V1, V2]
        d = os.path.join(self.runs, "r1")
        a = rj(os.path.join(d, "answers", "inat_1.json"))
        # Vision answered iNat's photos 3, 0, 2 (of 4): matched by id, not by position
        a["observation"]["photos_shown"] = [
            f"https://inaturalist-open-data.s3.amazonaws.com/photos/{10 + i}/large.jpg" for i in (3, 0, 2)]
        vc.save(os.path.join(d, "answers", "inat_1.json"), a)
        row = next(
            r for r in self.j("GET", "/api/runs/r1/rows")["rows"] if r["key"] == "inat_1")
        self.assertEqual([p["medium"] for p in row["photo_list"]],
                         [f"https://inaturalist-open-data.s3.amazonaws.com/photos/{10 + i}/medium.jpg" for i in (3, 0, 2)])
        self.assertFalse(row["photo_mismatch"])
        self.assertEqual(row["model"]["name"], "MycoMap Vision")
        # one photo not openly licensed (null): the others by id, it by position among the rest
        a["observation"]["photos_shown"][1] = None
        vc.save(os.path.join(d, "answers", "inat_1.json"), a)
        row = next(r for r in self.j("GET", "/api/runs/r1/rows")["rows"] if r["key"] == "inat_1")
        self.assertEqual([p["medium"] for p in row["photo_list"]],
                         [f"https://inaturalist-open-data.s3.amazonaws.com/photos/{10 + i}/medium.jpg" for i in (3, 0, 2)])
        self.assertTrue(row["photo_mismatch"])      # 4 on iNat, 3 answered, one not by id

    def test_models_report_with_a_v2_card(self):
        self.net.models = [V1, V2]
        d = os.path.join(self.runs, "r1")
        run = rj(os.path.join(d, "run.json"))
        vc.save(os.path.join(d, "run.json"), {**run, "model": V2})
        args = lambda **kw: type("A", (), {"run": "r1", "species": None, "split_lon": None,  # noqa: E731
                                           "focus": "west", "b_months": None, "show_text": False,
                                           "trained_to": None, **kw})
        saved = vc.run_dir
        vc.run_dir = lambda name: os.path.join(self.runs, name)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                vc.cmd_report(args())
            text = open(os.path.join(d, "report.md")).read()
            self.assertIn("MycoMap Vision v2 (beta)", text)
            self.assertIn("training cut-off is unknown", text)
            self.assertIn("Answers made undated to undated", text)
            self.assertIn("before Vision's 2026-11-29 confidence changes", text)
            with contextlib.redirect_stdout(io.StringIO()):
                vc.cmd_report(args(trained_to="2025-01-01"))
            text = open(os.path.join(d, "report.md")).read()
            self.assertIn("after the training snapshot (2025-01-01)", text)
            self.assertEqual(self.j("GET", "/api/runs/r1/rows")["model"]["data"], {"snapshot": "2025-01-01"})
        finally:
            vc.run_dir = saved

    def test_ask_retries_token_faults_and_keeps_only_answers(self):
        d = os.path.join(self.runs, "r1")
        path = lambda k: os.path.join(d, "answers", f"{k}.json")   # noqa: E731
        ask = lambda sid, **kw: vc.ask(SECRET, d, "inat", sid, b"{}", log=lambda s: None,  # noqa: E731
                                       wait=lambda s: None, **kw)
        self.net.graph["inat_5"] = self.net.graph["inat_9"] = answer(0.6, 0.2)
        self.assertIsNone(ask("5"))                                  # a cached 404 stays
        self.assertEqual(ask("5", current="av1-new")["ranks"], answer(0.6, 0.2)["ranks"])   # rerun asks it
        vc.save(path("inat_9"), {"error": 401, "body": "bad token"})
        self.assertIsNotNone(ask("9"))                               # a token fault is asked again
        self.assertIn("ranks", rj(path("inat_9")))
        saved = vc.http_open
        try:
            def refuse(req, timeout):
                raise urllib.error.HTTPError(req.full_url, 401, "no", {}, io.BytesIO(b"bad token"))
            vc.http_open = refuse
            self.assertIsNone(ask("10"))
            self.assertFalse(os.path.exists(path("inat_10")))       # not cached against the record
            for body in (b"null", b'{"model": {}}'):
                vc.http_open = lambda req, timeout: io.BytesIO(body)   # noqa: E731
                self.assertIsNone(ask("11"))
                self.assertFalse(os.path.exists(path("inat_11")))
        finally:
            vc.http_open = saved
        vc.save(path("inat_11"), None)
        self.net.graph["inat_11"] = answer(0.6, 0.2)
        self.assertIsNotNone(ask("11"))                              # a saved null is asked again

    def test_collect_relabels_a_seed_vision_names_otherwise(self):
        self.graph()
        self.net.graph["inat_2"]["specimens"].append(spec("Pluteus exilis", "inat", "1"))
        self.fresh_run("c8")
        d = os.path.join(self.runs, "c8")
        vc.collect(SECRET, d, [A, B], log=lambda s: None)
        labels = rj(os.path.join(d, "labels.json"))
        self.assertEqual(labels["inat_1"], "Pluteus exilis")
        self.assertNotIn("inat_6", labels)                           # unlisted others aren't added
        self.assertNotIn("inat_1", [r["key"] for r in vc.build_rows(d, A, B)])

    def test_report_ties_and_unlocated_new_records(self):
        d = os.path.join(self.runs, "r1")
        meta = rj(os.path.join(d, "inat_meta.json"))
        meta[1]["location"] = None                                   # inat_2 (B) has no location
        vc.save(os.path.join(d, "inat_meta.json"), meta)
        args = type("A", (), {"run": "r1", "species": None, "split_lon": None, "focus": "west",
                              "b_months": None, "show_text": False, "trained_to": "2025-01-01"})
        saved = vc.run_dir
        vc.run_dir = lambda name: os.path.join(self.runs, name)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                vc.cmd_report(args)
        finally:
            vc.run_dir = saved
        text = open(os.path.join(d, "report.md")).read()
        # no --split-lon: unlocated records (inat_2) still count; inat_3's 0.3 / 0.3 tie is left out
        self.assertIn("leaning A was A 2 of 2 times; leaning B was B 1 of 1 times (ties left out)", text)
        self.assertIn("never trained on: A 1, B 2.", text)           # inat_2 counted without a location
        self.assertIn("1 scored seed is named in no specimen list", text)   # inat_1

    def test_report_skips_half_written_tmp_answers(self):
        d = os.path.join(self.runs, "r1")
        with open(os.path.join(d, "answers", "inat_1.json.123.456.tmp"), "w") as fh:
            fh.write('{"ranks": {"spec')                                # cut off mid-write
        args = type("A", (), {"run": "r1", "species": None, "split_lon": None, "focus": "west",
                              "b_months": None, "show_text": False, "trained_to": None})
        saved = vc.run_dir
        vc.run_dir = lambda name: os.path.join(self.runs, name)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                vc.cmd_report(args)
        finally:
            vc.run_dir = saved
        self.assertIn("| All |", open(os.path.join(d, "report.md")).read())

    def test_report_unknown_observers_are_not_one_observer(self):
        d = os.path.join(self.runs, "r1")
        meta = rj(os.path.join(d, "inat_meta.json"))
        for m in meta:
            m["user"] = None
        vc.save(os.path.join(d, "inat_meta.json"), meta)
        args = type("A", (), {"run": "r1", "species": None, "split_lon": None, "focus": "west",
                              "b_months": None, "show_text": False, "trained_to": None})
        saved = vc.run_dir
        vc.run_dir = lambda name: os.path.join(self.runs, name)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                vc.cmd_report(args)
        finally:
            vc.run_dir = saved
        text = open(os.path.join(d, "report.md")).read()
        self.assertNotIn("Observers with both species", text)        # was "(1)", every record
        self.assertIn("| Without the 2 busiest observers | 2/2 (100%) | 1/2 (50%) |", text)   # none dropped


@unittest.skipUnless(os.path.exists(os.path.join(ROOT, "runs", "pluteus-cervinus-hongoi", "inat_meta.json")),
                     "the real run folder is not here")
class RealRunSliceTest(unittest.TestCase):
    """A dozen real answers and their trimmed metadata, copied to a temp run (no network)."""

    def test_rows_on_a_real_slice(self):
        src = os.path.join(ROOT, "runs", "pluteus-cervinus-hongoi")
        tmp = tempfile.mkdtemp(prefix="vc-gui-real-")
        try:
            d = os.path.join(tmp, "slice")
            os.makedirs(os.path.join(d, "answers"))
            labels = rj(os.path.join(src, "labels.json"))
            keys = [k for k in labels if os.path.exists(os.path.join(src, "answers", f"{k}.json"))][:12]
            vc.save(os.path.join(d, "labels.json"), {k: labels[k] for k in keys})
            for k in keys:
                shutil.copy(os.path.join(src, "answers", f"{k}.json"), os.path.join(d, "answers"))
            shutil.copy(os.path.join(src, "run.json"), d)
            ids = {k.split("_", 1)[1] for k in keys}
            meta = [o for o in rj((os.path.join(src, "inat_meta.json"))) if str(o["id"]) in ids]
            vc.save(os.path.join(d, "inat_meta.json"), meta)
            app = server.App(token_file=os.path.join(tmp, "none"), runs_root=tmp,
                             static_root=os.path.join(tmp, "static"), cache_root=os.path.join(tmp, "c"))
            payload, by_key = app.rows("slice")
            run = rj(os.path.join(d, "run.json"))
            base = {r["key"]: r for r in vc.build_rows(d, *run["species"])}
            self.assertEqual(set(by_key), set(base))
            for k, r in by_key.items():
                self.assertEqual({f: r[f] for f in base[k]}, base[k])
                a = rj(os.path.join(d, "answers", f"{k}.json"))
                self.assertEqual(len(r["photo_list"]), len(a["per_photo"]))
                for p in r["photo_list"]:
                    if p["medium"]:
                        self.assertIn("/medium.", p["medium"])
                        self.assertIn("/large.", p["large"])
                        self.assertTrue(p["attribution"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
