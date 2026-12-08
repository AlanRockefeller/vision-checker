// The edit lab: change one thing in a photo, send the original and the changed copies to
// Vision, and see whether its lean between the two species moves.
import { h, svg, clear, put, injectStyle, leanBar } from "../lab/dom.js";
import { LAB_CSS } from "../lab/style.js";
import { applyStack, regionBBox, regionMask } from "../lab/pixels.js";
import { STEP_TYPES, FILLS, REGION_NAMES, variantName, describeSteps, shortLabel, standardBattery, regionsUsed, slug } from "../lab/edits.js";
import { experimentRows, summarise, latestByVariant, selfMatchOf, resultLean } from "../lab/summary.js";
import { shortName, epithet, leanWords, shiftWords, fmtSigned, fmtConf, plural } from "../lab/words.js";
import { loadFile, downscale, encodeJpeg, thumbDataUrl, fileId, canvasOf, PREVIEW_LONG, SEND_LONG, SEND_QUALITY } from "../lab/canvas.js";

const REGION_COLOURS = ["#8e44ad", "#16a085", "#c0398b", "#7a8f00", "#6d4c41", "#00838f", "#5e35b1"];
const SECONDS_PER_CALL = 3;     // a typical Vision answer, when the rate limit is not in the way
const PER_MINUTE = 20;          // Vision's limit for photos

// `gen` counts local changes to `server` (a merged result, a deletion): a GET begun before one is stale.
// One store per run, kept across tab switches so a queue keeps sending while another tab
// is shown and loaded photos stay loaded. `api` is the shell's ctx.api, kept so the queue
// never needs the mounted view; `abort` is the running queue's controller and owns it.
const stores = new Map();
let view = null;

function storeFor(run) {
  if (!stores.has(run)) {
    stores.set(run, {
      run, exps: new Map(), server: [], loadedServer: false, loadError: null,
      queue: [], running: false, current: null, abort: null, stopNote: null, api: null,
      deleting: new Set(), plans: new Map(), selected: null, sentThisRun: 0, gen: 0,
    });
  }
  return stores.get(run);
}

function planSteps(st, expId, name, steps) {
  if (!st.plans.has(expId)) st.plans.set(expId, new Map());
  st.plans.get(expId).set(name, steps);
}

const lookup = (st) => (expId, name) => (st.plans.get(expId) || new Map()).get(name) || null;

function regionColour(exp, name) {
  const names = Object.keys(exp.regions);
  const i = Math.max(0, names.indexOf(name));
  return REGION_COLOURS[i % REGION_COLOURS.length];
}

function estimate(n) {
  const secs = Math.max(n * SECONDS_PER_CALL, (n / PER_MINUTE) * 60);
  if (n === 0) return "nothing to send";
  const t = secs < 90 ? `about ${Math.max(5, Math.round(secs / 5) * 5)} s` : `about ${Math.round(secs / 60)} min`;
  return `${plural(n, "call")}, ${t} (Vision takes at most ${PER_MINUTE} photos a minute; the server waits when it must)`;
}

const runPath = (st) => `/runs/${encodeURIComponent(st.run)}`;

// ------------------------------------------------------------------ data

async function loadServer(st, ctx) {
  try {
    let list, gen;
    do { gen = st.gen; list = await ctx.api(`${runPath(st)}/experiments`); } while (gen !== st.gen);
    st.server = Array.isArray(list) ? list : [];
    st.loadError = null;
  } catch (e) {
    st.loadError = e.message || String(e);
  }
  st.loadedServer = true;
}

function serverExp(st, id) {
  return st.server.find((e) => e.experiment === id) || null;
}

function hasResult(st, expId, name) {
  const e = serverExp(st, expId);
  return !!(e && (e.variants || []).some((r) => r.variant === name));
}

function isQueued(st, expId, name) {
  return st.queue.some((q) => q.expId === expId && q.name === name && (q.state === "queued" || q.state === "sending"));
}

function allExpIds(st) {
  const ids = [...st.exps.keys()];
  for (const e of st.server) if (!ids.includes(e.experiment)) ids.push(e.experiment);
  return ids;
}

function sourceName(st, id) {
  return (st.exps.get(id) || {}).source_name || (serverExp(st, id) || {}).source_name || id;
}

// ------------------------------------------------------------------ queue

function enqueue(st, expId, name, steps, { force = false } = {}) {
  planSteps(st, expId, name, steps);
  if (isQueued(st, expId, name)) return "queued";
  if (!force && hasResult(st, expId, name)) return "done";
  st.queue = st.queue.filter((q) => !(q.expId === expId && q.name === name && q.state !== "sending"));
  st.queue.push({ expId, name, steps, force, state: "queued", error: null, startedAt: null, finishedAt: null });
  return "added";
}

function pending(st) {
  return st.queue.filter((q) => q.state === "queued");
}

// One loop per run. Its AbortController is made before anything is encoded and is the
// loop's ownership token: Cancel aborts it and hands the store back at once, and a loop
// that no longer owns the store cleans up only its own item.
async function runQueue(st) {
  if (st.running) return;
  const ac = new AbortController(), api = st.api;
  st.running = true; st.abort = ac; st.stopNote = null;
  refresh();
  const tick = setInterval(() => { if (view && view.st === st) renderQueue(); }, 1000);
  try {
    for (;;) {
      if (ac.signal.aborted) break;
      const item = st.queue.find((q) => q.state === "queued" && !st.deleting.has(q.expId));
      if (!item) break;
      if (!item.force && hasResult(st, item.expId, item.name)) { item.state = "skipped"; continue; }
      const exp = st.exps.get(item.expId);
      if (!exp) { item.state = "failed"; item.error = "photo not loaded (drop the file again)"; continue; }
      item.state = "sending"; item.startedAt = Date.now(); st.current = item;
      refresh();
      try {
        const res = await sendVariant(st, exp, item, api, ac.signal);
        item.state = "done"; item.finishedAt = Date.now(); st.sentThisRun++;
        mergeResult(st, exp, res);
      } catch (e) {
        if (ac.signal.aborted) { item.state = "cancelled"; item.finishedAt = Date.now(); break; }
        item.state = "failed"; item.error = e.message || String(e); item.finishedAt = Date.now();
        st.stopNote = `Stopped after a failed call: ${item.error}. Nothing after it was sent. Fix the cause and press Send again.`;
        break;
      } finally {
        if (st.abort === ac) st.current = null;
      }
      refresh();
    }
  } finally {
    clearInterval(tick);
    if (st.abort === ac) { st.running = false; st.abort = null; st.current = null; }
    refresh();
  }
}

async function sendVariant(st, exp, item, api, signal) {
  const { img, missing } = applyStack(exp.work, item.steps, exp.regions);
  if (missing.length) throw new Error(`region "${missing.join(", ")}" isn't drawn on this photo`);
  const jpeg = await encodeJpeg(img, SEND_LONG, SEND_QUALITY);
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  const thumb = thumbDataUrl(img);
  const used = {};
  for (const r of regionsUsed(item.steps)) {
    const reg = exp.regions[r];
    const bb = regionBBox(reg);
    used[r] = { kind: reg.kind, bbox: bb && Object.fromEntries(Object.entries(bb).map(([k, v]) => [k, +v.toFixed(4)])) };
  }
  const params = {
    steps: item.steps, description: describeSteps(item.steps), regions: used,
    sent_size: [jpeg.width, jpeg.height], jpeg_quality: SEND_QUALITY,
    source_size: [exp.original.width, exp.original.height],
  };
  const fd = new FormData();
  fd.append("photos", jpeg.blob, `${item.name}.jpg`);
  fd.append("experiment", exp.id);
  fd.append("variant", item.name);
  fd.append("source_name", exp.source_name);
  fd.append("params", JSON.stringify(params));
  if (thumb) fd.append("thumb", thumb);
  const res = await api(`${runPath(st)}/identify`, { method: "POST", body: fd, signal });
  if (!res || typeof res !== "object") throw new Error("empty answer from the server");
  return { ...res, params: res.params || params, thumb: res.thumb || thumb, source_name: res.source_name || exp.source_name };
}

function mergeResult(st, exp, res) {
  if (res.discarded) return;   // the server dropped it: its experiment was deleted while it was out
  st.gen++;
  let e = serverExp(st, exp.id);
  if (!e) { e = { experiment: exp.id, source_name: exp.source_name, variants: [] }; st.server.push(e); }
  if (!e.variants.some((r) => r.variant === res.variant && r.at && r.at === res.at)) e.variants.push(res);
}

function stopQueue(st) {
  if (st.abort) st.abort.abort();
  st.abort = null; st.running = false; st.current = null;
  for (const q of st.queue) if (q.state === "queued") q.state = "cancelled";
  st.stopNote = "Cancelled. A call that had already reached Vision may still finish on the server; if it does, its result shows up the next time this tab loads.";
  refresh();
}

// ------------------------------------------------------------------ photos in

async function addFiles(st, files) {
  const errs = [];
  for (const f of files) {
    if (!/^image\//.test(f.type) && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name)) { errs.push(`${f.name}: not an image`); continue; }
    try {
      const id = await fileId(f);
      if (st.exps.has(id)) { st.selected = id; continue; }
      const { work, original } = await loadFile(f);
      const preview = downscale(work, PREVIEW_LONG);
      const exp = { id, source_name: f.name, work, preview, original, regions: {}, thumb: thumbDataUrl(preview, 120) };
      st.exps.set(id, exp);
      st.selected = id;
    } catch (e) {
      errs.push(`${f.name}: ${e.message || e}`);
    }
  }
  if (view) view.fileErrors = errs;
  refresh(true);
}

// ------------------------------------------------------------------ mount

function mount(el, ctx) {
  injectStyle("lab-style", LAB_CSS);
  const st = storeFor(ctx.run);
  st.api = ctx.api;
  view = {
    el, ctx, st, fileErrors: [],
    builder: { steps: [], op: "gray", values: {} },
    editor: { mode: "box", brushR: 0.03, regionName: "mushroom", custom: "" },
    confirm: null,
    species: ctx.species && ctx.species[0] ? ctx.species : ["species A", "species B"],
  };
  clear(el);
  const root = h("div", { class: "lab-root" });
  el.append(root);
  view.root = root;
  view.secIntro = h("div");
  view.secPhotos = h("div");
  view.secBench = h("div");
  view.secQueue = h("div");
  view.secResults = h("div");
  view.secSummary = h("div");
  root.append(view.secIntro, view.secPhotos, view.secBench, view.secQueue, view.secSummary, view.secResults);
  renderIntro();
  refresh(true);
  const myView = view;
  if (!(ctx.species && ctx.species[0]) && ctx.rows) {
    ctx.rows().then((d) => {
      if (view === myView && d && d.species && d.species[0]) { view.species = d.species; renderIntro(); refresh(true); }
    }).catch(() => {});
  }
  loadServer(st, ctx).then(() => { if (view === myView) refresh(true); });
}

function unmount() {
  view = null;   // the queue, if running, keeps going; results are saved by the server
}

function refresh(bench = false) {
  if (!view) return;
  renderPhotos();
  if (bench) renderBench();
  else renderPlanned();
  renderQueue();
  renderResults();
  renderSummary();
}

// ------------------------------------------------------------------ intro

function renderIntro() {
  const [A, B] = view.species;
  clear(view.secIntro).append(h("div", { class: "card lab-intro" },
    h("h2", {}, "Edit lab: what moves Vision between ", h("span", { class: "sp-a" }, shortName(A)), " and ", h("span", { class: "sp-b" }, shortName(B)), "?"),
    h("p", {}, "Change one thing in a photo and see whether Vision's lean between the two names moves. If taking the colour out collapses the lean, colour matters; if a blur does, fine texture (fibrils on the cap or stem) does; if hiding the mushroom leaves the lean in place, Vision is reading the background. Whether the photo is really one species or the other doesn't matter here: the question is what moves Vision."),
    h("div", { class: "warn lab-req" },
      h("b", {}, "Use photos that are not in Vision's reference set. "),
      "Your own unsequenced finds are ideal. An uploaded photo is not left out of the reference the way a record is, so a photo Vision already holds simply finds itself and every edit looks like it does nothing. When Vision's nearest specimen is (almost) the same photo, the experiment is marked not usable and left out of the summary."),
    h("p", { class: "muted", style: { marginTop: "8px" } },
      `Everything is done in this browser. Each copy is re-encoded as JPEG (long side at most ${SEND_LONG} px, quality ${SEND_QUALITY}), which drops EXIF and GPS, and sent with no place and no date. The original is re-encoded the same way, so it is a fair baseline.`)));
}

// ------------------------------------------------------------------ photos

function renderPhotos() {
  const st = view.st;
  const input = h("input", { type: "file", accept: "image/*", multiple: true, style: { display: "none" },
    onchange: (e) => addFiles(st, [...e.target.files]) });
  const drop = h("div", { class: "lab-drop", tabindex: "0", role: "button",
    onclick: () => input.click(),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } },
    ondragover: (e) => { e.preventDefault(); drop.classList.add("over"); },
    ondragleave: () => drop.classList.remove("over"),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles(st, [...e.dataTransfer.files]); } },
    h("b", {}, "Drop photos here"), " or click to pick files. One photo = one experiment. Nothing is fetched from the web.");
  const tiles = h("div", { class: "lab-tiles" });
  for (const id of allExpIds(st)) {
    const exp = st.exps.get(id), se = serverExp(st, id);
    const bad = se && selfMatchOf(se);
    const n = se ? latestByVariant(se).size : 0;
    const thumb = exp ? exp.thumb : se && (se.variants.find((v) => v.variant === "original" && v.thumb) || se.variants.find((v) => v.thumb) || {}).thumb;
    tiles.append(h("button", { class: `lab-tile${st.selected === id ? " sel" : ""}${bad ? " bad" : ""}`, title: sourceName(st, id),
      onclick: () => { st.selected = id; refresh(true); } },
      thumb ? h("img", { src: thumb, alt: "" }) : h("div", { class: "lab-noimg" }, "no thumbnail"),
      h("div", { class: "lab-tname" }, sourceName(st, id)),
      h("div", { class: "muted" }, exp ? "" : "results only · ", plural(n, "result")),
      bad ? h("div", { class: "lab-flag", style: { color: "var(--vc-bad)" } }, "not usable") : null));
  }
  const errs = (view.fileErrors || []).map((e) => h("div", { class: "warn", style: { marginTop: "6px" } }, e));
  const loadErr = st.loadError ? h("div", { class: "warn", style: { marginTop: "6px" } }, `Couldn't load saved experiments: ${st.loadError}`) : null;
  const allBattery = st.exps.size > 1 ? h("button", { class: "btn", onclick: () => askBattery([...st.exps.keys()]) },
    `Standard battery for all ${st.exps.size} loaded photos…`) : null;
  clear(view.secPhotos).append(h("div", { class: "card" },
    h("div", { class: "lab-row" }, h("h3", { style: { margin: 0 } }, "Photos"), h("span", { class: "lab-gap" }), allBattery),
    h("div", { style: { marginTop: "8px" } }, drop, input),
    loadErr, errs, tiles,
    !st.loadedServer ? h("p", { class: "muted" }, "Loading saved experiments…") : null,
    allExpIds(st).some((id) => !st.exps.has(id))
      ? h("p", { class: "muted" }, "\"Results only\": the photo isn't loaded in this browser. Drop the same file again to add variants to it (the experiment id comes from the file's bytes).")
      : null,
    view.confirm && view.confirm.where === "photos" ? confirmBox() : null));
}

// ------------------------------------------------------------------ battery confirm

function askBattery(expIds) {
  const st = view.st;
  const items = [];
  let skipped = 0, noMushroom = 0;
  for (const id of expIds) {
    const exp = st.exps.get(id);
    if (!exp) continue;
    const names = Object.keys(exp.regions);
    if (!names.includes("mushroom")) noMushroom++;
    for (const v of standardBattery(names)) {
      if (hasResult(st, id, v.name) || isQueued(st, id, v.name)) { skipped++; continue; }
      items.push({ id, ...v });
    }
  }
  view.confirm = { where: expIds.length > 1 ? "photos" : "bench", items, skipped, noMushroom, photos: expIds.length };
  refresh(true);
}

function confirmBox() {
  const c = view.confirm, st = view.st;
  const lines = [h("b", {}, `Standard battery: ${estimate(c.items.length)}.`)];
  if (c.skipped) lines.push(h("div", { class: "muted" }, `${plural(c.skipped, "variant")} already have a result or are queued and won't be sent again.`));
  if (c.noMushroom) lines.push(h("div", { class: "muted" }, c.photos > 1
    ? `${c.noMushroom} of ${c.photos} photos have no region named "mushroom", so they get no "mushroom only" / "background only" copies.`
    : `No region named "mushroom" yet: box or brush the whole mushroom (cap and stem) with the name "mushroom" to add "mushroom only" and "background only".`));
  lines.push(h("div", { class: "muted" }, "Battery: original, grayscale, half desaturated, 30% darker, 30% lighter, light / medium / heavy blur (2, 5, 12 px at 1024), and with a mushroom region: mushroom only, background only."));
  return h("div", { class: "warn lab-confirm" }, lines,
    h("div", { class: "lab-row", style: { marginTop: "6px" } },
      h("button", { class: "btn primary", disabled: !c.items.length, onclick: () => {
        for (const it of c.items) enqueue(st, it.id, it.name, it.steps);
        view.confirm = null; refresh(true);
      } }, "Add to queue"),
      h("button", { class: "btn", disabled: !c.items.length, onclick: () => {
        for (const it of c.items) enqueue(st, it.id, it.name, it.steps);
        view.confirm = null; refresh(true); runQueue(st);
      } }, "Add and send now"),
      h("button", { class: "btn", onclick: () => { view.confirm = null; refresh(true); } }, "Cancel")));
}

// ------------------------------------------------------------------ bench: editor + builder

function renderBench() {
  const st = view.st;
  const exp = st.selected ? st.exps.get(st.selected) : null;
  clear(view.secBench);
  if (!exp) {
    if (st.selected && serverExp(st, st.selected)) {
      view.secBench.append(h("div", { class: "card muted" },
        `"${sourceName(st, st.selected)}" has saved results but its photo isn't loaded. Drop the same file to edit it again.`));
    }
    return;
  }
  const left = h("div");
  const right = h("div", { class: "lab-builder" });
  view.secBench.append(h("div", { class: "card" },
    h("div", { class: "lab-row" }, h("h3", { style: { margin: 0 } }, exp.source_name),
      h("span", { class: "muted" }, `${exp.original.width}×${exp.original.height} · experiment ${exp.id}`),
      h("span", { class: "lab-gap" }),
      h("button", { class: "btn", onclick: () => askBattery([exp.id]) }, "Standard battery…")),
    view.confirm && view.confirm.where === "bench" ? confirmBox() : null,
    h("div", { class: "lab-bench", style: { marginTop: "8px" } }, left, right)));
  buildEditor(left, exp);
  buildBuilder(right, exp);
}

function buildEditor(box, exp) {
  const ed = view.editor;
  const canvas = h("canvas", { class: "lab-editor", width: exp.preview.width, height: exp.preview.height });
  ed.canvas = canvas; ed.exp = exp;
  const g = canvas.getContext("2d");
  const base = canvasOf(exp.preview);

  const regionName = () => slug(ed.regionName === "other" ? (ed.custom || "region") : ed.regionName);

  function draw(dragRect) {
    g.drawImage(base, 0, 0);
    const W = canvas.width, H = canvas.height, labels = [];
    for (const [name, reg] of Object.entries(exp.regions)) {
      const col = regionColour(exp, name);
      g.save();
      if (reg.kind === "box") {
        g.strokeStyle = col; g.lineWidth = 2; g.setLineDash([]);
        g.strokeRect(reg.rect.x * W, reg.rect.y * H, reg.rect.w * W, reg.rect.h * H);
      } else {
        const m = regionMask(reg, W, H);
        const ov = g.createImageData(W, H);
        const rgb = hexRgb(col);
        for (let p = 0; p < m.length; p++) if (m[p]) { ov.data[p * 4] = rgb[0]; ov.data[p * 4 + 1] = rgb[1]; ov.data[p * 4 + 2] = rgb[2]; ov.data[p * 4 + 3] = 95; }
        const oc = document.createElement("canvas"); oc.width = W; oc.height = H;
        oc.getContext("2d").putImageData(ov, 0, 0);
        g.drawImage(oc, 0, 0);
      }
      const bb = regionBBox(reg);
      if (bb) {
        g.font = "600 12px system-ui, sans-serif";
        const tw = g.measureText(name).width + 8;
        let lx = bb.x * W;
        const ly = Math.max(0, bb.y * H - 16);
        // keep labels of regions that start at the same place from covering each other
        while (labels.some((l) => Math.abs(l.y - ly) < 16 && lx < l.x + l.w && lx + tw > l.x)) lx += 4;
        labels.push({ x: lx, y: ly, w: tw });
        g.fillStyle = col; g.fillRect(lx, ly, tw, 16);
        g.fillStyle = "#fff"; g.fillText(name, lx + 4, ly + 12);
      }
      g.restore();
    }
    if (dragRect) {
      g.save(); g.strokeStyle = "#fff"; g.lineWidth = 2; g.setLineDash([5, 4]);
      g.strokeRect(dragRect.x * W, dragRect.y * H, dragRect.w * W, dragRect.h * H);
      g.strokeStyle = "#000"; g.lineDashOffset = 4; g.strokeRect(dragRect.x * W, dragRect.y * H, dragRect.w * W, dragRect.h * H);
      g.restore();
    }
  }
  ed.draw = draw;

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  let drag = null;
  canvas.addEventListener("pointerdown", (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const p = pos(e), name = regionName();
    if (ed.mode === "box") { drag = { kind: "box", start: p }; return; }
    let reg = exp.regions[name];
    if (ed.mode === "erase" && (!reg || reg.kind !== "brush")) return;
    if (!reg || reg.kind !== "brush") { reg = { kind: "brush", strokes: [] }; exp.regions[name] = reg; }
    const stroke = { r: ed.brushR, erase: ed.mode === "erase", pts: [p] };
    reg.strokes.push(stroke);
    drag = { kind: "brush", stroke };
    paintDot(p);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = pos(e);
    if (drag.kind === "box") draw(rectOf(drag.start, p));
    else { drag.stroke.pts.push(p); paintDot(p); }
  });
  const end = (e) => {
    if (!drag) return;
    const p = pos(e), name = regionName();
    if (drag.kind === "box") {
      const r = rectOf(drag.start, p);
      if (r.w > 0.01 && r.h > 0.01) exp.regions[name] = { kind: "box", rect: r };
    } else {
      const reg = exp.regions[name];
      if (reg && reg.kind === "brush" && !regionBBox(reg)) delete exp.regions[name];
    }
    drag = null;
    draw();
    renderRegionChips();
    updateBuilder();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  function paintDot(p) {
    const W = canvas.width, H = canvas.height, r = ed.brushR * Math.max(W, H);
    g.save();
    g.fillStyle = ed.mode === "erase" ? "rgba(255,255,255,.55)" : hexA(regionColour(exp, regionName()), 0.45);
    g.beginPath(); g.arc(p[0] * W, p[1] * H, r, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  const modeBtn = (mode, label, key) => h("button", { class: `btn${ed.mode === mode ? " on" : ""}`, title: `${label} (${key})`,
    onclick: () => { ed.mode = mode; renderBench(); } }, label);
  const nameSel = h("select", { onchange: (e) => { ed.regionName = e.target.value; renderBench(); } },
    [...REGION_NAMES, "other"].map((n) => h("option", { value: n, selected: ed.regionName === n }, n === "other" ? "other…" : n)));
  const custom = ed.regionName === "other" ? h("input", { type: "text", placeholder: "name", size: 10, value: ed.custom,
    oninput: (e) => { ed.custom = e.target.value; } }) : null;
  const size = ed.mode !== "box" ? h("label", {}, "size",
    h("input", { type: "range", min: 0.005, max: 0.12, step: 0.005, value: ed.brushR, oninput: (e) => { ed.brushR = +e.target.value; } })) : null;

  view.regionChips = h("div", { class: "lab-regions" });
  box.append(
    h("div", { class: "lab-tools" },
      h("span", { class: "muted" }, "Draw:"), modeBtn("box", "Box", "x"), modeBtn("brush", "Brush", "r"), modeBtn("erase", "Erase", "e"),
      h("label", {}, "region", nameSel), custom, size),
    h("div", { class: "lab-canvas-wrap" }, canvas),
    view.regionChips,
    h("p", { class: "muted", style: { fontSize: "12px" } },
      "Box: drag a rectangle. Brush: paint over an area (Erase takes paint off). A new box with the same name replaces the old one. ",
      h("b", {}, "mushroom"), " = the whole fruiting body, cap and stem; the battery's \"mushroom only\" and \"background only\" use it. Crops use a region's bounding box."));
  draw();
  renderRegionChips();
}

function renderRegionChips() {
  const exp = view.editor.exp;
  if (!exp || !view.regionChips) return;
  const chips = Object.entries(exp.regions).map(([name, reg]) =>
    h("span", { class: "chip" }, h("span", { class: "lab-swatch", style: { background: regionColour(exp, name) } }),
      name, h("span", { class: "muted" }, reg.kind === "box" ? "box" : "brushed"),
      h("button", { title: `remove ${name}`, "aria-label": `remove region ${name}`, onclick: () => {
        delete exp.regions[name]; view.editor.draw(); renderRegionChips(); updateBuilder();
      } }, "×")));
  put(clear(view.regionChips), chips.length ? chips : h("span", { class: "muted" }, "No regions yet."));
}

function rectOf(a, b) {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hexA(hex, a) {
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function buildBuilder(box, exp) {
  view.builderBox = box;
  view.builderExp = exp;
  box.append(
    h("h4", { style: { marginTop: 0 } }, "Make a variant"),
    view.bControls = h("div"),
    view.bStack = h("div"),
    view.bPreviewWrap = h("div"),
    h("h4", {}, "This photo's variants"),
    view.bPlanned = h("div"));
  updateBuilder();
}

function updateBuilder() {
  const b = view.builder, exp = view.builderExp;
  if (!exp || !view.bControls) return;
  const type = STEP_TYPES.find((t) => t.op === b.op) || STEP_TYPES[0];
  const regionNames = Object.keys(exp.regions);
  const val = (p) => (b.values[`${type.op}.${p.key}`] ?? p.value);
  const setVal = (p, v) => { b.values[`${type.op}.${p.key}`] = v; };

  const opSel = h("select", { "aria-label": "edit", onchange: (e) => { b.op = e.target.value; updateBuilder(); } },
    ["colour", "detail", "region"].map((kind) => h("optgroup", { label: kind },
      STEP_TYPES.filter((t) => t.kind === kind).map((t) => h("option", { value: t.op, selected: t.op === b.op }, t.label)))));
  const params = type.params.map((p) => {
    if (p.region) {
      if (!regionNames.length) return h("span", { class: "muted" }, "draw a region on the photo first");
      if (!regionNames.includes(val(p))) setVal(p, regionNames.includes("mushroom") ? "mushroom" : regionNames[0]);
      return h("label", {}, "region", h("select", { onchange: (e) => setVal(p, e.target.value) },
        regionNames.map((n) => h("option", { value: n, selected: n === val(p) }, n))));
    }
    if (p.fill) {
      return h("label", {}, "fill with", h("select", { onchange: (e) => setVal(p, e.target.value) },
        Object.entries(FILLS).map(([k, label]) => h("option", { value: k, selected: k === val(p) }, label))));
    }
    const out = h("span", { class: "muted", style: { minWidth: "4ch", display: "inline-block" } });
    const show = (v) => { out.textContent = p.pct ? `${v > 0 ? "+" : ""}${Math.round(v * 100)}%` : `${v}`; };
    show(val(p));
    return h("label", {}, p.label, h("input", { type: "range", min: p.min, max: p.max, step: p.step, value: val(p),
      oninput: (e) => { setVal(p, +e.target.value); show(+e.target.value); } }), out);
  });
  const canAdd = !type.params.some((p) => p.region) || regionNames.length;
  const addBtn = h("button", { class: "btn", disabled: !canAdd, onclick: () => {
    const st = { op: type.op };
    for (const p of type.params) st[p.key] = val(p);
    if (st.amount != null) st.amount = Math.round(st.amount * 100) / 100;
    b.steps.push(st);
    updateBuilder();
  } }, b.steps.length ? "Add this step" : "Add step");
  clear(view.bControls).append(
    h("div", { class: "lab-params" }, opSel, params, addBtn),
    h("p", { class: "muted", style: { fontSize: "12px", margin: 0 } }, "Steps stack in order (for example: crop to cap, then grayscale). Blur sizes are pixels on the photo at 1024 px long side."));

  const name = variantName(b.steps);
  const missing = b.steps.filter((s) => s.region && !exp.regions[s.region]).map((s) => s.region);
  const st = view.st;
  const done = hasResult(st, exp.id, name), queued = isQueued(st, exp.id, name);
  put(clear(view.bStack),
    h("ul", { class: "lab-stack" },
      b.steps.length ? b.steps.map((s, i) => h("li", {}, h("span", { class: "chip" }, `${i + 1}. ${shortLabel([s]).toLowerCase()}`,
        h("button", { "aria-label": "remove step", onclick: () => { b.steps.splice(i, 1); updateBuilder(); } }, "×"))))
        : h("li", { class: "muted" }, "No steps: this is the original.")),
    h("div", { class: "lab-row" },
      h("span", {}, "Variant ", h("code", { class: "lab-vname" }, name)),
      h("span", { class: "lab-gap" }),
      b.steps.length ? h("button", { class: "btn", onclick: () => { b.steps = []; updateBuilder(); } }, "Clear") : null,
      h("button", { class: "btn primary", disabled: !!missing.length || done || queued, onclick: () => {
        enqueue(st, exp.id, name, b.steps.map((s) => ({ ...s })));
        refresh();
        updateBuilder();
      } }, done ? "Has a result" : queued ? "Queued" : "Add to queue"),
      done ? h("button", { class: "btn", title: "send it again", onclick: () => {
        enqueue(st, exp.id, name, b.steps.map((s) => ({ ...s })), { force: true }); refresh(); updateBuilder();
      } }, "Run again") : null),
    missing.length ? h("div", { class: "warn", style: { marginTop: "4px" } }, `Region ${missing.join(", ")} isn't drawn on this photo.`) : null,
    h("div", { class: "muted", style: { fontSize: "12px" } }, describeSteps(b.steps)));

  // Preview, on the small copy, after the browser has painted.
  const pv = h("canvas", { class: "lab-preview" });
  clear(view.bPreviewWrap).append(h("h4", {}, "Preview"), pv);
  clearTimeout(view.previewTimer);
  view.previewTimer = setTimeout(() => {
    const out = applyStack(exp.preview, b.steps, exp.regions).img;
    pv.width = out.width; pv.height = out.height;
    pv.getContext("2d").putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
  }, 30);
  renderPlanned();
}

function renderPlanned() {
  const exp = view.builderExp;
  if (!exp || !view.bPlanned || !view.bPlanned.isConnected) return;
  const st = view.st;
  const names = new Map();
  const se = serverExp(st, exp.id);
  if (se) for (const [n, r] of latestByVariant(se)) names.set(n, { result: r });
  for (const q of st.queue) if (q.expId === exp.id && q.state !== "done") names.set(q.name, { ...(names.get(q.name) || {}), q });
  if (!names.size) {
    clear(view.bPlanned).append(h("p", { class: "muted" }, "None yet. Start with the standard battery, or build one above and add it to the queue. Always include the original: shifts are measured from it."));
    return;
  }
  const rows = [...names.entries()].map(([n, v]) => {
    const state = v.q && (v.q.state === "queued" || v.q.state === "sending" || v.q.state === "failed") ? v.q.state : v.result ? "done" : v.q ? v.q.state : "";
    return h("tr", {},
      h("td", {}, h("code", { class: "lab-vname" }, n)),
      h("td", {}, h("span", { class: `lab-state ${state}` }, state === "done" ? "has a result" : state)),
      h("td", {}, v.result ? leanBar(resultLean(v.result), { width: 90 }) : null));
  });
  clear(view.bPlanned).append(h("table", { class: "table" }, h("tbody", {}, rows)));
}

// ------------------------------------------------------------------ queue panel

function renderQueue() {
  const st = view.st;
  const box = clear(view.secQueue);
  const todo = pending(st);
  const shown = st.queue.filter((q) => q.state !== "skipped");
  if (!shown.length && !st.stopNote) return;
  const failed = st.queue.filter((q) => q.state === "failed");
  const noToken = view.ctx.status && view.ctx.status.token === false;
  const total = shown.filter((q) => q.state !== "cancelled").length;
  const finished = shown.filter((q) => q.state === "done").length;
  const cur = st.current;
  let status;
  if (st.running && cur) {
    const secs = Math.round((Date.now() - cur.startedAt) / 1000);
    status = h("div", {},
      h("b", {}, `Sending ${cur.name}`), ` (${sourceName(st, cur.expId)}) · ${secs} s`,
      secs >= 8 ? h("span", { class: "muted" }, " · waiting: most likely Vision's 20-photos-a-minute limit, which the server waits out. Leave it running.") : null);
  } else if (todo.length) {
    status = h("div", {}, h("b", {}, `${plural(todo.length, "call")} waiting to send`), h("span", { class: "muted" }, ` · ${estimate(todo.length)}`));
  } else {
    status = h("div", { class: "muted" }, "Nothing waiting.");
  }
  const pct = total ? Math.round((finished / total) * 100) : 0;
  const list = h("table", { class: "table" }, h("tbody", {}, shown.slice().reverse().map((q) =>
    h("tr", {},
      h("td", {}, h("code", { class: "lab-vname" }, q.name)),
      h("td", { class: "muted" }, sourceName(st, q.expId)),
      h("td", {}, h("span", { class: `lab-state ${q.state}` }, q.state), q.error ? h("span", { class: "muted" }, ` · ${q.error}`) : null),
      h("td", {}, q.state === "queued" && !st.running ? h("button", { class: "btn", "aria-label": "remove from queue",
        onclick: () => { st.queue = st.queue.filter((x) => x !== q); refresh(); } }, "×") : null)))));
  box.append(h("div", { class: "card" },
    h("div", { class: "lab-row" }, h("h3", { style: { margin: 0 } }, "Queue"),
      h("span", { class: "muted" }, `${finished} of ${total} sent`),
      h("span", { class: "lab-gap" }),
      !st.running && (todo.length || failed.length) ? h("button", { class: "btn primary", onclick: () => {
        for (const q of st.queue) if (q.state === "failed") { q.state = "queued"; q.error = null; }
        runQueue(st);
      } }, `Send ${plural(todo.length + failed.length, "photo")}`) : null,
      st.running ? h("button", { class: "btn danger", onclick: () => stopQueue(st) }, "Cancel") : null,
      !st.running && shown.length ? h("button", { class: "btn", onclick: () => {
        st.queue = st.queue.filter((q) => q.state === "queued"); st.stopNote = null; refresh();
      } }, "Clear finished") : null),
    h("div", { class: "lab-progress" }, h("span", { style: { width: `${pct}%` } })),
    status,
    st.stopNote ? h("div", { class: "warn", style: { marginTop: "6px" } }, st.stopNote) : null,
    noToken && !st.running ? h("div", { class: "warn", style: { marginTop: "6px" } }, "The server has no Vision token, so sending will fail. Set $VISION_TOKEN or the token file and restart the server.") : null,
    h("p", { class: "muted", style: { fontSize: "12px", margin: "4px 0 0" } }, "One call at a time, never in parallel. A variant that already has a result is not sent again unless you press Run again. The queue keeps going if you switch tabs."),
    h("details", {}, h("summary", { class: "muted" }, "Calls"), h("div", { class: "lab-queue-list" }, list))));
}

// ------------------------------------------------------------------ results

function renderResults() {
  const st = view.st;
  const box = clear(view.secResults);
  const ids = allExpIds(st).filter((id) => serverExp(st, id) || st.queue.some((q) => q.expId === id));
  if (!ids.length) return;
  ids.sort((a, b) => (a === st.selected ? -1 : b === st.selected ? 1 : 0));
  box.append(h("h3", { style: { margin: "4px 0 8px" } }, "Results by photo"));
  for (const id of ids) box.append(experimentCard(id));
}

function experimentCard(id) {
  const st = view.st, [A, B] = view.species;
  const se = serverExp(st, id) || { experiment: id, variants: [] };
  const { rows, original, selfMatch } = experimentRows(se, lookup(st));
  const queued = st.queue.filter((q) => q.expId === id && (q.state === "queued" || q.state === "sending") && !rows.some((r) => r.name === q.name));
  const exp = st.exps.get(id);
  const thumb = exp ? exp.thumb : (original && original.thumb) || null;
  const head = h("div", { class: "lab-exp-head" },
    thumb ? h("img", { src: thumb, alt: "" }) : h("div", { class: "lab-noimg" }),
    h("div", { style: { flex: 1 } },
      h("b", {}, sourceName(st, id)), " ", h("span", { class: "muted" }, `· ${id} · ${plural(rows.length, "variant")}`),
      original ? h("div", {}, "Original: ", h("b", {}, leanWords(resultLean(original), view.species, original.p_a, original.p_b)),
        h("span", { class: "muted" }, ` (lean ${resultLean(original).toFixed(2)})`)) :
        h("div", { class: "muted" }, "No result for the original yet: shifts are measured from it, so queue \"original\" too.")),
    h("div", { class: "lab-row" },
      exp && st.selected !== id ? h("button", { class: "btn", onclick: () => { st.selected = id; refresh(true); window.scrollTo({ top: view.secBench.offsetTop - 10, behavior: "smooth" }); } }, "Edit") : null,
      rows.length ? h("button", { class: "btn danger", disabled: st.deleting.has(id) || st.queue.some((q) => q.expId === id && q.state === "sending"), onclick: () => deleteExperiment(id) }, st.deleting.has(id) ? "Deleting…" : "Delete results") : null));
  const flag = selfMatch ? h("div", { class: "warn", style: { margin: "6px 0" } },
    h("b", {}, "Not usable: "),
    `Vision's nearest specimen for ${selfMatch.variants.length > 3 ? `${selfMatch.variants.length} of the variants` : selfMatch.variants.join(", ")} is ${Math.round(selfMatch.similarity * 1000) / 10}% similar, so this photo (or one almost the same) is one of Vision's own reference photos and it matched itself. Its leans don't show what Vision looks at; the experiment is left out of the summary. Use a photo that isn't on iNat or MycoMap as a sequenced record.`) : null;
  const card = h("div", { class: "card" }, head, flag);
  if (rows.length) card.append(chart(rows, original));
  const table = h("table", { class: "table lab-results" },
    h("thead", {}, h("tr", {},
      h("th", {}, ""), h("th", {}, "Edit"), h("th", {}, "Vision's lean"),
      h("th", { class: "num" }, h("span", { class: "sp-a" }, shortName(A))), h("th", { class: "num" }, h("span", { class: "sp-b" }, shortName(B))),
      h("th", {}, "Shift from original"), h("th", {}, "Top five"), h("th", {}, "Fungus?"), h("th", { class: "num", title: "best specimen similarity" }, "Nearest"), h("th", {}, ""))),
    h("tbody", {}, rows.map((r) => resultRow(id, r, original)), queued.map((q) => h("tr", {},
      h("td", {}), h("td", {}, h("b", {}, q.steps ? shortLabel(q.steps) : q.name), " ", h("code", { class: "lab-vname" }, q.name)),
      h("td", { colspan: 8 }, h("span", { class: `lab-state ${q.state}` }, q.state === "sending" ? "sending…" : "queued"))))));
  card.append(h("div", { style: { overflowX: "auto" } }, table));
  return card;
}

function resultRow(expId, r, original) {
  const st = view.st, sp = view.species;
  const res = r.result;
  const steps = r.steps;
  const gate = r.gate;
  const gateCell = gate == null ? h("span", { class: "muted" }, "—")
    : gate === "fungus" ? h("span", { class: "muted" }, "fungus")
    : h("span", { class: "lab-gate-bad", title: "The not-a-fungus gate" },
      gate === "not_fungus" ? "not a fungus to Vision: lean means little" : `${gate}: lean means little`);
  let shiftCell = null;
  if (r.name !== "original" && r.shift != null) {
    const cls = Math.abs(r.shift) < 0.05 ? "" : r.shift > 0 ? "to-b" : "to-a";
    shiftCell = h("span", { class: `lab-shift ${cls}` }, shiftWords(r.shift, sp));
    if (!r.gateOk || !r.origGateOk) shiftCell = h("span", {}, shiftCell, h("div", { class: "muted", style: { fontSize: "11px" } }, "not counted (gate)"));
  }
  const top5 = h("ol", { class: "lab-top5" }, (res.top5 || []).slice(0, 5).map((t) =>
    h("li", {}, h("span", { class: t.name === sp[0] ? "sp-a" : t.name === sp[1] ? "sp-b" : "sp" }, shortName(t.name)), " ",
      h("span", { class: "c" }, fmtConf(t.confidence)))));
  const thumb = res.thumb ? h("img", { src: res.thumb, alt: r.name, onclick: () => zoom(res.thumb) }) : h("div", { class: "lab-noimg" });
  const leanTitle = `lean ${r.lean != null ? r.lean.toFixed(3) : "?"} (0 = ${sp[0]}, 1 = ${sp[1]})`;
  return h("tr", {},
    h("td", { class: "lab-thumb" }, thumb),
    h("td", { title: steps ? describeSteps(steps) : "" }, h("b", {}, steps ? shortLabel(steps) : r.name),
      r.runs > 1 ? h("span", { class: "muted" }, ` · run ${r.runs}×, latest shown`) : null,
      h("div", { class: "lab-desc" }, h("code", { class: "lab-vname" }, r.name))),
    h("td", {}, leanBar(r.lean, { width: 120, weak: r.weak, from: r.name !== "original" && original ? resultLean(original) : null, title: leanTitle }),
      h("div", { style: { fontSize: "12px" } }, leanWords(r.lean, sp, res.p_a, res.p_b))),
    h("td", { class: "num" }, fmtConf(res.p_a)), h("td", { class: "num" }, fmtConf(res.p_b)),
    h("td", {}, shiftCell),
    h("td", {}, top5),
    h("td", {}, gateCell),
    h("td", { class: "num" }, res.max_similarity != null ? res.max_similarity.toFixed(3) : "—",
      res.self_match ? h("div", { class: "lab-gate-bad" }, "self-match") : null),
    h("td", {}, st.exps.has(expId) && steps ? h("button", { class: "btn", title: "send this variant again", disabled: isQueued(st, expId, r.name),
      onclick: () => { enqueue(st, expId, r.name, steps, { force: true }); refresh(); } }, "Run again") : null));
}

function chart(rows, original) {
  const sp = view.species;
  const list = rows.filter((r) => r.lean != null);
  const W = 640, L = 150, R = 20, top = 22, rowH = 18, H = top + list.length * rowH + 16;
  const x = (v) => L + v * (W - L - R);
  const s = svg("svg", { class: "lab-chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Vision's lean per variant" });
  s.append(
    svg("text", { x: x(0), y: 12, class: "lbl-a", "text-anchor": "start" }, `← ${shortName(sp[0])}`),
    svg("text", { x: x(1), y: 12, class: "lbl-b", "text-anchor": "end" }, `${shortName(sp[1])} →`),
    svg("text", { x: x(0.5), y: 12, class: "lbl-m", "text-anchor": "middle" }, "undecided"),
    svg("line", { x1: x(0), x2: x(1), y1: top - 4, y2: top - 4, class: "ax" }),
    svg("line", { x1: x(0.5), x2: x(0.5), y1: top - 6, y2: H - 10, class: "ax" }));
  const oLean = original ? resultLean(original) : null;
  if (original) s.append(svg("line", { x1: x(oLean), x2: x(oLean), y1: top - 6, y2: H - 10, class: "orig" }));
  list.forEach((r, i) => {
    const y = top + i * rowH + rowH / 2;
    const label = r.steps ? shortLabel(r.steps) : r.name;
    s.append(svg("text", { x: L - 8, y: y + 4, "text-anchor": "end" }, label.length > 24 ? label.slice(0, 23) + "…" : label));
    if (original && r.name !== "original") s.append(svg("line", { x1: x(oLean), x2: x(r.lean), y1: y, y2: y, class: "seg" }));
    const cls = !r.gateOk || r.weak ? "dot-g" : r.lean < 0.5 ? "dot-a" : r.lean > 0.5 ? "dot-b" : "dot-n";
    s.append(svg("circle", { cx: x(r.lean), cy: y, r: 5, class: cls },
      svg("title", {}, `${label}: lean ${r.lean.toFixed(2)}${r.shift != null ? `, shift ${fmtSigned(r.shift)}` : ""}${r.gate == null ? " (no fungus verdict)" : !r.gateOk ? " (not seen as a fungus)" : ""}`)));
  });
  return s;
}

function zoom(src) {
  const z = h("div", { class: "lab-zoom", onclick: () => z.remove() }, h("img", { src, alt: "" }));
  view.root.append(z);
}

// While the DELETE is out the queue sends nothing for this experiment (runQueue skips it),
// and a cancelled call still out at Vision is dropped by the server (it started before the
// deletion), so no result can land after the deletion; on failure its queued edits are still there.
async function deleteExperiment(id) {
  const st = view.st;
  if (!confirm(`Delete every saved result of "${sourceName(st, id)}"? This can't be undone.`)) return;
  if (st.deleting.has(id) || st.queue.some((q) => q.expId === id && q.state === "sending")) return;
  st.deleting.add(id);
  refresh();
  try {
    await st.api(`${runPath(st)}/experiments/${encodeURIComponent(id)}`, { method: "DELETE" });
    st.server = st.server.filter((e) => e.experiment !== id); st.gen++;
    st.queue = st.queue.filter((q) => q.expId !== id || q.state === "sending");
  } catch (e) {
    alert(`Couldn't delete: ${e.message || e}`);
  } finally {
    st.deleting.delete(id);
    refresh(true);
  }
}

// ------------------------------------------------------------------ summary

function renderSummary() {
  const st = view.st, sp = view.species;
  const box = clear(view.secSummary);
  if (!st.server.length) return;
  const s = summarise(st.server, sp, lookup(st));
  if (!s.groups.length && !s.unusable.length) return;
  const table = h("table", { class: "table" },
    h("thead", {}, h("tr", {}, h("th", {}, "Edit"), h("th", { class: "num" }, "Photos"),
      h("th", { class: "num" }, h("span", { class: "sp-a" }, `→ ${epithet(sp[0])}`)), h("th", { class: "num" }, h("span", { class: "sp-b" }, `→ ${epithet(sp[1])}`)),
      h("th", { class: "num" }, "barely"), h("th", { class: "num" }, "flipped"), h("th", {}, "Average shift"), h("th", { class: "num" }, "not a fungus"))),
    h("tbody", {}, s.groups.map((g) => h("tr", {},
      h("td", {}, h("b", {}, g.label), " ", h("code", { class: "lab-vname" }, g.name)),
      h("td", { class: "num" }, g.n), h("td", { class: "num" }, g.down), h("td", { class: "num" }, g.up),
      h("td", { class: "num" }, g.flat), h("td", { class: "num" }, g.flips),
      h("td", {}, g.mean != null ? h("span", {}, leanBar(0.5 + g.mean, { width: 100, from: 0.5, title: "average shift drawn from the middle" }), " ",
        h("span", { class: `lab-shift ${Math.abs(g.mean) < 0.05 ? "" : g.mean > 0 ? "to-b" : "to-a"}` }, shiftWords(g.mean, sp))) : "—"),
      h("td", { class: "num" }, g.gated || "")))));
  const note = h("span", { class: "muted" });
  const copyBtn = h("button", { class: "btn", onclick: async () => {
    copyBtn.disabled = true; note.textContent = " appending…";
    try {
      await appendToNotes(s.text);
      note.textContent = " appended to the run's notes.";
    } catch (e) {
      note.textContent = ` couldn't append: ${e.message || e}`;
    } finally { copyBtn.disabled = false; }
  } }, "Copy summary to notes");
  box.append(h("div", { class: "card lab-summary" },
    h("div", { class: "lab-row" }, h("h3", { style: { margin: 0 } }, "What moves Vision, across photos"), h("span", { class: "lab-gap" }), copyBtn, note),
    h("p", {}, s.head[0]),
    h("p", { class: "muted" }, s.head[1]),
    s.usable.length && s.usable.length < 5 ? h("p", { class: "warn" }, `Only ${plural(s.usable.length, "usable photo")} so far: read every line below as anecdote.`) : null,
    h("ul", {}, s.groups.map((g) => h("li", {}, g.sentence))),
    s.groups.length ? h("div", { style: { overflowX: "auto" } }, table) : null,
    s.groups.length ? null : h("p", { class: "muted" }, "Nothing to pool yet: a photo counts once it has a result for the original and for at least one edit, and Vision did not match it to itself."),
    h("p", { class: "muted", style: { fontSize: "12px" } },
      `"Barely" = moved less than 0.05. "Flipped" = Vision's call changed side. Edits after which Vision no longer saw a fungus, or gave no verdict, are not counted in the shift, nor are photos where that was already so for the original. Variants are compared by name, so the same edit on different photos is pooled.`)));
}

// The server appends under its notes lock, so a pin made meanwhile is kept.
async function appendToNotes(text) {
  const st = view.st;
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  await st.api(`${runPath(st)}/notes/append`, { body: { text: `## Edit lab summary, ${stamp}\n\n${text}\n` } });
}

// keyboard: x / r / e switch the drawing tool while the bench is shown
function onKey(e) {
  if (!view || !view.editor.canvas || !view.editor.canvas.isConnected) return;
  if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const m = { x: "box", r: "brush", e: "erase" }[e.key];
  if (m) { view.editor.mode = m; renderBench(); }
}

export default {
  id: "lab",
  title: "Edit lab",
  mount(el, ctx) {
    mount(el, ctx);
    document.addEventListener("keydown", onKey);
  },
  unmount() {
    document.removeEventListener("keydown", onKey);
    unmount();
  },
};

export const _test = { estimate, storeFor };
