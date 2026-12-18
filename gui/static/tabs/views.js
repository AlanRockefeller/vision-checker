// Views: which photo carries the signal. Tag each photo's view with one key, then see how
// well each view's own per-photo lean separates the two species.
import { h, clear, append, epithet, errorCard, debounce, shuffle, photoFig, photoBadge, labelMark, fmt2, leanBar, leanWords } from "../ui.js";
import { lean, isRight, score, rng, call } from "../stats.js";

export const VIEWS = [
  { id: "cap", keys: ["1", "c"], title: "cap from above" },
  { id: "gills", keys: ["2", "g"], title: "underside / gills" },
  { id: "stem", keys: ["3", "s"], title: "stem" },
  { id: "base", keys: ["4", "b"], title: "stem base" },
  { id: "side", keys: ["5", "w"], title: "whole fruitbody, side view" },
  { id: "habitat", keys: ["6", "h"], title: "in situ / habitat" },
  { id: "cut", keys: ["7", "x"], title: "cut or cross-section" },
  { id: "other", keys: ["8", "o"], title: "micrograph or other" },
];
const VIEW_BY_KEY = new Map(VIEWS.flatMap((v) => v.keys.map((k) => [k, v.id])));
const TITLE = new Map(VIEWS.map((v) => [v.id, v.title]));

let onKey = null;
let flushSave = null;

// ---------------------------------------------------- saving (never lose a tag)
// One save queue per run, kept across mounts: a later visit's tags join the same queue, so an
// earlier visit's retry can't resend an older tag over a newer one, and only this queue clears
// the browser backup (when nothing is left unsent). Saves send only the changes (POST merges
// them into views.json), so another page tagging the same run keeps its tags.
const saves = new Map();   // run -> {pending, sent, inFlight, later, ui, loading, recent}
function saver(run, api) {
  if (saves.has(run)) return saves.get(run);
  const R = `/runs/${encodeURIComponent(run)}/views`, LS = `vc.views.${run}`;
  let backup = null;
  try { backup = JSON.parse(localStorage.getItem(LS) || "null"); } catch { backup = null; }
  const st = { pending: backup || {}, sent: null, inFlight: false, ui: null, loading: 0, recent: [] };
  // pending: what the server may not have yet, key -> {i: view|null}; sent: being sent now;
  // loading: mounts still reading views.json; recent: patches the server took meanwhile. A
  // mount's snapshot may or may not hold those taken since it began, so it lays them over it
  // (see mount); it is emptied when no mount is loading
  const show = (text, cls) => { if (st.ui) { st.ui.textContent = text; st.ui.className = `small ${cls}`; } };
  st.keepLocal = () => {
    const all = { ...(st.sent || {}) };
    for (const [k, m] of Object.entries(st.pending)) all[k] = { ...(all[k] || {}), ...m };
    try { localStorage.setItem(LS, JSON.stringify(all)); } catch { /* private window */ }
  };
  async function save() {
    if (st.inFlight) { st.later(); return; }
    if (!Object.keys(st.pending).length) return;
    st.inFlight = true;
    st.sent = st.pending;
    st.pending = {};
    show("saving…", "muted");
    try {
      await api(R, { body: st.sent });
      if (st.loading) st.recent.push(st.sent);
      st.sent = null;
      show("saved", "muted");
      if (!Object.keys(st.pending).length) { try { localStorage.removeItem(LS); } catch { /* ignore */ } }
      else st.keepLocal();
    } catch (e) {
      for (const [k, m] of Object.entries(st.sent)) st.pending[k] = { ...m, ...(st.pending[k] || {}) };
      st.sent = null;
      st.keepLocal();
      show(`not saved (${e.message}); kept in this browser, retrying`, "error");
      setTimeout(st.later, 4000);
    } finally {
      st.inFlight = false;
    }
  }
  st.later = debounce(save, 700);
  saves.set(run, st);
  return st;
}

// views.json with patches laid over it in order, each {key: {photo index: view|null}} (null
// removes a tag), as the server's POST merges them.
export function overlay(views, patches) {
  for (const p of patches) for (const [k, m] of Object.entries(p || {})) {
    views[k] = { ...(views[k] || {}), ...m };
    for (const [i, v] of Object.entries(m)) if (v === null) delete views[k][i];
    if (!Object.keys(views[k]).length) delete views[k];
  }
  return views;
}

export default {
  id: "views",
  title: "Views",
  async mount(el, ctx) {
    el.append(h("p", { class: "muted" }, "loading…"));
    const R = `/runs/${encodeURIComponent(ctx.run)}/views`;
    const st = saver(ctx.run, ctx.api);
    let data, views, landed = [];
    const from = st.recent.length;   // only patches the server takes from here on: earlier ones are in what this mount reads
    st.loading++;
    try { [data, views] = await Promise.all([ctx.rows(), ctx.api(R)]); } catch (e) { if (ctx.alive()) { clear(el); el.append(errorCard("Could not load", e)); } return; } finally {
      landed = st.recent.slice(from);
      if (--st.loading === 0) st.recent = [];
    }
    if (!ctx.alive()) return;   // the user left while loading: no key handler, no saves
    const species = data.species || ctx.species;
    ctx.species = species;
    const [A, B] = species.map(epithet);

    // Over the server's copy: tags it took while this mount was reading it (the read may have
    // been the earlier of the two), then tags it may not have yet (this run's queue, or the
    // browser backup of a previous visit).
    views = overlay(views || {}, [...landed, st.sent, st.pending]);
    const saveState = h("span", { class: "small muted" }, "");
    st.ui = saveState;
    flushSave = () => st.later.flush();
    function setTag(key, i, v) {
      if (!views[key]) views[key] = {};
      if (v) views[key][String(i)] = v; else delete views[key][String(i)];
      if (!Object.keys(views[key]).length) delete views[key];
      st.pending[key] = { ...(st.pending[key] || {}), [String(i)]: v || null };
      st.keepLocal();
      st.later();
    }
    if (Object.keys(st.pending).length && !st.later.pending()) st.later();

    // ---------------------------------------------------- the work queue
    const ref = data.rows.filter((r) => r.reference && (r.photo_list || []).some((p) => p.large || p.medium));
    const buckets = [
      ref.filter((r) => r.label === "A" && isRight(r)), ref.filter((r) => r.label === "B" && isRight(r)),
      ref.filter((r) => r.label === "A" && !isRight(r)), ref.filter((r) => r.label === "B" && !isRight(r)),
    ].map((b) => shuffle(b.sort((x, y) => x.key.localeCompare(y.key)), rng(7)));
    const order = [];
    for (let i = 0; buckets.some((b) => i < b.length); i++) for (const b of buckets) if (i < b.length) order.push(b[i]);
    const items = order.flatMap((r) => r.photo_list.filter((p) => p.large || p.medium).map((p, j, arr) => ({ r, p, j, n: arr.length })));
    const tagOf = (it) => (views[it.r.key] || {})[String(it.p.i)];
    let pos = Math.max(0, items.findIndex((it) => !tagOf(it)));
    if (pos === -1) pos = 0;
    const history = [];

    const stage = h("div", { class: "stage" });
    const side = h("div");
    const analysis = h("div");
    el.replaceChildren(
      h("div", { class: "card" }, h("h2", null, "Which photo carries the signal?"),
        h("p", { class: "help" }, "Tag each photo with what it shows, one key a photo. Vision scores every photo of a record on its own as well as together; ",
          "below, each view's photos are scored on their own, so you can see whether caps, gills or stems separate ", h("i", null, A), " from ", h("i", null, B), ". ",
          "Reference records only, in an order that mixes both species and Vision's right and wrong answers. Vision's lean is hidden while you tag."),
        h("p", { class: "warn small" }, "Vision's per-photo answers and iNat's photos are matched by position (Vision's photo 1 is taken to be iNat's photo 1). Vision does not say which photo is which. A cross-check found the position right for about 9 photos in 10 where Vision's and iNat's counts agree, and unreliable where they differ: those records are flagged and left out of the analysis unless you include them. Vision also reads at most 10 photos of a record.")),
      h("div", { class: "card tagger" }, stage, side),
      analysis);

    function draw() {
      clear(stage);
      clear(side);
      if (!items.length) { stage.append(h("p", { class: "empty" }, "No reference records with photo links (run meta first).")); return; }
      const it = items[pos];
      const tagged = items.filter(tagOf).length;
      const cur = tagOf(it);
      const img = h("img", { src: it.p.large || it.p.medium, alt: `photo ${it.p.i + 1} of ${it.r.key}` });
      stage.append(img);
      const nx = items[pos + 1];
      if (nx) { const pre = new Image(); pre.src = nx.p.large || nx.p.medium; }
      append(side, [
        h("div", { class: "small" }, `photo ${pos + 1} of ${items.length} · ${tagged} tagged`),
        h("div", { class: "progress", style: "margin:4px 0 8px" }, h("i", { style: `width:${(100 * tagged) / items.length}%` })),
        h("div", { class: "small" }, labelMark(it.r.label), "DNA ", h("i", null, it.r.label === "A" ? species[0] : species[1])),
        h("div", { class: "small muted" }, `record photo ${it.j + 1} of ${it.n} · `, h("a", { href: it.r.url, target: "_blank", rel: "noopener" }, it.r.key)),
        h("div", { class: "small muted", style: "overflow-wrap:anywhere" }, it.p.attribution || ""),
        it.p.photo_type ? h("div", { class: "small muted" }, `Vision's own photo tagger: ${it.p.photo_type}`) : null,
        it.r.photo_mismatch ? h("p", { class: "warn small" }, "Vision's and iNat's photo counts differ for this record: this photo may not be the one Vision scored as its number " + (it.p.i + 1) + ".") : null,
        h("div", { class: "keys", style: "margin-top:8px" }, VIEWS.map((v) => h("button", { class: "btn", "aria-pressed": String(cur === v.id),
          onclick: () => tag(v.id) }, h("kbd", null, v.keys[0]), " ", v.title, h("span", { class: "muted small" }, ` (${v.keys[1]})`)))),
        h("div", { class: "row", style: "margin-top:8px" },
          h("button", { class: "btn", onclick: back, title: "back (← or Backspace)" }, h("kbd", null, "←"), " back"),
          h("button", { class: "btn", onclick: skip, title: "skip (→ or Space)" }, "skip ", h("kbd", null, "→")),
          cur ? h("button", { class: "btn small", onclick: () => { setTag(it.r.key, it.p.i, null); draw(); drawAnalysis(); }, title: "clear (0)" }, "clear") : null),
        h("div", { class: "row", style: "margin-top:6px" },
          h("button", { class: "btn small", onclick: () => { const k = items.findIndex((x, i) => i > pos && !tagOf(x)); if (k >= 0) { history.push(pos); pos = k; draw(); } } }, "next untagged"),
          saveState)]);
    }
    function tag(v) {
      const it = items[pos];
      setTag(it.r.key, it.p.i, v);
      history.push(pos);
      const k = items.findIndex((x, i) => i > pos && !tagOf(x));
      pos = k >= 0 ? k : Math.min(items.length - 1, pos + 1);
      draw();
      drawAnalysisSoon();
    }
    function skip() { if (pos < items.length - 1) { history.push(pos); pos++; draw(); } }
    function back() { pos = history.length ? history.pop() : Math.max(0, pos - 1); draw(); }

    onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest && e.target.closest("input, textarea, select")) return;
      if (document.querySelector("dialog[open]")) return;
      if (!items.length) return;   // the empty state: nothing to tag
      const k = e.key.toLowerCase();
      if (VIEW_BY_KEY.has(k)) { e.preventDefault(); tag(VIEW_BY_KEY.get(k)); }
      else if (k === "arrowright" || k === " ") { e.preventDefault(); skip(); }
      else if (k === "arrowleft" || k === "backspace") { e.preventDefault(); back(); }
      else if (k === "0" || k === "delete") { e.preventDefault(); const it = items[pos]; setTag(it.r.key, it.p.i, null); draw(); drawAnalysisSoon(); }
    };
    document.addEventListener("keydown", onKey);

    // ---------------------------------------------------- analysis
    let includeMismatch = false;
    let open = null;
    function drawAnalysis() {
      clear(analysis);
      const recs = ref.filter((r) => includeMismatch || !r.photo_mismatch);
      const photos = recs.flatMap((r) => r.photo_list.map((p) => ({ r, p, view: (views[r.key] || {})[String(p.i)] || null,
        label: r.label, p_a: p.p_a || 0, p_b: p.p_b || 0 })));
      const groups = [...VIEWS.map((v) => ({ id: v.id, title: v.title, list: photos.filter((x) => x.view === v.id) })),
        { id: "_untagged", title: "not tagged yet", list: photos.filter((x) => !x.view) },
        { id: "_all", title: "every photo", list: photos }];
      const mism = ref.filter((r) => r.photo_mismatch).length;
      const tbl = h("table", { class: "table" },
        h("tr", null, h("th", null, "view"), h("th", { class: "num" }, "photos"), h("th", { class: "num" }, `${A} photos right`), h("th", { class: "num" }, `${B} photos right`),
          h("th", { class: "num" }, h("abbr", { title: `How well each photo's own lean ranks ${B} photos above ${A} photos: 0.5 = a coin toss, 1 = always. Photos of the same record are not independent, so the interval is narrower than it should be.` }, "AUC"), " (95%)"),
          h("th", { class: "num", title: "how often this photo on its own leans the other way from the record's combined answer" }, "disagrees with the record"), h("th", null, "")),
        groups.map((g) => {
          const sc = score(g.list, { ci: g.list.length >= 6 });
          const dis = g.list.filter((x) => call(x) !== call(x.r)).length;
          return h("tr", { style: g.id.startsWith("_") ? "color:var(--ink-2)" : "" },
            h("td", null, g.title), h("td", { class: "num" }, g.list.length),
            h("td", { class: "num" }, sc.aN ? `${sc.aRight}/${sc.aN} (${Math.round((100 * sc.aRight) / sc.aN)}%)` : "–"),
            h("td", { class: "num" }, sc.bN ? `${sc.bRight}/${sc.bN} (${Math.round((100 * sc.bRight) / sc.bN)}%)` : "–"),
            h("td", { class: "num" }, sc.auc === null ? "n/a" : `${fmt2(sc.auc)}${sc.ci ? ` (${fmt2(sc.ci[0])}–${fmt2(sc.ci[1])})` : ""}`),
            h("td", { class: "num" }, g.list.length ? `${dis} (${Math.round((100 * dis) / g.list.length)}%)` : "–"),
            h("td", null, g.list.length && g.id !== "_all" ? h("button", { class: "btn small", "aria-pressed": String(open === g.id), onclick: () => { open = open === g.id ? null : g.id; drawAnalysis(); } }, "see them") : null));
        }));
      const card = h("div", { class: "card" }, h("h3", null, "What each view is worth"),
        h("label", { class: "small wrap" }, h("input", { type: "checkbox", checked: includeMismatch, onchange: (e) => { includeMismatch = e.target.checked; drawAnalysis(); } }),
          ` include the ${mism} records whose photo counts differ between Vision and iNat (photos may be mismatched)`),
        h("div", { class: "table-wrap", style: "margin-top:6px" }, tbl),
        h("p", { class: "help" }, `A photo is right when, on its own, it gives its record's DNA name more confidence than the other name. “Disagrees” counts photos whose own call differs from the record's call from all its photos together. Photos of one record share a mushroom and a photographer, so treat small differences between views as noise.`));
      if (open) {
        const g = groups.find((x) => x.id === open);
        const strip = (lab) => {
          const list = g.list.filter((x) => x.label === lab && (x.p.medium || x.p.large)).sort((x, y) => lean(x) - lean(y));
          const show = list.length > 30 ? [...list.slice(0, 15), ...list.slice(-15)] : list;
          return h("div", null, h("h4", null, labelMark(lab), `DNA ${lab === "A" ? A : B}: ${list.length} photos, ${A}-most first`, list.length > 30 ? h("span", { class: "muted small" }, " (the 15 at each end)") : null),
            h("div", { class: "cards", style: "grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px" },
              show.map((x) => { const b = photoBadge(x.p, species); return photoFig(x.p, x.r, { badge: b.text, badgeClass: b.cls, onclick: () => ctx.go("gallery", { ref: "0", keys: x.r.key, open: x.r.key }) }); })));
        };
        card.append(h("div", { class: "stack", style: "margin-top:10px" }, h("h3", null, `Photos tagged “${g.title}”`), strip("A"), strip("B")));
      }
      analysis.append(card);
    }
    const drawAnalysisSoon = debounce(drawAnalysis, 400);

    draw();
    drawAnalysis();
  },
  unmount() {
    if (onKey) document.removeEventListener("keydown", onKey);
    onKey = null;
    if (flushSave) flushSave();   // the run's queue carries on after the tab closes
    flushSave = null;
  },
};

export { leanBar, leanWords };
