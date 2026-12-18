#!/usr/bin/env python3
"""vision-checker GUI server: a local, single-user web app over the run folders.

  ./vision_checker.py gui [--port 8765] [--token-file ~/.config/vision-checker/token]
  python3 gui/server.py   [--port 8765] [--token-file ~/.config/vision-checker/token]

then http://127.0.0.1:8765. Standard library only. Binds 127.0.0.1 and nothing else. The
spec is gui/CONTRACT.md ("HTTP API" and "Ground rules"; the server's own notes at its end).

The Vision token is read from $VISION_TOKEN or the token file each time it is needed, and is
never logged, written anywhere or sent to the browser. Every call to Vision holds
vision_checker.VISION_LOCK, so Vision is asked one thing at a time; iNat's API is paced by
vision_checker.inat_get (vision_checker.INAT_LOCK).
"""
import argparse
import collections
import http.server
import json
import os
import re
import secrets
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

GUI = os.path.dirname(os.path.abspath(__file__))
if "vision_checker" not in sys.modules:
    sys.path.insert(0, os.path.dirname(GUI))
import vision_checker as vc  # noqa: E402

HOST = "127.0.0.1"                      # never anything else
DEFAULT_PORT = 8765
RUN_RE = re.compile(r"[a-z0-9-]{1,60}")
KEY_RE = re.compile(r"(inat|mo)_[0-9]{1,20}")
EXP_RE = re.compile(r"[a-z0-9-]{1,60}")
JSON_LIMIT = 2 * 1024 * 1024
IDENTIFY_LIMIT = 80 * 1024 * 1024
FILE_LIMIT = 25 * 1024 * 1024           # Vision's per-file limit
THUMB_LIMIT = 40 * 1024
SELF_MATCH = 0.97
MODELS_TTL, MODELS_FAIL_TTL = 300, 30
COUNTS_TTL = 3600
IDENTIFY_TRIES = 3
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8",
        ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
        ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
        ".webp": "image/webp", ".woff2": "font/woff2"}


class ApiError(Exception):
    def __init__(self, status, message, extra=None):
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra or {}


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def mtime_iso(path):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(os.path.getmtime(path)))


def write_atomic(path, data):
    """The whole file, through a temp file beside it and os.replace."""
    if isinstance(data, str):
        data = data.encode()
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def write_json(path, obj):
    write_atomic(path, json.dumps(obj, ensure_ascii=False))


def merge_notes(text, cur, *known):
    """`text`, then the lines of `cur` (notes.md as it is now) that neither `text` nor any of
    `known` (lists of lines the page had seen and dropped) holds: what someone else added
    meanwhile, a pin or a lab summary. For a save nobody is left to answer a 409 for (the page
    is closing): the page's text is kept whole and nothing added elsewhere is lost, though it
    lands at the end."""
    seen = set(text.split("\n"))
    for k in known:
        seen.update(k)
    lack = [line for line in cur.split("\n") if line.strip() and line not in seen]
    return text.rstrip() + "\n\n" + "\n".join(lack) + "\n" if lack else text


def read_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def stat_sig(path):
    try:
        st = os.stat(path)
        return (st.st_mtime_ns, st.st_size)
    except FileNotFoundError:
        return None


def vision_error(e):
    """A short, token-free message for a failed call to Vision (its refusals are
    {"code", "detail"})."""
    if isinstance(e, urllib.error.HTTPError):
        detail = ""
        try:
            body = json.loads(e.read()[:4000] or b"{}")
        except Exception:  # noqa: BLE001
            body = None
        if isinstance(body, dict):
            detail = " ".join(str(body[k]) for k in ("code", "detail", "error", "message")
                              if isinstance(body.get(k), str))
        return f"Vision answered {e.code}" + (f": {detail[:200]}" if detail else "")
    if isinstance(e, urllib.error.URLError):
        return f"Vision unreachable: {str(e.reason)[:200]}"
    return f"Vision call failed: {type(e).__name__}"


def photo_size(url, size):
    if not isinstance(url, str) or not url.startswith(("https://", "http://")):
        return None
    return re.sub(r"/(square|thumb|small|medium|large|original)\.", f"/{size}.", url, count=1)


def with_trained_to(run):
    """The run's model card, its data snapshot set from `report --trained-to` when given (v2's
    card has none), so the pages count records posted after the training cut-off."""
    m = dict(run.get("model") or {})
    cut = vc.trained_to(run)
    if cut:
        m["data"] = {**(m.get("data") or {}), "snapshot": cut}
    return m or None


def photo_id(url):
    """iNat's photo id in a photo URL (.../photos/330024507/large.jpg), else None."""
    m = re.search(r"/photos/([0-9]+)/", url) if isinstance(url, str) else None
    return m.group(1) if m else None


def source_url(source, sid):
    return (f"https://www.inaturalist.org/observations/{sid}" if source == "inat"
            else f"https://mushroomobserver.org/obs/{sid}")


def species_ranks(ans):
    return ((ans or {}).get("ranks") or {}).get("species") or []


def conf(ranks, name):
    for r in ranks:
        if r.get("name") == name:
            return r.get("confidence") or 0
    return 0


def lean(p_a, p_b):
    return vc.lean_b({"p_a": p_a, "p_b": p_b})


# ---------------------------------------------------------------- trimmed caches

def trim_specimen(s, full=True):
    keys = (("name", "similarity", "source", "source_id", "record_url", "photo_url",
             "photo_owner", "photo_withheld", "matched_query_photo") if full
            else ("name", "similarity", "source", "source_id"))
    return {k: s.get(k) for k in keys}


def trim_answer(a):
    if not isinstance(a, dict):
        return None
    if "error" in a:
        return {"error": a.get("error")}
    return {
        "ranks": {"species": species_ranks(a)},
        "model": {k: (a.get("model") or {}).get(k)
                  for k in ("label", "name", "version", "answers_version")},
        "observation": {"photos_shown": (a.get("observation") or {}).get("photos_shown")},
        "answered": {"at": (a.get("answered") or {}).get("at")},
        "answer": a.get("answer"), "excluded_reference": a.get("excluded_reference"),
        "photos": a.get("photos"), "gate": a.get("gate"), "photo_types": a.get("photo_types"),
        "specimens": [trim_specimen(s) for s in a.get("specimens") or []],
        "per_photo": [{"photo": p.get("photo"), "ranks": {"species": species_ranks(p)},
                       "gate": p.get("gate"), "photo_type": p.get("photo_type"),
                       "specimens": [trim_specimen(s, False) for s in p.get("specimens") or []]}
                      for p in a.get("per_photo") or []],
    }


def trim_obs(o):
    return {
        "id": o.get("id"), "location": o.get("location"),
        "observed_on_details": o.get("observed_on_details"), "observed_on": o.get("observed_on"),
        "user": {"login": (o.get("user") or {}).get("login")} if o.get("user") else None,
        "created_at": o.get("created_at"), "description": o.get("description"),
        "ofvs": [{"name": f.get("name"), "value": f.get("value")} for f in o.get("ofvs") or []],
        "place_guess": o.get("place_guess"),
        "photos": [{"id": p.get("id"), "url": p.get("url"), "attribution": p.get("attribution"),
                    "license_code": p.get("license_code")} for p in o.get("photos") or []],
    }


# ---------------------------------------------------------------- jobs

class Job:
    def __init__(self, run, step, limit, rerun=False):
        self.run, self.step, self.limit, self.rerun = run, step, limit, rerun
        self.state, self.started, self.finished = "running", now_iso(), None
        self.asked, self.known, self.queued = 0, {"A": 0, "B": 0}, 0
        self.lines = collections.deque(maxlen=50)
        self.cancel = threading.Event()
        self.thread = None

    def say(self, s=""):
        s = str(s)
        self.lines.append(s)
        sys.stderr.write(f"[{self.run} {self.step}] {s}\n")

    def to_json(self):
        return {"step": self.step, "state": self.state, "started": self.started,
                "finished": self.finished, "asked": self.asked, "known": dict(self.known),
                "queued": self.queued, "log": list(self.lines)}


# ---------------------------------------------------------------- the app

class App:
    def __init__(self, token_file=None, runs_root=None, static_root=None, cache_root=None):
        self.token_file = token_file or vc.default_token_file()
        self.runs_root = os.path.abspath(runs_root or os.path.join(vc.HERE, "runs"))
        self.static_root = os.path.realpath(static_root or os.path.join(GUI, "static"))
        self.cache_root = os.path.abspath(cache_root or os.path.join(GUI, ".cache"))
        self.jobs, self.jobs_lock = {}, threading.Lock()
        self.file_lock = threading.RLock()
        self.deleted = {}                       # (run dir, experiment) -> monotonic time of its DELETE
        self.cache_lock = threading.Lock()
        self.models_cache = None                # (expires, has_token, value)
        self.models_list = []                   # every model this token may name
        self.counts_mem = None
        self.meta_cache, self.answer_cache, self.rows_cache = {}, {}, {}

    # -- token and Vision

    def token(self):
        try:
            t = vc.token(argparse.Namespace(token_file=self.token_file))
        except OSError:
            return None
        return t or None

    def need_token(self):
        t = self.token()
        if not t:
            raise ApiError(503, "no Vision token: set $VISION_TOKEN or write the token file")
        return t

    def models(self):
        """(model, error), from GET /models, cached 5 min (30 s after a failure)."""
        tok = self.token()
        c = self.models_cache
        if c and c[0] > time.time() and c[1] == bool(tok):
            return c[2]
        if not tok:
            val = (None, "no Vision token")
        else:
            try:
                ms = vc.vision_get(tok, "models").get("models") or []
                self.models_list = ms
                val = (vc.pick_model(ms), None)
            except Exception as e:  # noqa: BLE001
                val = (None, vision_error(e))
        self.models_cache = (time.time() + (MODELS_TTL if val[0] else MODELS_FAIL_TTL), bool(tok), val)
        return val

    def taxon_counts(self):
        """Vision's GET /taxon-counts, cached on disk for an hour (stale copy if Vision fails)."""
        path = os.path.join(self.cache_root, "taxon-counts.json")
        with self.cache_lock:
            if self.counts_mem and self.counts_mem[0] > time.time():
                return self.counts_mem[1]
            disk = read_json(path, None)
            if disk and disk.get("fetched", 0) + COUNTS_TTL > time.time():
                self.counts_mem = (disk["fetched"] + COUNTS_TTL, disk["counts"])
                return disk["counts"]
            tok = self.token()
            try:
                if not tok:
                    raise ApiError(503, "no Vision token")
                counts = vc.vision_get(tok, "taxon-counts")
            except Exception as e:  # noqa: BLE001
                if disk:
                    return disk["counts"]
                raise e if isinstance(e, ApiError) else ApiError(502, vision_error(e))
            os.makedirs(self.cache_root, exist_ok=True)
            if not os.path.exists(os.path.join(self.cache_root, ".gitignore")):
                write_atomic(os.path.join(self.cache_root, ".gitignore"), "*\n")
            now = time.time()
            write_json(path, {"fetched": now, "counts": counts})
            self.counts_mem = (now + COUNTS_TTL, counts)
            return counts

    # -- runs on disk

    def run_names(self):
        try:
            names = os.listdir(self.runs_root)
        except FileNotFoundError:
            return []
        return sorted(n for n in names if RUN_RE.fullmatch(n)
                      and os.path.isdir(os.path.join(self.runs_root, n)))

    def run_path(self, name):
        if not RUN_RE.fullmatch(name or ""):
            raise ApiError(400, "bad run name")
        d = os.path.join(self.runs_root, name)
        if not os.path.isdir(d):
            raise ApiError(404, f"no run {name}")
        return d

    def run_info(self, d):
        return read_json(os.path.join(d, "run.json"), {}) or {}

    def species_of(self, d):
        sp = self.run_info(d).get("species")
        if not (isinstance(sp, list) and len(sp) == 2):
            raise ApiError(409, "this run has no species yet (run.json)")
        return sp

    def run_summary(self, name):
        d = os.path.join(self.runs_root, name)
        run = self.run_info(d)
        sp = run.get("species") if isinstance(run.get("species"), list) else None
        labels = read_json(os.path.join(d, "labels.json"), {}) or {}
        c = collections.Counter(labels.values())
        try:
            n_ans = sum(1 for f in os.listdir(os.path.join(d, "answers")) if f.endswith(".json"))
        except FileNotFoundError:
            n_ans = 0
        job = self.jobs.get(name)
        return {"name": name, "species": sp, "held": run.get("held") or {},
                "model_version": (run.get("model") or {}).get("version"),
                "model": vc.model_name(run.get("model")) if run.get("model") else None,
                "started": run.get("started"),
                "records": {"A": c[sp[0]] if sp else 0, "B": c[sp[1]] if sp else 0},
                "answers": n_ans, "has_meta": os.path.exists(os.path.join(d, "inat_meta.json")),
                "job": job.to_json() if job else None}

    def create_run(self, body):
        name, sp = body.get("name"), body.get("species")
        if not isinstance(name, str) or not RUN_RE.fullmatch(name):
            raise ApiError(400, "name must match [a-z0-9-]{1,60}")
        if not (isinstance(sp, list) and len(sp) == 2 and all(isinstance(s, str) and s.strip()
                                                               and len(s) <= 200 for s in sp)):
            raise ApiError(400, "species must be two names")
        sp = [s.strip() for s in sp]
        if sp[0] == sp[1]:
            raise ApiError(400, "the two species must differ")
        d = os.path.join(self.runs_root, name)
        if os.path.exists(d):
            raise ApiError(409, f"run {name} exists")
        counts = self.taxon_counts()
        model, err = self.models()
        want = body.get("model")
        if want is not None:
            if not (isinstance(want, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,40}", want)):
                raise ApiError(400, "model must be a model id, e.g. v1 or v2")
            if model is None:
                raise ApiError(503, f"Vision's models are unknown: {err}")
            try:
                model = vc.pick_model(self.models_list, want)
            except vc.ModelError as e:
                raise ApiError(400, str(e)) from None
        held = {n: (counts.get("species") or {}).get(n, 0) for n in sp}
        try:
            os.makedirs(d)
        except FileExistsError:
            raise ApiError(409, f"run {name} exists") from None
        os.makedirs(os.path.join(d, "answers"), exist_ok=True)
        write_json(os.path.join(d, "run.json"), {
            "species": sp, "held": held, "use_place": False, "use_date": False, "top_k": 10,
            "model": model, "created": now_iso()})
        return self.run_summary(name)

    # -- cached reads

    def meta(self, d):
        path = os.path.join(d, "inat_meta.json")
        sig = stat_sig(path)
        c = self.meta_cache.get(path)
        if c and c[0] == sig:
            return c[1]
        m = {str(o["id"]): trim_obs(o) for o in read_json(path, []) or []} if sig else {}
        self.meta_cache[path] = (sig, m)
        return m

    def answer(self, d, key):
        path = os.path.join(d, "answers", f"{key}.json")
        sig = stat_sig(path)
        if sig is None:
            return None
        c = self.answer_cache.get(path)
        if c and c[0] == sig:
            return c[1]
        try:
            a = trim_answer(read_json(path, None))
        except ValueError:
            a = None
        self.answer_cache[path] = (sig, a)
        return a

    # -- rows

    def rows(self, name):
        d = self.run_path(name)
        a_name, b_name = self.species_of(d)
        adir = os.path.join(d, "answers")
        try:
            adir_sig = (os.stat(adir).st_mtime_ns, len(os.listdir(adir)))
        except FileNotFoundError:
            adir_sig = None
        sig = tuple(stat_sig(os.path.join(d, f)) for f in
                    ("labels.json", "inat_meta.json", "seeds.tsv", "run.json")) + (adir_sig,)
        c = self.rows_cache.get(name)
        if c and c[0] == sig:
            return c[1]
        meta = self.meta(d)
        run = self.run_info(d)
        rows = vc.build_rows(d, a_name, b_name, meta=meta, answer=lambda k: self.answer(d, k))
        for row in rows:
            self.extend_row(row, self.answer(d, row["key"]), meta, a_name, b_name)
        payload = {"species": [a_name, b_name], "held": run.get("held") or {},
                   "model": with_trained_to(run), "rows": rows}
        out = (payload, {r["key"]: r for r in rows})
        self.rows_cache[name] = (sig, out)
        return out

    @staticmethod
    def extend_row(row, ans, meta, a_name, b_name):
        source, sid = row["key"].split("_", 1)
        o = meta.get(sid) if source == "inat" else None
        row["lean"] = vc.lean_b(row)
        row["url"] = source_url(source, sid)
        row["place"] = (o or {}).get("place_guess")
        row["observed_on"] = (o or {}).get("observed_on")
        row["top5"] = [{"name": r.get("name"), "confidence": r.get("confidence")}
                       for r in species_ranks(ans)[:5]]
        per = ans.get("per_photo") or []
        gate, ptypes = ans.get("gate") or {}, ans.get("photo_types") or {}
        left = {i for i in (gate.get("left_out") or []) + (ptypes.get("left_out") or [])
                if isinstance(i, int)}
        inat_photos = (o or {}).get("photos") or []
        # Vision says which photo each per_photo entry is where it may be shown (CC or public
        # domain): photos_shown, in per_photo's order (answers since 2026-11-24). Match those
        # by iNat photo id; the rest, and older answers, by position.
        shown = (ans.get("observation") or {}).get("photos_shown")
        shown = shown if isinstance(shown, list) and len(shown) == len(per) else [None] * len(per)
        by_id = {photo_id(ph.get("url")): ph for ph in inat_photos if photo_id(ph.get("url"))}
        matched = [by_id.get(photo_id(u)) if u else None for u in shown]
        all_by_id = bool(per) and all(matched)
        if any(matched):
            # the rest by position among the photos not already matched by id
            claimed = {id(ph) for ph in matched if ph}
            rest = iter([ph for ph in inat_photos if id(ph) not in claimed])
            matched = [ph or next(rest, None) for ph in matched]
        row["photo_mismatch"] = bool(o is not None and len(inat_photos) != len(per)
                                     and not all_by_id)
        plist = []
        for j, p in enumerate(per):
            idx = p.get("photo") if isinstance(p.get("photo"), int) else j
            ranks = species_ranks(p)
            pa, pb = conf(ranks, a_name), conf(ranks, b_name)
            pt = p.get("photo_type") if isinstance(p.get("photo_type"), dict) else {}
            ph = (matched[j] if any(matched) else
                  inat_photos[j] if j < len(inat_photos) else None) or {}
            plist.append({
                "i": j, "p_a": pa, "p_b": pb, "lean": lean(pa, pb),
                "top": ranks[0].get("name") if ranks else None,
                "photo_type": pt.get("type"),
                "left_out": bool(idx in left or pt.get("left_out") is True
                                 or (p.get("gate") or {}).get("verdict") == "not_fungus"),
                "medium": photo_size(ph.get("url"), "medium"),
                "large": photo_size(ph.get("url"), "large"),
                "attribution": ph.get("attribution"), "license": ph.get("license_code")})
        row["photo_list"] = plist

    def record(self, name, key):
        if not KEY_RE.fullmatch(key or ""):
            raise ApiError(400, "bad record key")
        _, by_key = self.rows(name)
        if key not in by_key:
            raise ApiError(404, f"no scored record {key} in this run")
        d = self.run_path(name)
        row = dict(by_key[key])
        ans = self.answer(d, key) or {}
        row["specimens"] = [{k: s.get(k) for k in ("name", "similarity", "source", "source_id",
                                                    "record_url", "photo_url", "matched_query_photo")}
                            for s in ans.get("specimens") or []]
        source, sid = key.split("_", 1)
        o = self.meta(d).get(sid) if source == "inat" else None
        row["description"] = (o or {}).get("description")
        row["fields"] = [{"name": f["name"], "value": f["value"]} for f in (o or {}).get("ofvs") or []]
        return row

    # -- seeds

    def add_seeds(self, name, body):
        d = self.run_path(name)
        with self.file_lock:
            before = vc.read_seeds(d)
            have = {(s["source"], s["id"]) for s in before}
            extra = {}
            if "items" in body:
                a_name, b_name = self.species_of(d)
                items = body["items"]
                if not isinstance(items, list) or len(items) > 5000:
                    raise ApiError(400, "items must be a list (at most 5000)")
                new = []
                for it in items:
                    if not isinstance(it, dict):
                        raise ApiError(400, "each item is an object")
                    src, sid = it.get("source"), str(it.get("id", ""))
                    if src not in ("inat", "mo") or not re.fullmatch(r"[0-9]{1,20}", sid):
                        raise ApiError(400, f"bad item: source must be inat or mo, id digits ({sid[:30]})")
                    label = it.get("label")
                    if isinstance(label, str):
                        label = {"A": a_name, "B": b_name}.get(label, label)
                    if label not in (a_name, b_name):
                        raise ApiError(400, f"label must be {a_name!r} or {b_name!r} (or A / B)")
                    tag = it.get("tag")
                    if tag is not None and (not isinstance(tag, str) or len(tag) > 200):
                        raise ApiError(400, "tag must be a short string or null")
                    if (src, sid) in have:
                        continue
                    have.add((src, sid))
                    new.append((src, sid, label, tag or ""))
                vc.append_seeds(d, new)
            elif "inat_field" in body:
                field, value = body.get("inat_field"), body.get("value")
                if not isinstance(field, str) or not field.strip() or len(field) > 200:
                    raise ApiError(400, "inat_field must be a field name")
                if value is not None and (not isinstance(value, str) or len(value) > 200):
                    raise ApiError(400, "value must be a string or null")
                try:
                    vc.field_seeds(d, field.strip(), value)
                except urllib.error.URLError as e:
                    raise ApiError(502, f"iNat failed: {getattr(e, 'code', '') or e.reason}") from None
            elif body.get("from_runs") is True:
                extra["copied"] = self.seeds_from_runs(name, d, have)
            else:
                raise ApiError(400, "give items, inat_field or from_runs")
            after = vc.read_seeds(d)
        return {"added": len(after) - len(before), "seeds": after, **extra}

    def seeds_from_runs(self, name, d, have):
        a_name, b_name = self.species_of(d)
        targets = (a_name, b_name)
        opts = lambda r: (r.get("top_k", 10), bool(r.get("use_place")), bool(r.get("use_date")),  # noqa: E731
                          ((r.get("model") or {}).get("id") or "v1").lower())
        mine = opts(self.run_info(d))
        labels_here = read_json(os.path.join(d, "labels.json"), {}) or {}
        found, answer_at = {}, {}
        for other in self.run_names():
            if other == name:
                continue
            od = os.path.join(self.runs_root, other)
            orun = self.run_info(od)
            same = bool(orun) and opts(orun) == mine
            olabels = read_json(os.path.join(od, "labels.json"), {}) or {}
            try:
                files = sorted(os.listdir(os.path.join(od, "answers")))
            except FileNotFoundError:
                files = []
            for f in files:
                key = f[:-5]
                if not f.endswith(".json") or not KEY_RE.fullmatch(key):
                    continue
                a = self.answer(od, key)
                if not a or "error" in a:
                    continue
                if same:
                    answer_at.setdefault(key, os.path.join(od, "answers", f))
                if a.get("excluded_reference") and olabels.get(key) in targets:
                    found.setdefault(key, olabels[key])
                for s in (a.get("specimens") or []) + [s for p in a.get("per_photo") or []
                                                       for s in p.get("specimens") or []]:
                    sid = str(s.get("source_id") or "")
                    if (s.get("name") in targets and s.get("source") in ("inat", "mo")
                            and re.fullmatch(r"[0-9]{1,20}", sid)):
                        found[f"{s['source']}_{sid}"] = s["name"]     # Vision's label wins
        new, copied = [], 0
        for key, label in sorted(found.items()):
            src, sid = key.split("_", 1)
            if (src, sid) not in have and key not in labels_here:
                new.append((src, sid, label, ""))
                have.add((src, sid))
            dest = os.path.join(d, "answers", f"{key}.json")
            if key in answer_at and not os.path.exists(dest):
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(answer_at[key], "rb") as f:
                    write_atomic(dest, f.read())
                copied += 1
        vc.append_seeds(d, new)
        return copied

    # -- jobs

    def start_job(self, name, body):
        d = self.run_path(name)
        step, limit = body.get("step"), body.get("limit")
        if step not in ("collect", "meta"):
            raise ApiError(400, "step must be collect or meta")
        if limit is not None and (isinstance(limit, bool) or not isinstance(limit, int) or limit < 1):
            raise ApiError(400, "limit must be a positive integer or null")
        rerun = body.get("rerun", False)
        if not isinstance(rerun, bool):
            raise ApiError(400, "rerun must be true or false")
        species = self.species_of(d) if step == "collect" else None
        tok = self.need_token() if step == "collect" else None
        with self.jobs_lock:
            cur = self.jobs.get(name)
            if cur and cur.state == "running":
                raise ApiError(409, f"a {cur.step} job is already running on this run")
            if step == "collect":
                for other, j in self.jobs.items():
                    if j.state == "running" and j.step == "collect":
                        raise ApiError(409, f"a collect job is running on {other}; one at a time")
            job = Job(name, step, limit, rerun)
            self._known(job, read_json(os.path.join(d, "labels.json"), {}) or {}, species)
            self.jobs[name] = job
            target = self._collect if step == "collect" else self._meta
            job.thread = threading.Thread(target=self._run_job, args=(job, target, d, species, tok),
                                          name=f"job-{name}", daemon=True)
            job.thread.start()
        return job.to_json()

    def _run_job(self, job, target, d, species, tok):
        try:
            target(job, d, species, tok)
            job.state = "cancelled" if job.cancel.is_set() else "done"
        except (vc.NoSeeds, vc.ModelError) as e:
            job.say(str(e))
            job.state = "failed"
        except Exception as e:  # noqa: BLE001
            why = (vision_error(e) if isinstance(e, urllib.error.URLError)
                   else f"{type(e).__name__}: {str(e)[:300]}")
            job.say(f"failed: {why}")
            traceback.print_exc()
            job.state = "failed"
        job.finished = now_iso()

    def _known(self, job, labels, species):
        sp = species or self.run_info(os.path.join(self.runs_root, job.run)).get("species") or [None, None]
        c = collections.Counter(labels.values())
        job.known = {"A": c[sp[0]], "B": c[sp[1]]}

    def _collect(self, job, d, species, tok):
        top_k = self.run_info(d).get("top_k") or 10

        def progress(done, labels, queue):
            job.asked, job.queued = done, len(queue)
            self._known(job, labels, species)
        vc.collect(tok, d, species, top_k, job.limit, log=job.say, progress=progress,
                   stop=job.cancel.is_set, wait=job.cancel.wait, rerun=job.rerun)

    def _meta(self, job, d, species, tok):
        def progress(asked, left):
            job.asked, job.queued = asked, left
        vc.meta(d, log=job.say, progress=progress, stop=job.cancel.is_set)

    def get_job(self, name):
        self.run_path(name)
        j = self.jobs.get(name)
        return j.to_json() if j else None

    def cancel_job(self, name):
        self.run_path(name)
        j = self.jobs.get(name)
        if not j:
            raise ApiError(404, "no job on this run")
        if j.state == "running":
            j.cancel.set()
            j.say("cancel asked: stopping after the current call")
            if j.thread:
                j.thread.join(0.5)
        return j.to_json()

    # -- what people add

    def get_views(self, name):
        return read_json(os.path.join(self.run_path(name), "views.json"), {}) or {}

    def put_views(self, name, body):
        d = self.run_path(name)
        if not isinstance(body, dict):
            raise ApiError(400, "views must be an object")
        for k, v in body.items():
            if not KEY_RE.fullmatch(k) or not isinstance(v, dict):
                raise ApiError(400, f"bad views entry {k[:40]!r}: key like inat_123, value an object")
            for i, name_ in v.items():
                if not re.fullmatch(r"[0-9]{1,3}", i) or not isinstance(name_, str) or len(name_) > 200:
                    raise ApiError(400, f"bad view in {k}: photo index -> a short string")
        with self.file_lock:
            write_json(os.path.join(d, "views.json"), body)
        return body

    def patch_views(self, name, body):
        """Merge {key: {photo index: view | null}} into views.json (null removes a tag), so two
        pages tagging the same run don't undo each other's tags. Answers the merged file."""
        d = self.run_path(name)
        if not isinstance(body, dict):
            raise ApiError(400, "views must be an object")
        for k, v in body.items():
            if not KEY_RE.fullmatch(k) or not isinstance(v, dict):
                raise ApiError(400, f"bad views entry {k[:40]!r}: key like inat_123, value an object")
            for i, name_ in v.items():
                if not re.fullmatch(r"[0-9]{1,3}", i) or not (
                        name_ is None or isinstance(name_, str) and len(name_) <= 200):
                    raise ApiError(400, f"bad view in {k}: photo index -> a short string or null")
        with self.file_lock:
            cur = self.get_views(name)
            for k, v in body.items():
                m = {**cur.get(k, {}), **v}
                m = {i: x for i, x in m.items() if x is not None}
                if m:
                    cur[k] = m
                else:
                    cur.pop(k, None)
            write_json(os.path.join(d, "views.json"), cur)
        return cur

    def pin_note(self, name, body):
        """Append one record's line under "## Pinned records" in notes.md, unless the key is
        already there. Read and write happen under one lock, so pins never undo each other."""
        d = self.run_path(name)
        key = body.get("key") if isinstance(body, dict) else None
        line = body.get("line") if isinstance(body, dict) else None
        if not isinstance(key, str) or not KEY_RE.fullmatch(key):
            raise ApiError(400, "give {\"key\": \"inat_123\", \"line\": \"...\"}")
        if not isinstance(line, str) or not line.strip() or "\n" in line or "\r" in line or len(line) > 2000:
            raise ApiError(400, "line must be one line of at most 2000 characters")
        with self.file_lock:
            text = self.get_notes(name)["text"]
            if re.search(rf"\b{re.escape(key)}\b", text):
                return {**self.get_notes(name), "already": True}
            if text and not text.endswith("\n"):
                text += "\n"
            m = re.search(r"^## Pinned records.*$", text, re.M)
            if not m:
                text += ("\n" if text else "") + "## Pinned records\n\n" + line + "\n"
            else:   # at the end of that section: before the next # or ## heading
                nxt = re.compile(r"^#{1,2}(?:[ \t]|$)", re.M).search(text, m.end() + 1)
                cut = nxt.start() if nxt else len(text)
                body, tail = text[:cut].rstrip("\n"), text[cut:]
                text = body + ("\n\n" if len(body) <= m.end() else "\n") + line + "\n" + ("\n" + tail if tail else "")
            write_atomic(os.path.join(d, "notes.md"), text)
            return {**self.get_notes(name), "already": False}

    def append_note(self, name, body):
        """Append a block (a lab summary) at the end of notes.md, read and written under one lock."""
        d = self.run_path(name)
        add = body.get("text") if isinstance(body, dict) else None
        if not isinstance(add, str) or not add.strip() or len(add) > 200_000:
            raise ApiError(400, "give {\"text\": \"...\"} (at most 200000 characters)")
        with self.file_lock:
            old = self.get_notes(name)["text"].rstrip()
            write_atomic(os.path.join(d, "notes.md"), (old + "\n\n" if old else "") + add.rstrip() + "\n")
            return self.get_notes(name)

    def get_notes(self, name):
        path = os.path.join(self.run_path(name), "notes.md")
        if not os.path.exists(path):
            return {"text": "", "saved": None}
        with open(path, encoding="utf-8") as f:
            return {"text": f.read(), "saved": mtime_iso(path)}

    def put_notes(self, name, body):
        d = self.run_path(name)
        text = body.get("text") if isinstance(body, dict) else None
        if not isinstance(text, str):
            raise ApiError(400, "give {\"text\": \"...\"}")
        base = body.get("base")   # the text this edit started from; a changed file is a 409
        if base is not None and not isinstance(base, str):
            raise ApiError(400, "base must be the text the edit started from")
        # merge: never a 409 (the page is closing, nobody would answer it). The text is kept and
        # the lines notes.md holds that the page never saw are added; gone: lines it saw and dropped
        merge, gone = body.get("merge", False), body.get("gone", [])
        if not isinstance(merge, bool):
            raise ApiError(400, "merge is true or false")
        if not isinstance(gone, list) or not all(isinstance(g, str) for g in gone) or (gone and not merge):
            raise ApiError(400, "gone is a list of lines, with merge")
        with self.file_lock:
            cur = self.get_notes(name)
            if merge:
                text = merge_notes(text, cur["text"], gone, (base or "").split("\n"))
            elif base is not None and cur["text"] != base:
                raise ApiError(409, "notes.md changed since this edit started", cur)
            write_atomic(os.path.join(d, "notes.md"), text)
        return self.get_notes(name)

    def get_quiz(self, name):
        return read_json(os.path.join(self.run_path(name), "quiz.json"), []) or []

    def post_quiz(self, name, body):
        d = self.run_path(name)
        if not isinstance(body, dict):
            raise ApiError(400, "a quiz session is an object")
        sid = body.get("id")   # the page's own id makes a retried POST idempotent
        if sid is not None and not (isinstance(sid, str) and re.fullmatch(r"\d{8}-\d{6}-[0-9a-f]{6,32}", sid)):
            raise ApiError(400, "id must look like YYYYMMDD-HHMMSS-hex")
        s = dict(body, id=sid or f"{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}", saved=now_iso())
        with self.file_lock:
            path = os.path.join(d, "quiz.json")
            sessions = read_json(path, []) or []
            same = [x for x in sessions if sid and isinstance(x, dict) and x.get("id") == sid]
            if same:
                return same[0]
            sessions.append(s)
            write_json(path, sessions)
        return s

    # -- the edit lab

    def identify(self, name, fields, files, started=None):
        # started: when the request came in, before its upload was read (the caller's clock:
        # an experiment deleted since then stays deleted)
        started = time.monotonic() if started is None else started
        d = self.run_path(name)
        a_name, b_name = self.species_of(d)
        model_id = (self.run_info(d).get("model") or {}).get("id")   # a run pinned to v2 asks v2
        if model_id is not None and not (isinstance(model_id, str)
                                         and re.fullmatch(r"[A-Za-z0-9._-]{1,40}", model_id)):
            raise ApiError(409, "run.json has a bad model id")
        exp = fields.get("experiment", "")
        if not EXP_RE.fullmatch(exp):
            raise ApiError(400, "experiment must match [a-z0-9-]{1,60}")
        variant = fields.get("variant", "")
        if not variant or len(variant) > 80 or not re.fullmatch(r"[\w .:+=,()-]+", variant):
            raise ApiError(400, "variant must be a short name (letters, digits, - _ . : + = , ( ))")
        source_name = fields.get("source_name", "")[:300]
        try:
            params = json.loads(fields["params"]) if fields.get("params") else None
        except ValueError:
            raise ApiError(400, "params must be a JSON string") from None
        thumb = fields.get("thumb") or None
        if thumb is not None and (len(thumb) > THUMB_LIMIT or not thumb.startswith("data:image/")):
            raise ApiError(400, "thumb must be an image data-URL of at most 40 KB")
        photos = [f for f in files if f[0] == "photos"]
        if not 1 <= len(photos) <= 10:
            raise ApiError(400, "send 1 to 10 photos")
        for _, filename, data in photos:
            if len(data) > FILE_LIMIT:
                raise ApiError(400, "a photo is over 25 MB")
            if not (data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n"
                    or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")):
                raise ApiError(400, "photos must be JPEG (or PNG / WebP)")
        tok = self.need_token()
        ans = self.vision_identify(tok, photos, model_id)
        result = self.lab_result(ans, a_name, b_name, exp, variant)
        result["model"] = {"id": model_id, **{k: (ans.get("model") or {}).get(k)
                                              for k in ("label", "name", "version")}}
        stored = dict(result, source_name=source_name, params=params, photos=ans.get("photos"))
        if thumb:
            stored["thumb"] = thumb
        with self.file_lock:   # an experiment deleted while this call was out stays deleted
            if self.deleted.get((d, exp), -1) > started:
                return dict(result, source_name=source_name, params=params, photos=ans.get("photos"),
                            discarded=True)
            path = os.path.join(d, "experiments.json")
            ex = read_json(path, []) or []
            ex.append(stored)
            write_json(path, ex)
        return dict(result, source_name=source_name, params=params, photos=ans.get("photos"))

    def vision_identify(self, tok, photos, model=None):
        boundary = "vc" + secrets.token_hex(16)
        parts = [f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
                 for k, v in (("top_k", 10), ("model", model)) if v]
        for n, (_, filename, data) in enumerate(photos):
            ctype = ("image/png" if data[:4] == b"\x89PNG" else "image/webp" if data[:4] == b"RIFF"
                     else "image/jpeg")
            ext = {"image/png": "png", "image/webp": "webp"}.get(ctype, "jpg")
            parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="photos"; '
                          f'filename="photo{n}.{ext}"\r\nContent-Type: {ctype}\r\n\r\n').encode()
                         + data + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        body = b"".join(parts)
        last = None
        for attempt in range(IDENTIFY_TRIES):
            req = urllib.request.Request(f"{vc.API}/identify", data=body, method="POST", headers={
                "Authorization": f"Bearer {tok}", "User-Agent": vc.USER_AGENT,
                "Content-Type": f"multipart/form-data; boundary={boundary}"})
            try:
                with vc.VISION_LOCK:
                    resp = vc.http_open(req, 180)
                    raw = resp.read()
                return json.loads(raw)
            except urllib.error.HTTPError as e:
                last = e
                if e.code in (429, 502, 503) and attempt + 1 < IDENTIFY_TRIES:
                    try:
                        wait = int(e.headers.get("Retry-After") or 20)
                    except (TypeError, ValueError):
                        wait = 20
                    time.sleep(min(max(wait, 1), 60))
                    continue
                raise ApiError(502, vision_error(e)) from None
            except (urllib.error.URLError, OSError, ValueError) as e:
                raise ApiError(502, vision_error(e)) from None
        raise ApiError(502, vision_error(last))

    @staticmethod
    def lab_result(ans, a_name, b_name, exp, variant):
        ranks = species_ranks(ans)
        pa, pb = conf(ranks, a_name), conf(ranks, b_name)
        specs = list(ans.get("specimens") or []) + [s for p in ans.get("per_photo") or []
                                                    for s in p.get("specimens") or []]
        sims = [s.get("similarity") for s in specs if isinstance(s.get("similarity"), (int, float))]
        max_sim = max(sims) if sims else 0.0
        return {"experiment": exp, "variant": variant, "p_a": pa, "p_b": pb, "lean": lean(pa, pb),
                "top5": [{"name": r.get("name"), "confidence": r.get("confidence"),
                          "score": r.get("score")} for r in ranks[:5]],
                "gate": (ans.get("gate") or {}).get("verdict"), "answer": ans.get("answer"),
                "max_similarity": max_sim, "self_match": max_sim >= SELF_MATCH,
                "nearest": [{"name": s.get("name"), "similarity": s.get("similarity"),
                             "record_url": s.get("record_url")} for s in ans.get("specimens") or []],
                "at": now_iso()}

    def experiments(self, name):
        ex = read_json(os.path.join(self.run_path(name), "experiments.json"), []) or []
        groups = {}
        for e in ex:
            g = groups.setdefault(e.get("experiment"), {"experiment": e.get("experiment"),
                                                        "source_name": e.get("source_name"),
                                                        "variants": []})
            g["variants"].append(e)
        return list(groups.values())

    def delete_experiment(self, name, exp):
        d = self.run_path(name)
        if not EXP_RE.fullmatch(exp or ""):
            raise ApiError(400, "bad experiment id")
        with self.file_lock:
            path = os.path.join(d, "experiments.json")
            ex = read_json(path, []) or []
            keep = [e for e in ex if e.get("experiment") != exp]
            self.deleted[(d, exp)] = time.monotonic()
            if len(keep) == len(ex):
                raise ApiError(404, f"no experiment {exp}")
            write_json(path, keep)
        return {"deleted": len(ex) - len(keep), "experiment": exp}

    # -- app

    def status(self):
        model, err = self.models()
        return {"token": bool(self.token()), "model": model, "vision_ok": model is not None,
                "error": err,
                "models": [{"id": m.get("id"), "label": m.get("label") or m.get("name"),
                            "default": bool(m.get("default"))}
                           for m in (self.models_list if model else []) if m.get("id")]}

    def species(self, q, limit):
        counts = self.taxon_counts().get("species") or {}
        q = (q or "").strip().lower()
        hits = [(n, c) for n, c in counts.items() if q in n.lower()]
        hits.sort(key=lambda x: (not x[0].lower().startswith(q), -(x[1] or 0), x[0]))
        return [{"name": n, "records": c} for n, c in hits[:limit]]


# ---------------------------------------------------------------- multipart

def _param(header, key):
    m = re.search(r'(?:^|;)\s*' + key + r'\*?=(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))', header, re.I)
    if not m:
        return None
    return m.group(1).replace('\\"', '"') if m.group(1) is not None else m.group(2)


def parse_multipart(body, content_type):
    """multipart/form-data -> ({name: text}, [(name, filename, bytes)])."""
    boundary = _param(content_type, "boundary")
    if not boundary or len(boundary) > 200:
        raise ApiError(400, "multipart body without a boundary")
    chunks = (b"\r\n" + body).split(b"\r\n--" + boundary.encode())
    fields, files, closed = {}, [], False
    for chunk in chunks[1:]:
        if chunk.startswith(b"--"):
            closed = True
            break
        nl = chunk.find(b"\r\n")
        if nl < 0:
            raise ApiError(400, "broken multipart body")
        head, sep, data = chunk[nl + 2:].partition(b"\r\n\r\n")
        if not sep:
            raise ApiError(400, "broken multipart part")
        headers = {}
        for ln in head.decode("utf-8", "replace").split("\r\n"):
            k, _, v = ln.partition(":")
            headers[k.strip().lower()] = v.strip()
        disp = headers.get("content-disposition", "")
        name, filename = _param(disp, "name"), _param(disp, "filename")
        if name is None:
            continue
        if filename is not None:
            files.append((name, filename, data))
        else:
            fields[name] = data.decode("utf-8", "replace")
    if not closed:
        raise ApiError(400, "multipart body not closed")
    return fields, files


# ---------------------------------------------------------------- HTTP

ROUTES = []


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile(pattern + r"\Z"), fn))
        return fn
    return deco


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "vision-checker-gui"
    sys_version = ""

    @property
    def app(self):
        return self.server.app

    def log_message(self, fmt, *args):   # method, path and status only; no bodies
        sys.stderr.write("%s [%s] %s\n" % (self.address_string(), self.log_date_time_string(),
                                           fmt % args))

    # -- plumbing

    def send(self, status, body, ctype, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, obj):
        self.send(status, json.dumps(obj, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def body(self, limit):
        if self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            raise ApiError(411, "send a Content-Length (no chunked bodies)")
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "bad Content-Length") from None
        if n < 0:
            raise ApiError(400, "bad Content-Length")
        if n > limit:
            self.close_connection = True
            self.drain(n)               # so the client reads the 413 instead of a broken pipe
            raise ApiError(413, f"body over {limit // (1024 * 1024)} MB")
        data, left = [], n
        while left:
            chunk = self.rfile.read(min(left, 1 << 20))
            if not chunk:
                raise ApiError(400, "body shorter than Content-Length")
            data.append(chunk)
            left -= len(chunk)
        return b"".join(data)

    def drain(self, n, cap=256 * 1024 * 1024):
        if n > cap:
            return
        try:
            self.connection.settimeout(10)
            while n > 0:
                chunk = self.rfile.read(min(n, 1 << 20))
                if not chunk:
                    break
                n -= len(chunk)
        except OSError:
            pass

    def json_body(self):
        raw = self.body(JSON_LIMIT)
        try:
            return json.loads(raw or b"null")
        except ValueError:
            raise ApiError(400, "body is not JSON") from None

    def json_object(self):
        b = self.json_body()
        if not isinstance(b, dict):
            raise ApiError(400, "body must be a JSON object")
        return b

    def allowed_origin(self):
        port = self.server.server_address[1]
        ok = {f"127.0.0.1:{port}", f"localhost:{port}"}
        host = self.headers.get("Host")
        if host is not None and host not in ok:
            return False                                   # DNS rebinding
        origin = self.headers.get("Origin")
        if self.command not in ("GET", "HEAD"):
            if origin is not None and origin not in {f"http://{h}" for h in ok}:
                return False                               # another site's page posting here
            if self.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site"):
                return False
        return True

    # -- verbs

    def do_GET(self):
        self.dispatch()

    def do_HEAD(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def do_PUT(self):
        self.dispatch()

    def do_DELETE(self):
        self.dispatch()

    def dispatch(self):
        try:
            if not self.allowed_origin():
                raise ApiError(403, "requests only from this app (127.0.0.1)")
            parts = urllib.parse.urlsplit(self.path)
            path = parts.path
            if path == "/api" or path.startswith("/api/"):
                return self.api(path, urllib.parse.parse_qs(parts.query))
            if self.command not in ("GET", "HEAD"):
                raise ApiError(405, "method not allowed")
            return self.static(path)
        except ApiError as e:
            self.send_json(e.status, {**e.extra, "error": e.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            try:
                self.send_json(500, {"error": f"server error: {type(e).__name__}"})
            except OSError:
                pass

    def api(self, path, query):
        method = "GET" if self.command == "HEAD" else self.command
        allowed = False
        for m, rx, fn in ROUTES:
            mt = rx.match(path)
            if mt:
                allowed = True
                if m == method:
                    args = [urllib.parse.unquote(g) for g in mt.groups()]
                    status, obj = fn(self, query, *args)
                    return self.send_json(status, obj)
        raise ApiError(405 if allowed else 404, "method not allowed" if allowed else "no such API")

    def static(self, path):
        root = self.app.static_root
        rel = urllib.parse.unquote(path).lstrip("/") or "index.html"
        if "\x00" in rel or "\\" in rel:
            raise ApiError(404, "not found")
        cands = [rel] + ([rel[len("static/"):]] if rel.startswith("static/") else [])
        for c in cands:
            full = os.path.realpath(os.path.join(root, c))
            if not full.startswith(root + os.sep):
                continue
            if os.path.isdir(full):
                full = os.path.join(full, "index.html")
            if os.path.isfile(full):
                with open(full, "rb") as f:
                    data = f.read()
                ext = os.path.splitext(full)[1].lower()
                return self.send(200, data, MIME.get(ext, "application/octet-stream"))
        msg = "not found" if os.path.isdir(root) else "not found (gui/static/ is not there yet)"
        self.send(404, msg.encode(), "text/plain; charset=utf-8")


R = r"/api/runs/([^/]+)"


@route("GET", r"/api/status")
def _status(h, q):
    return 200, h.app.status()


@route("GET", r"/api/species")
def _species(h, q):
    try:
        limit = max(1, min(int((q.get("limit") or ["30"])[0]), 1000))
    except ValueError:
        raise ApiError(400, "limit must be a number") from None
    return 200, h.app.species((q.get("q") or [""])[0], limit)


@route("GET", r"/api/runs")
def _runs(h, q):
    return 200, [h.app.run_summary(n) for n in h.app.run_names()]


@route("POST", r"/api/runs")
def _runs_create(h, q):
    return 201, h.app.create_run(h.json_object())


@route("GET", R + r"/seeds")
def _seeds(h, q, run):
    return 200, vc.read_seeds(h.app.run_path(run))


@route("POST", R + r"/seeds")
def _seeds_add(h, q, run):
    return 200, h.app.add_seeds(run, h.json_object())


@route("GET", R + r"/job")
def _job(h, q, run):
    return 200, h.app.get_job(run)


@route("POST", R + r"/job")
def _job_start(h, q, run):
    return 202, h.app.start_job(run, h.json_object())


@route("POST", R + r"/job/cancel")
def _job_cancel(h, q, run):
    return 200, h.app.cancel_job(run)


@route("GET", R + r"/rows")
def _rows(h, q, run):
    return 200, h.app.rows(run)[0]


@route("GET", R + r"/record/([^/]+)")
def _record(h, q, run, key):
    h.app.run_path(run)
    return 200, h.app.record(run, key)


@route("GET", R + r"/views")
def _views(h, q, run):
    return 200, h.app.get_views(run)


@route("PUT", R + r"/views")
def _views_put(h, q, run):
    h.app.run_path(run)
    return 200, h.app.put_views(run, h.json_body())


@route("POST", R + r"/views")
def _views_patch(h, q, run):
    h.app.run_path(run)
    return 200, h.app.patch_views(run, h.json_body())


@route("POST", R + r"/notes/pin")
def _notes_pin(h, q, run):
    h.app.run_path(run)
    return 200, h.app.pin_note(run, h.json_object())


@route("POST", R + r"/notes/append")
def _notes_append(h, q, run):
    h.app.run_path(run)
    return 200, h.app.append_note(run, h.json_object())


@route("GET", R + r"/notes")
def _notes(h, q, run):
    return 200, h.app.get_notes(run)


@route("PUT", R + r"/notes")
def _notes_put(h, q, run):
    h.app.run_path(run)
    return 200, h.app.put_notes(run, h.json_object())


@route("GET", R + r"/quiz")
def _quiz(h, q, run):
    return 200, h.app.get_quiz(run)


@route("POST", R + r"/quiz")
def _quiz_post(h, q, run):
    h.app.run_path(run)
    return 201, h.app.post_quiz(run, h.json_object())


@route("POST", R + r"/identify")
def _identify(h, q, run):
    started = time.monotonic()   # before the upload is read: a DELETE during the read counts
    h.app.run_path(run)
    ctype = h.headers.get("Content-Type") or ""
    if not ctype.lower().startswith("multipart/form-data"):
        raise ApiError(415, "send multipart/form-data")
    fields, files = parse_multipart(h.body(IDENTIFY_LIMIT), ctype)
    return 200, h.app.identify(run, fields, files, started)


@route("GET", R + r"/experiments")
def _experiments(h, q, run):
    return 200, h.app.experiments(run)


@route("DELETE", R + r"/experiments/([^/]+)")
def _experiment_delete(h, q, run, exp):
    return 200, h.app.delete_experiment(run, exp)


# ---------------------------------------------------------------- start

class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_server(port=DEFAULT_PORT, token_file=None, **paths):
    """The server bound to 127.0.0.1:port (0: any free port). `paths`: runs_root,
    static_root, cache_root (tests point them at temporary folders)."""
    srv = Server((HOST, port), Handler)
    srv.app = App(token_file=token_file, **paths)
    return srv


def main(port=DEFAULT_PORT, token_file=None):
    srv = make_server(port, token_file)
    tok = "found" if srv.app.token() else "missing ($VISION_TOKEN or the token file)"
    print(f"vision-checker GUI on http://{HOST}:{srv.server_address[1]}/  (Vision token {tok}; "
          f"Ctrl-C stops it)", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="vision-checker GUI server (127.0.0.1 only)")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--token-file", default=None)
    a = ap.parse_args()
    main(a.port, a.token_file)
