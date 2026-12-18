// The quiz: can a person tell the two species apart from the photos of DNA-validated
// records, and does reading the run's notes help?
import { h, clear, injectStyle, leanBar, fmtDate, lsGet, lsSet } from "../lab/dom.js";
import { QUIZ_CSS } from "../quiz/style.js";
import { renderMarkdown } from "../quiz/markdown.js";
import { eligible, pickRecords, poolOf, scoreAnswers, visionCall, historyByPerson, fisherExact, shownPhotos, normWho, SPLIT } from "../quiz/logic.js";
import { shortName, epithet, leanWords, pctStr, plural, wilson } from "../lab/words.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PHASES = {
  before: { title: "Before", text: "No teaching yet. No feedback until the end." },
  after: { title: "After", text: "Taken once you have read the run's notes (shown before you start). No feedback until the end. Different records from your Before." },
  practice: { title: "Practice", text: "See the answer and what Vision said after each one. Never uses records kept for your Before and After." },
};
const REGIONS = {
  any: { label: "Anywhere", f: {} },
  east: { label: "East of 115°W", f: { lonMin: -115 } },
  west: { label: "West of 115°W", f: { lonMax: -115 } },
  custom: { label: "Custom box…", f: null },
};

let view = null;
const sessionsByRun = new Map();   // a quiz in progress survives a tab switch
const savedByRun = new Map();      // run -> sessions this page saved: every mount's history has them, even one whose GET raced the POST
const withSaved = (run, list) => { for (const x of savedByRun.get(run) || []) if (!list.some((y) => y.id === x.id)) list.push(x); return list; };

function settingsKey(run) { return `vc-quiz-settings:${run}`; }

function defaultSettings(run) {
  const saved = lsGet(settingsKey(run), null) || {};
  return {
    who: lsGet("vc-quiz-who", ""), phase: "before", n: 20, balanced: true, allowCant: true, skipSeen: true,
    region: "any", lonMin: "", lonMax: "", latMin: "", latMax: "", months: [], minPhotos: 1,
    ...saved,
  };
}

function filterOf(s) {
  const base = s.region === "custom"
    ? { lonMin: s.lonMin, lonMax: s.lonMax, latMin: s.latMin, latMax: s.latMax }
    : { ...(REGIONS[s.region] || REGIONS.any).f };
  return { ...base, months: s.months, minPhotos: Number(s.minPhotos) || 1 };
}

// ------------------------------------------------------------------ mount

async function mount(el, ctx) {
  injectStyle("quiz-style", QUIZ_CSS);
  view = { el, ctx, rows: null, error: null, mode: "setup", settings: defaultSettings(ctx.run), sessions: null, notes: null,
    species: ctx.species && ctx.species[0] ? ctx.species : ["species A", "species B"] };
  clear(el);
  view.root = h("div", { class: "quiz-root" });
  el.append(view.root);
  const cur = sessionsByRun.get(ctx.run);
  if (cur && !cur.saved) { view.session = cur; view.mode = cur.done ? "end" : "run"; }
  render();
  const me = view;
  try {
    const data = await ctx.rows();
    if (view !== me) return;
    view.rows = (data && data.rows) || [];
    if (data && Array.isArray(data.species) && data.species[0]) view.species = data.species;
    view.byKey = new Map(view.rows.map((r) => [r.key, r]));
  } catch (e) {
    if (view !== me) return;
    view.error = e.message || String(e);
  }
  loadSessions(me).then(() => { if (view === me && (view.mode === "setup" || view.mode === "history")) render(); });
  render();
}

// Loaders write into the view that asked (v), never into a newer mount's.
async function loadSessions(v = view) {
  try {
    const list = await v.ctx.api(`/runs/${encodeURIComponent(v.ctx.run)}/quiz`);
    v.sessions = withSaved(v.ctx.run, Array.isArray(list) ? list : []);
    v.sessionsError = null;
  } catch (e) {
    v.sessions = withSaved(v.ctx.run, v.sessions || []);
    v.sessionsError = e.message || String(e);
  }
}

async function loadNotes(v = view) {
  try {
    const n = await v.ctx.api(`/runs/${encodeURIComponent(v.ctx.run)}/notes`);
    v.notes = (n && n.text) || "";
    v.notesSaved = n && n.saved;
    v.notesError = null;
  } catch (e) {
    v.notes = "";
    v.notesError = e.message || String(e);
  }
}

async function showHistory() {
  const v = view;
  v.mode = "history"; render();
  await loadSessions(v);
  if (view === v) render();
}

// A finished session that didn't save is lost when replaced: ask first.
function dropUnsavedOk() {
  const s = sessionsByRun.get(view.ctx.run);
  return !s || s.saved || !s.answers.length
    || confirm(`Your ${PHASES[s.phase].title} quiz (${plural(s.answers.length, "answer")}) is not saved. Discard it?`);
}

function render() {
  if (!view) return;
  const root = clear(view.root);
  const [A, B] = view.species;
  if (view.mode !== "run") {
    root.append(h("div", { class: "quiz-nav" },
      h("h2", { style: { margin: "0 12px 0 0" } }, "Quiz: ", h("span", { class: "sp-a" }, shortName(A)), " or ", h("span", { class: "sp-b" }, shortName(B)), "?"),
      h("button", { class: `btn${view.mode === "setup" || view.mode === "notes" || view.mode === "end" ? " on" : ""}`, onclick: () => { view.mode = "setup"; render(); } }, "Take the quiz"),
      h("button", { class: `btn${view.mode === "history" ? " on" : ""}`, onclick: showHistory }, "History")));
  }
  if (view.error) { root.append(h("div", { class: "card warn" }, `Couldn't load the run's records: ${view.error}`)); return; }
  if (!view.rows && view.mode !== "run") { root.append(h("div", { class: "card muted" }, "Loading the run's records…")); return; }
  ({ setup: renderSetup, notes: renderNotesGate, run: renderRun, end: renderEnd, history: renderHistory })[view.mode]();
}

// ------------------------------------------------------------------ setup

function seenKeys(who) {
  const w = normWho(who);
  return new Set((view.sessions || []).filter((s) => normWho(s.who) === w).flatMap((s) => (s.answers || []).map((a) => a.key)));
}

function plan() {
  const s = view.settings;
  const pool = eligible(view.rows, filterOf(s));
  const exclude = s.skipSeen ? seenKeys(s.who) : new Set();
  const noHistory = s.skipSeen && (view.sessions == null || view.sessionsError);   // can't skip what we can't see
  const pick = s.who.trim() && !noHistory ? pickRecords(pool, { run: view.ctx.run, who: s.who, phase: s.phase, n: Math.max(2, Number(s.n) || 20), balanced: s.balanced, exclude }) : null;
  return { pool, pick, excludeN: exclude.size, noHistory };
}

function renderSetup() {
  const s = view.settings, [A, B] = view.species;
  const save = () => { lsSet(settingsKey(view.ctx.run), { ...s, who: undefined }); lsSet("vc-quiz-who", s.who); };
  const upd = (k, v, rerender = true) => { s[k] = v; save(); if (rerender) render(); else updateCounts(); };
  const all = view.rows.filter((r) => r.reference && (r.label === "A" || r.label === "B"));
  const noPhotos = all.filter((r) => !shownPhotos(r).length).length;

  const who = h("input", { type: "text", value: s.who, placeholder: "name or initials", size: 18, "aria-label": "who is taking it",
    oninput: (e) => upd("who", e.target.value, false) });
  const phase = h("div", { class: "quiz-phase" }, Object.entries(PHASES).map(([k, p]) =>
    h("label", { class: s.phase === k ? "on" : "" },
      h("input", { type: "radio", name: "quiz-phase", value: k, checked: s.phase === k, onchange: () => upd("phase", k) }),
      h("span", {}, h("b", {}, p.title), h("br"), h("span", { class: "muted" }, p.text)))));
  const regionSel = h("select", { onchange: (e) => upd("region", e.target.value) },
    Object.entries(REGIONS).map(([k, r]) => h("option", { value: k, selected: s.region === k }, r.label)));
  const box = s.region === "custom" ? h("div", { class: "quiz-field" },
    ["lonMin", "lonMax", "latMin", "latMax"].map((k) => h("label", { style: { marginRight: "8px" } },
      { lonMin: "lon ≥ ", lonMax: "lon ≤ ", latMin: "lat ≥ ", latMax: "lat ≤ " }[k],
      h("input", { type: "number", step: "0.5", value: s[k], style: { width: "6em" }, oninput: (e) => upd(k, e.target.value, false) })))) : null;
  const months = h("div", { class: "quiz-months" }, MONTHS.map((m, i) => {
    const on = s.months.includes(i + 1);
    return h("button", { class: `btn${on ? " on" : ""}`, "aria-pressed": String(on), onclick: () => {
      upd("months", on ? s.months.filter((x) => x !== i + 1) : [...s.months, i + 1].sort((a, b) => a - b));
    } }, m);
  }), h("button", { class: `btn${s.months.length ? "" : " on"}`, "aria-pressed": String(!s.months.length), onclick: () => upd("months", []) }, "any month"));

  view.counts = h("div", { class: "quiz-counts" });
  view.startBtn = h("button", { class: "btn primary", onclick: start }, "Start");

  view.root.append(h("div", { class: "card" },
    h("p", { class: "muted", style: { marginTop: 0 } },
      `Photos of DNA-validated reference records of this run. No name, place, date or link is shown until you have answered, and Vision's lean is never shown before your answer. `,
      `Choose `, h("span", { class: "sp-a" }, shortName(A)), ` or `, h("span", { class: "sp-b" }, shortName(B)), ` for each.`),
    h("div", { class: "quiz-grid" },
      h("div", {},
        h("div", { class: "quiz-field" }, h("span", { class: "quiz-label" }, "Who is taking it"), who,
          h("div", { class: "muted", style: { fontSize: "12px" } }, "Your before, after and practice records are fixed by this name, so use the same one each time.")),
        h("div", { class: "quiz-field" }, h("span", { class: "quiz-label" }, "Phase"), phase)),
      h("div", {},
        h("div", { class: "quiz-field" }, h("span", { class: "quiz-label" }, "How many records"),
          h("input", { type: "number", min: 2, max: 200, value: s.n, style: { width: "6em" }, oninput: (e) => upd("n", Number(e.target.value), false) }),
          h("label", { style: { marginLeft: "12px" } }, h("input", { type: "checkbox", checked: s.balanced, onchange: (e) => upd("balanced", e.target.checked) }), " half of each species")),
        h("div", { class: "quiz-field" }, h("span", { class: "quiz-label" }, "Where"), regionSel, box,
          h("div", { class: "muted", style: { fontSize: "12px" } }, "Restrict to where both species occur: elsewhere the region alone would give the answer and the quiz would be too easy. Records without a public place are left out when a region is set.")),
        h("div", { class: "quiz-field" }, h("span", { class: "quiz-label" }, "Months observed"), months),
        h("div", { class: "quiz-field" }, h("span", { class: "quiz-label" }, "Photos"),
          "at least ", h("input", { type: "number", min: 1, max: 20, value: s.minPhotos, style: { width: "4em" }, oninput: (e) => upd("minPhotos", Number(e.target.value), false) }), " per record"),
        h("div", { class: "quiz-field" },
          h("label", {}, h("input", { type: "checkbox", checked: s.allowCant, onchange: (e) => upd("allowCant", e.target.checked, false) }), " offer \"can't tell\" (counts as not right)"), h("br"),
          h("label", {}, h("input", { type: "checkbox", checked: s.skipSeen, onchange: (e) => upd("skipSeen", e.target.checked, false) }), " skip records this person has already been shown")))),
    noPhotos ? h("p", { class: "muted", style: { fontSize: "12px" } }, `${plural(noPhotos, "record")} without photos the page can show (e.g. Mushroom Observer records) are never used.`) : null,
    view.counts,
    h("div", { class: "quiz-row", style: { marginTop: "8px" } }, view.startBtn)));
  updateCounts();
}

function updateCounts() {
  if (!view.counts) return;
  const s = view.settings, [A, B] = view.species;
  const { pool, pick, excludeN, noHistory } = plan();
  const nA = pool.filter((r) => r.label === "A").length, nB = pool.length - nA;
  const parts = [h("div", {}, "Eligible: ", h("span", { class: "sp-a" }, shortName(A)), ` ${nA}, `, h("span", { class: "sp-b" }, shortName(B)), ` ${nB}.`)];
  if (pick) {
    const cA = pick.records.filter((r) => r.label === "A").length, cB = pick.records.length - cA;
    parts.push(h("div", {}, `In ${s.who.trim()}'s ${PHASES[s.phase].title.toLowerCase()} pool (${Math.round(SPLIT[s.phase] * 100)}% of the records, fixed by name)`,
      s.skipSeen && excludeN ? `, not yet shown` : "", `: ${pick.available.A} + ${pick.available.B}. This quiz: `,
      h("b", {}, `${cA} `, h("span", { class: "sp-a" }, epithet(A)), ` + ${cB} `, h("span", { class: "sp-b" }, epithet(B))), "."));
    if (pick.short) parts.push(h("div", { class: "warn", style: { marginTop: "4px" } }, `Fewer records than asked for${s.balanced ? " (kept balanced where possible)" : ""}. Widen the filters or ask for fewer.`));
    if (Math.min(nA, nB) < 5) parts.push(h("div", { class: "warn", style: { marginTop: "4px" } }, "One species has almost no records under these filters: the quiz would mostly be one name."));
  } else if (noHistory && s.who.trim()) {
    const v = view;
    parts.push(h("div", { class: view.sessionsError ? "warn" : "muted" }, view.sessionsError
      ? [`Couldn't load the saved sessions, so the records already shown can't be skipped: ${view.sessionsError} `,
        h("button", { class: "btn", onclick: async () => { await loadSessions(v); if (view === v) render(); } }, "Try again")]
      : "Loading the saved sessions…"));
  } else {
    parts.push(h("div", { class: "muted" }, "Enter a name to see which records you would get."));
  }
  clear(view.counts).append(...parts);
  if (view.startBtn) view.startBtn.disabled = !pick || !pick.records.length;
}

async function start() {
  const s = view.settings;
  const { pick } = plan();
  if (!pick || !pick.records.length || !dropUnsavedOk()) return;
  view.pending = { records: pick.records.map((r) => r.key), settings: { ...s, filter: filterOf(s) } };
  if (s.phase === "after") {
    view.mode = "notes";
    const v = view;
    if (v.notes == null || v.notesError) { v.notes = null; render(); await loadNotes(v); }
    if (view === v) render();
    return;
  }
  begin();
}

function begin() {
  const p = view.pending, s = p.settings;
  const t = new Date(), p2 = (x) => String(x).padStart(2, "0");
  const hex = [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sess = {
    id: `${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}-${p2(t.getHours())}${p2(t.getMinutes())}${p2(t.getSeconds())}-${hex}`,   // the server dedupes retries on it
    run: view.ctx.run, species: view.species, who: s.who.trim(), phase: s.phase,
    started: new Date().toISOString(), keys: p.records, i: 0, photo: 0, answers: [], fb: null,
    allowCant: s.allowCant, settings: { n: s.n, balanced: s.balanced, filter: s.filter, skipSeen: s.skipSeen, allowCant: s.allowCant },
    shownAt: performance.now(), done: false, saved: false,
  };
  sessionsByRun.set(view.ctx.run, sess);
  view.session = sess;
  view.mode = "run";
  render();
}

// ------------------------------------------------------------------ after: notes

function renderNotesGate() {
  const text = view.notes;
  const content = view.notesError ? null : text == null ? h("p", { class: "muted" }, "Loading the notes…")
    : !text.trim() ? h("div", { class: "warn" }, "This run has no notes yet, so there is nothing to teach from. Write them in the Notes tab first, or take a Before or Practice quiz.")
    : (() => { const d = h("div", { class: "quiz-notes" }); d.innerHTML = renderMarkdown(text); return d; })();
  const ok = h("input", { type: "checkbox", id: "quiz-read" });
  const ready = text != null && !!text.trim() && !view.notesError;   // only after the notes are shown
  ok.disabled = !ready;
  const go = h("button", { class: "btn primary", disabled: true, onclick: () => { if (ready) begin(); } }, "Start the After quiz");
  ok.addEventListener("change", () => { go.disabled = !ok.checked || !ready; });
  view.root.append(h("div", { class: "card" },
    h("h3", {}, "Read this first: the run's notes"),
    h("p", { class: "muted" }, "This is the teaching material for the After quiz. Take your time. The notes are not shown during the quiz.",
      view.notesSaved ? ` Last saved ${fmtDate(view.notesSaved)}.` : ""),
    view.notesError ? h("div", { class: "warn" }, `Couldn't load the notes: ${view.notesError}. Go back and start again to retry.`) : null,
    content,
    h("div", { style: { marginTop: "10px" } }, h("label", {}, ok, " I have read the notes"), " ", go,
      " ", h("button", { class: "btn", onclick: () => { view.mode = "setup"; render(); } }, "Back"))));
}

// ------------------------------------------------------------------ run

function curRow() {
  const s = view.session;
  return view.byKey ? view.byKey.get(s.keys[s.i]) : null;
}

function renderRun() {
  const s = view.session, [A, B] = view.species;
  if (!view.byKey) { view.root.append(h("div", { class: "card muted" }, "Loading the run's records…")); return; }
  const row = curRow();
  if (!row) { finish(); return; }
  const photos = shownPhotos(row);
  const ph = photos[Math.min(s.photo, photos.length - 1)];
  const main = h("div", { class: "quiz-main" });
  if (ph) {
    const img = h("img", { src: ph.large || ph.medium, alt: `photo ${s.photo + 1} of ${photos.length}`, decoding: "async" });
    img.addEventListener("error", () => {
      if (ph.large && img.src !== ph.medium && ph.medium) img.src = ph.medium;
      else clear(main).append(h("div", { class: "quiz-err" }, "This photo didn't load."));
    });
    main.append(img);
  }
  const strip = photos.length > 1 ? h("div", { class: "quiz-strip" }, photos.map((p, i) =>
    h("button", { class: i === s.photo ? "sel" : "", title: `photo ${i + 1}`, "aria-label": `show photo ${i + 1}`,
      onclick: () => { s.photo = i; render(); } },
      h("img", { src: p.medium || p.large, alt: "", loading: "lazy" }), i < 9 ? h("kbd", {}, String(i + 1)) : null))) : null;
  const fb = s.fb;
  const answerBtns = h("div", { class: "quiz-answer" },
    h("button", { class: "btn a", disabled: !!fb, onclick: () => answer("A") }, h("kbd", {}, "A"), " ", h("i", {}, shortName(A))),
    s.allowCant ? h("button", { class: "btn cant", disabled: !!fb, onclick: () => answer("?") }, h("kbd", {}, "C"), " can't tell") : null,
    h("button", { class: "btn b", disabled: !!fb, onclick: () => answer("B") }, h("i", {}, shortName(B)), " ", h("kbd", {}, "B")));
  const top = h("div", { class: "quiz-top" },
    h("b", {}, `${s.i + 1} of ${s.keys.length}`),
    h("span", { class: "chip" }, PHASES[s.phase].title), h("span", { class: "muted" }, s.who),
    h("div", { class: "quiz-progress" }, h("span", { style: { width: `${(s.i / s.keys.length) * 100}%` } })),
    h("span", { class: "muted" }, plural(photos.length, "photo")),
    h("button", { class: "btn", onclick: endEarly }, "End now"));
  const stage = h("div", { class: "quiz-stage" }, top, main,
    h("div", { class: "quiz-attr" }, ph && ph.attribution ? ph.attribution : ph && ph.license ? ph.license : ""),
    strip, fb ? feedback(row, fb) : answerBtns,
    h("div", { class: "quiz-keys" }, fb ? h("span", {}, h("kbd", {}, "Enter"), " next") : h("span", {},
      h("kbd", {}, "A"), " or ", h("kbd", {}, "←"), ` ${epithet(A)} · `, h("kbd", {}, "B"), " or ", h("kbd", {}, "→"), ` ${epithet(B)}`,
      s.allowCant ? h("span", {}, " · ", h("kbd", {}, "C"), " can't tell") : null,
      photos.length > 1 ? h("span", {}, " · ", h("kbd", {}, "1"), "–", h("kbd", {}, String(Math.min(9, photos.length))), " photos") : null)));
  view.root.append(h("div", { class: "card" }, stage));
  preloadNext();
}

function preloadNext() {
  const s = view.session;
  const next = view.byKey.get(s.keys[s.i + 1]);
  if (!next) return;
  const p = shownPhotos(next)[0];
  if (p) { const im = new Image(); im.src = p.large || p.medium; }
}

function feedback(row, fb) {
  const sp = view.species;
  const truth = row.label === "A" ? sp[0] : sp[1];
  const right = fb.said === row.label;
  const v = visionCall(row);
  return h("div", { class: `quiz-fb ${right ? "right" : "wrong"}` },
    h("div", { class: "quiz-verdict" }, right ? "Right: " : fb.said === "?" ? "It is " : "Not this one: it is ",
      h("span", { class: row.label === "A" ? "sp-a" : "sp-b" }, truth), " (DNA)."),
    h("div", {}, "Vision (photos alone, this record left out of its reference): ",
      leanBar(row.lean, { prefix: "quiz", width: 140 }), " ", h("b", {}, leanWords(row.lean, sp, row.p_a, row.p_b)),
      v ? (v === row.label ? h("span", { class: "quiz-ok" }, " · right") : h("span", { class: "quiz-no" }, " · wrong")) : h("span", { class: "muted" }, " · no call")),
    h("div", { style: { marginTop: "6px" } }, h("button", { class: "btn primary", onclick: next }, "Next ", h("kbd", {}, "Enter"))));
}

function answer(said) {
  const s = view.session;
  if (s.fb || s.done) return;
  const row = curRow();
  if (!row) return;
  const ms = Math.round(performance.now() - s.shownAt);
  s.answers.push({ key: row.key, label: row.label, said, ms, vision: visionCall(row), lean: row.lean, photos: shownPhotos(row).length });
  if (s.phase === "practice") { s.fb = { said }; render(); return; }
  next();
}

function next() {
  const s = view.session;
  s.fb = null; s.i++; s.photo = 0; s.shownAt = performance.now();
  if (s.i >= s.keys.length) { finish(); return; }
  render();
}

function endEarly() {
  const s = view.session;
  if (s.answers.length && !confirm(`End now and save the ${plural(s.answers.length, "answer")} so far (marked incomplete)?`)) return;
  if (!s.answers.length) { sessionsByRun.delete(view.ctx.run); view.session = null; view.mode = "setup"; render(); return; }
  finish(true);
}

async function finish(early = false) {
  const s = view.session;
  s.done = true; s.complete = !early && s.answers.length === s.keys.length;
  s.finished = s.finished || new Date().toISOString();
  view.mode = "end";
  render();
  if (!s.saved && !s.saving) await saveSession();
}

async function saveSession() {
  const v = view, s = v.session;
  s.saving = true; s.saveError = null; render();
  const sc = scoreAnswers(s.answers, null);
  const body = {
    id: s.id, who: s.who, phase: s.phase, started: s.started, finished: s.finished, complete: s.complete,
    species: s.species, planned: s.keys.length, settings: s.settings,
    split: `pool by hash of run|person|record: before ${SPLIT.before}, after ${SPLIT.after}, practice ${SPLIT.practice}`,
    answers: s.answers,
    score: { n: sc.n, right: sc.right, cant: sc.cant, balanced: sc.balanced, vision_right: sc.vision.right, vision_balanced: sc.vision.balanced },
  };
  try {
    const res = await v.ctx.api(`/runs/${encodeURIComponent(s.run)}/quiz`, { method: "POST", body });
    s.saved = true; s.savedId = res && res.id;
    if (sessionsByRun.get(s.run) === s) sessionsByRun.delete(s.run);   // not a newer quiz begun while this one was saving
    if (!savedByRun.has(s.run)) savedByRun.set(s.run, []);
    savedByRun.get(s.run).push({ ...body, id: s.savedId });
    for (const w of new Set([v, view])) if (w && w.sessions && w.ctx.run === s.run) withSaved(s.run, w.sessions);
    if (view && view !== v && view.ctx.run === s.run && (view.mode === "setup" || view.mode === "history")) render();
  } catch (e) {
    s.saveError = e.message || String(e);
  } finally {
    s.saving = false;
    if (view === v || (view && view.session === s)) render();   // a reopened mount shows this same session
  }
}

// ------------------------------------------------------------------ end

function renderEnd() {
  const s = view.session;
  if (!s) { view.mode = "setup"; render(); return; }
  const sp = view.species, [A, B] = sp;
  const sc = scoreAnswers(s.answers, view.byKey);
  const save = s.saving ? h("span", { class: "muted" }, "Saving…")
    : s.saved ? h("span", { class: "muted" }, "Saved.")
    : h("span", { class: "warn" }, `Not saved: ${s.saveError || "?"} `, h("button", { class: "btn", onclick: saveSession }, "Try again"));
  const per = (l) => sc.per[l];
  const pA = per("A"), pB = per("B");
  view.root.append(h("div", { class: "card" },
    h("div", { class: "quiz-top" }, h("h3", { style: { margin: 0 } }, `${PHASES[s.phase].title} quiz, ${s.who}`),
      h("span", { class: "muted" }, fmtDate(s.finished)), s.complete ? null : h("span", { class: "chip" }, "incomplete"), h("span", { style: { flex: 1 } }), save),
    h("div", { class: "quiz-score", style: { marginTop: "8px" } },
      h("div", {}, h("div", { class: "muted" }, "You"), h("div", { class: "quiz-big" }, `${sc.right} of ${sc.n}`),
        h("div", {}, `${pctStr(sc.right, sc.n)} right; balanced ${sc.balanced != null ? Math.round(sc.balanced * 100) + "%" : "—"}`),
        sc.cant ? h("div", { class: "muted" }, `${sc.cant} "can't tell" (counted as not right)`) : null),
      h("div", {}, h("div", { class: "muted" }, "Vision on these same records"), h("div", { class: "quiz-big" }, `${sc.vision.right} of ${sc.n}`),
        h("div", {}, `${pctStr(sc.vision.right, sc.n)} right; balanced ${sc.vision.balanced != null ? Math.round(sc.vision.balanced * 100) + "%" : "—"}`),
        sc.vision.none ? h("div", { class: "muted" }, `${sc.vision.none} with no lean either way`) : null),
      h("div", {}, h("div", { class: "muted" }, "By species (you · Vision)"),
        h("div", {}, h("span", { class: "sp-a" }, shortName(A)), `: ${pA.right} of ${pA.n} · ${pA.vRight} of ${pA.n}`),
        h("div", {}, h("span", { class: "sp-b" }, shortName(B)), `: ${pB.right} of ${pB.n} · ${pB.vRight} of ${pB.n}`),
        h("div", { class: "muted" }, `You agreed with Vision on ${sc.agree} of ${sc.n}.`))),
    h("p", { class: "muted", style: { fontSize: "12px" } },
      `"You ${sc.right} of ${sc.n}, Vision ${sc.vision.right} of ${sc.n} on these same records." `,
      sc.n < 20 ? `With ${sc.n} records, a few lucky or unlucky calls move these numbers a lot. ` : "",
      "Vision's calls are its leave-one-out answers from the run (photos alone). Those records were probably in its training, so its score here is likely optimistic."),
    h("div", { class: "quiz-row" },
      h("button", { class: "btn primary", onclick: () => { if (!dropUnsavedOk()) return; view.session = null; sessionsByRun.delete(view.ctx.run); view.mode = "setup"; render(); } }, "Another quiz"),
      " ", h("button", { class: "btn", onclick: showHistory }, "History"))));
  view.root.append(h("div", { class: "card" }, h("h3", {}, "Each record"), reviewTable(s.answers)));
}

function reviewTable(answers) {
  const sp = view.species;
  const name = (l) => l === "A" ? h("span", { class: "sp-a" }, shortName(sp[0])) : l === "B" ? h("span", { class: "sp-b" }, shortName(sp[1])) : h("span", { class: "muted" }, "can't tell");
  return h("div", { style: { overflowX: "auto" } }, h("table", { class: "table quiz-review" },
    h("thead", {}, h("tr", {}, ["", "#", "DNA says", "You said", "Vision", "Time", "Place", "Date", "Observer", ""].map((t) => h("th", { class: t === "#" || t === "Time" ? "num" : null }, t)))),
    h("tbody", {}, answers.map((a, i) => {
      const row = view.byKey && view.byKey.get(a.key);
      const ph = row ? shownPhotos(row)[0] : null;
      const lean = row ? row.lean : a.lean;
      const v = row ? visionCall(row) : a.vision;
      return h("tr", {},
        h("td", {}, ph ? h("img", { src: ph.medium || ph.large, alt: "", loading: "lazy", title: ph.attribution || "" }) : null),
        h("td", { class: "num" }, i + 1),
        h("td", {}, name(a.label)),
        h("td", {}, name(a.said), " ", a.said === a.label ? h("span", { class: "quiz-ok" }, "✓") : h("span", { class: "quiz-no" }, a.said === "?" ? "–" : "✗")),
        h("td", {}, lean != null ? leanBar(lean, { prefix: "quiz", width: 90 }) : null, " ",
          h("span", { style: { fontSize: "12px" } }, lean != null ? leanWords(lean, sp, row && row.p_a, row && row.p_b) : "—"),
          v ? (v === a.label ? h("span", { class: "quiz-ok" }, " ✓") : h("span", { class: "quiz-no" }, " ✗")) : null),
        h("td", { class: "num muted" }, a.ms != null ? `${(a.ms / 1000).toFixed(1)} s` : ""),
        h("td", { class: "muted", style: { fontSize: "12px", maxWidth: "22ch" } }, row ? row.place || "" : ""),
        h("td", { class: "muted", style: { fontSize: "12px", whiteSpace: "nowrap" } }, row ? row.observed_on || (row.month ? `${MONTHS[row.month - 1]} ${row.year || ""}` : "") : ""),
        h("td", { class: "muted", style: { fontSize: "12px" } }, row ? row.user || "" : ""),
        h("td", {}, row && row.url ? h("a", { href: row.url, target: "_blank", rel: "noopener noreferrer" }, "observation ↗") : h("span", { class: "muted" }, a.key)));
    }))));
}

// ------------------------------------------------------------------ history

function renderHistory() {
  if (view.sessions == null) { view.root.append(h("div", { class: "card muted" }, "Loading sessions…")); return; }
  if (view.sessionsError) view.root.append(h("div", { class: "card warn" }, `Couldn't load sessions: ${view.sessionsError}`));
  const people = historyByPerson(view.sessions);
  if (!people.length) { view.root.append(h("div", { class: "card muted" }, "No sessions saved yet.")); return; }
  // Re-score from the answers so Vision's column uses the current rows where they exist.
  const rescore = (answers) => scoreAnswers(answers, view.byKey);
  const all = { before: [], after: [] };
  for (const p of people) for (const ss of p.sessions) if (all[ss.phase]) all[ss.phase].push(...(ss.answers || []));
  if (people.length > 1 && all.before.length && all.after.length) {
    const b = rescore(all.before), a = rescore(all.after);
    view.root.append(h("div", { class: "card" }, h("h3", {}, "Everyone, pooled"),
      compareTable(b, a), verdict(b, a),
      h("p", { class: "muted", style: { fontSize: "12px" } }, "Pooled over people with different numbers of records, and over every Before and every After session each took; read the per-person cards below first.")));
  }
  for (const p of people) {
    const b = p.pooled.before ? rescore(p.sessions.filter((s) => s.phase === "before").flatMap((s) => s.answers || [])) : null;
    const a = p.pooled.after ? rescore(p.sessions.filter((s) => s.phase === "after").flatMap((s) => s.answers || [])) : null;
    const table = h("table", { class: "table" },
      h("thead", {}, h("tr", {}, ["When", "Phase", "Records", "Right", "Balanced", "Can't tell", "Vision on the same", ""].map((t, i) => h("th", { class: i >= 2 && i <= 6 ? "num" : null }, t)))),
      h("tbody", {}, p.sessions.slice().reverse().map((ss) => {
        const sc = rescore(ss.answers || []);
        return h("tr", {},
          h("td", {}, fmtDate(ss.started || ss.saved)),
          h("td", {}, PHASES[ss.phase] ? PHASES[ss.phase].title : ss.phase || "?"),
          h("td", { class: "num" }, sc.n),
          h("td", { class: "num" }, `${sc.right} (${pctStr(sc.right, sc.n)})`),
          h("td", { class: "num" }, sc.balanced != null ? `${Math.round(sc.balanced * 100)}%` : "—"),
          h("td", { class: "num" }, sc.cant || ""),
          h("td", { class: "num" }, `${sc.vision.right} (${pctStr(sc.vision.right, sc.n)})`),
          h("td", {}, ss.complete === false ? h("span", { class: "chip" }, "incomplete") : null,
            h("button", { class: "btn", style: { marginLeft: "4px" }, onclick: (e) => toggleReview(e, ss) }, "Review")));
      })));
    view.root.append(h("div", { class: "card quiz-person" },
      h("h3", {}, p.display, " ", h("span", { class: "muted", style: { fontWeight: 400 } }, `· ${plural(p.sessions.length, "session")}`)),
      b || a ? h("div", {}, compareTable(b, a), verdict(b, a)) : null,
      h("div", { style: { overflowX: "auto" } }, table)));
  }
}

function toggleReview(e, ss) {
  const tr = e.target.closest("tr");
  if (tr.nextSibling && tr.nextSibling.classList && tr.nextSibling.classList.contains("quiz-rev")) { tr.nextSibling.remove(); return; }
  const r = h("tr", { class: "quiz-rev" }, h("td", { colspan: 8 }, reviewTable(ss.answers || [])));
  tr.after(r);
}

function compareTable(b, a) {
  const cell = (sc) => {
    if (!sc) return [h("td", { class: "muted" }, "not taken"), h("td"), h("td")];
    const [lo, hi] = wilson(sc.right, sc.n);
    return [h("td", {}, h("b", {}, `${sc.right} of ${sc.n}`), ` (${pctStr(sc.right, sc.n)})`),
      h("td", { class: "muted" }, `95% range ${Math.round(lo * 100)}–${Math.round(hi * 100)}%`),
      h("td", {}, `Vision ${sc.vision.right} of ${sc.n} (${pctStr(sc.vision.right, sc.n)})`)];
  };
  return h("table", { class: "quiz-compare" }, h("tbody", {},
    h("tr", {}, h("td", {}, h("b", {}, "Before")), cell(b)),
    h("tr", {}, h("td", {}, h("b", {}, "After")), cell(a))));
}

function verdict(b, a) {
  if (!b || !a) return h("p", { class: "muted" }, !b ? "No Before quiz yet, so no comparison." : "No After quiz yet, so no comparison.");
  const lines = [];
  const pb = b.right / b.n, pa = a.right / a.n;
  if (b.n < 10 || a.n < 10) {
    lines.push(`Too few records to say whether the notes helped (${b.n} before, ${a.n} after).`);
  } else {
    const p = fisherExact(a.right, a.n - a.right, b.right, b.n - b.right);
    const diff = Math.round((pa - pb) * 100);
    if (Math.abs(diff) < 1) lines.push(`About the same before and after.`);
    else lines.push(`${diff > 0 ? "Better" : "Worse"} after by ${Math.abs(diff)} points${diff > 0 ? " (which includes any gain from simply having done the quiz before, not only from the notes)" : ""}.`);
    lines.push(p < 0.05 ? `A gap this size would rarely come by chance (Fisher's exact test p = ${p.toFixed(3)}).`
      : `A gap like this could easily be chance (Fisher's exact test p = ${p.toFixed(2)}); it would take more records to tell.`);
  }
  const vb = b.vision.right / b.n, va = a.vision.right / a.n;
  if (Math.abs(vb - va) >= 0.1) lines.push(`The two sets were not equally hard for Vision (${pctStr(b.vision.right, b.n)} vs ${pctStr(a.vision.right, a.n)}), so part of any difference may be the records, not the teaching.`);
  else lines.push(`Vision found the two sets about equally hard (${pctStr(b.vision.right, b.n)} vs ${pctStr(a.vision.right, a.n)}).`);
  return h("p", {}, lines.join(" "));
}

// ------------------------------------------------------------------ keys

function onKey(e) {
  if (!view || view.mode !== "run" || !view.session) return;
  if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const s = view.session;
  const k = e.key.toLowerCase();
  if (s.fb) {
    if (k === "enter" || k === " " || k === "arrowright") { e.preventDefault(); next(); }
    return;
  }
  if (k === "a" || k === "arrowleft") { e.preventDefault(); answer("A"); }
  else if (k === "b" || k === "arrowright") { e.preventDefault(); answer("B"); }
  else if ((k === "c" || k === "?" || k === "arrowdown") && s.allowCant) { e.preventDefault(); answer("?"); }
  else if (/^[1-9]$/.test(k)) {
    const row = curRow();
    const n = row ? shownPhotos(row).length : 0;
    if (+k <= n) { s.photo = +k - 1; render(); }
  }
}

export default {
  id: "quiz",
  title: "Quiz",
  mount(el, ctx) {
    document.addEventListener("keydown", onKey);
    mount(el, ctx);
  },
  unmount() {
    document.removeEventListener("keydown", onKey);
    view = null;
  },
};

export const _test = { poolOf };
