// Notes: the run's notes (markdown text, autosaved), and the records pinned in them.
import { h, clear, debounce, errorCard, when, epithet, leanBar, leanWords, labelMark } from "../ui.js";
import { lean, isRight } from "../stats.js";

let closer = null, mounts = 0;
const drafts = new Map();   // run -> text not yet saved when its Notes tab closed (kept across tab switches)

const TEMPLATE = (A, B) => `# ${A} vs ${B}: what tells them apart?

## Hypotheses
-

## What the gallery shows
-

`;

export default {
  id: "notes",
  title: "Notes",
  async mount(el, ctx) {
    const R = `/runs/${encodeURIComponent(ctx.run)}/notes`;
    const my = ++mounts;   // a newer mount (or unmount) makes this one stale
    let notes;
    try { notes = await ctx.api(R); } catch (e) { if (my === mounts) el.append(errorCard("Could not read the notes", e)); return; }
    if (my !== mounts) return;
    let rowsByKey = new Map();
    ctx.rows().then((d) => { rowsByKey = new Map(d.rows.map((r) => [r.key, r])); drawPins(); }).catch(() => {});
    const [A, B] = ctx.species;
    const ta = h("textarea", { spellcheck: "true", "aria-label": "notes",
      placeholder: "Hypotheses about distinguishing characters, what the gallery shows, what to check next…" });
    ta.value = (notes && notes.text) || "";
    const state = h("span", { class: "small muted" }, notes && notes.saved ? `saved ${when(notes.saved)}` : "not saved yet");
    let lastSaved = ta.value;
    let failed = false, saving = false, again = false, alive = true;
    const draft = drafts.get(ctx.run);
    if (draft != null && draft !== lastSaved) { ta.value = draft; failed = true; state.textContent = "unsaved draft restored, saving…"; }

    const save = async () => {
      if (saving) { again = true; return; }   // one PUT at a time; re-check once it lands
      const text = ta.value;
      if (text === lastSaved && !failed) return;
      saving = true;
      state.textContent = "saving…";
      try {
        const r = await ctx.api(R, { method: "PUT", body: { text } });
        lastSaved = text;
        failed = false;
        if (drafts.get(ctx.run) === text) drafts.delete(ctx.run);
        state.textContent = `saved ${when(r && r.saved) || "just now"}`;
        state.className = "small muted";
      } catch (e) {
        failed = true;
        state.textContent = `NOT saved: ${e.message} (will retry)`;
        state.className = "small error";
        setTimeout(() => { if (alive) saver(); }, 5000);
      } finally {
        saving = false;
        if (again) { again = false; if (!failed) save(); }
      }
    };
    const saver = debounce(save, 900);
    ta.addEventListener("input", () => { state.textContent = "editing…"; saver(); drawPins(); });
    ta.addEventListener("blur", () => saver.flush());
    window.addEventListener("beforeunload", beforeUnload);
    function beforeUnload(e) {
      if (ta.value !== lastSaved) {
        try { fetch("/api" + R, { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: ta.value }) }); } catch { /* ignore */ }
        e.preventDefault();
      }
    }
    closer = () => {
      alive = false;
      saver.flush();
      if (failed) save();
      if (ta.value !== lastSaved || failed) drafts.set(ctx.run, ta.value);
      window.removeEventListener("beforeunload", beforeUnload);
    };

    const pins = h("div");
    function drawPins() {
      const keys = [...new Set(ta.value.match(/\b(?:inat|mo)_\d+\b/g) || [])];
      clear(pins);
      pins.append(h("h3", null, `Records in these notes (${keys.length})`));
      if (!keys.length) {
        pins.append(h("p", { class: "help" }, "Pin a record from the gallery (its detail view, “pin to notes”), or type a key like inat_326251022; it shows up here as a link."));
        return;
      }
      pins.append(h("p", null, h("button", { class: "btn small", onclick: () => ctx.go("gallery", { ref: "0", keys: keys.join(",") }) }, "all of them in the gallery")));
      pins.append(h("div", { class: "stack" }, keys.map((k) => {
        const r = rowsByKey.get(k);
        return h("div", { class: "small" },
          h("a", { href: "#", class: "mono", onclick: (e) => { e.preventDefault(); ctx.go("gallery", { ref: "0", keys: keys.join(","), open: k }); } }, k),
          r ? [" ", labelMark(r.label, { wrong: !isRight(r) }), epithet(r.label === "B" ? B : A), " ", leanBar(lean(r), ctx.species), " ", h("span", { class: "muted" }, leanWords(lean(r), ctx.species))]
            : h("span", { class: "muted" }, " (not in this run's records)"));
      })));
    }

    el.append(h("div", { class: "notes-layout" },
      h("div", { class: "card" },
        h("div", { class: "row" }, h("h2", { style: "margin:0" }, "Notes"), state, h("span", { class: "spacer" }),
          !ta.value ? h("button", { class: "btn small", onclick: () => { ta.value = TEMPLATE(A, B); saver(); drawPins(); } }, "start from a template") : null),
        h("p", { class: "help" }, "Markdown, saved as you type to the run's notes.md. Write down the characters you think separate the two, and the records that show them."),
        ta),
      h("div", { class: "card" }, pins)));
    drawPins();
    if (failed) save();
  },
  unmount() {
    mounts++;
    if (closer) closer();
    closer = null;
  },
};
