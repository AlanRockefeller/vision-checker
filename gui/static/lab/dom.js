// Small DOM helpers shared by the lab and quiz tabs.

// h("div", {class: "x", onclick: fn}, child, "text", [more children])
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k in el && k !== "list" && typeof v !== "string") el[k] = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  append(el, children);
  return el;
}

// Append children, skipping null / false and flattening arrays (unlike Element.append).
export function put(el, ...children) {
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function svg(tag, attrs, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, String(v));
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export function injectStyle(id, css) {
  let st = document.getElementById(id);
  if (!st) {
    st = document.createElement("style");
    st.id = id;
    document.head.append(st);
  }
  if (st.textContent !== css) st.textContent = css;
}

// Colour tokens for a tab root. Every value falls back when the shell defines nothing;
// the two species use the shell's --a / --b when present (a blue and an orange otherwise).
export function tokens(root) {
  // Names follow the shell's style.css (--ink, --panel, --line, --a-soft, ...); the
  // fallbacks are for a page without it.
  const light = `
    --vc-fg: var(--ink, #1f2328); --vc-muted: var(--muted, #5f6b77); --vc-bg: var(--panel, #ffffff);
    --vc-card: var(--panel, #ffffff); --vc-line: var(--line, #d6dbe1); --vc-line2: var(--line-2, #c3cad2);
    --vc-soft: var(--panel-2, #eef1f4); --vc-btn: var(--panel-2, #f3f5f7);
    --vc-a: var(--a, #0b6fb0); --vc-b: var(--b, #c46a00);
    --vc-a-soft: var(--a-soft, #d6e8f5); --vc-b-soft: var(--b-soft, #f7e3c9);
    --vc-warn: var(--warn-ink, #6b4a00); --vc-warn-bg: var(--warn-bg, #fff4d6); --vc-warn-line: var(--warn-line, #e6c56a);
    --vc-bad: var(--err-ink, #a33a3a); --vc-good: var(--good, #2d7d46); --vc-focus: var(--focus, #5a4fcf);
    --vc-shadow: var(--shadow, 0 1px 2px rgba(0,0,0,.06));`;
  const dark = `
    --vc-fg: var(--ink, #e6e6e1); --vc-muted: var(--muted, #92979d); --vc-bg: var(--panel, #1d2024);
    --vc-card: var(--panel, #1d2024); --vc-line: var(--line, #33383e); --vc-line2: var(--line-2, #454b52);
    --vc-soft: var(--panel-2, #262a2f); --vc-btn: var(--panel-2, #262a2f);
    --vc-a: var(--a, #56b4e9); --vc-b: var(--b, #f0a030);
    --vc-a-soft: var(--a-soft, #183447); --vc-b-soft: var(--b-soft, #45300f);
    --vc-warn: var(--warn-ink, #f3d68a); --vc-warn-bg: var(--warn-bg, #3a2f12); --vc-warn-line: var(--warn-line, #6b5520);
    --vc-bad: var(--err-ink, #f4b4ab); --vc-good: var(--good, #7cc791); --vc-focus: var(--focus, #a59cff);
    --vc-shadow: var(--shadow, 0 1px 2px rgba(0,0,0,.4));`;
  return `${root} {${light}}
@media (prefers-color-scheme: dark) { ${root} {${dark}} }
:root[data-theme="light"] ${root} {${light}}
:root[data-theme="dark"] ${root} {${dark}}`;
}

// The common look both tabs share (scoped under the given root class).
export function baseCss(root) {
  return `${tokens(root)}
${root} { color: var(--vc-fg); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
${root} h2 { font-size: 18px; margin: 0 0 6px; font-weight: 600; }
${root} h3 { font-size: 15px; margin: 0 0 6px; font-weight: 600; }
${root} h4 { font-size: 13px; margin: 10px 0 4px; font-weight: 600; }
${root} p { margin: 4px 0 8px; }
${root} .muted { color: var(--vc-muted); }
${root} .sp-a { color: var(--vc-a); font-style: italic; font-weight: 600; }
${root} .sp-b { color: var(--vc-b); font-style: italic; font-weight: 600; }
${root} i.sp, ${root} .sp { font-style: italic; }
${root} .card { background: var(--vc-card); border: 1px solid var(--vc-line); border-radius: 6px; padding: 12px 14px; margin: 0 0 12px; box-shadow: var(--vc-shadow); }
${root} .warn { background: var(--vc-warn-bg); color: var(--vc-warn); border: 1px solid var(--vc-warn-line); border-radius: 6px; padding: 8px 10px; }
${root} .btn { font: inherit; color: var(--vc-fg); background: var(--vc-btn); border: 1px solid var(--vc-line2); border-radius: 4px; padding: 3px 10px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
${root} .btn:hover:not(:disabled) { border-color: var(--vc-focus); }
${root} .btn:disabled { opacity: .5; cursor: default; }
${root} .btn.primary { background: var(--vc-fg); color: var(--vc-bg); border-color: var(--vc-fg); }
${root} .btn.primary kbd { color: var(--vc-fg); }
${root} .btn.on { background: var(--vc-bg); border-color: var(--vc-focus); box-shadow: inset 0 0 0 1px var(--vc-focus); }
${root} .btn.danger { color: var(--vc-bad); }
${root} .btn:focus-visible, ${root} input:focus-visible, ${root} select:focus-visible { outline: 2px solid var(--vc-focus); outline-offset: 1px; }
${root} input, ${root} select, ${root} textarea { font: inherit; color: var(--vc-fg); background: var(--vc-bg); border: 1px solid var(--vc-line2); border-radius: 4px; padding: 3px 6px; }
${root} input[type=range] { padding: 0; vertical-align: middle; }
${root} input[type=checkbox] { vertical-align: middle; }
${root} .chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vc-line); border-radius: 999px; padding: 1px 8px; font-size: 12px; background: var(--vc-bg); white-space: nowrap; }
${root} .table { border-collapse: collapse; width: 100%; font-size: 13px; }
${root} .table th { text-align: left; font-weight: 600; color: var(--vc-muted); font-size: 12px; border-bottom: 1px solid var(--vc-line); padding: 4px 6px; background: var(--vc-soft); }
${root} .table td { border-bottom: 1px solid var(--vc-line); padding: 4px 6px; vertical-align: middle; }
${root} .num { font-variant-numeric: tabular-nums; text-align: right; }
${root} kbd { font: 11px ui-monospace, monospace; border: 1px solid var(--vc-line); border-bottom-width: 2px; border-radius: 4px; padding: 0 4px; background: var(--vc-bg); }
`;
}

// A small A<->B lean bar: track tinted at both ends, a marker at the lean.
// Self-contained (prefixed class, not the shell's .lean-bar) because it can also show
// where the lean started (`from`), for shifts.
export function leanBar(lean, { prefix = "lab", width = 120, weak = false, from = null, title = "" } = {}) {
  const wrap = document.createElement("span");
  wrap.className = `${prefix}-lean`;
  wrap.style.width = `${width}px`;
  if (title) wrap.title = title;
  const mid = document.createElement("span");
  mid.className = `${prefix}-lean-mid`;
  wrap.append(mid);
  if (from != null && lean != null) {
    const seg = document.createElement("span");
    seg.className = `${prefix}-lean-seg`;
    const lo = Math.min(from, lean), hi = Math.max(from, lean);
    seg.style.left = `${lo * 100}%`; seg.style.width = `${(hi - lo) * 100}%`;
    wrap.append(seg);
    const o = document.createElement("span");
    o.className = `${prefix}-lean-from`;
    o.style.left = `${from * 100}%`;
    wrap.append(o);
  }
  if (lean != null) {
    const m = document.createElement("span");
    m.className = `${prefix}-lean-dot` + (weak ? " weak" : "") + (lean < 0.5 ? " to-a" : lean > 0.5 ? " to-b" : "");
    m.style.left = `${lean * 100}%`;
    wrap.append(m);
  }
  return wrap;
}

export function leanBarCss(prefix) {
  return `
.${prefix}-lean { position: relative; display: inline-block; height: 12px; border-radius: 6px; vertical-align: middle;
  background: linear-gradient(90deg, var(--vc-a-soft), transparent 45%, transparent 55%, var(--vc-b-soft));
  border: 1px solid var(--vc-line); box-sizing: border-box; }
.${prefix}-lean-mid { position: absolute; left: 50%; top: 1px; bottom: 1px; width: 1px; background: var(--vc-line); }
.${prefix}-lean-seg { position: absolute; top: 4px; height: 2px; background: var(--vc-muted); opacity: .6; }
.${prefix}-lean-from { position: absolute; top: 1px; width: 2px; height: 8px; margin-left: -1px; background: var(--vc-muted); }
.${prefix}-lean-dot { position: absolute; top: 1px; width: 8px; height: 8px; margin-left: -4px; border-radius: 50%; background: var(--vc-muted); box-shadow: 0 0 0 1px var(--vc-bg); }
.${prefix}-lean-dot.to-a { background: var(--vc-a); }
.${prefix}-lean-dot.to-b { background: var(--vc-b); }
.${prefix}-lean-dot.weak { background: transparent; border: 1.5px solid var(--vc-muted); box-sizing: border-box; }
`;
}

export function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}

export function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage off: fine */ }
}

export function speciesSpan(name, which, short = true, shortFn) {
  const s = document.createElement("span");
  s.className = which === "B" ? "sp-b" : "sp-a";
  s.textContent = short && shortFn ? shortFn(name) : name;
  return s;
}
