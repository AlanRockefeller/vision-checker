// Notes: the run's notes (markdown text, autosaved), and the records pinned in them.
import { h, clear, debounce, errorCard, when, epithet, leanBar, leanWords, labelMark } from "../ui.js";
import { lean, isRight } from "../stats.js";

let closer = null, mounts = 0;
const drafts = new Map();   // run -> {text, base, owner}: text not saved when its Notes tab closed, the saved text it grew from, and the mount that left it

// notes.md changed on the server while the page edited it (a pin, a lab summary). If the server's
// text is the page's base plus inserted lines, put those lines into the page's text after the
// line they followed (blank anchors move up to the nearest text line); else null.
export function rebaseNotes(base, cur, mine) {
  const trim = (t) => { const a = t.split("\n"); while (a.length && !a[a.length - 1].trim()) a.pop(); return a; };
  const b = trim(base), c = trim(cur), m = trim(mine);
  const adds = [];   // [index of the base line they follow (-1 = top), lines]
  let i = 0;
  for (const line of c) {
    if (i < b.length && line === b[i]) { i++; continue; }
    const last = adds[adds.length - 1];
    if (last && last[0] === i - 1) last[1].push(line); else adds.push([i - 1, [line]]);
  }
  if (i < b.length) return null;
  for (const [at, lines] of adds.reverse()) {
    let k = at;
    while (k >= 0 && !b[k].trim()) k--;
    if (at === b.length - 1 || (k >= 0 && !m.includes(b[k]))) { m.push(...lines); continue; }   // at the end
    let j = k < 0 ? 0 : m.indexOf(b[k]) + 1;
    if (k >= 0 && k < at) while (j < m.length && !m[j].trim()) j++;
    m.splice(j, 0, ...lines);
  }
  return m.join("\n") + "\n";
}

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
    const warn = h("span", { class: "small warn" });
    let lastSaved = ta.value;   // the server's text, as far as this page knows: a PUT sends it as base
    let failed = false, saving = false, again = false, alive = true;
    const draft = drafts.get(ctx.run);
    if (draft != null && draft.text !== lastSaved) { ta.value = draft.text; lastSaved = draft.base; failed = true; state.textContent = "unsaved draft restored, saving…"; }

    const save = async () => {
      if (saving) { again = true; return; }   // one PUT at a time; re-check once it lands
      const text = ta.value;
      if (text === lastSaved && !failed) return;
      saving = true;
      state.textContent = "saving…";
      try {
        const r = await ctx.api(R, { method: "PUT", body: { text, base: lastSaved } });
        lastSaved = text;
        failed = false;
        const d = drafts.get(ctx.run);   // a live mount's text is newer than any cached draft; a closed one clears only its own
        if (d && (alive || (d.owner === my && d.text === text))) drafts.delete(ctx.run);
        else if (d && d.owner === my) d.base = text;   // its draft now grows from what was just saved
        state.textContent = `saved ${when(r && r.saved) || "just now"}`;
        state.className = "small muted";
      } catch (e) {
        if (e.status === 409 && e.data && typeof e.data.text === "string") {   // notes.md changed meanwhile
          const cur = e.data.text, mine = ta.value, { selectionStart: s0, selectionEnd: s1 } = ta;
          let merged = rebaseNotes(lastSaved, cur, mine);
          if (merged == null) {
            const have = new Set(mine.split("\n"));
            const lack = cur.split("\n").filter((l) => l.trim() && !have.has(l));
            merged = lack.length ? `${mine.replace(/\s+$/, "")}\n\n${lack.join("\n")}\n` : mine;
            if (lack.length) warn.textContent = ` notes.md was changed elsewhere; ${lack.length} of its lines missing here were added at the end: check them.`;
          }
          lastSaved = cur; ta.value = merged; ta.setSelectionRange(s0, s1); drawPins();
          const d = drafts.get(ctx.run);
          if (!alive && d && d.owner === my) drafts.set(ctx.run, { text: merged, base: cur, owner: my });
          failed = false; again = true;   // send the merged text, with the server's as base
          return;
        }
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
      if (ta.value !== lastSaved || failed) drafts.set(ctx.run, { text: ta.value, base: lastSaved, owner: my });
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
        h("div", { class: "row" }, h("h2", { style: "margin:0" }, "Notes"), state, warn, h("span", { class: "spacer" }),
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
