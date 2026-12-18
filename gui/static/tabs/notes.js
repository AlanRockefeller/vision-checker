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

// A save was refused because notes.md is no longer `base`: the page's text after taking in the
// server's (`cur`). `sent` is the text that save carried, `mine` the page's text now (it may
// have grown since). -> {text, lack: how many server lines had to go at the end}
// `closed`: the texts of the closing saves the page sent and then outlived (closingTexts),
// newest first.
export function settleConflict(base, cur, sent, mine, closed = []) {
  // The server already has what was sent (a twin of this save landed first: the tab closed
  // and reopened with the same draft), the page's very text, or an earlier text of this page
  // (a closing save): nothing to take in. Rebasing would insert the page's own new lines a
  // second time.
  if (cur === sent || cur === mine || closed.includes(cur)) return { text: mine, lack: 0 };
  // If a closing save landed, notes.md grew from its text (plus what the server merged in),
  // not from `base`: rebasing from `base` would put the page's own lines in twice.
  for (const b of [...closed, base]) {
    const merged = rebaseNotes(b, cur, mine);
    if (merged != null) return { text: merged, lack: 0 };
  }
  const have = new Set(mine.split("\n"));
  const lack = cur.split("\n").filter((l) => l.trim() && !have.has(l));
  return { text: lack.length ? `${mine.replace(/\s+$/, "")}\n\n${lack.join("\n")}\n` : mine, lack: lack.length };
}

// The closing saves this page sent and then outlived (the browser asked, the user stayed).
// Nobody read their answers, so notes.md may hold any of their texts. The answer to a later
// save, a refusal with notes.md's text included, accounts for the closing saves sent before
// that save was, and for no others: `mark()` as the save goes out, `retire(mark)` when its
// answer is in. One sent while the save was out stays listed.
export function closingTexts(max = 8) {
  let seq = 0, list = [];   // [{seq, text}], oldest first
  return {
    add(text) { list.push({ seq: ++seq, text }); if (list.length > max) list.shift(); },
    mark: () => seq,
    retire(mark) { list = list.filter((c) => c.seq > mark); },
    texts: () => list.map((c) => c.text).reverse(),   // newest first
  };
}

// The body of the save sent as the page closes. Nobody will be there to answer a 409, so it
// asks the server to merge: keep `text` and add the lines notes.md holds that the page never
// saw (a pin from another tab). `gone` tells the server which lines the page did see and
// dropped: those of the `known` texts (the last one known saved, a save still out, which may
// land first, and earlier closing saves) that `text` no longer has. Sending them, not the
// whole texts, keeps the body near the size of `text`: a keepalive request may carry 64 KiB
// at most. If the body is still too big, the longest of those lines are left out until it
// fits, never the merge: a line left out is one the user deleted that comes back at the end
// of the notes, where dropping the merge could lose someone else's pin.
export const KEEPALIVE_MAX = 60000;   // bytes, under fetch's 65536 for keepalive bodies
export function closingSave(text, known) {
  const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
  const have = new Set(text.split("\n"));
  let gone = [...new Set(known.filter((t) => t != null).flatMap((t) => t.split("\n")))].filter((l) => l.trim() && !have.has(l));
  let over = bytes({ text, merge: true, gone }) - KEEPALIVE_MAX;
  if (over > 0) {
    const out = new Set();
    for (const l of gone.slice().sort((x, y) => y.length - x.length)) {
      if (over <= 0) break;
      out.add(l); over -= bytes(l) + 1;
    }
    gone = gone.filter((l) => !out.has(l));
  }
  return { text, merge: true, gone };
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
    let sending = null;   // the text of the PUT that is out, if one is
    const closed = closingTexts();   // the closing saves this page sent, if the user then stayed
    const draft = drafts.get(ctx.run);
    if (draft != null && draft.text !== lastSaved) { ta.value = draft.text; lastSaved = draft.base; failed = true; state.textContent = "unsaved draft restored, saving…"; }

    const save = async () => {
      if (saving) { again = true; return; }   // one PUT at a time; re-check once it lands
      const text = ta.value;
      if (text === lastSaved && !failed) return;
      saving = true;
      sending = text;
      const mark = closed.mark();   // this save's answer accounts for the closing saves sent so far
      state.textContent = "saving…";
      const landed = (t, savedAt) => {   // the server has `t`
        lastSaved = t;
        closed.retire(mark);
        failed = false;
        const d = drafts.get(ctx.run);   // a live mount's text is newer than any cached draft; a closed one clears only its own
        if (d && (alive || (d.owner === my && d.text === t))) drafts.delete(ctx.run);
        else if (d && d.owner === my) d.base = t;   // its draft now grows from what was just saved
        state.textContent = `saved ${when(savedAt) || "just now"}`;
        state.className = "small muted";
      };
      try {
        const r = await ctx.api(R, { method: "PUT", body: { text, base: lastSaved } });
        landed(text, r && r.saved);
      } catch (e) {
        if (e.status === 409 && e.data && typeof e.data.text === "string") {   // notes.md changed meanwhile
          const cur = e.data.text, mine = ta.value, { selectionStart: s0, selectionEnd: s1 } = ta;
          // already there: this save (a twin of it landed first) or the page's very text
          if (cur === text || cur === mine) { landed(cur, e.data.saved); again = true; return; }   // then send anything typed since
          const { text: merged, lack } = settleConflict(lastSaved, cur, text, mine, closed.texts());
          closed.retire(mark);
          if (lack) warn.textContent = ` notes.md was changed elsewhere; ${lack} of its lines missing here were added at the end: check them.`;
          lastSaved = cur;
          if (merged !== mine) { ta.value = merged; ta.setSelectionRange(s0, s1); drawPins(); }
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
        sending = null;
        if (again) { again = false; if (!failed) save(); }
      }
    };
    const saver = debounce(save, 900);
    ta.addEventListener("input", () => { state.textContent = "editing…"; saver(); drawPins(); });
    ta.addEventListener("blur", () => saver.flush());
    window.addEventListener("beforeunload", beforeUnload);
    function beforeUnload(e) {
      if (ta.value !== lastSaved) {
        // If the user stays after all (the browser asks), the next save is refused with what
        // this one left in notes.md; `closed` lets that be told apart from someone else's edit.
        const body = closingSave(ta.value, [lastSaved, sending, ...closed.texts()]);
        closed.add(ta.value);
        // a body over the browser's keepalive limit is refused through the promise, not thrown
        try { fetch("/api" + R, { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {}); } catch { /* ignore */ }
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
