// Gallery: the contrast gallery. Records as cards with their photos; presets; compare mode.
import { h, clear, epithet, short, leanBar, leanWords, otherTop, otherTopWords, photoFig, photoBadge, MONTHS, labelMark, errorCard } from "../ui.js";
import * as F from "../filters.js";
import { lean, isRight, call } from "../stats.js";
import { openDetail, pin } from "../detail.js";

const PRESETS = {
  all: { title: () => "All records", pick: () => true, sort: "lean" },
  "sure-a": { title: ([A]) => `Sure ${A}, right`, pick: (r) => r.label === "A" && isRight(r), sort: "lean",
    help: ([A]) => `DNA ${A}, Vision right; surest first` },
  "sure-b": { title: ([, B]) => `Sure ${B}, right`, pick: (r) => r.label === "B" && isRight(r), sort: "-lean",
    help: ([, B]) => `DNA ${B}, Vision right; surest first` },
  "a-called-b": { title: ([A, B]) => `${A} that Vision called ${B}`, pick: (r) => r.label === "A" && call(r) === "B", sort: "-lean",
    help: ([A, B]) => `DNA ${A}, Vision gave ${B} more confidence; most confident mistakes first` },
  "b-called-a": { title: ([A, B]) => `${B} that Vision called ${A}`, pick: (r) => r.label === "B" && !isRight(r), sort: "lean",
    help: ([A, B]) => `DNA ${B}, Vision gave ${A} more confidence (or no preference); most confident mistakes first` },
  fence: { title: () => "On the fence", pick: (r) => Math.abs(lean(r) - 0.5) <= 0.1, sort: "fence",
    help: ([A, B]) => `${B}'s share of the two names between 40% and 60%, either label` },
};
const SORTS = {
  lean: { title: (sp) => `${sp[0]}-most first`, fn: (a, b) => lean(a) - lean(b) },
  "-lean": { title: (sp) => `${sp[1]}-most first`, fn: (a, b) => lean(b) - lean(a) },
  sure: { title: () => "surest first", fn: (a, b) => Math.abs(lean(b) - 0.5) - Math.abs(lean(a) - 0.5) },
  fence: { title: () => "closest to the fence first", fn: (a, b) => Math.abs(lean(a) - 0.5) - Math.abs(lean(b) - 0.5) },
  date: { title: () => "newest find first", fn: (a, b) => String(b.observed_on || b.year || "").localeCompare(String(a.observed_on || a.year || "")) },
};
const PAGE = 48, COLPAGE = 16;

let detail = null;

export default {
  id: "gallery",
  title: "Gallery",
  async mount(el, ctx) {
    el.append(h("p", { class: "muted" }, "loading records…"));
    let data;
    try { data = await ctx.rows(); } catch (e) { if (ctx.alive()) { clear(el); el.append(errorCard("Could not load the records", e)); } return; }
    if (!ctx.alive()) return;
    const species = data.species || ctx.species;
    ctx.species = species;
    const sp = species.map(epithet);
    const all = data.rows;
    const byKey = new Map(all.map((r) => [r.key, r]));
    const snapshot = data.model && data.model.data && data.model.data.snapshot;
    let params = { ...ctx.params };
    const shown = new Map(); // column/preset -> how many shown

    const update = (patch, redraw = true) => {
      params = { ...params, ...patch };
      for (const k of Object.keys(params)) if (params[k] === null || params[k] === undefined || params[k] === "") delete params[k];
      ctx.setParams(params);
      if (redraw) draw();
    };
    const setFilters = (f) => {
      const keep = {};
      for (const k of ["preset", "sort", "cols", "open"]) if (params[k]) keep[k] = params[k];
      params = { ...keep, ...F.toParams(f) };
      ctx.setParams(params);
      shown.clear();
      draw();
    };

    function listFor(presetId, f) {
      const pre = PRESETS[presetId] || PRESETS.all;
      const rows = F.apply(all, f, { snapshot }).filter(pre.pick);
      const sortId = params.sort || pre.sort;
      return rows.sort((SORTS[sortId] || SORTS.lean).fn);
    }

    function openRec(key, keys) {
      if (detail) detail.close();
      update({ open: key }, false);
      detail = openDetail(ctx, key, {
        keys, rowsByKey: byKey,
        onMove: (k) => update({ open: k }, false),
        onClose: () => { detail = null; if (ctx.alive()) update({ open: null }, false); },
      });
    }

    function card(r, keys, { compact = false } = {}) {
      const l = lean(r);
      const ok = isRight(r);
      const pl = r.photo_list || [];
      const maxP = compact ? 4 : 6;
      const nameOf = (lab) => (lab === "B" ? species[1] : species[0]);
      const photos = h("div", { class: "photos" + (pl.length === 1 && !compact ? " one" : "") },
        pl.length ? pl.slice(0, maxP).map((p) => {
          const b = photoBadge(p, species);
          const f = photoFig(p, r, { badge: b.text, badgeClass: b.cls, onclick: () => openRec(r.key, keys),
            badge2: p.photo_type || null });
          f.querySelector(".badge")?.setAttribute("title", b.title);
          return f;
        }) : photoFig(null, r));
      return h("article", { class: `rec ${r.label}${ok ? "" : " wrong"}`, "data-key": r.key },
        h("div", { class: "head" },
          h("span", { title: `DNA-validated: ${nameOf(r.label)}` }, labelMark(r.label), h("i", { class: r.label === "B" ? "sp-b" : "sp-a" }, sp[r.label === "B" ? 1 : 0])),
          h("span", { class: "verdict" + (ok ? "" : " no") }, h("span", { class: ok ? "ok-mark" : "no-mark" }), ok ? "right" : "wrong"),
          leanBar(l, species), h("span", { class: "small" }, leanWords(l, species),
            otherTop(r, species) ? h("span", { class: "warn", style: "white-space:nowrap", title: `The lean compares only ${species[0]} and ${species[1]}; Vision ranks ${otherTop(r, species)} above both` },
              otherTopWords(r, species)) : null),
          h("button", { class: "btn small open", onclick: () => openRec(r.key, keys), title: "all photos large, top five, nearest records, notes" }, "open")),
        photos,
        pl.length > maxP ? h("div", { class: "small muted" }, `+${pl.length - maxP} more photos (open)`) : null,
        h("div", { class: "meta" },
          h("span", { title: "Vision's top species" }, "top: ", (r.top5 || []).slice(0, 3).map((t, i) => [i ? ", " : "",
            h("i", { class: t.name === species[0] ? "sp-a" : t.name === species[1] ? "sp-b" : "" }, short(t.name)),
            ` ${Math.round(100 * (t.confidence || 0))}%`]))),
        h("div", { class: "meta" },
          h("span", null, [r.month ? MONTHS[r.month - 1] : null, r.year].filter(Boolean).join(" ") || "date ?"),
          h("span", { title: "iNat's public place (may be obscured)" }, r.place || (r.lon !== null && r.lon !== undefined ? `${r.lat.toFixed(1)}, ${r.lon.toFixed(1)}` : "place ?")),
          r.user ? h("span", null, r.user) : null,
          h("span", null, `${r.photos ?? pl.length} photos`),
          r.tag ? h("span", { class: "chip" }, r.tag) : null,
          !r.reference ? h("span", { class: "warn", title: "not a reference record: Vision read its photos from iNat" }, "not reference") : null,
          r.photo_mismatch ? h("span", { class: "warn", title: "Vision's photo count and iNat's differ: photos matched to leans by position" }, "photo count differs") : null,
          h("a", { href: r.url, target: "_blank", rel: "noopener", class: "mono" }, r.key)));
    }

    function grid(list, id, compact) {
      const n = shown.get(id) || (compact ? COLPAGE : PAGE);
      const keys = list.map((r) => r.key);
      const box = h("div", { class: compact ? "" : "cards" }, list.slice(0, n).map((r) => card(r, keys, { compact })));
      const more = list.length > n ? h("button", { class: "btn", style: "margin-top:8px", onclick: () => { shown.set(id, n + (compact ? COLPAGE : PAGE)); draw(); } },
        `show ${Math.min(compact ? COLPAGE : PAGE, list.length - n)} more (${list.length - n} left)`) : null;
      return [list.length ? box : h("p", { class: "empty" }, "No records here with these filters."), more].filter(Boolean);
    }

    function draw() {
      clear(el);
      const f = F.parse(params);
      const cols = (params.cols || "").split(",").filter((c) => PRESETS[c]);
      const compare = cols.length >= 2;
      const preset = PRESETS[params.preset] ? params.preset : "all";

      const presetBtns = h("div", { class: "row" }, h("span", { class: "muted small" }, "Show"),
        Object.entries(PRESETS).map(([id, p]) => h("button", { class: "btn small", "aria-pressed": String(!compare && preset === id),
          title: p.help ? p.help(sp) : "", onclick: () => { shown.clear(); update({ preset: id === "all" ? null : id, cols: null, sort: null }); } }, p.title(sp))),
        h("span", { class: "spacer" }),
        h("label", { class: "small" }, "sort ", h("select", { onchange: (e) => update({ sort: e.target.value || null }) },
          h("option", { value: "" }, "as the preset"),
          Object.entries(SORTS).map(([id, s]) => h("option", { value: id, selected: params.sort === id }, s.title(sp))))));

      const defaultCols = ["sure-b", "a-called-b", "sure-a"];
      const cmp = h("div", { class: "row" },
        h("button", { class: "btn small", "aria-pressed": String(compare), title: "two or three columns side by side, each a preset",
          onclick: () => { shown.clear(); update({ cols: compare ? null : defaultCols.join(",") }); } }, "compare side by side"),
        compare ? [0, 1, 2].map((i) => h("select", { "aria-label": `column ${i + 1}`, onchange: (e) => {
          const c = [...cols];
          if (e.target.value) c[i] = e.target.value; else c.splice(i, 1);
          shown.clear();
          update({ cols: c.filter(Boolean).join(",") });
        } }, i === 2 ? h("option", { value: "" }, "(no third column)") : null,
          Object.entries(PRESETS).map(([id, p]) => h("option", { value: id, selected: cols[i] === id }, p.title(sp))))) : null,
        compare ? h("button", { class: "btn small", title: "the usual set-up for spotting what the mistakes share",
          onclick: () => { shown.clear(); update({ cols: defaultCols.join(",") }); } }, "sure / mistaken / sure") : null,
        compare ? h("button", { class: "btn small", onclick: () => { shown.clear(); update({ cols: "sure-a,b-called-a,sure-b" }); } }, "the other mistakes") : null);

      el.append(h("div", { class: "card" },
        h("details", { open: Object.keys(F.pageOnly(f)).length > 0 || undefined },
          h("summary", null, "Filters ", h("span", { class: "muted small" }, "(region, months, years, observers, photos)")),
          h("div", { style: "margin-top:6px" }, F.filterBar(f, all, species, setFilters))),
        h("div", { class: "small", style: "margin:6px 0" }, F.chips(f, species, setFilters, { only: F.DRILL_KEYS })),
        presetBtns, h("div", { style: "margin-top:6px" }, cmp),
        h("p", { class: "help", style: "margin:6px 0 0" },
          "Each photo's badge is that photo's own lean (", h("b", null, `${sp[0]}`), " left, ", h("b", null, `${sp[1]}`),
          " right; + and ++ for stronger). Cards with a dashed border are Vision's mistakes. Photos are iNat's own, linked to the observation; photo leans are matched to iNat's photos by position.")));

      if (compare) {
        const box = h("div", { class: "compare", style: `--cols:${cols.length}` });
        for (const c of cols) {
          const list = listFor(c, f);
          box.append(h("div", { class: "col" }, h("h3", null, PRESETS[c].title(sp), h("span", { class: "muted small" }, ` · ${list.length}`)),
            PRESETS[c].help ? h("p", { class: "help" }, PRESETS[c].help(sp)) : null, grid(list, c, true)));
        }
        el.append(box);
      } else {
        const list = listFor(preset, f);
        const nA = list.filter((r) => r.label === "A").length;
        el.append(h("p", { class: "small" }, h("b", null, `${list.length} records`), ` (${sp[0]} ${nA}, ${sp[1]} ${list.length - nA})`,
          PRESETS[preset].help ? h("span", { class: "muted" }, ` · ${PRESETS[preset].help(sp)}`) : null), ...grid(list, preset, false));
      }
      if (params.open && !detail) {
        const list = compare ? null : listFor(preset, f).map((r) => r.key);
        openRec(params.open, list && list.includes(params.open) ? list : null);
      }
    }
    draw();
  },
  unmount() {
    if (detail) { const d = detail; detail = null; d.close(); }
  },
};

export { pin };
