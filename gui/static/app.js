// app.js: the shell. Run picker, tab bar, status line, and the ctx each tab is given.
// The current run, tab and the tab's own parameters live in the URL hash:
//   #run=pluteus-cervinus-hongoi&tab=gallery&preset=a-called-b&side=east&split=-115
import * as stats from "./stats.js";
import * as ui from "./ui.js";
import { h, clear } from "./ui.js";

const TABS = [
  { id: "runs", title: "Runs", needsRun: false },
  { id: "report", title: "Report", needsRun: true },
  { id: "gallery", title: "Gallery", needsRun: true },
  { id: "views", title: "Views", needsRun: true },
  { id: "lab", title: "Edit lab", needsRun: true },
  { id: "quiz", title: "Quiz", needsRun: true },
  { id: "notes", title: "Notes", needsRun: true },
];

const $main = document.getElementById("tab");
const $tabs = document.getElementById("tabs");
const $pick = document.getElementById("runpick");
const $status = document.getElementById("status");

let runs = [];               // GET /api/runs
let status = null;           // GET /api/status
let current = null;          // {run, tab, key, mod, el, ac}
const modules = new Map();   // id -> module promise
const rowsCache = new Map(); // run -> Promise<rows answer>

// ------------------------------------------------------------- API

export async function api(path, opts = {}) {
  const o = { method: opts.method || (opts.body !== undefined ? "POST" : "GET"), headers: {} };
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData) o.body = opts.body;
    else { o.body = JSON.stringify(opts.body); o.headers["Content-Type"] = "application/json"; }
  }
  if (opts.signal) o.signal = opts.signal;
  if (opts.keepalive) o.keepalive = true;
  const res = await fetch("/api" + (path.startsWith("/") ? path : "/" + path), o);
  let data = null, parsed = true;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = null; parsed = false; }
  if (!res.ok) {
    const msg = (data && data.error) || `${res.status} ${res.statusText}${text && !data ? ": " + text.slice(0, 200) : ""}`;
    const e = new Error(msg);
    e.status = res.status;
    e.data = data;
    throw e;
  }
  if (!parsed) throw new Error("not JSON: " + text.slice(0, 120));
  return data;
}

// ------------------------------------------------------------- hash

function readHash() {
  const q = new URLSearchParams(location.hash.replace(/^#/, ""));
  const p = {};
  for (const [k, v] of q) p[k] = v;
  const run = p.run || null, tab = p.tab || null;
  delete p.run;
  delete p.tab;
  return { run, tab, params: p };
}

function makeHash(run, tab, params) {
  const q = new URLSearchParams();
  if (run) q.set("run", run);
  if (tab) q.set("tab", tab);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  }
  return "#" + q.toString().replace(/%2C/g, ",");
}

function go(tabId, params = {}, { run } = {}) {
  const cur = readHash();
  const p = { ...params };
  const r = run !== undefined ? run : p.run !== undefined ? p.run : cur.run;
  delete p.run;
  const hash = makeHash(r, tabId || cur.tab, p);
  if (hash === location.hash) route(true);
  else location.hash = hash;
}

// Change the current tab's params in the URL without re-mounting it (for filters).
function setParams(params, { push = false } = {}) {
  const cur = readHash();
  const hash = makeHash(cur.run, cur.tab, params);
  if (hash === location.hash) return;
  if (push) history.pushState(null, "", hash);
  else history.replaceState(null, "", hash);
  if (current) current.key = keyOf(readHash());
}

function keyOf(hs) {
  return makeHash(hs.run, hs.tab, hs.params);
}

// ------------------------------------------------------------- runs + status

async function loadRuns() {
  try {
    runs = await api("/runs");
  } catch (e) {
    runs = [];
    $status.dataset.runsError = e.message;
  }
  drawPicker();
  drawStatus();
  return runs;
}

function runInfo(name) {
  return runs.find((r) => r.name === name) || null;
}

function drawPicker() {
  const cur = readHash().run;
  clear($pick);
  if (!runs.length) $pick.append(h("option", { value: "" }, "no runs yet"));
  for (const r of runs) {
    const [A, B] = r.species || ["?", "?"];
    $pick.append(h("option", { value: r.name, selected: r.name === cur }, `${r.name}  (${ui.short(A)} vs ${ui.short(B)})`));
  }
  if (cur && !runInfo(cur)) $pick.append(h("option", { value: cur, selected: true }, `${cur} (not found)`));
}

$pick.addEventListener("change", () => {
  const cur = readHash();
  try { localStorage.setItem("vc.lastRun", $pick.value); } catch { /* private window */ }
  go(cur.tab || "report", {}, { run: $pick.value });
});

function drawTabs(active) {
  clear($tabs);
  TABS.forEach((t, i) => {
    const cur = readHash();
    $tabs.append(h("a", { href: makeHash(cur.run, t.id, {}), "aria-current": t.id === active ? "page" : null,
      title: `${t.title} (Alt+${i + 1})` }, t.title));
  });
}

function jobText(r) {
  const j = r.job;
  const k = j.known || {};
  const [A, B] = (r.species || ["A", "B"]).map(ui.epithet);
  return `${j.step} ${r.name}: asked ${j.asked ?? 0}, known ${A} ${k.A ?? 0} / ${B} ${k.B ?? 0}, queued ${j.queued ?? 0}`;
}

function drawStatus() {
  clear($status);
  if (status) {
    $status.append(h("span", { title: status.token ? "The server has a Vision token (it never reaches this page)." : "No token: set $VISION_TOKEN or the token file and restart the server." },
      h("span", { class: "dot " + (status.token ? "ok" : "bad") }), status.token ? "token" : "no token"));
    const m = status.model;
    $status.append(h("span", { title: status.error || (status.vision_ok ? "Vision answered" : "Vision did not answer") },
      h("span", { class: "dot " + (status.vision_ok ? "ok" : "bad") }),
      m ? `Vision ${m.version || m.label || m.id || "model"}${m.data && m.data.snapshot ? `, trained on records to ${m.data.snapshot}` : ""}` : "Vision: no model",
      status.error ? h("span", { class: "warn", style: "margin-left:4px" }, status.error) : null));
  } else {
    $status.append(h("span", null, "status…"));
  }
  const busy = runs.filter((r) => r.job && r.job.state === "running");
  for (const r of busy) {
    $status.append(h("a", { href: makeHash(r.name, "runs", {}), class: "muted" }, h("span", { class: "dot busy" }), jobText(r)));
  }
  if ($status.dataset.runsError) $status.append(h("span", { class: "warn" }, "runs: " + $status.dataset.runsError));
}

async function pollStatus() {
  try { status = await api("/status"); } catch (e) { status = { token: false, model: null, vision_ok: false, error: e.message }; }
  drawStatus();
}

// Each run's job as last seen by pollRuns (start, state, end), so that a job that started and
// finished between two polls, or was seen by another loadRuns() call, still counts as finished.
const seenJobs = new Map();
const jobSig = (r) => (r.job ? `${r.job.started}|${r.job.state}|${r.job.finished}` : "");
async function pollRuns() {
  delete $status.dataset.runsError;
  await loadRuns();
  const busy = runs.some((r) => r.job && r.job.state === "running");
  // A job that finished since the last poll changes the records: drop that run's cached rows.
  for (const r of runs) {
    const sig = jobSig(r);
    if ((seenJobs.get(r.name) ?? "") !== sig && r.job && r.job.state !== "running") {
      rowsCache.delete(r.name);
      window.dispatchEvent(new CustomEvent("vc:job-finished", { detail: { run: r.name, job: r.job } }));
    }
    seenJobs.set(r.name, sig);
  }
  setTimeout(pollRuns, busy ? 3000 : 20000);
}

// ------------------------------------------------------------- ctx and mounting

function makeCtx(run, tab, params, signal) {
  const info = runInfo(run);
  const ctx = {
    run,
    // Aborted when the shell leaves this mount: check after every await before touching the
    // page, registering listeners or opening dialogs.
    signal,
    alive: () => !signal.aborted,
    species: info ? info.species : [null, null],
    runInfo: info,
    status,
    params: { ...params },
    stats,
    ui,
    api,
    rows() {
      if (!run) return Promise.reject(new Error("no run chosen"));
      if (!rowsCache.has(run)) {
        const p = api(`/runs/${encodeURIComponent(run)}/rows`);
        p.catch(() => rowsCache.delete(run));
        rowsCache.set(run, p);
      }
      return rowsCache.get(run);
    },
    invalidate() { rowsCache.delete(run); },
    go(tabId, p = {}) { go(tabId, p); },
    setParams(p, o) { if (signal.aborted) return; ctx.params = { ...p }; setParams(p, o); },
    refreshRuns: () => loadRuns(),
    tabs: TABS.map((t) => t.id),
  };
  return ctx;
}

function card(title, msg, extra) {
  return h("div", { class: "card placeholder" }, h("h2", null, title), h("p", { class: "muted" }, msg), extra || null);
}

function loadModule(id) {
  if (!modules.has(id)) {
    const p = import(`./tabs/${id}.js`);
    p.catch(() => modules.delete(id));
    modules.set(id, p);
  }
  return modules.get(id);
}

async function route(force = false) {
  const hs = readHash();
  let { run, tab } = hs;
  if (!run && runs.length) {
    let last = null;
    try { last = localStorage.getItem("vc.lastRun"); } catch { /* ignore */ }
    run = runInfo(last) ? last : runs[0].name;
  }
  if (!tab) tab = run ? "report" : "runs";
  if (!TABS.some((t) => t.id === tab)) tab = "runs";
  if (run !== hs.run || tab !== hs.tab) {
    history.replaceState(null, "", makeHash(run, tab, hs.params));
  }
  const key = keyOf(readHash());
  drawTabs(tab);
  drawPicker();
  if (!force && current && current.key === key) return;
  const meta = TABS.find((t) => t.id === tab);
  document.title = `${meta.title}${run ? " · " + run : ""} · vision-checker`;

  if (current) current.ac.abort();
  if (current && current.mod && current.mod.unmount) {
    try { current.mod.unmount(); } catch (e) { console.error(e); }
  }
  clear($main);
  const el = h("div", { class: "tab-" + tab });
  $main.append(el);
  current = { run, tab, key, mod: null, el, ac: new AbortController() };
  const mine = current;

  if (meta.needsRun && !run) {
    el.append(card("No run yet", "Make a comparison in the Runs tab first.", h("a", { class: "btn", href: makeHash(null, "runs", {}) }, "Runs")));
    return;
  }
  let mod;
  try {
    mod = (await loadModule(tab)).default;
    if (!mod || typeof mod.mount !== "function") throw new Error("the module has no default export with mount()");
  } catch (e) {
    if (mine !== current) return;
    el.append(card(`${meta.title}: not built yet`, `This tab's module (tabs/${tab}.js) is missing or failed to load.`,
      h("pre", { class: "log" }, String(e && e.message || e))));
    return;
  }
  if (mine !== current) return;
  current.mod = mod;
  try {
    await mod.mount(el, makeCtx(run, tab, readHash().params, mine.ac.signal));
  } catch (e) {
    console.error(e);
    if (mine !== current) return;
    el.append(card(`${meta.title}: something went wrong`, "The tab threw an error. The other tabs still work.",
      h("pre", { class: "log" }, String((e && e.stack) || e))));
  }
}

window.addEventListener("hashchange", () => route());
window.addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey) return;
  const n = Number(e.key);
  if (n >= 1 && n <= TABS.length) {
    e.preventDefault();
    go(TABS[n - 1].id, {});
  }
});

(async function start() {
  pollStatus();
  setInterval(pollStatus, 60000);
  await loadRuns();
  for (const r of runs) seenJobs.set(r.name, jobSig(r));
  route(true);
  setTimeout(pollRuns, runs.some((r) => r.job && r.job.state === "running") ? 3000 : 20000);
})();
