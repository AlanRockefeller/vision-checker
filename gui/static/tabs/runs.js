// Runs: the list of runs, a new comparison, seeds, and the collect / meta jobs.
import { h, clear, epithet, short, errorCard, debounce, when } from "../ui.js";

let timer = null;
let alive = false;

// Pasted text -> [{source, id}] and the bits that weren't understood.
export function parseIds(text, defaultSource = "inat") {
  const items = [], bad = [];
  const seen = new Set();
  for (const tok of text.split(/[\s,;]+/).filter(Boolean)) {
    let m, source = null, id = null;
    if ((m = tok.match(/inaturalist\.(?:org|ca|nz|[a-z.]+)\/observations\/(\d+)/i))) { source = "inat"; id = m[1]; }
    else if ((m = tok.match(/mushroomobserver\.org\/(?:observations?\/|obs\/|observer\/show_observation\/)?(\d+)/i))) { source = "mo"; id = m[1]; }
    else if ((m = tok.match(/^(inat|mo)[:_/](\d+)$/i))) { source = m[1].toLowerCase(); id = m[2]; }
    else if ((m = tok.match(/^(\d+)$/))) { source = defaultSource; id = m[1]; }
    if (!source) { bad.push(tok); continue; }
    const k = `${source}_${id}`;
    if (!seen.has(k)) { seen.add(k); items.push({ source, id }); }
  }
  return { items, bad };
}

// "Pluteus cervinus", "Pluteus hongoi" -> "pluteus-cervinus-hongoi"
export function suggestName(a, b) {
  const slug = (x) => x.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!a || !b) return "";
  const pa = a.split(" "), pb = b.split(" ");
  const name = pa[0] === pb[0] && pa.length > 1 && pb.length > 1 ? `${pa.join(" ")} ${pb.slice(1).join(" ")}` : `${a} ${b}`;
  return slug(name).slice(0, 60).replace(/-$/, "");
}

export default {
  id: "runs",
  title: "Runs",
  async mount(el, ctx) {
    alive = true;
    const R = ctx.run ? `/runs/${encodeURIComponent(ctx.run)}` : null;
    const listBox = h("div"), newBox = h("div"), seedBox = h("div"), jobBox = h("div");
    el.append(listBox, h("div", { class: "grid2" }, jobBox, newBox), seedBox);

    // ------------------------------------------------------- list
    async function drawList() {
      let runs;
      try { runs = await ctx.api("/runs"); } catch (e) { clear(listBox).append(errorCard("Could not list the runs", e)); return; }
      clear(listBox).append(h("div", { class: "card" }, h("h2", null, "Runs"),
        runs.length ? h("div", { class: "table-wrap" }, h("table", { class: "table" },
          h("tr", null, h("th", null, "run"), h("th", null, "A vs B"), h("th", { class: "num" }, "reached A / held"), h("th", { class: "num" }, "reached B / held"),
            h("th", { class: "num" }, "answers"), h("th", null, "iNat data"), h("th", null, "model"), h("th", null, "started"), h("th", null, "job")),
          runs.map((r) => {
            const [A, B] = r.species || [];
            const held = r.held || {};
            return h("tr", { style: r.name === ctx.run ? "font-weight:600" : "" },
              h("td", null, h("a", { href: `#run=${encodeURIComponent(r.name)}&tab=report` }, r.name), r.name === ctx.run ? h("span", { class: "muted small" }, " (current)") : null),
              h("td", null, h("i", { class: "sp-a" }, short(A)), " vs ", h("i", { class: "sp-b" }, short(B))),
              h("td", { class: "num" }, `${r.records?.A ?? 0} / ${held[A] ?? "?"}`),
              h("td", { class: "num" }, `${r.records?.B ?? 0} / ${held[B] ?? "?"}`),
              h("td", { class: "num" }, r.answers ?? 0),
              h("td", null, r.has_meta ? "yes" : h("span", { class: "muted" }, "not yet")),
              h("td", { class: "small" }, r.model || r.model_version || "?"),
              h("td", { class: "small" }, r.started ? r.started.slice(0, 10) : ""),
              h("td", { class: "small" }, r.job ? `${r.job.step}: ${r.job.state}` : ""));
          }))) : h("p", { class: "empty" }, "No runs yet: make one below."),
        h("p", { class: "help" }, "“Reached” counts the records the walk has found under each name (labels.json); the report scores those that are reference records.")));
    }

    // ------------------------------------------------------- new comparison
    function drawNew() {
      const pick = [null, null];
      const counts = [h("span", { class: "small muted" }), h("span", { class: "small muted" })];
      const nameIn = h("input", { type: "text", placeholder: "run name", pattern: "[a-z0-9-]{1,60}", style: "width:22em" });
      let nameTouched = false;
      nameIn.addEventListener("input", () => { nameTouched = true; });
      const msg = h("p", { class: "small" });
      // Which model the run asks (GET /models via the server's status); the default first.
      const modelSel = h("select", { title: "the Vision model this run asks; a run keeps one model" },
        h("option", { value: "" }, "Vision's default model"));
      ctx.api("/status").then((st) => {
        for (const m of (st && st.models) || []) modelSel.append(h("option", { value: m.id }, `${m.label}${m.default ? " (default)" : ""}`));
      }).catch(() => {});
      const lists = [h("datalist", { id: "sp-a-list" }), h("datalist", { id: "sp-b-list" })];
      const inputs = [0, 1].map((i) => {
        const inp = h("input", { type: "text", list: lists[i].id, placeholder: i ? "species B, e.g. Pluteus hongoi" : "species A, e.g. Pluteus cervinus", style: "width:20em", autocomplete: "off" });
        let last = [];
        const look = debounce(async () => {
          const q = inp.value.trim();
          if (q.length < 2) return;
          try {
            last = await ctx.api(`/species?q=${encodeURIComponent(q)}&limit=30`);
            clear(lists[i]).append(...last.map((x) => h("option", { value: x.name }, `${x.records} records`)));
            settle();
          } catch (e) { counts[i].textContent = e.message; }
        }, 250);
        const settle = () => {
          const hit = last.find((x) => x.name.toLowerCase() === inp.value.trim().toLowerCase());
          pick[i] = hit ? hit.name : null;
          counts[i].textContent = hit ? `Vision holds ${hit.records} records` : inp.value.trim() ? "pick a name from the list (Vision's spelling)" : "";
          if (!nameTouched && pick[0] && pick[1]) nameIn.value = suggestName(pick[0], pick[1]);
        };
        inp.addEventListener("input", () => { settle(); look(); });
        inp.addEventListener("change", settle);
        return inp;
      });
      const make = h("button", { class: "btn primary", onclick: async () => {
        msg.textContent = "";
        if (!pick[0] || !pick[1]) { msg.textContent = "Pick both names from Vision's list."; return; }
        if (pick[0] === pick[1]) { msg.textContent = "Pick two different names."; return; }
        const name = nameIn.value.trim();
        if (!/^[a-z0-9-]{1,60}$/.test(name)) { msg.textContent = "Run names are lowercase letters, digits and dashes, up to 60."; return; }
        make.disabled = true;
        try {
          await ctx.api("/runs", { body: { name, species: pick, ...(modelSel.value ? { model: modelSel.value } : {}) } });
          await ctx.refreshRuns();
          ctx.go("runs", { run: name });
        } catch (e) { msg.textContent = e.message; msg.className = "error"; make.disabled = false; }
      } }, "make the run");
      clear(newBox).append(h("div", { class: "card" }, h("h3", null, "New comparison"),
        lists,
        h("div", { class: "stack" },
          h("div", { class: "row" }, h("span", { class: "sp-a", style: "width:1.2em" }, "A"), inputs[0], counts[0]),
          h("div", { class: "row" }, h("span", { class: "sp-b", style: "width:1.2em" }, "B"), inputs[1], counts[1]),
          h("div", { class: "row" }, h("span", { style: "width:1.2em" }), modelSel),
          h("div", { class: "row" }, h("span", { style: "width:1.2em" }), nameIn, make)),
        msg,
        h("p", { class: "help" }, "Names as Vision spells them (its taxon counts). Then add seeds and collect.")));
    }

    // ------------------------------------------------------- seeds
    async function drawSeeds() {
      if (!R) { clear(seedBox); return; }
      const [A, B] = ctx.species;
      let seeds = [];
      try { seeds = await ctx.api(`${R}/seeds`); } catch (e) { clear(seedBox).append(errorCard("Could not read the seeds", e)); return; }
      const msg = h("p", { class: "small" });
      const say = (t, cls = "") => { msg.textContent = t; msg.className = "small " + cls; };
      const added = (res) => { say(`Added ${res.added} seed${res.added === 1 ? "" : "s"}.`); setTimeout(drawSeeds, 1200); };

      // paste
      const ta = h("textarea", { rows: 4, placeholder: "iNat or Mushroom Observer ids or URLs, any separators:\nhttps://www.inaturalist.org/observations/326251022\n256061678  mo:123456" });
      const src = h("select", null, h("option", { value: "inat" }, "bare numbers are iNat"), h("option", { value: "mo" }, "bare numbers are MO"));
      const lab = h("select", null, h("option", { value: A }, A), h("option", { value: B }, B));
      const tag = h("input", { type: "text", placeholder: "tag (optional), e.g. Dark cervinus", style: "width:16em" });
      const preview = h("span", { class: "small muted" });
      ta.addEventListener("input", () => {
        const p = parseIds(ta.value, src.value);
        preview.textContent = `${p.items.length} ids${p.bad.length ? `; not understood: ${p.bad.slice(0, 4).join(" ")}${p.bad.length > 4 ? "…" : ""}` : ""}`;
      });
      const pasteBtn = h("button", { class: "btn primary", onclick: async () => {
        const p = parseIds(ta.value, src.value);
        if (!p.items.length) { say("No ids found.", "warn"); return; }
        try {
          added(await ctx.api(`${R}/seeds`, { body: { items: p.items.map((x) => ({ ...x, label: lab.value, tag: tag.value.trim() || null })) } }));
          ta.value = "";
          preview.textContent = "";
        } catch (e) { say(e.message, "error"); }
      } }, "add these seeds");

      // iNat field
      const field = h("input", { type: "text", placeholder: "observation field, e.g. Pluteus cervinus group", style: "width:20em" });
      const value = h("input", { type: "text", placeholder: "value (optional)", style: "width:12em" });
      const fieldBtn = h("button", { class: "btn", onclick: async () => {
        if (!field.value.trim()) { say("Give the field's name.", "warn"); return; }
        fieldBtn.disabled = true;
        say("Asking iNat (one page a second)…");
        try { added(await ctx.api(`${R}/seeds`, { body: { inat_field: field.value.trim(), value: value.value.trim() || null } })); }
        catch (e) { say(e.message, "error"); }
        fieldBtn.disabled = false;
      } }, "add from the field");

      // borrow
      const borrowBtn = h("button", { class: "btn", onclick: async () => {
        borrowBtn.disabled = true;
        say("Looking through the other runs…");
        try { added(await ctx.api(`${R}/seeds`, { body: { from_runs: true } })); } catch (e) { say(e.message, "error"); }
        borrowBtn.disabled = false;
      } }, "borrow from my other runs");

      const byLabel = {};
      for (const sd of seeds) byLabel[sd.label] = (byLabel[sd.label] || 0) + 1;
      const tags = {};
      for (const sd of seeds) if (sd.tag) tags[sd.tag] = (tags[sd.tag] || 0) + 1;

      clear(seedBox).append(h("div", { class: "card" }, h("h3", null, `Seeds for ${ctx.run}`),
        h("p", { class: "help" }, "Vision has no list of its reference records. ", h("b", null, "Collect"),
          " starts from a few seed observations and walks outward: every nearest match Vision names as ", h("i", null, A), " or ", h("i", null, B),
          " is itself a DNA-validated reference record, and is asked next. So a few seeds of each species reach most of them. ",
          "Records nobody lists as a nearest match are never reached."),
        h("p", { class: "warn small" }, "A seed should be a DNA-validated reference record. One that isn't makes Vision read its photos from iNat and keep that answer (it then stays out of the report's tables). Ids are only ever ones you typed or that came from Vision's lists."),
        h("p", { class: "small" }, `${seeds.length} seeds: `, Object.entries(byLabel).map(([k, v]) => `${short(k)} ${v}`).join(", ") || "none yet",
          Object.keys(tags).length ? h("span", { class: "muted" }, ` · tags: ${Object.entries(tags).map(([k, v]) => `${k} ${v}`).join(", ")}`) : null),
        h("div", { class: "grid3" },
          h("div", { class: "card flat" }, h("h4", null, "Paste ids or URLs"), ta, h("div", { class: "row", style: "margin-top:6px" }, src, "label", lab), h("div", { class: "row", style: "margin-top:6px" }, tag, pasteBtn), preview),
          h("div", { class: "card flat" }, h("h4", null, "An iNat observation field"), h("div", { class: "stack" }, field, value, fieldBtn),
            h("p", { class: "help" }, "Every observation carrying the field (or that value of it). Its label is the observation's iNat name until Vision's own label is seen; the field's value becomes its tag.")),
          h("div", { class: "card flat" }, h("h4", null, "Borrow from my other runs"), borrowBtn,
            h("p", { class: "help" }, `Every reference record labelled ${A} or ${B} that another run's answers know of. Answers already asked with the same options are copied, so they are not asked again.`))),
        msg,
        seeds.length ? h("details", null, h("summary", null, `the ${seeds.length} seeds`),
          h("div", { style: "max-height:300px;overflow:auto" }, h("table", { class: "table compact" },
            h("tr", null, h("th", null, "source"), h("th", null, "id"), h("th", null, "label"), h("th", null, "tag")),
            seeds.map((sd) => h("tr", null, h("td", null, sd.source),
              h("td", { class: "mono" }, h("a", { href: sd.source === "inat" ? `https://www.inaturalist.org/observations/${sd.id}` : `https://mushroomobserver.org/${sd.id}`, target: "_blank", rel: "noopener" }, sd.id)),
              h("td", null, h("i", null, sd.label)), h("td", null, sd.tag || "")))))) : null));
    }

    // ------------------------------------------------------- jobs
    let lastState = null;
    async function drawJob() {
      if (!R) { clear(jobBox).append(h("div", { class: "card" }, h("h3", null, "Jobs"), h("p", { class: "muted" }, "Pick or make a run first."))); return; }
      let job = null, err = null;
      try { job = await ctx.api(`${R}/job`); } catch (e) { if (e.status !== 404) err = e; }   // 404: no job since the server started
      if (!alive) return;
      const running = job && job.state === "running";
      const limit = h("input", { type: "number", min: 1, step: 1, placeholder: "all", style: "width:5em", title: "stop after this many records (a trial run)" });
      const msg = h("span", { class: "small" });
      const rerun = h("input", { type: "checkbox" });
      const start = (step) => async () => {
        try {
          await ctx.api(`${R}/job`, { body: { step, limit: step === "collect" && limit.value ? Number(limit.value) : null, ...(step === "collect" && rerun.checked ? { rerun: true } : {}) } });
          drawJob();
        } catch (e) { msg.textContent = e.message; msg.className = "small error"; }
      };
      const [A, B] = ctx.species.map(epithet);
      const k = (job && job.known) || {};
      clear(jobBox).append(h("div", { class: "card" }, h("h3", null, "Ask Vision, then iNat"),
        err ? h("p", { class: "error" }, err.message) : null,
        h("div", { class: "row" },
          h("button", { class: "btn primary", disabled: running, onclick: start("collect"), title: "ask Vision about every reachable reference record, one at a time (2–3 s each)" }, "collect"),
          h("label", { class: "small" }, "trial: only ", limit, " records"),
          h("label", { class: "small", title: "ask again the records answered under an older answers_version, and make Vision answer afresh instead of giving back the answer it kept" }, rerun, " rerun stale"),
          h("button", { class: "btn", disabled: running, onclick: start("meta"), title: "public iNat data for the records: date, place, observer, notes (100 a request, paced)" }, "meta"),
          running ? h("button", { class: "btn danger", onclick: async () => { try { await ctx.api(`${R}/job/cancel`, { method: "POST", body: {} }); drawJob(); } catch (e) { msg.textContent = e.message; } } }, "cancel") : null,
          msg),
        h("p", { class: "help" }, h("b", null, "collect"), " asks Vision about each record with itself left out (cached: re-running only asks what's new). ",
          h("b", null, "meta"), " fetches iNat's public data for the report's region, season and observer checks. One collect at a time across runs."),
        job ? h("div", null,
          h("p", { class: "small" }, h("span", { class: "dot " + (running ? "busy" : job.state === "done" ? "ok" : "bad") }),
            h("b", null, `${job.step}: ${job.state}`), ` · started ${when(job.started)}`, job.finished ? ` · finished ${when(job.finished)}` : "",
            job.step === "collect" ? ` · asked ${job.asked ?? 0}, known ${A} ${k.A ?? 0} / ${B} ${k.B ?? 0}, queued ${job.queued ?? 0}` : ""),
          h("pre", { class: "log" }, (job.log || []).join("\n") || "(no output yet)")) : h("p", { class: "muted small" }, "No job has run since the server started.")));
      const pre = jobBox.querySelector("pre.log");
      if (pre) pre.scrollTop = pre.scrollHeight;
      if (lastState === "running" && job && job.state !== "running") { ctx.invalidate(); drawList(); drawSeeds(); }
      lastState = job && job.state;
      clearTimeout(timer);
      if (alive) timer = setTimeout(drawJob, running ? 2000 : 15000);
    }

    drawList();
    drawNew();
    drawJob();
    drawSeeds();
  },
  unmount() {
    alive = false;
    clearTimeout(timer);
  },
};
