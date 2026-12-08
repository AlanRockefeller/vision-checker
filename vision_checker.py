#!/usr/bin/env python3
"""vision-checker: can MycoMap Vision tell two species apart from photos?

Leave-one-out test through Vision's public API (no server access needed). Each step reads and
writes one run folder, runs/<name>/, and can be re-run: everything fetched is cached.

  seeds    seed observation ids from an iNat observation field (or write seeds.tsv by hand)
  collect  ask Vision about every reachable DNA-validated record of the target names
  meta     public iNat metadata for those records (date, place, observer, notes, fields)
  report   score Vision against the DNA labels; region, observer, season, substrate
  gui      a local web app over the run folders (gui/server.py, http://127.0.0.1:8765)

Token: $VISION_TOKEN, or a file (--token-file; default ~/.config/vision-checker/token)
holding the token either bare or as NAME=value. It is never written anywhere.

Model: Vision serves more than one (GET /models: "v1", the default, and "v2", the beta).
`collect --model v2` asks a named one; a run keeps the model it started with.

Standard library only. See README.md for how the test works and what it can't show.
"""
import argparse
import collections
import json
import os
import random
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://vision.mycomap.org/api/v1"
INAT = "https://api.inaturalist.org/v1"
USER_AGENT = "vision-checker/0.1 (+https://github.com/AlanRockefeller/vision-checker)"
INAT_PAUSE = 1.5            # seconds between iNat API calls (iNat asks for <= 60 a minute)
HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_TOKEN = os.path.expanduser("~/.config/vision-checker/token")
# Vision changed how it states a species' confidence on 2026-11-29 (a single-reference species
# capped at 0.49, chances scaled by reference count): answers made before then read differently.
CONFIDENCE_RULES_CHANGED = "2026-11-29"


def default_token_file():
    """Where the token is kept by default (keep it mode 600, outside the project)."""
    return CONFIG_TOKEN

CONIFER = (r"\b(conifer\w*|pine|pinus|fir|abies|douglas|pseudotsuga|spruce|picea|hemlock|tsuga|"
           r"redwood|sequoia|cedar|thuja|cypress|larch|juniper|softwood)\b")
HARDWOOD = (r"\b(hardwood|oak|quercus|alder|alnus|maple|acer|beech|fagus|birch|betula|cottonwood|"
            r"populus|poplar|aspen|eucalyptus|tanoak|madrone|willow|salix|elm|ash|hickory|bay|"
            r"laurel|deciduous|broadlea\w+|angiosperm)\b")
HABITAT_FIELDS = r"substrate|habitat|host|notes|description|associated"

VISION_LOCK = threading.RLock()     # one call to Vision at a time (the GUI's threads share it)
INAT_LOCK = threading.Lock()        # and iNat's API paced across threads


class NoSeeds(Exception):
    pass


# ---------------------------------------------------------------- plumbing

def run_dir(name):
    d = os.path.join(HERE, "runs", name)
    os.makedirs(os.path.join(d, "answers"), exist_ok=True)
    return d


def load(path, default=None):
    if not os.path.exists(path):
        return default
    with open(path) as f:
        return json.load(f)


def save(path, obj):
    """Written whole: a temp file beside it, then renamed over it."""
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def http_open(req, timeout):
    """Every HTTP call goes through here (tests replace it with a fake)."""
    return urllib.request.urlopen(req, timeout=timeout)


def token(args):
    t = os.environ.get("VISION_TOKEN")
    if not t:
        try:
            with open(args.token_file) as f:
                t = f.read()
        except FileNotFoundError:
            raise FileNotFoundError(f"no Vision token: set $VISION_TOKEN or put it in {args.token_file} "
                                    "(or name another file with --token-file)") from None
    t = t.strip()
    return t.split("=", 1)[1].strip().strip("'\"") if "=" in t else t


def inat_get(path, params):
    url = f"{INAT}/{path}?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with INAT_LOCK:
        try:
            d = json.load(http_open(req, 90))
        finally:
            time.sleep(INAT_PAUSE)
    return d


def vision_get(tok, path):
    req = urllib.request.Request(f"{API}/{path}", headers={"Authorization": f"Bearer {tok}"})
    with VISION_LOCK:
        return json.load(http_open(req, 120))


def read_seeds(d):
    """seeds.tsv: source, id, label, tag (tab-separated; tag optional)."""
    out, path = [], os.path.join(d, "seeds.tsv")
    if os.path.exists(path):
        for line in open(path):
            p = line.rstrip("\n").split("\t")
            if len(p) >= 3 and not line.startswith("#"):
                out.append({"source": p[0], "id": p[1], "label": p[2],
                            "tag": p[3] if len(p) > 3 and p[3] else None})
    return out


# ---------------------------------------------------------------- seeds

def field_seeds(d, field, value=None):
    """Every iNat observation carrying an observation field -> seeds.tsv. The label is the
    observation's iNat taxon (a stand-in until Vision's own label is seen); the tag is the
    field's value, so the report can show these hand-picked records on their own.
    Returns the observations found."""
    res, page = [], 1
    while True:
        r = inat_get("observations", {f"field:{field}": value or "",
                                      "per_page": 200, "page": page, "order_by": "id"})
        res += r["results"]
        if len(res) >= r["total_results"] or not r["results"]:
            break
        page += 1
    have = {(s["source"], s["id"]) for s in read_seeds(d)}
    new = []
    for o in res:
        if ("inat", str(o["id"])) in have:
            continue
        val = next((v["value"] for v in o.get("ofvs", []) if v["name"] == field), "")
        new.append(("inat", str(o["id"]), (o.get("taxon") or {}).get("name", ""), val))
    append_seeds(d, new)
    return res


def append_seeds(d, seeds):
    """Add (source, id, label, tag) lines to seeds.tsv, the file rewritten whole."""
    path = os.path.join(d, "seeds.tsv")
    old = open(path).read() if os.path.exists(path) else ""
    if old and not old.endswith("\n"):
        old += "\n"
    clean = lambda v: re.sub(r"[\t\r\n]+", " ", str(v or ""))   # noqa: E731
    text = old + "".join("\t".join(clean(v) for v in s) + "\n" for s in seeds)
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, path)


def cmd_seeds(args):
    res = field_seeds(run_dir(args.run), args.inat_field, args.value)
    print(f"{len(res)} observations with field '{args.inat_field}';",
          collections.Counter(next((v["value"] for v in o.get("ofvs", [])
                                    if v["name"] == args.inat_field), None) for o in res))


# ---------------------------------------------------------------- collect

def say(s=""):
    print(s, flush=True)


def answers_version(a):
    return ((a or {}).get("model") or {}).get("answers_version")


def answered_at(a):
    """The day Vision made the answer (a kept answer keeps its first day), "YYYY-MM-DD"."""
    return (((a or {}).get("answered") or {}).get("at") or "")[:10] or None


def ranked(a):
    """Whether a saved or returned body is an answer build_rows can read."""
    r = a.get("ranks") if isinstance(a, dict) else None
    return isinstance(r, dict) and isinstance(r.get("species"), list)


def ask(tok, d, source, sid, body, log=say, wait=time.sleep, stop=None, current=None):
    """One identify-by-observation answer, cached in answers/. A reference record is answered
    with itself left out, from stored vectors: Vision reads nothing from iNat or MO.
    `wait(seconds)` sleeps between tries, `stop()` true gives up (the GUI's cancel).
    `current`: the model's answers_version; with it a cached answer from another version, or
    a cached error, is asked again, and the body should carry "rerun": true so Vision doesn't
    hand back the answer it kept (Vision keeps every answer until someone sends rerun).
    A cached 401 / 403 (a token fault) is always asked again; neither is cached any more."""
    path = os.path.join(d, "answers", f"{source}_{sid}.json")
    old = None
    if os.path.exists(path):
        a = load(path)
        if not isinstance(a, dict) or "error" not in a and not ranked(a):
            pass                        # not an answer: ask again
        elif "error" in a:
            if not current and a["error"] not in (401, 403):   # rerun or a token fault: ask again
                return None
        elif not (current and answers_version(a) != current):
            return a
        else:
            old = a                     # re-asked; kept if the new ask fails
    for _ in range(8):
        if stop and stop():
            return None
        req = urllib.request.Request(f"{API}/identify/{source}/{sid}", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {tok}",
                                              "Content-Type": "application/json"})
        try:
            with VISION_LOCK:
                a = json.load(http_open(req, 180))
            if not ranked(a):
                log(f"  {source}/{sid}: an answer without species ranks, not kept")
                return old
            save(path, a)
            time.sleep(0.3)
            return a
        except urllib.error.HTTPError as e:
            text = e.read().decode()[:200]
            if e.code in (429, 502, 503):               # photo window, source down, queue full
                wait_s = min(int(e.headers.get("Retry-After") or 20), 120)
                log(f"  {source}/{sid}: {e.code}, waiting {wait_s}s")
                wait(wait_s)
                continue
            log(f"  {source}/{sid}: {e.code} {text}")
            if old:
                log(f"  {source}/{sid}: kept the earlier answer")
                return old
            if e.code not in (401, 403):                # a token fault isn't the record's
                save(path, {"error": e.code, "body": text})
            return None
        except Exception as e:  # noqa: BLE001 - a network blip: try again
            log(f"  {source}/{sid}: {type(e).__name__} {e}")
            wait(15)
    return old


class ModelError(Exception):
    pass


def pick_model(models, want=None):
    """The GET /models entry a run uses: the one whose public id is `want` ("v1", "v2"), or
    the default. Raises ModelError naming the ids this token may use."""
    if want:
        m = next((x for x in models if str(x.get("id") or "").lower() == want.lower()), None)
        if m is None:
            ids = ", ".join(str(x.get("id")) for x in models if x.get("id")) or "none"
            raise ModelError(f"Vision doesn't offer model {want!r} to this token (it offers: {ids})")
        return m
    return next((x for x in models if x.get("default")), models[0] if models else None)


def model_name(m):
    """How a model is named in a report: its label ("MycoMap Vision v2 (beta)") and version."""
    m = m or {}
    name = m.get("label") or m.get("name") or "?"
    return f"{name} {m['version']}" if m.get("version") else name


def collect(tok, d, species, top_k=10, limit=None, log=say, progress=None, stop=None,
            wait=time.sleep, model=None, rerun=False):
    """Walk Vision's nearest-specimen lists outward from the seeds. Every specimen named one of
    the target names is a DNA-validated reference record of that name, so it is asked next.
    One call at a time (Vision answers one observation at a time across all callers).
    `progress(done, labels, queue)` after each record; `stop()` true ends it after the
    current call. `model`: a public model id ("v1", "v2"); default the run's own, else
    Vision's default. A run keeps one model: naming another raises ModelError. `rerun`:
    ask again every record whose cached answer is from an older answers_version or is an
    error, and make
    Vision answer afresh instead of giving back what it kept. Returns how many were asked."""
    targets = set(species)
    run_path = os.path.join(d, "run.json")
    old = load(run_path, {}) or {}
    pinned = (old.get("model") or {}).get("id")
    if model and pinned and model.lower() != pinned.lower():
        raise ModelError(f"this run's answers are from {pinned}; make a new run for {model}")
    m = pick_model(vision_get(tok, "models").get("models") or [], model or pinned)
    if old.get("model") and not pinned and m.get("label") and m.get("label") != "MycoMap Vision v1":
        raise ModelError("this run was made before Vision named its models (so with v1); "
                         "make a new run for another model")
    counts = vision_get(tok, "taxon-counts")
    held = {n: counts["species"].get(n, 0) for n in species}
    log(f"Model: {model_name(m)} (id {m.get('id')}). Vision holds: {held}"
        + ("" if m.get("default") else " (the default model's counts)"))
    run = {**old, "species": list(species), "held": held, "use_place": False,
           "use_date": False, "top_k": top_k, "model": m}
    run.setdefault("started", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    save(run_path, run)
    req = {"top_k": top_k, "use_place": False, "use_date": False}
    if m.get("id"):
        req["model"] = m["id"]
    if rerun:
        req["rerun"] = True
    body = json.dumps(req).encode()
    current = m.get("answers_version") if rerun else None

    labels = load(os.path.join(d, "labels.json"), {})       # "inat_123" -> name
    queue = collections.deque(labels)
    for s in read_seeds(d):
        k = f"{s['source']}_{s['id']}"
        if k not in labels:
            labels[k] = s["label"]
            queue.append(k)
    if not queue:
        raise NoSeeds("No seeds: run `seeds`, or write runs/<name>/seeds.tsv (source, id, label, tag).")
    done = 0
    while queue and (not limit or done < limit):
        if stop and stop():
            break
        k = queue.popleft()
        a = ask(tok, d, *k.split("_", 1), body, log=log, wait=wait, stop=stop, current=current)
        done += 1
        if progress:
            progress(done, labels, queue)
        if not a:
            continue
        if not a.get("excluded_reference"):
            log(f"  note: {k} is not a reference record (Vision read its photos)")
        for s in (a.get("specimens") or []) + [s for p in a.get("per_photo") or []
                                               for s in p.get("specimens") or []]:
            k2 = f"{s.get('source')}_{s.get('source_id')}"
            if s.get("source") in ("inat", "mo") and s.get("name") and (s["name"] in targets or k2 in labels):
                if k2 not in labels:
                    queue.append(k2)
                labels[k2] = s["name"]          # Vision's label wins over a seed's iNat taxon
        if progress:
            progress(done, labels, queue)
        if done % 10 == 0:
            log(f"asked {done}, known {len(labels)} "
                f"{dict(collections.Counter(labels.values()))}, queued {len(queue)}")
            save(os.path.join(d, "labels.json"), labels)
    save(os.path.join(d, "labels.json"), labels)
    log(f"finished: {done} asked; {dict(collections.Counter(labels.values()))} of {held}")
    old = made_before(d, CONFIDENCE_RULES_CHANGED)
    if old:
        log(f"note: {old} cached answers were made before Vision's {CONFIDENCE_RULES_CHANGED} "
            f"confidence changes (Vision hands back the answer it kept); `collect --rerun` "
            f"asks them afresh, replacing them in this run")
    return done


def made_before(d, day):
    """How many of the run's cached answers Vision made before `day` (or undated)."""
    n = 0
    for f in os.listdir(os.path.join(d, "answers")):
        a = load(os.path.join(d, "answers", f)) if f.endswith(".json") else None
        if a and "error" not in a and (answered_at(a) or "") < day:
            n += 1
    return n


def cmd_collect(args):
    try:
        collect(token(args), run_dir(args.run), args.species, args.top_k, args.limit,
                model=args.model, rerun=args.rerun)
    except (NoSeeds, ModelError) as e:
        sys.exit(str(e))


# ---------------------------------------------------------------- meta

def meta(d, top=30, log=say, progress=None, stop=None):
    """Public iNat data for the iNat records, 100 ids a request. Locations are iNat's public
    ones (obscured where iNat obscures them); MO records get none. `progress(asked, left)`
    after each request; `stop()` true ends it after the current one."""
    path = os.path.join(d, "inat_meta.json")
    have = {str(o["id"]): o for o in load(path, [])}
    ids = [k.split("_", 1)[1] for k in load(os.path.join(d, "labels.json"), {})
           if k.startswith("inat_") and k.split("_", 1)[1] not in have]
    if progress:
        progress(0, len(ids))
    for i in range(0, len(ids), 100):
        if stop and stop():
            break
        for o in inat_get("observations", {"id": ",".join(ids[i:i + 100]), "per_page": 200})["results"]:
            have[str(o["id"])] = o
        save(path, list(have.values()))
        if progress:
            progress(min(i + 100, len(ids)), max(len(ids) - i - 100, 0))
    log(f"metadata for {len(have)} iNat observations ({len(ids)} newly asked)")
    fields = collections.Counter(f["name"] for o in have.values() for f in o.get("ofvs", []))
    log(f"observation fields in use: {fields.most_common(top)}")
    return len(ids)


def cmd_meta(args):
    meta(run_dir(args.run), args.top, log=print)


# ---------------------------------------------------------------- report

def build_rows(d, a_name, b_name, meta=None, answer=None):
    """One row per labelled record with a cached answer. `meta` (iNat id -> observation) and
    `answer(key)` can be given by a caller that caches them (the GUI)."""
    labels = load(os.path.join(d, "labels.json"), {})
    if meta is None:
        meta = {str(o["id"]): o for o in load(os.path.join(d, "inat_meta.json"), [])}
    if answer is None:
        answer = lambda k: load(os.path.join(d, "answers", f"{k}.json"))   # noqa: E731
    tags = {f"{s['source']}_{s['id']}": s["tag"] for s in read_seeds(d)}
    rows = []
    for k, label in labels.items():
        ans = answer(k)
        if not ranked(ans) or label not in (a_name, b_name):
            continue
        sp = {r["name"]: r for r in ans["ranks"]["species"]}
        row = {"key": k, "label": "A" if label == a_name else "B",
               "p_a": (sp.get(a_name) or {}).get("confidence") or 0,
               "p_b": (sp.get(b_name) or {}).get("confidence") or 0,
               "top": ans["ranks"]["species"][0]["name"] if ans["ranks"]["species"] else None,
               "answer": ans.get("answer"), "reference": bool(ans.get("excluded_reference")),
               "model": {k: (ans.get("model") or {}).get(k) for k in ("label", "name", "version")},
               "answers_version": answers_version(ans), "answered_at": answered_at(ans),
               "photos": ans.get("photos"), "tag": tags.get(k),
               "lat": None, "lon": None, "month": None, "year": None, "user": None,
               "created": None, "substrate": None, "text": ""}
        source, sid = k.split("_", 1)
        o = meta.get(sid) if source == "inat" else None
        if o:
            if o.get("location"):
                row["lat"], row["lon"] = (float(x) for x in o["location"].split(","))
            on = o.get("observed_on_details") or {}
            row.update(month=on.get("month"), year=on.get("year"), user=(o.get("user") or {}).get("login"),
                       created=(o.get("created_at") or "")[:10])
            row["text"] = " ".join([o.get("description") or ""] + [
                f"{f['name']}: {f['value']}" for f in o.get("ofvs", [])
                if re.search(HABITAT_FIELDS, f["name"], re.I)])
            con = bool(re.search(CONIFER, row["text"], re.I))
            hard = bool(re.search(HARDWOOD, row["text"], re.I))
            row["substrate"] = ("both" if con and hard else "conifer" if con
                                else "hardwood" if hard else None)
        rows.append(row)
    return rows


def lean_b(r):
    """How far Vision leans to B over A, 0..1: B's share of the two names' confidence."""
    return r["p_b"] / (r["p_a"] + r["p_b"]) if r["p_a"] + r["p_b"] > 0 else 0.5


def auc(rows):
    a = [lean_b(r) for r in rows if r["label"] == "A"]
    b = [lean_b(r) for r in rows if r["label"] == "B"]
    if not a or not b:
        return None
    return sum((y > x) + 0.5 * (y == x) for y in b for x in a) / (len(a) * len(b))


def line(title, rows, out):
    a = [r for r in rows if r["label"] == "A"]
    b = [r for r in rows if r["label"] == "B"]
    if not rows:
        return
    ra, rb = sum(r["p_a"] > r["p_b"] for r in a), sum(r["p_b"] > r["p_a"] for r in b)
    v, ci = auc(rows), ""
    if v is not None:
        boot = sorted(auc([random.choice(a) for _ in a] + [random.choice(b) for _ in b])
                      for _ in range(1000))
        ci = f" ({boot[25]:.2f}-{boot[974]:.2f})"
    pct = lambda n, m: f"{n}/{m} ({n / m:.0%})" if m else "0/0"   # noqa: E731
    bal = f"{(ra / len(a) + rb / len(b)) / 2:.0%}" if a and b else "n/a"
    out(f"| {title} | {pct(ra, len(a))} | {pct(rb, len(b))} | {bal} | "
        f"{'n/a' if v is None else f'{v:.2f}'}{ci} |")


def trained_to(run):
    """The date the run's model was trained to: `report --trained-to`, else the model card's
    data snapshot (null for v2)."""
    return run.get("trained_to") or ((run.get("model") or {}).get("data") or {}).get("snapshot")


def cmd_report(args):
    random.seed(1)
    d = run_dir(args.run)
    run = load(os.path.join(d, "run.json"), {})
    a_name, b_name = args.species or run.get("species") or sys.exit("give --species A B")
    rows = build_rows(d, a_name, b_name)
    save(os.path.join(d, "rows.json"), rows)
    lines = []
    out = lambda s="": (print(s), lines.append(s))   # noqa: E731
    ref = [r for r in rows if r["reference"]]
    n = collections.Counter(r["label"] for r in ref)
    held = run.get("held", {})
    out(f"# {a_name} (A) vs {b_name} (B)")
    out()
    model = run.get("model") or {}
    if args.trained_to:
        run["trained_to"] = args.trained_to
        save(os.path.join(d, "run.json"), run)
    out(f"Reference records scored: A {n['A']} of {held.get(a_name, '?')} held, "
        f"B {n['B']} of {held.get(b_name, '?')} held"
        f"{'' if model.get('default', True) else ' (the default model counts)'}. Each answered "
        f"with its own record left out, place and date off. Model {model_name(model)}.")
    gave = collections.Counter(model_name(r["model"]) for r in rows if r.get("model"))
    if len(gave) > 1:
        out(f"Warning: the answers come from more than one model: {dict(gave)}.")
    days = sorted(r["answered_at"] or "" for r in ref)
    if days:
        out(f"Answers made {days[0] or 'undated'} to {days[-1] or 'undated'}.")
        early = sum(day < CONFIDENCE_RULES_CHANGED for day in days)
        if early:
            out(f"{early} of them before Vision's {CONFIDENCE_RULES_CHANGED} confidence changes "
                f"(single-reference species capped, chances scaled by reference count): "
                f"don't mix them with newer answers; `collect --rerun` replaces them.")
    named = set()                       # records some answer's specimen list names
    for f in os.listdir(os.path.join(d, "answers")):
        if not f.endswith(".json"):     # a .tmp left by a stopped save() is half written
            continue
        a = load(os.path.join(d, "answers", f))
        if ranked(a):
            named |= {f"{x.get('source')}_{x.get('source_id')}" for x in (a.get("specimens") or [])
                      + [x for p in a.get("per_photo") or [] for x in p.get("specimens") or []]}
    seeds = {f"{s['source']}_{s['id']}" for s in read_seeds(d)}
    unnamed = sum(r["key"] in seeds and r["key"] not in named for r in ref)
    if unnamed:
        one = unnamed == 1
        out(f"{unnamed} scored {'seed is' if one else 'seeds are'} named in no specimen list, so "
            f"{'it keeps' if one else 'they keep'} seeds.tsv's label (an iNat taxon for "
            f"`seeds --inat-field`): check it is {'its' if one else 'their'} DNA name.")
    out("A record counts as right when Vision gives its DNA name more confidence than the "
        "other name (whatever else it lists). AUC: how well Vision's lean ranks B above A.")
    out()
    head = ["| Records | A right | B right | balanced | AUC (95%) |", "|---|---|---|---|---|"]
    for h in head:
        out(h)
    line("All", ref, out)
    located = [r for r in ref if r["lon"] is not None]
    region = ref                    # unlocated records (all of MO's) count unless there's a split
    if args.split_lon is not None:
        west = [r for r in located if r["lon"] < args.split_lon]
        east = [r for r in located if r["lon"] >= args.split_lon]
        line(f"West of {args.split_lon}", west, out)
        line(f"East of {args.split_lon}", east, out)
        region = west if args.focus == "west" else east
        out()
        out(f"Everything below is the {args.focus} side only ({len(region)} records).")
        out()
        for h in head:
            out(h)
    users = collections.Counter(r["user"] for r in region if r["user"])   # unknown (MO) isn't one observer
    top2 = [u for u, _ in users.most_common(2)]
    line("Without the 2 busiest observers", [r for r in region if r["user"] not in top2], out)
    both = [u for u in users if len({r["label"] for r in region if r["user"] == u}) == 2]
    line(f"Observers with both species ({len(both)})", [r for r in region if r["user"] in both], out)
    line("1 photo", [r for r in region if r["photos"] == 1], out)
    line("3+ photos", [r for r in region if (r["photos"] or 0) >= 3], out)
    if args.b_months:
        months = {int(m) for m in args.b_months.split(",")}
        inb = [r for r in region if r["month"] in months]
        outb = [r for r in region if r["month"] and r["month"] not in months]
        line(f"Within months {args.b_months}", inb, out)
        line("Within the other months", outb, out)
        out()
        ra = sum(r["label"] == "A" for r in outb)
        rb = sum(r["label"] == "B" for r in inb)
        na, nb = (sum(r["label"] == x for r in inb + outb) for x in "AB")
        out(f"Season rule alone (months {args.b_months} = B): A right {ra}/{na}, B right {rb}/{nb}.")
    out()
    calls = collections.Counter(("B" if r["p_b"] > r["p_a"] else "A", r["label"])
                                for r in region if r["p_a"] != r["p_b"])
    out(f"What a call is worth here: Vision leaning A was A {calls['A', 'A']} of "
        f"{calls['A', 'A'] + calls['A', 'B']} times; leaning B was B {calls['B', 'B']} of "
        f"{calls['B', 'B'] + calls['B', 'A']} times (ties left out).")
    out()
    out("## Month found (A / B)")
    out()
    out("| " + " | ".join(str(m) for m in range(1, 13)) + " |")
    out("|" + "---|" * 12)
    out("| " + " | ".join(f"{sum(r['label'] == 'A' and r['month'] == m for r in region)} / "
                          f"{sum(r['label'] == 'B' and r['month'] == m for r in region)}"
                          for m in range(1, 13)) + " |")
    out()
    out("## Tree words in notes and habitat fields")
    out()
    sub = collections.Counter((r["label"], r["substrate"] or "none") for r in region)
    out("| | conifer | hardwood | both | none |")
    out("|---|---|---|---|---|")
    for x in "AB":
        out(f"| {x} | " + " | ".join(str(sub[x, s]) for s in ("conifer", "hardwood", "both", "none")) + " |")
    out()
    out("Keyword matches only (often nearby trees, not the wood it grew on): read the text, "
        "`report --show-text`.")
    tagged = [r for r in rows if r["tag"]]
    if tagged:
        out()
        out("## Tagged seeds")
        out()
        out("| tag | record | reference | A | B | Vision's top name |")
        out("|---|---|---|---|---|---|")
        for r in sorted(tagged, key=lambda r: r["tag"]):
            out(f"| {r['tag']} | {r['key']} | {'yes' if r['reference'] else 'no'} | "
                f"{r['p_a']:.2f} | {r['p_b']:.2f} | {r['top']} |")
    out()
    out("## Vision's top name (all reference records)")
    out()
    for (lab, top), c in collections.Counter((r["label"], r["top"]) for r in ref).most_common(12):
        out(f"- {lab}: {top}: {c}")
    snap = trained_to(run)
    if not snap:
        out()
        out("This model's training cut-off is unknown (v2's card gives none): "
            "`report --trained-to YYYY-MM-DD` counts the records posted after it.")
    if snap:
        new = collections.Counter(r["label"] for r in ref if (r["created"] or "") > snap)
        out()
        out(f"Posted to iNat after the training snapshot ({snap}), so never trained on: "
            f"A {new['A']}, B {new['B']}.")
    if args.show_text:
        print()
        for r in region:
            if r["substrate"]:
                print(r["label"], r["substrate"], "|", re.sub(r"\s+", " ", r["text"])[:200])
    open(os.path.join(d, "report.md"), "w").write("\n".join(lines) + "\n")
    print(f"\nwrote {os.path.join(d, 'report.md')} and rows.json")


# ---------------------------------------------------------------- command line

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--token-file", default=default_token_file())
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("seeds", help="seed ids from an iNat observation field")
    p.add_argument("run")
    p.add_argument("--inat-field", required=True, help='e.g. "Pluteus cervinus group"')
    p.add_argument("--value", help="only this value of the field (default: any)")
    p.set_defaults(fn=cmd_seeds)

    p = sub.add_parser("collect", help="ask Vision about every reachable reference record")
    p.add_argument("run")
    p.add_argument("--species", nargs=2, required=True, metavar=("A", "B"),
                   help="Vision's labels, as GET /taxon-counts spells them")
    p.add_argument("--top-k", type=int, default=10)
    p.add_argument("--limit", type=int, help="stop after this many records (a trial run)")
    p.add_argument("--model", help='a model id from GET /models: "v1" or "v2" (default: the '
                   "run's model, else Vision's default)")
    p.add_argument("--rerun", action="store_true",
                   help="ask again records answered under an older answers_version, and make "
                        "Vision answer afresh rather than give back an answer it kept")
    p.set_defaults(fn=cmd_collect)

    p = sub.add_parser("meta", help="public iNat metadata for the records")
    p.add_argument("run")
    p.add_argument("--top", type=int, default=30, help="observation fields to list")
    p.set_defaults(fn=cmd_meta)

    p = sub.add_parser("report", help="score Vision against the DNA labels")
    p.add_argument("run")
    p.add_argument("--species", nargs=2, metavar=("A", "B"), help="default: the run's")
    p.add_argument("--split-lon", type=float, help="split records east/west of this longitude")
    p.add_argument("--focus", choices=("west", "east"), default="west",
                   help="the side where both species occur (with --split-lon)")
    p.add_argument("--b-months", help='months when B is expected, e.g. "11,12,1,2,3"')
    p.add_argument("--show-text", action="store_true", help="print the notes with tree words")
    p.add_argument("--trained-to", metavar="YYYY-MM-DD",
                   help="the model's training cut-off, when its card gives none (kept in run.json)")
    p.set_defaults(fn=cmd_report)

    p = sub.add_parser("gui", help="a local web app over the run folders")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--token-file", default=argparse.SUPPRESS)
    p.set_defaults(fn=cmd_gui)

    args = ap.parse_args()
    args.fn(args)


def cmd_gui(args):
    sys.modules.setdefault("vision_checker", sys.modules[__name__])   # one copy of this module
    sys.path.insert(0, os.path.join(HERE, "gui"))
    import server
    server.main(port=args.port, token_file=args.token_file)


if __name__ == "__main__":
    main()
