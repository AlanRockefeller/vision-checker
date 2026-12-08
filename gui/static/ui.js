// ui.js: small DOM helpers shared by the tabs (no framework).
import { lean as leanOf } from "./stats.js";

// h("div", {class: "card", onclick: fn}, "text", child, [more children]) -> Element
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, kids);
  return el;
}

const SVGNS = "http://www.w3.org/2000/svg";
export function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  setAttrs(el, attrs);
  append(el, kids);
  return el;
}

function setAttrs(el, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "html") el.innerHTML = v;
    else if (k === "value" && "value" in el) el.value = v;
    else if (k === "checked" || k === "selected" || k === "disabled") el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
}

export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

// ------------------------------------------------------------- names and words

// "Pluteus hongoi" -> "hongoi"; anything else unchanged.
export function epithet(name) {
  if (!name) return "?";
  const p = name.split(" ");
  return p.length >= 2 ? p.slice(1).join(" ") : name;
}
// "Pluteus hongoi" -> "P. hongoi"
export function short(name) {
  if (!name) return "?";
  const p = name.split(" ");
  return p.length >= 2 ? `${p[0][0]}. ${p.slice(1).join(" ")}` : name;
}

// Plain words for a lean: "leans hongoi strongly", "on the fence".
export function leanWords(l, species) {
  const [A, B] = species.map(epithet);
  if (l === null || l === undefined || Number.isNaN(l)) return "no answer";
  const d = Math.abs(l - 0.5);
  if (d < 0.05) return "on the fence";
  const who = l > 0.5 ? B : A;
  const how = d >= 0.4 ? " strongly" : d >= 0.2 ? "" : " slightly";
  return `leans ${who}${how}`;
}
// Vision's first name for a record when it is neither of the run's two species, else null.
// The lean only compares the two names, so a strong lean can sit under a third first name.
export function otherTop(row, species) {
  const top = (row && (row.top || (row.top5 && row.top5[0] && row.top5[0].name))) || null;
  if (!top || top === species[0] || top === species[1]) return null;
  return top;
}
// " · but Vision's first name is P. exilis", or "" when the first name is A or B.
export function otherTopWords(row, species) {
  const t = otherTop(row, species);
  return t ? ` · but Vision's first name is ${short(t)}` : "";
}
export function leanTitle(l, species) {
  const [A, B] = species.map(epithet);
  return `${leanWords(l, species)}: ${B}'s share of the two names' confidence is ${(100 * l).toFixed(0)}% ` +
    `(0% = all ${A}, 100% = all ${B})`;
}

// The small A <-> B bar.
export function leanBar(l, species, { wide = false } = {}) {
  return h("span", { class: "lean-bar" + (wide ? " wide" : ""), style: `--lean:${l}`,
    title: leanTitle(l, species), role: "img", "aria-label": leanWords(l, species) }, h("i"));
}

// A coloured label mark and name: <span class="mark a"></span>cervinus
export function labelMark(label, { wrong = false } = {}) {
  return h("span", { class: `mark ${label === "B" ? "b" : "a"}${wrong ? " wrong" : ""}`, "aria-hidden": "true" });
}
export function spName(label, species, { full = false } = {}) {
  const n = label === "B" ? species[1] : species[0];
  return h("span", { class: label === "B" ? "sp-b" : "sp-a", title: n }, full ? n : epithet(n));
}

export function pctText(n, m) {
  return m ? `${n}/${m} (${Math.round((100 * n) / m)}%)` : "0/0";
}
export function fmt2(v) {
  return v === null || v === undefined ? "n/a" : v.toFixed(2);
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A photo with attribution and link to its observation. opts: {size: "medium"|"large",
// badge: text, badgeClass, href (default: the photo's large URL), title}
export function photoFig(p, row, { size = "medium", badge, badgeClass = "", badge2, onclick, href } = {}) {
  const src = p && (size === "large" ? p.large || p.medium : p.medium || p.large);
  const obs = row && row.url;
  if (!src) {
    return h("figure", { class: "photo none" },
      h("a", { href: obs || "#", target: "_blank", rel: "noopener" }, "no photo link"),
      badge ? h("span", { class: `badge ${badgeClass}` }, badge) : null,
      h("figcaption", null, row && row.key && row.key.startsWith("mo_") ? "Mushroom Observer: see the record" : " "));
  }
  const img = h("img", { src, loading: size === "large" ? "eager" : "lazy", decoding: "async", alt: `photo ${p.i + 1} of ${row ? row.key : ""}` });
  const a = h("a", { href: href || obs || src, target: "_blank", rel: "noopener",
    title: onclick ? "open" : "open the observation" }, img);
  if (onclick) a.addEventListener("click", (e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); onclick(e); } });
  return h("figure", { class: "photo" }, a,
    badge ? h("span", { class: `badge ${badgeClass}` }, badge) : null,
    badge2 ? h("span", { class: "badge r" }, badge2) : null,
    h("figcaption", { title: `${p.attribution || "attribution unknown"}${p.license ? ` (${p.license})` : ""}` },
      obs ? h("a", { href: obs, target: "_blank", rel: "noopener", class: "muted" }, p.attribution || "attribution unknown")
        : p.attribution || "attribution unknown"));
}

// The per-photo lean badge text: "→ hongoi" style, short.
export function photoBadge(p, species) {
  if (!p) return { text: "", cls: "" };
  const l = p.lean ?? leanOf(p);
  const [A, B] = species.map(epithet);
  const d = Math.abs(l - 0.5);
  const text = d < 0.05 ? "fence" : `${l > 0.5 ? B : A}${d >= 0.4 ? " ++" : d >= 0.2 ? " +" : ""}`;
  return { text, cls: l > 0.5 ? "b" : "a", title: leanTitle(l, species) };
}

export function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  d.flush = (...a) => { if (t) { clearTimeout(t); t = null; fn(...a); } };
  d.pending = () => t !== null;
  return d;
}

export function errorCard(title, err) {
  return h("div", { class: "card" }, h("h3", null, title),
    h("p", { class: "error" }, String((err && err.message) || err)));
}

// Seeded shuffle (in place) with a generator from stats.rng.
export function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function pluralize(n, one, many = one + "s") {
  return `${n} ${n === 1 ? one : many}`;
}

export function when(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : d.toLocaleString();
}
