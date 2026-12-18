# vision-checker GUI: the contract between server and pages

A local, single-user web app over the run folders `vision_checker.py` already makes
(`runs/<run>/`: `run.json`, `seeds.tsv`, `labels.json`, `answers/<source>_<id>.json`,
`inat_meta.json`, `rows.json`, `report.md`). It asks one kind of question: *can MycoMap
Vision tell species A from species B from photos, and what is it looking at?*

Start: `./vision_checker.py gui` (or `python3 gui/server.py`), then http://127.0.0.1:8765.

## Ground rules (both sides)

- **Standard library only** on the server (Python 3.11+). No build step, no npm, no CDN on
  the pages: plain HTML, CSS and ES modules served from `gui/static/`. It must work offline
  apart from Vision, iNat's API and iNat's photo hosts.
- **Bind 127.0.0.1 only.** Never 0.0.0.0.
- **The token never leaves the server**: read from `$VISION_TOKEN` or the token file
  (`--token-file`, default `~/.config/vision-checker/token`,
  bare or `NAME=value`), as `vision_checker.token()`
  does. Never logged, printed, written to a file, or sent to the browser.
- **Vision is asked one call at a time** (a single lock on the server for every Vision
  call). 429 / 502 / 503 are waited out using `Retry-After`, as `vision_checker.ask` does.
- **iNat's API: at most one request a second**, always with `vision_checker.USER_AGENT`.
- **Photos are not downloaded or stored by the server.** The pages show iNat photos by
  linking iNat's own URLs (`<img loading="lazy">`), medium size in lists, large on demand.
  Every shown photo carries its attribution and a link to the observation.
- **By-observation calls only for reference records** (ids that came from Vision's specimen
  lists, or seeds the user typed). The server never invents ids to ask about.
- **Uploaded photos (the edit lab) go to `POST /api/v1/identify` only**, with no place and
  no date, re-encoded by the page's canvas first (which drops EXIF, GPS included).
- Vision itself is not modified. `docs/api.md` in
  [BiodiverseLabs/mycomap-vision](https://github.com/BiodiverseLabs/mycomap-vision) is the
  reference for Vision's API. No git commands.
- The CLI (`seeds`, `collect`, `meta`, `report`) keeps working exactly as it does.

## Terms

- **A / B**: the run's two species, `run.json` `species[0]` and `[1]`.
- **lean**: `p_b / (p_a + p_b)`, 0 = all A, 1 = all B, 0.5 when neither name is listed
  (`vision_checker.lean_b`). `p_a`, `p_b` are the names' `confidence` in `ranks.species`.
- **key**: `<source>_<id>`, e.g. `inat_326251022`.

## HTTP API (JSON unless said; errors are `{"error": "..."}` with a 4xx/5xx status)

### App

- `GET /api/status` → `{"token": true|false, "model": {…}|null, "vision_ok": bool,
  "error": str|null, "models": [{"id", "label", "default"}]}` (model: Vision's default
  from `GET /models`, cached 5 min; models: every one this token may name by `id`).
- `GET /api/species?q=plut&limit=30` → `[{"name": "Pluteus hongoi", "records": 349}, …]`
  from Vision's `GET /taxon-counts` (cached on disk in `gui/.cache/`, 1 h). Case-insensitive
  substring match, names that start with `q` first.

### Runs

- `GET /api/runs` → `[{"name", "species": [A, B], "held": {A: n, B: n}, "model_version", "model" (its label),
  "started", "records": {"A": n, "B": n}, "answers": n, "has_meta": bool,
  "job": Job|null}]`
- `POST /api/runs` `{"name", "species": [A, B], "model": "v2"?}` → the run (model: a public
  id from `models`, default Vision's default; 400 if not offered; the run keeps it) (name `[a-z0-9-]{1,60}`; 409 if
  it exists). Writes `run.json` with what Vision holds for each name.
- `GET /api/runs/{run}/seeds` → `[{"source", "id", "label", "tag"}]`
- `POST /api/runs/{run}/seeds` adds seeds, one of:
  - `{"items": [{"source": "inat", "id": "123", "label": A|B, "tag": str|null}]}`
    (the page parses pasted ids and iNat / MO URLs into this);
  - `{"inat_field": "Pluteus cervinus group", "value": str|null}` (as the CLI's `seeds`);
  - `{"from_runs": true}`: every reference record labelled A or B that any other run's
    cached answers know of (its own labels, and names in `specimens` / `per_photo
    .specimens`). Cached answers of those records asked with the same options and model are copied
    into this run so they are not asked again.
  → `{"added": n, "seeds": […]}`
- `POST /api/runs/{run}/job` `{"step": "collect"|"meta", "limit": int|null, "rerun": bool?}`
  → Job (rerun: as `collect --rerun`). One job
  per run at a time (409 otherwise), and one `collect` at a time across runs.
- `GET /api/runs/{run}/job` → Job|null. `POST /api/runs/{run}/job/cancel` → Job.
  **Job** = `{"step", "state": "running"|"done"|"failed"|"cancelled", "started",
  "finished", "asked": n, "known": {"A": n, "B": n}, "queued": n, "log": [last 50 lines]}`.

### Records

- `GET /api/runs/{run}/rows` → `{"species": [A, B], "held": {…}, "model": {…},
  "rows": [Row]}`. Built fresh from the cached files (fast; cache by file mtimes).
  **Row** = everything `vision_checker.build_rows` gives (`key, label, p_a, p_b, top,
  answer, reference, model, answers_version, photos, tag, lat, lon, month, year, user,
  created, substrate, text`; model is the answer's `{label, name, version}`)
  plus:
  - `lean`, `url` (the observation at its source), `place` (iNat `place_guess`),
    `observed_on`;
  - `top5`: `[{"name", "confidence"}]`, Vision's first five species;
  - `photo_list`: one entry per photo **Vision scored**, in `per_photo` order:
    `{"i": index in per_photo, "p_a", "p_b", "lean", "top": name, "photo_type": str|null,
    "left_out": bool, "medium": url|null, "large": url|null, "attribution": str|null,
    "license": str|null}`. Photo URLs come from `inat_meta.json` (`photos[].url` with
    `square` swapped for `medium` / `large`); null for MO records. If Vision's photo count
    and iNat's differ, `photo_mismatch: true` on the row and the URLs are matched by
    position as far as they go.
- `GET /api/runs/{run}/record/{key}` → the Row plus `"specimens"` (Vision's nearest:
  `name, similarity, source, source_id, record_url, photo_url, matched_query_photo`) and
  `"description"`, `"fields"` (`[{"name", "value"}]`, iNat observation fields).

### What people add (each a JSON file in the run folder, written whole, atomically)

- `GET|PUT /api/runs/{run}/views` → `{"inat_123": {"0": "cap", "2": "gills"}, …}`
  (`views.json`). View names are the page's business; the server stores strings.
  `POST` merges a patch `{key: {"i": view|null}}` into the file and answers the merged file.
- `GET|PUT /api/runs/{run}/notes` → `{"text": "markdown…", "saved": iso}` (`notes.md`).
  `PUT` may send `"base"`, the text the edit started from: if notes.md differs from it the
  answer is 409 `{"error", "text", "saved"}` with the current notes. With `"merge": true`
  there is never a 409: the text is saved, followed by the lines notes.md holds that the
  page never saw (what someone else added meanwhile). `"gone"`, a list of lines, names
  those the page did see and dropped, so they are not brought back; the lines of `base`,
  if sent, count as seen too.
- `POST /api/runs/{run}/notes/pin` `{"key", "line"}` → `{"text", "saved", "already"}`.
- `POST /api/runs/{run}/notes/append` `{"text"}` → `{"text", "saved"}`.
- `GET /api/runs/{run}/quiz` → `[Session]`; `POST` appends a Session, `{"who", "phase",
  "started", "answers": [{"key", "label", "said", "ms"}], …}` (`quiz.json`; the server
  stores whatever object it is given, adding `"id"` and `"saved"`). The page may send its own
  `"id"` (`YYYYMMDD-HHMMSS-hex`, 6-32 hex digits): a POST whose id is already stored answers
  the stored session and appends nothing, so a retry is safe; a malformed id gets 400.

### The edit lab

- `POST /api/runs/{run}/identify`, `multipart/form-data`: `photos` (1–10 JPEG files, already
  edited and re-encoded by the page), `experiment` (an id the page makes up, `[a-z0-9-]+`),
  `variant` (e.g. `original`, `grayscale`, `blur-8`, `crop-cap`), `source_name` (the file's
  name, for the record only), `params` (JSON string describing the edit).
  The server forwards the photos to Vision `POST /identify` with `top_k=10`, no place, no
  date, and `model=<run.json model.id>` when the run has one (as `collect` does; a malformed
  id there gets 409), and answers
  `{"experiment", "variant", "p_a", "p_b", "lean", "top5": [{"name","confidence","score"}],
  "gate": verdict, "answer": {…}|null, "max_similarity": float,
  "self_match": bool, "nearest": [{"name","similarity","record_url"}], "at": iso,
  "model": {"id", "label", "name", "version"}}` (`model` is absent on results saved before it).
  A call that came in before its experiment was DELETEd (even a 404 DELETE; counted from
  the request's arrival, before its upload is read) answers with
  `"discarded": true` and is not saved, so a cancelled upload can't bring a deleted
  experiment back.
  `self_match` is true when the best specimen similarity is ≥ 0.97: the photo is probably
  one of Vision's own reference photos, so the answer is that record matching itself.
  The result is appended to `experiments.json` (no image bytes are stored; the page may
  send a small `thumb` data-URL field, ≤ 40 KB, which is stored with it).
- `GET /api/runs/{run}/experiments` → `[{"experiment", "source_name", "variants": [the
  results above]}]`. `DELETE /api/runs/{run}/experiments/{experiment}`.

## Pages (`gui/static/`)

`index.html` + `app.js` are the shell: a run picker, the tab bar, and a status line (token
present, model version, any running job). Each tab is an ES module in `gui/static/tabs/`
with a default export:

```js
export default {
  id: "gallery", title: "Gallery",
  mount(el, ctx) { /* draw into el */ },      // called each time the tab is shown
  unmount() {}                                 // optional
};
```

`ctx` = `{ run, species: [A, B], api(path, opts) → Promise<json>, rows() → Promise<{rows,…}>
(cached per run until `ctx.invalidate()`), invalidate(), go(tabId, params), params,
stats }`. `api("/runs/x/rows")` prefixes `/api`, sends/reads JSON, throws `Error(message)`
on an error answer; pass `opts.body` as an object for JSON or a `FormData` as is.
`ctx.stats` is `gui/static/stats.js`: `lean(row)`, `auc(rows)`, `aucCI(rows)`,
`score(rows)` → `{aRight, aN, bRight, bN, balanced, auc, ci: [lo, hi]}`.
`gui/static/style.css` holds shared classes: `.card`, `.btn`, `.chip`, `.table`,
`.lean-bar` (a small A↔B bar), `.photo` (thumbnail with attribution), `.muted`, `.warn`.

Tabs, in order: `runs`, `report`, `gallery`, `views`, `lab`, `quiz`, `notes`.
The shell loads each with a dynamic `import()` and shows a plain "not built yet" card for a
tab whose module is missing or throws, so tabs can be built independently.

## Shell notes (from the shell / analysis-pages author)

Everything the contract lists is there under its contract name; these are additions only.

**`ctx`** (a new object for every mount):
- `run`, `species: [A, B]` (full names; `[null, null]` before the run list loads), `params`
  (the hash's parameters other than `run` and `tab`, all strings), `api`, `rows()`,
  `invalidate()`, `go(tabId, params)`, `stats` as the contract says.
- `signal` (an `AbortSignal`, aborted when the shell leaves this mount) and `alive()`. A
  tab checks `ctx.alive()` after each await before drawing, adding listeners or opening a
  dialog; `setParams` does nothing on a dead ctx.
- `go(tabId, params)` keeps the current run; pass `params.run` to switch run. Going to the
  same hash re-mounts the tab.
- `setParams(params)`: replace the tab's hash parameters (e.g. filters) *without*
  re-mounting it (`history.replaceState`; `{push: true}` to add a history entry instead).
- `runInfo`: this run's entry from `GET /api/runs` (or null); `status`: the last
  `GET /api/status` (or null); `refreshRuns()`; `ui`: the module `ui.js` below.
- `api(path, {method, body, signal, keepalive})`: method defaults to POST when there is a
  body, GET otherwise; the thrown `Error` has `.status` and `.data`.
- A tab whose `mount` throws (sync or async) gets an error card under whatever it drew. The
  shell calls `unmount()` before mounting the next tab. Tabs other than `runs` are only
  mounted when a run is chosen.
- The shell fires `window` event `vc:job-finished` (`detail: {run, job}`) when a run's job
  is not running and its started/state/finished differs from the last poll (so also a job
  that ran entirely between polls), and has already dropped that run's cached rows.

**`stats.js`** (named exports, and a default export with all of them):
`lean(r)`, `isRight(r)` (A: `p_a > p_b`, B: `p_b > p_a`), `call(r)` (`"B"` if `p_b > p_a`,
`"A"` if `p_a > p_b`, null on a tie; as the CLI's "what a call is worth", whose `calls`
counts leave ties out), `auc(rows)` (null without both labels),
`aucCI(rows, {n=1000, seed=1})` → `[lo, hi]`, `score(rows, {ci=true})` →
`{aRight, aN, bRight, bN, balanced, auc, ci, calls: {A: {n, right}, B: {n, right}}, n}`,
`callAt(r, t)` (Vision's call at a lean threshold: B when lean > t, else A; at `t = 0.5` it
is `call(r)`, so a tie is no call there), `scoreAt(rows, t)` (the counts with `callAt`; at 0.5
exactly `score`'s), `bestThreshold(rows)` (the `scoreAt` with the
best balanced accuracy, plus `.t`), `histogram(rows, bins=20)` → `{A: [..], B: [..], bins}`,
`rng(seed)` → a seeded `() => [0,1)` (mulberry32), `pct(n, m)`. Rows may be records or single
photos: anything with `label`, `p_a`, `p_b`. Checked with node against the CLI's `report.md`.

**`ui.js`** (`ctx.ui`, or `import … from "../ui.js"`): `h(tag, attrs, ...kids)` and `s(...)`
(SVG) element builders (`on*` attrs are listeners), `clear(el)`, `epithet(name)`,
`short(name)` ("P. hongoi"), `leanWords(lean, species)` ("leans hongoi strongly"),
`leanTitle`, `leanBar(lean, species, {wide})` → the `.lean-bar` element,
`labelMark(label, {wrong})`, `spName(label, species)`, `photoFig(photo, row, {size, badge,
badgeClass, onclick})` → a `.photo` figure with attribution and link, `photoBadge(photo,
species)` → `{text, cls, title}`, `debounce(fn, ms)` (with `.flush()`), `shuffle(arr, rand)`,
`errorCard(title, err)`, `pctText(n, m)`, `fmt2(v)`, `MONTHS`, `when(iso)`.

**`filters.js`**: the report's and gallery's record filters (`parse(params)`, `apply(rows, f,
{snapshot})`, `filterBar`, `chips`, `toParams`); keys listed at the top of the file. Drill key `tie=0` leaves out records
with `p_a == p_b`; `call=A|B` excludes ties too. `gt` / `le` are the two sides of a lean
threshold (`lean > gt`, `lean <= le`), the cut `callAt` makes at any threshold but 0.5. They
know nothing of ties: a tie has a lean of 0.5, so `le=0.5` keeps it although `callAt(r, 0.5)`
is no call. The report therefore links a 50% call count with `call=A|B`, and any other with
`gt` / `le` plus `tie=0` (call counts leave ties out). `l0` / `l1` are the histogram's bins
(`l0 <= lean < l1`, except that `l1 = 1` includes a lean of 1: the last bin is closed).
`month` takes one month or a list (`6,7,8`) and, being a
drill-down, picks records out of what the page and observer filters leave: the report's
season rows link with it, so a link shows the records its count scored.

**`style.css`**, besides the contract's classes:
- Colours as CSS variables: `--a`, `--a-soft`, `--b`, `--b-soft` (A blue, B orange, both
  themes), `--ink`, `--ink-2`, `--muted`, `--panel`, `--panel-2`, `--line`, `--bg`,
  `--focus`, `--link`. Light by default, dark from `prefers-color-scheme`.
- `.lean-bar` markup: `<span class="lean-bar" style="--lean:0.83"><i></i></span>`
  (`.wide` for a longer one). `.photo` markup: `<figure class="photo"><a><img></a>
  <span class="badge a|b">…</span><figcaption>attribution</figcaption></figure>`.
- `.btn` (`.primary`, `.small`, `.danger`, `aria-pressed="true"` for a toggle), `.chip`
  (`.on`, `.a`, `.b`), `.table` (`.compact`; `td.num`), `.table-wrap`, `.row`, `.stack`,
  `.grid2`, `.grid3`, `.help`, `.small`, `.error`, `.empty`, `.log` (pre), `.progress > i`,
  `.mark.a` (circle) / `.mark.b` (square) with `.wrong` (hollow), `.sp-a` / `.sp-b` (name in
  its colour), `a.n` / `button.n` (a number that opens the gallery), `kbd`, `svg.chart` with
  `.fa`/`.fb` (fill A/B), `.sa`/`.sb` (stroke), `.axis`, `.grid`, `.hit`.
- Right/wrong is never colour alone: wrong records get a dashed card border and a ✗ (`.no-mark`),
  right a ✓ (`.ok-mark`); on charts A is a circle, B a square, wrong hollow.

**Hash parameters the gallery understands** (for links from other tabs): every filter key,
`preset` (`all`, `sure-a`, `sure-b`, `a-called-b`, `b-called-a`, `fence`), `sort`
(`lean`, `-lean`, `sure`, `date`), `cols` (comma list of presets: compare mode), `open`
(a record key: opens its detail). E.g. `ctx.go("gallery", {open: "inat_123"})`.
`a-called-b` is A records Vision called B (`call(r) === "B"`, ties excluded); `b-called-a`
is B records Vision didn't get right (ties included, "or no preference"). Records with no
observer (`user` null, e.g. MO's) are left out of observer statistics (`busy`, `both`, the
Report's observer table) but kept everywhere else, as in the CLI.

## Server notes (from the server author)

Readings of the contract and additions; where nothing is said here, the server does what
the contract says. `gui/server.py`; tests in `tests/test_server.py`.

**Status codes.** Success is 200, except `POST /api/runs` → 201, `POST …/quiz` → 201 and
`POST …/job` → 202 (all in the `ok` range). Errors are always `{"error": "..."}`:
400 bad input (a run name, record key or experiment id that fails its pattern is a 400:
that is how path tricks are refused), 403 a request from another site (see Safety),
404 no such run / record / experiment / API path, 405 wrong method, 409 conflict (run
exists, a job already running, a run without species), 411 a chunked body, 413 a body over
the limit (80 MB identify, 2 MB everything else), 415 identify not sent as multipart,
502 Vision or iNat failed (`"Vision answered 422: no_usable_photos …"`, never the token),
503 no Vision token.

**`/api/status`.** The model is cached 5 min; after a failure it is asked again after 30 s.
`error` is `"no Vision token"` when there is none (then `model` null, `vision_ok` false).

**`/api/species`.** Names starting with `q` first, then by `records` (most first), then by
name. `limit` 1–1000, default 30; an empty `q` lists everything. Needs the token the first
time (503 otherwise); when Vision fails later the stale disk copy in `gui/.cache/` is used.

**`GET /api/runs`.** `records` counts `labels.json` entries labelled A / B (records known,
answered or not); `answers` counts every `answers/*.json`, error answers included. A folder
without `run.json` is listed with `species: null`.

**`POST /api/runs`.** Any two different names are accepted; a name Vision does not hold gets
`held: 0` (the page may want to warn). Needs `GET /taxon-counts` (503 without a token).
Writes `run.json` = `{species, held, use_place: false, use_date: false, top_k: 10, model,
created}`. A later `collect` rewrites `run.json` exactly as the CLI does (adds `started`).

**Seeds.**
- `items`: `label` may be the full name or the letter `"A"` / `"B"`; it is stored as the full
  name (as `seeds.tsv` holds names). `id` is a string of digits. Items already in
  `seeds.tsv`, or repeated in the paste, are skipped silently; `added` counts new lines.
  Tabs and newlines in a tag become spaces. Any bad item refuses the whole request (400).
- `inat_field` runs inside the request (iNat paced, 1.5 s a page of 200): a big field takes
  a while to answer.
- `from_runs`: the candidates are every specimen named A or B (source `inat` / `mo`) in any
  other run's cached answers (`specimens` and `per_photo[].specimens`), plus other runs'
  `labels.json` entries labelled A / B whose own cached answer has `excluded_reference`. A
  specimen's name wins over a label. Keys already in this run's `seeds.tsv` or `labels.json`
  are not added. "Asked with the same options" = equal `top_k`, `use_place`, `use_date` in
  the two `run.json`s (a run without `run.json` never shares). Error answers are not copied
  and an answer already in this run is never overwritten. The response adds `"copied": n`.

**Jobs.** `POST …/job` answers 202 with the Job as it starts. For `collect`: `asked` = records
asked in this job (cached ones count, as in the CLI's own count), `queued` = left in the
walk, `known` = `labels.json` entries labelled A / B. For `meta`: `asked` = iNat ids
requested so far, `queued` = ids left, `known` as for collect. `log` holds the CLI's own
lines. `POST …/job/cancel` → the Job; it may still say `running` until the current call
returns (it waits up to 0.5 s), then `cancelled`. Waits on 429 / 502 / 503 are cut short by
a cancel; a record cancelled while waiting is not cached and is asked next time, but a call
already sent finishes, and its answer is cached (the next collect reuses it).
404 when the run has had no job since the server started. A collect with no seeds ends
`failed`, its last log line `No seeds: …`. Collect needs the token (503 before starting).

**Rows.**
- `photo_mismatch` is on every row (true or false). `url` is built from the key
  (`https://www.inaturalist.org/observations/{id}`, `https://mushroomobserver.org/obs/{id}`).
  `place`, `observed_on` are null for MO records and for iNat records without metadata;
  such an iNat record has null photo URLs and `photo_mismatch: false`. `lat` / `lon` are
  iNat's public (obscured) ones, as `build_rows` gives them.
- Per photo, `p_a` / `p_b` are that photo's own `ranks.species` confidences (0 when not
  listed or null); `top` its first species.
- `left_out` is true when the photo's index is in `gate.left_out` or `photo_types.left_out`,
  or `per_photo[i].photo_type.left_out` is true, or `per_photo[i].gate.verdict` is
  `not_fungus`. In the two real runs it is false everywhere: the 753 reference answers have
  `gate: null` and no `photo_types` (Vision answers a reference from stored vectors; these
  were kept without the tagger), and only the 2 non-reference answers carry a gate and photo
  types (all `specimen`, nothing left out). So `photo_type` is null on almost every photo.
- **Vision's photo order vs iNat's `photos` order** (what I found; please show photo-level
  URLs as "matched by position"):
  - `per_photo[i].photo == i` in every answer (2,749 photos), so `i` is both.
  - Vision's count equals iNat's in 539 of 727 iNat reference answers; Vision has fewer in
    176 (43 of them have more than 10 on iNat, and Vision takes at most 10), more in 12
    (photos since removed on iNat, presumably).
  - api.md §3.2: a by-observation read takes iNat's photos "in position order". The 2
    non-reference answers bear this out exactly: their `observation.photos_shown` URLs are
    iNat's `photos[]` in order. For a reference record Vision uses stored vectors and says
    nothing about their order (`photos_shown` is null).
  - A cross-check on the references: when answer X lists record Y with photo P (one of Y's
    own photos, by its URL) and Y's answer lists X with the identical similarity, Y's
    `matched_query_photo` is Y's index of P. In 148 such pairs that index equalled P's
    position in iNat's `photos[]` in 126 (85%): 81 of 91 (89%) where the counts agree, 45 of
    57 (79%) where they differ; most misses where counts differ look like a shift from a
    photo missing earlier in Vision's list.
  - So: position order is right for most photos, not all. Fairly sure for rows whose counts
    agree (about 9 in 10 photos placed right in the check); unreliable where
    `photo_mismatch` is true. The cause of the remaining misses is unknown (photos reordered
    on iNat since the reference was embedded is one possibility).

**`/record/{key}`.** 404 for a key with no row (no answer, an error answer, or a label other
than A / B). `specimens` is Vision's top-level list.

**Views.** Checked on PUT: keys like `inat_123` / `mo_123`, each an object of photo-index
strings (`"0"`–`"999"`) → a string of at most 200 characters. PUT replaces the file and
answers what was stored; POST merges a patch under the file lock (same checks, but a value
may be null, which removes that tag; a record left with no tags is dropped), so two pages
tagging the same run don't undo each other. The page keeps unsaved tags in one save queue
per run, across visits to the tab: one POST at a time, a failed patch merged back under
newer edits, and the browser backup (`vc.views.<run>`) cleared only when nothing is unsent.
A visit lays over the views.json it read the patches still unsent, and those the server took
after it began reading (its read may have come first); patches taken before that are in
what it read.

**Notes.** `PUT {"text"}` → `{"text", "saved"}`; `saved` is the file's time (UTC ISO);
`GET` before any save → `{"text": "", "saved": null}`. `POST …/notes/pin` adds one line
(at most 2000 characters) at the end of the `## Pinned records` section (before the next
`#`/`##` heading; `###` and deeper are part of it), or adds the heading and line at the
end of the file if the section is missing, under the file lock; a key already in the notes is not pinned again (`already: true`). `POST …/notes/append`
adds the text after a blank line under the lock (not empty, at most 200000 characters).
The Notes page always sends `base`; on a 409, if the server's text is the base plus
inserted lines (pins, summaries), it puts those lines into the user's text where they
were and saves again; otherwise it keeps the user's text, adds the server's lines it lacks
at the end, and says so. A 409 whose text is what the page sent (a twin of the save landed
first) or the page's very text is taken as saved, not rebased. The keepalive save on closing
the page can't answer a 409, so it sends `merge: true` with `gone`: the lines of the last
saved text, of a save still out and of earlier closing saves that the page's text no longer
has. The server keeps the page's text and adds at the end what was put in notes.md
meanwhile. It compares lines by their text, so an added line that repeats one the page
already has (or dropped) is not added again. Sending those lines and not the texts keeps the body near the size of the notes
(a keepalive request carries 64 KiB at most). Over 60,000 bytes the longest `gone` lines are
left out until the body fits, never `merge`: such a line, one the user had deleted, comes
back at the end of the notes, and nobody else's line is lost. Notes whose text alone is over
the browser's limit are not sent at all. If the user then stays on the page (the browser
asks), its next save is refused with what the closing save left; the page keeps the texts of
its closing saves (`closingTexts`) and rebases from them first, so its own lines are not put
in twice. A save's answer retires only the closing saves sent before that save was.

**Quiz.** `id` is `YYYYMMDD-HHMMSS-xxxxxx` (local time plus random hex), made by the page
when the session begins, or by the server if absent; `saved` UTC ISO.
POST answers the stored session.

**Identify.**
- Photos are checked by their first bytes: JPEG, and also PNG and WebP (Vision takes them);
  each at most 25 MB (Vision's limit), 1–10 of them.
- `variant`: up to 80 characters of letters, digits, space and `- _ . : + = , ( )`.
  `params` optional, must be JSON when given, stored parsed. `thumb` optional, must start
  `data:image/` and be at most 40 KB (40,960 characters), else 400.
- Only the photos (renamed `photo0.jpg` …) and `top_k=10` go to Vision: no place, no date, no
  experiment name. 429 / 502 / 503 are retried, 3 tries in all, waiting `Retry-After`
  capped at 60 s.
- The response also carries `source_name`, `params` and `photos` (Vision's count). The thumb
  is stored but not echoed. `gate` is the verdict string or null. `max_similarity` is the
  best over top-level and per-photo specimens, 0.0 when there are none. `nearest` is Vision's
  whole top-level `specimens` list.

**Experiments.** Groups in first-seen order; a group's `source_name` is its first variant's.
`DELETE` → `{"deleted": n, "experiment"}`, 404 when there is none.

**Static files.** `/` → `index.html`; any other non-`/api` path → that file under
`gui/static/` (a leading `/static/` is also accepted); a folder serves its `index.html`.
`Cache-Control: no-store` on everything. Missing → 404 `text/plain`.

**Safety.** A request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` is refused
(403: DNS rebinding), and so is any non-GET with an `Origin` other than this server's or
`Sec-Fetch-Site: cross-site|same-site`: another site's page cannot spend the quota or write
the run folders. The server's log line is the client, time, request line and status only.

**CLI.** `vision_checker.py` gained `collect()`, `meta()`, `field_seeds()`, `append_seeds()`,
`NoSeeds`, `http_open()`, `VISION_LOCK`, `INAT_LOCK` and the `gui` command; `build_rows`
takes optional `meta` / `answer` loaders. `save()` and `seeds.tsv` are written atomically.
The four commands print as before (`report` checked byte for byte).

## Lab and quiz notes (from the lab / quiz author)

Files: `tabs/lab.js`, `tabs/quiz.js`, helpers in `lab/` (`pixels.js` pure pixel maths on
`{data, width, height}`, `edits.js` edit names, `summary.js` shifts and wording, `words.js`,
`canvas.js`, `dom.js`, `style.js`) and `quiz/` (`logic.js`, `markdown.js`, `style.js`).
Each tab injects one scoped `<style>` (`.lab-root` / `.quiz-root`) whose colours read the
shell's variables (`--ink`, `--panel`, `--panel-2`, `--line`, `--line-2`, `--a`, `--b`,
`--a-soft`, `--b-soft`, `--warn-*`, `--err-ink`, `--focus`) with fallbacks. Both tabs draw
their own lean bar (`.lab-lean` / `.quiz-lean`, not `.lean-bar`) because it also marks
where a shift started.

**Edit lab, what it sends.** One photo per call; `photos` is a JPEG re-encoded from a
canvas (long side ≤ 1024, quality 0.85). `experiment` = `x-` + the first 12 hex of the
file's SHA-256, so dropping the same file again reattaches it to its saved results.
`variant` names come from the edits (`original`, `grayscale`, `desat-50`, `darker-30`,
`lighter-30`, `blur-light|medium|heavy` = sigma 2/5/12 px at 1024, `pixelate-8`,
`crop-cap`, `hide-cap`, `cap-only`, `mushroom-only`, `background-only`; stacked steps
joined by `--`, e.g. `crop-cap--grayscale`), so the same edit on different photos has the
same name and the summary pools by name. A step on a region other than
mushroom/cap/gills/stem/base, or a name over 80 characters, gets `+` and 8 hex of a hash of
the ordered steps (e.g. `crop-ring+90575456`), so different edits never share a name. `params` = `{steps: [{op, …}], description,
regions: {name: {kind, bbox}}, sent_size, jpeg_quality, source_size}`; `thumb` ≤ 38 KB.
The page relies on `params` and `thumb` coming back in `GET …/experiments`, as the server
stores them. It passes `signal` to `ctx.api` so Cancel aborts the waiting request; a call
already with Vision may still finish and be saved on the server (the page says so).

**Edit lab, behaviour.** Calls go one at a time from a page-side queue that is kept per
run in the module, so it keeps sending when another tab is shown. A variant that has a
result is never queued again except by "Run again". A failed call stops the queue (Send
retries it). An experiment with any `self_match` is shown as not usable and left out of
the summary; a variant whose `gate` isn't `fungus` (or whose original's isn't),
including a missing verdict (null), is shown but not counted in shifts. Cancel also stops
an edit still being encoded: nothing is sent after Cancel. The queue sends nothing for an
experiment while its delete is pending. Shift = variant lean − original lean (latest result of each).
"Copy summary to notes" calls `POST …/notes/append` with a new
`## Edit lab summary, <UTC time>` section: it never replaces what is there.

**Quiz.** Only Vision reference records (`reference: true`) labelled A or B are quizzed.
With skip-seen on, setup waits for the saved sessions and won't start if they failed to
load; an After session starts only once the run's notes have loaded and are not empty.
Sessions are POSTed as `{id, who, phase: "before"|"after"|"practice", started,
finished, complete, species, planned, settings, split, answers: [{key, label, said:
"A"|"B"|"?", ms, vision: "A"|"B"|null, lean, photos}], score}`. The before / after /
practice split is per person and fixed: a record's pool is a hash of
`run|lowercased name|key` (40% before, 40% after, 20% practice), independent of the
filters, so Before and After never share a record and Practice never uses either; within
a pool the records are a seeded shuffle (balanced A/B by default). Records already shown
to that person in a saved session are skipped by default. Photos are `photo_list[].large`
(falling back to `medium`) with attribution only; name, place, date, observer and link
appear only in the end review. Vision's score on the same records is its call from the
row's `lean` (`> 0.5` = B, `< 0.5` = A, `0.5` = no call). History rescores from the stored
answers; before vs after per person shows counts, Wilson 95% ranges, Fisher's exact test
only when both sides have ≥ 10 records, and Vision's score on each set as a check that the
sets were equally hard.
