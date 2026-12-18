// filters.js: the record filters shared by the report and the gallery, kept in the URL hash.
//
// Page filters (the filter bar): split (longitude), side (west|east), lat0, lat1, months
// ("6,7,8"), y0, y1, busy (leave out the N busiest observers), both ("1": only observers with
// both species), pmin, pmax (photos), ref ("0" to include records that are not reference
// records; default reference only), tag ("" any, "-" untagged, "*" tagged, or a tag value).
// Drill-downs (set by clicking a number): label (A|B), right ("1"|"0"), call (A|B: Vision's
// call), l0, l1 (lean range: l0 <= lean < l1, the histogram's bins; l1 = 1 includes a lean of 1),
// gt, le (lean > gt, lean <= le: the two sides of a lean threshold as stats.callAt cuts them at
// any threshold but 0.5, where a tie is no call: there `call` is the key to use), user, top (Vision's
// top name), sub (conifer|hardwood|both|none), after ("1": posted after the training snapshot),
// month (found in one of these months, "6" or "6,7,8"; unlike the page filter `months` it is
// applied after the observer filters, so it picks records out of the set the report scored),
// keys (comma list), tie ("0": leave out records with equal confidence for both names, as the
// call counts do).
//
// Order: page filters, then the observer filters (busiest and both-species are counted on
// what the page filters leave, as the CLI counts them within the region), then drill-downs.
import { h } from "./ui.js";
import { lean, call, isTie } from "./stats.js";
import { MONTHS, epithet } from "./ui.js";

export const PAGE_KEYS = ["split", "side", "lat0", "lat1", "months", "y0", "y1", "busy", "both", "pmin", "pmax", "ref", "tag"];
export const DRILL_KEYS = ["label", "right", "call", "l0", "l1", "gt", "le", "user", "top", "sub", "after", "month", "keys", "tie"];
export const ALL_KEYS = [...PAGE_KEYS, ...DRILL_KEYS];

const num = (v) => (v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

// params (strings) -> filter object
export function parse(params = {}) {
  const f = {};
  for (const k of ALL_KEYS) if (params[k] !== undefined && params[k] !== "") f[k] = String(params[k]);
  return f;
}

// filter object -> params for ctx.go / setParams (only the filter keys)
export function toParams(f) {
  const p = {};
  for (const k of ALL_KEYS) if (f[k] !== undefined && f[k] !== null && f[k] !== "") p[k] = String(f[k]);
  return p;
}

export function pageOnly(f) {
  const p = {};
  for (const k of PAGE_KEYS) if (f[k] !== undefined) p[k] = f[k];
  return p;
}

export function monthsOf(f, key = "months") {
  return new Set((f[key] || "").split(",").map(Number).filter((m) => Number.isInteger(m) && m >= 1 && m <= 12));
}

function basePass(r, f) {
  if (f.ref !== "0" && !r.reference) return false;
  const split = num(f.split);
  if (split !== null && (f.side === "west" || f.side === "east")) {
    if (r.lon === null || r.lon === undefined) return false;
    if (f.side === "west" ? !(r.lon < split) : !(r.lon >= split)) return false;
  }
  const lat0 = num(f.lat0), lat1 = num(f.lat1);
  if (lat0 !== null || lat1 !== null) {
    if (r.lat === null || r.lat === undefined) return false;
    if (lat0 !== null && r.lat < lat0) return false;
    if (lat1 !== null && r.lat > lat1) return false;
  }
  if (f.months) {
    const ms = monthsOf(f);
    if (ms.size && !ms.has(r.month)) return false;
  }
  const y0 = num(f.y0), y1 = num(f.y1);
  if (y0 !== null || y1 !== null) {
    if (!r.year) return false;
    if (y0 !== null && r.year < y0) return false;
    if (y1 !== null && r.year > y1) return false;
  }
  const pmin = num(f.pmin), pmax = num(f.pmax);
  if (pmin !== null && (r.photos || 0) < pmin) return false;
  if (pmax !== null && (r.photos || 0) > pmax) return false;
  if (f.tag) {
    if (f.tag === "-" ? r.tag : f.tag === "*" ? !r.tag : r.tag !== f.tag) return false;
  }
  return true;
}

function observerPass(rows, f) {
  let out = rows;
  if (f.both === "1") {
    const labs = new Map();
    for (const r of out) {
      if (!labs.has(r.user)) labs.set(r.user, new Set());
      labs.get(r.user).add(r.label);
    }
    out = out.filter((r) => r.user && labs.get(r.user).size === 2);
  }
  const busy = num(f.busy);
  if (busy) {
    const c = busiest(out, busy);
    out = out.filter((r) => !c.has(r.user));
  }
  return out;
}

// The n observers with the most records (ties in first-seen order, as Python's Counter).
// Records with no observer (e.g. Mushroom Observer) are not one observer: never counted, so kept.
export function busiest(rows, n) {
  const c = new Map();
  for (const r of rows) if (r.user) c.set(r.user, (c.get(r.user) || 0) + 1);
  return new Set([...c].sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]));
}

function drillPass(r, f, snapshot) {
  if (f.label && r.label !== f.label) return false;
  if (f.right === "1" || f.right === "0") {
    const ok = r.label === "A" ? r.p_a > r.p_b : r.p_b > r.p_a;
    if (ok !== (f.right === "1")) return false;
  }
  if (f.call && call(r) !== f.call) return false;
  if (f.tie === "0" && isTie(r)) return false;
  const l0 = num(f.l0), l1 = num(f.l1);
  if (l0 !== null || l1 !== null) {
    const l = lean(r);
    if (l0 !== null && l < l0) return false;
    if (l1 !== null && (l1 >= 1 ? l > l1 : l >= l1)) return false;
  }
  const gt = num(f.gt), le = num(f.le);
  if (gt !== null && !(lean(r) > gt)) return false;
  if (le !== null && !(lean(r) <= le)) return false;
  if (f.user && r.user !== f.user) return false;
  if (f.top && r.top !== f.top) return false;
  if (f.sub && (r.substrate || "none") !== f.sub) return false;
  if (f.after === "1" && !(snapshot && r.created && r.created > snapshot)) return false;
  if (f.month && !monthsOf(f, "month").has(r.month)) return false;
  if (f.keys && !f.keys.split(",").includes(r.key)) return false;
  return true;
}

// rows, filter -> the rows that pass. opts.snapshot: the model's training snapshot date.
// opts.drill = false applies only the page and observer filters.
export function apply(rows, f, { snapshot = null, drill = true } = {}) {
  let out = rows.filter((r) => basePass(r, f));
  out = observerPass(out, f);
  if (drill) out = out.filter((r) => drillPass(r, f, snapshot));
  return out;
}

// A lean as a percentage, to two decimals at most ("40.02%"), for a threshold that isn't round.
const share = (v) => `${+(100 * (num(v) ?? 0)).toFixed(2)}%`;

// Short human descriptions of each active filter: [{key(s), text}]
export function describe(f, species) {
  const [A, B] = species.map(epithet);
  const name = (l) => (l === "B" ? B : A);
  const out = [];
  if (f.ref === "0") out.push({ keys: ["ref"], text: "reference and other records" });
  if (f.split && (f.side === "west" || f.side === "east")) out.push({ keys: ["side"], text: `${f.side} of ${f.split}°` });
  if (f.lat0 || f.lat1) out.push({ keys: ["lat0", "lat1"], text: `latitude ${f.lat0 || "…"} to ${f.lat1 || "…"}` });
  if (f.months) out.push({ keys: ["months"], text: [...monthsOf(f)].sort((a, b) => a - b).map((m) => MONTHS[m - 1]).join(" ") });
  if (f.y0 || f.y1) out.push({ keys: ["y0", "y1"], text: `years ${f.y0 || "…"}–${f.y1 || "…"}` });
  if (f.pmin || f.pmax) out.push({ keys: ["pmin", "pmax"], text: `${f.pmin || 0}–${f.pmax || "any"} photos` });
  if (f.tag) out.push({ keys: ["tag"], text: f.tag === "-" ? "untagged" : f.tag === "*" ? "tagged seeds" : `tag “${f.tag}”` });
  if (f.both === "1") out.push({ keys: ["both"], text: "observers with both species" });
  if (f.busy) out.push({ keys: ["busy"], text: `without the ${f.busy} busiest observers` });
  if (f.label) out.push({ keys: ["label"], text: `DNA ${name(f.label)}` });
  if (f.right) out.push({ keys: ["right"], text: f.right === "1" ? "Vision right" : "Vision wrong" });
  if (f.call) out.push({ keys: ["call"], text: `Vision leans ${name(f.call)}` });
  if (f.l0 || f.l1) out.push({ keys: ["l0", "l1"], text: `${B}'s share ${Math.round(100 * (num(f.l0) ?? 0))}–${Math.round(100 * (num(f.l1) ?? 1))}%` });
  if (f.gt) out.push({ keys: ["gt"], text: `${B}'s share above ${share(f.gt)}` });
  if (f.le) out.push({ keys: ["le"], text: `${B}'s share ${share(f.le)} or less` });
  if (f.tie === "0") out.push({ keys: ["tie"], text: "no ties" });
  if (f.user) out.push({ keys: ["user"], text: `observer ${f.user}` });
  if (f.top) out.push({ keys: ["top"], text: `top name ${f.top}` });
  if (f.sub) out.push({ keys: ["sub"], text: `tree words: ${f.sub}` });
  if (f.after === "1") out.push({ keys: ["after"], text: "posted after the training snapshot" });
  if (f.month) out.push({ keys: ["month"], text: `found in ${[...monthsOf(f, "month")].sort((a, b) => a - b).map((m) => MONTHS[m - 1].slice(0, 3)).join(" ") || "no month"}` });
  if (f.keys) out.push({ keys: ["keys"], text: `${f.keys.split(",").length} chosen records` });
  return out;
}

// Removable chips for the active filters. onChange(newF).
export function chips(f, species, onChange, { only = null } = {}) {
  const d = describe(f, species).filter((x) => !only || x.keys.some((k) => only.includes(k)));
  if (!d.length) return h("span", { class: "muted small" }, only ? "" : "no filters: all reference records");
  return h("span", { class: "row", style: "gap:4px" }, d.map((x) =>
    h("button", { class: "chip", title: "remove this filter", onclick: () => {
      const g = { ...f };
      for (const k of x.keys) delete g[k];
      if (x.keys.includes("side")) delete g.side;
      onChange(g);
    } }, x.text, " ×")));
}

// The filter bar. rows: all rows (to offer years and tags); onChange(newF).
export function filterBar(f, rows, species, onChange) {
  const set = (patch) => {
    const g = { ...f, ...patch };
    for (const k of Object.keys(g)) if (g[k] === null || g[k] === "" || g[k] === undefined) delete g[k];
    onChange(g);
  };
  const ms = monthsOf(f);
  const years = [...new Set(rows.map((r) => r.year).filter(Boolean))].sort();
  const tags = [...new Set(rows.map((r) => r.tag).filter(Boolean))].sort();
  const sideBtn = (v, label) => h("button", { class: "btn small", "aria-pressed": String((f.side || "all") === v),
    onclick: () => set({ side: v === "all" ? null : v, split: v === "all" ? f.split : f.split || "-115" }) }, label);
  const numIn = (key, ph, w = "5.5em", step = "any") => h("input", { type: "number", step, value: f[key] ?? "", placeholder: ph,
    style: `width:${w}`, onchange: (e) => set({ [key]: e.target.value }) });

  return h("div", { class: "filters" },
    h("fieldset", null, h("legend", null, "Region"),
      sideBtn("all", "all"), sideBtn("west", "west"), sideBtn("east", "east"),
      h("span", { class: "muted small" }, " of "),
      h("input", { type: "number", step: "any", value: f.split ?? "", placeholder: "-115", title: "split longitude (degrees, negative = west)",
        style: "width:5.5em", onchange: (e) => set({ split: e.target.value }) }), "°",
      h("span", { class: "muted small", style: "margin-left:6px" }, "lat"), numIn("lat0", "from", "4.5em"), numIn("lat1", "to", "4.5em")),
    h("fieldset", { class: "months" }, h("legend", null, "Months"),
      MONTHS.map((m, i) => h("button", { class: "btn small", "aria-pressed": String(ms.has(i + 1)), title: `only records found in ${m} (click to toggle)`,
        onclick: () => {
          const n = new Set(ms);
          n.has(i + 1) ? n.delete(i + 1) : n.add(i + 1);
          set({ months: [...n].sort((a, b) => a - b).join(",") });
        } }, m[0] + m.slice(1, 3))),
      ms.size ? h("button", { class: "btn small", onclick: () => set({ months: null }) }, "all") : null),
    h("fieldset", null, h("legend", null, "Years"),
      h("select", { onchange: (e) => set({ y0: e.target.value }) }, h("option", { value: "" }, "from"),
        years.map((y) => h("option", { value: y, selected: String(y) === f.y0 }, y))),
      h("select", { onchange: (e) => set({ y1: e.target.value }) }, h("option", { value: "" }, "to"),
        years.map((y) => h("option", { value: y, selected: String(y) === f.y1 }, y)))),
    h("fieldset", null, h("legend", null, "Observers"),
      h("label", { title: "leave out the records of the N observers with the most records (counted after the other filters)" },
        "leave out busiest ", numIn("busy", "0", "3.5em", "1")),
      h("label", { title: "only observers who have records of both species" },
        h("input", { type: "checkbox", checked: f.both === "1", onchange: (e) => set({ both: e.target.checked ? "1" : null }) }), " with both species")),
    h("fieldset", null, h("legend", null, "Photos"), numIn("pmin", "min", "3.5em", "1"), "–", numIn("pmax", "max", "3.5em", "1")),
    h("fieldset", null,
      h("label", { title: "Only DNA-validated reference records answered with themselves left out. Other records (seeds that are not reference records) had their photos read from iNat." },
        h("input", { type: "checkbox", checked: f.ref !== "0", onchange: (e) => set({ ref: e.target.checked ? null : "0" }) }), " reference records only")),
    tags.length ? h("fieldset", null, h("legend", null, "Tag"),
      h("select", { onchange: (e) => set({ tag: e.target.value }) },
        h("option", { value: "" }, "any"), h("option", { value: "*", selected: f.tag === "*" }, "tagged seeds"),
        h("option", { value: "-", selected: f.tag === "-" }, "untagged"),
        tags.map((t) => h("option", { value: t, selected: f.tag === t }, t)))) : null,
    h("div", { class: "summary" }, "Filters: ", chips(f, species, onChange)));
}
