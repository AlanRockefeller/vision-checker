# vision-checker

Can MycoMap Vision tell two species apart from photos? A leave-one-out test through
Vision's public API, with season, region, observer and substrate checks from iNat's public
data. Needs a MycoMap Vision API token and Python 3 (standard library only, nothing to
install).

Not production code: one script, a folder per run, everything cached so a step can be re-run.

## How it works

`POST /api/v1/identify/inat/{id}` on a DNA-validated reference record answers with that
record (and its cross-post twins) left out of the reference set, from stored vectors, so
Vision reads nothing from iNat. With `use_place` and `use_date` off, the answer is from the
photos alone. A record is "right" when Vision gives its DNA name more confidence than the
other name.

The API has no list of reference records, so `collect` walks outward from a few seed
observations: every nearest specimen Vision lists under one of the two names is itself a
reference record, and is asked next.

## Getting a token

Vision's API takes a Vision service token (`vision_…`) from mycomap.org's API key manager,
sent as `Authorization: Bearer …`. Vision's API is documented in `docs/api.md` of
[BiodiverseLabs/mycomap-vision](https://github.com/BiodiverseLabs/mycomap-vision). Keep the
token outside the repository, for example:

```sh
mkdir -p ~/.config/vision-checker
install -m 600 /dev/null ~/.config/vision-checker/token   # then paste the token into it
```

## Use

```sh
export VISION_TOKEN=...        # or a file: --token-file (default ~/.config/vision-checker/token),
                               # bare or NAME=value

# 1. seeds: an iNat observation field, or write runs/<run>/seeds.tsv by hand
#    (tab-separated: source, id, label, tag; source is inat or mo)
./vision_checker.py seeds  my-run --inat-field "Pluteus cervinus group"

# 2. ask Vision (2-3 s a record; --limit 10 for a trial; --model v2 for the v2 beta)
./vision_checker.py collect my-run --species "Pluteus cervinus" "Pluteus exilis"
#    --rerun: ask again what was answered under an older answers_version (see below)

# 3. public iNat metadata (100 records a request, paced)
./vision_checker.py meta my-run

# 4. the report -> runs/my-run/report.md and rows.json (one line per record)
./vision_checker.py report my-run --split-lon -115 --b-months 11,12,1,2,3
```

Species names are Vision's labels as `GET /api/v1/taxon-counts` spells them (`collect`
prints how many records Vision holds for each). In the report A is the first name, B the
second. `--split-lon` splits east/west and the rest of the report covers `--focus` (default
west), the side where both occur. `--b-months` are the months B is expected, for the season
rule and the within-season rows. `--show-text` prints the notes that mention trees. `--trained-to YYYY-MM-DD` gives the
model's training cut-off when its card has none (v2's), kept in `run.json`.

**Models.** Vision serves v1 (the default) and the v2 beta, named by `GET /models` `id`.
A run asks one model, pinned in `run.json` when it is made (`collect --model`, or the GUI's
model menu); naming another on the same run is refused, and the GUI copies cached answers
between runs only of the same model. To compare v1 with v2, make two runs from the same
seeds. "Held" counts come from `taxon-counts`, which is always the default model's.

**Kept answers.** Vision keeps every by-observation answer (per model and options) until
someone sends `"rerun": true`, and hands the kept one back, however old. So v1 answers
from October still come back as they were, from before the 2026-11-29 changes to how
confidence is stated (a species on a single reference record capped at 0.49, chances
scaled by reference count). `collect --rerun` (the GUI's "rerun stale") asks again every
record whose cached answer is from another `answers_version` than the model's current one,
with `rerun` (a re-ask that fails keeps the old answer), and asks again any record whose
cached answer is an error. A token error (401/403) is never cached, so fixing the token is
enough without `--rerun`. `report` says how many scored seeds no specimen list names: those
keep their `seeds.tsv` label, so check that it is the DNA name. `answers_version` moves nightly or
sooner, so a rerun re-asks nearly every record. It replaces the run's answers in place: to
keep the old numbers (the `FINDINGS.md` runs), copy the run folder first or start a new run
from the same seeds. `collect` and the report say how many answers predate Vision's
2026-11-29 confidence changes.

## The GUI

A local web app over the same run folders, for looking at what Vision is looking at.

```sh
./vision_checker.py gui                 # or: python3 gui/server.py
# then open http://127.0.0.1:8765
./vision_checker.py gui --port 8800 --token-file ~/vision-token
```

The token comes from `$VISION_TOKEN` or the token file, as for the CLI, and stays on the
server: it is never sent to the browser, logged or written anywhere. The server listens on
127.0.0.1 only and refuses requests from other sites. Without a token it still shows the
cached runs; asking Vision is off. Vision is asked one call at a time, iNat at most once a
second. Photos are iNat's own, linked with their attribution, not downloaded. Standard
library only, no build step; `gui/CONTRACT.md` is the spec.

The tabs, and the question each answers:

- **Runs**: what runs are there, and how far has each got? Make a new comparison (species
  type-ahead from Vision's names), add seeds (pasted ids or iNat / MO links, an iNat
  observation field, or records other runs already know), and run `collect` and `meta` as
  jobs with a live log.
- **Report**: how well does Vision tell the two apart? `report.md`, interactive: score and
  AUC, what a call is worth, how far Vision leans, month found, where, observers, tree
  words, Vision's top name, coverage. Every filter is in the URL; most numbers open the
  gallery on those records.
- **Gallery**: what do the right and the wrong records look like? Cards with the photos and
  each photo's own lean; presets (sure A, sure B, the mistakes each way, on the fence) and
  a side-by-side compare. A card says when Vision's first name is neither species: the
  lean only compares the two. Open a record for all photos large, the top five, Vision's
  nearest reference records and the notes; pin it to the run's notes.
- **Views**: which photo carries the signal? Tag each photo (cap, gills, stem, base, side,
  habitat, cut, other) with one key, then see how well each view's per-photo lean separates
  the species.
- **Edit lab**: what in a photo moves Vision? Drop in your own photos, mark regions, and
  send the original and edited copies (grayscale, blur, crops, hiding the cap, …) to
  Vision; it shows how the lean shifts, per photo and pooled across photos, and can copy a
  summary to the notes.
- **Quiz**: can a person tell them apart from the photos, and does reading the notes help?
  Before, After and Practice sessions on separate records per person, scored against the
  DNA, with Vision's score on the same records alongside.
- **Notes**: what have we learned? Markdown, saved as you type, with the pinned records
  listed as links.

Files the GUI adds to a run folder: `views.json` (photo tags), `notes.md`, `quiz.json`
(quiz sessions) and `experiments.json` (edit-lab results, with small thumbnails of your
photos; git-ignored). `gui/.cache/` holds Vision's species list for an hour.

Tests: `python3 -m unittest discover -s tests` (the server, against fakes; no network).

Limits of the GUI:

- **Per-photo answers are matched to iNat's photos by Vision's `photos_shown`** where it
  gives it (answers since 2026-11-24; a CC or public-domain photo's URL, in `per_photo`'s
  order), by iNat photo id. Older answers, and photos under other licences, are matched by
  position: about 9 times in 10 right where the photo counts agree, unreliable where they
  differ (marked "photo count differs"). Re-asking with `--rerun` gets `photos_shown`.
- **The edit lab needs photos that are not in Vision's reference set.** A photo Vision
  already holds finds itself (best similarity 0.97 or more), so every edit looks like it
  does nothing; such an experiment is marked "not usable" and left out of the summary. Your
  own unsequenced finds are ideal.
- **The page's own timing has been checked by reading, not by use.** The fixes for leaving
  a tab mid-load, cancelling an edit-lab upload, and saves that overlap were traced by hand;
  every tab renders, but nobody has clicked through those cases. A Notes save that
  overlaps a pin or an edit-lab summary is merged rather than overwritten. The last save,
  sent as the page closes, is merged by the server: your text is kept whole, and a pin made
  in another browser tab in that last second is kept too, at the end of the notes rather
  than in its section. A browser sends at most 64 KiB that way: in notes near that size a
  long line you had just deleted can come back at the end, and larger notes lose what was
  typed in the last second before closing (the regular save runs 0.9 s after you stop
  typing).
- **Edit-lab results for custom regions saved before 2026-12-07** have older variant names
  and don't pool with new results for the same edit.
- **Some parts that talk to Vision have been tested only against fakes**: `collect` from
  the GUI, the species type-ahead and the edit lab's uploads. Checked live (2026-12-07):
  the status line's models, making a v2 run from the GUI's server, CLI `collect --model v2`
  and `rerun` on one record. The model menu and "rerun stale" box are only syntax-checked.

## What it can't show (read before quoting a number)

- **The records were probably trained on.** Leave-one-out removes a record from the
  reference set, not from the fine-tuned weights. The report counts records posted after the
  training snapshot; a clean test needs enough of those. v1 was trained to 2026-10-13; v2's
  card gives no date (Vision's source pairs its scores from 2026-11-22, v2's cut), so give
  it with `report --trained-to`.
- **Confidence is now scaled by reference depth** (since 2026-11-29, both models): a
  species with one reference record reads at most 0.49, and bands of reference counts can
  be scaled by fitted factors. When A and B fall in different bands the lean moves with
  that, not only with the photos. Don't mix answers from before and after in one run.
- **Not every record is reached.** A record no other record lists as a nearest match is
  never found, and those are likely the odd-looking, harder ones. The report says how many
  of Vision's records were scored.
- **Place and date can't be switched on.** Vision ignores them for a reference record, so
  region and season are compared from iNat's data, not through Vision's prior.
- **Seeds should be reference records.** A seed that isn't one makes Vision read its photos
  from iNat and keep the answer (`collect` prints a note). It is left out of the tables.
- **Substrate is keyword matching** on notes and habitat fields; most hits name nearby
  trees, not the wood. Read the text.
- **Locations are iNat's public ones**, obscured where iNat obscures them. `inat_meta.json`
  holds them per record; keep the run folders private (`runs/` is git-ignored) and report regions only.

## Ideas for next time

- More than two names (a section, or a species against its whole genus).
- Reach the unreached records: take seeds from mycomap.org's list for the species.
- A fitted season + Vision model with cross-validation, instead of the fixed month rule.
- A never-trained-on set: records that turned green after the model's snapshot.
- v1 against v2 on the same records: two runs from one seed list, then one table. Not a
  fair race as it stands: v2 was trained on records up to 2026-11-22, v1 to 2026-10-13, so
  anything validated in between favours v2, and v2 has almost no records after its cut.

## Examples

`examples/` holds the output of three real runs (the reports only; the cached Vision answers
and iNat metadata stay out of the repo):

- [`pluteus-cervinus-exilis/`](examples/pluteus-cervinus-exilis/) (2026-11-09): the question
  that started this. Its [`FINDINGS.md`](examples/pluteus-cervinus-exilis/FINDINGS.md) is
  the write-up; [`report.md`](examples/pluteus-cervinus-exilis/report.md) is the full report
  (`report pluteus-cervinus-exilis --split-lon -115 --b-months 11,12,1,2,3`).
- [`pluteus-cervinus-hongoi/`](examples/pluteus-cervinus-hongoi/) (2026-11-10): the
  eastern look-alike, [`FINDINGS.md`](examples/pluteus-cervinus-hongoi/FINDINGS.md) and
  [`report.md`](examples/pluteus-cervinus-hongoi/report.md)
  (`report pluteus-cervinus-hongoi --split-lon -115 --focus east --b-months 6,7,8,9`).
- [`amygdalinus-neoboletus-ca01/`](examples/amygdalinus-neoboletus-ca01/) (2026-12-07):
  *Suillellus amygdalinus* against the provisional *Neoboletus* sp. 'CA01',
  [`report.md`](examples/amygdalinus-neoboletus-ca01/report.md).

Each also has its `seeds.tsv` and `run.json` (the model card the answers came from). To
rebuild one, copy its `seeds.tsv` into `runs/<name>/` and run steps 2-4.

Your own runs go in `runs/`, which git ignores: they hold iNat locations and notes.

## License

MIT; see [LICENSE](LICENSE).
