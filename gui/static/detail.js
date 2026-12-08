// detail.js: one record in full, in a <dialog>. openDetail(ctx, key, {keys, onClose, onMove})
import { h, clear, epithet, short, leanBar, leanWords, otherTop, otherTopWords, photoFig, photoBadge, MONTHS, labelMark, when } from "./ui.js";
import { lean, isRight } from "./stats.js";

export function pinLine(row, species, ctx) {
  const name = row.label === "B" ? species[1] : species[0];
  const l = lean(row);
  const verdict = isRight(row) ? "right" : "wrong";
  const bits = [row.month ? MONTHS[row.month - 1] : null, row.year, row.place].filter(Boolean).join(" ");
  return `- ${row.key} · DNA ${short(name)} · ${leanWords(l, species)} (${verdict}; top ${row.top ? short(row.top) : "?"})` +
    `${bits ? " · " + bits : ""} · ${row.url || ""}`;
}

export async function pin(ctx, row) {
  const n = await ctx.api(`/runs/${encodeURIComponent(ctx.run)}/notes`);
  let text = (n && n.text) || "";
  if (new RegExp(`\\b${row.key}\\b`).test(text)) return { ...n, already: true };
  if (text && !text.endsWith("\n")) text += "\n";
  if (!/^## Pinned records/m.test(text)) text += (text ? "\n" : "") + "## Pinned records\n\n";
  text += pinLine(row, ctx.species, ctx) + "\n";
  return ctx.api(`/runs/${encodeURIComponent(ctx.run)}/notes`, { method: "PUT", body: { text } });
}

export function openDetail(ctx, key, { keys = null, onClose = null, onMove = null, rowsByKey = null } = {}) {
  const species = ctx.species;
  const dlg = h("dialog", { class: "detail", "aria-label": `record ${key}` });
  document.body.append(dlg);
  let curKey = key;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    dlg.close();
    dlg.remove();
    if (onClose) onClose();
  };
  const move = (d) => {
    if (!keys) return;
    const i = keys.indexOf(curKey);
    const j = i + d;
    if (j < 0 || j >= keys.length) return;
    curKey = keys[j];
    if (onMove) onMove(curKey);
    draw();
  };
  const onKey = (e) => {
    if (e.target.closest && e.target.closest("input, textarea, select")) return;
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "ArrowRight" || e.key === "j") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowLeft" || e.key === "k") { e.preventDefault(); move(-1); }
    else if (e.key === "p") { e.preventDefault(); dlg.querySelector("button.pin")?.click(); }
  };
  document.addEventListener("keydown", onKey, true);
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  dlg.showModal();

  async function draw() {
    const myKey = curKey;
    clear(dlg);
    const quick = rowsByKey && rowsByKey.get(myKey);
    dlg.append(head(quick || { key: myKey }, true), h("div", { class: "dbody" }, h("p", { class: "muted" }, "loading…")));
    let r;
    try {
      r = await ctx.api(`/runs/${encodeURIComponent(ctx.run)}/record/${encodeURIComponent(myKey)}`);
    } catch (e) {
      if (myKey !== curKey || closed) return;
      clear(dlg);
      dlg.append(head(quick || { key: myKey }, false), h("div", { class: "dbody" }, h("p", { class: "error" }, e.message)));
      return;
    }
    if (myKey !== curKey || closed) return;
    clear(dlg);
    dlg.append(head(r, false), body(r));
    dlg.querySelector(".dbody").focus?.();
  }

  function head(r, loading) {
    const pos = keys ? keys.indexOf(r.key) : -1;
    const hasRow = r.label !== undefined;
    const l = hasRow ? lean(r) : 0.5;
    const ok = hasRow && isRight(r);
    const name = r.label === "B" ? species[1] : species[0];
    const pinBtn = h("button", { class: "btn small pin", title: "append this record to the run's notes (p)", disabled: !hasRow || loading,
      onclick: async () => {
        pinBtn.disabled = true;
        pinBtn.textContent = "pinning…";
        try { const res = await pin(ctx, r); pinBtn.textContent = res && res.already ? "already in the notes" : "pinned ✓"; } catch (e) { pinBtn.textContent = "pin failed: " + e.message; pinBtn.disabled = false; }
      } }, "pin to notes");
    return h("div", { class: "dhead" },
      hasRow ? h("span", { class: `chip ${r.label === "B" ? "b" : "a"}`, title: "the DNA-validated name" }, labelMark(r.label), "DNA ", h("i", null, name)) : null,
      hasRow ? h("span", { class: "verdict" + (ok ? "" : " no") }, h("span", { class: ok ? "ok-mark" : "no-mark" }),
        ok ? "Vision right" : r.p_a === r.p_b ? "Vision wrong: no preference" : `Vision wrong: gives ${epithet(r.label === "A" ? species[1] : species[0])} more confidence`) : null,
      hasRow ? h("span", { class: "row", style: "gap:6px" }, leanBar(l, species, { wide: true }), h("span", { class: "small" }, leanWords(l, species),
        otherTop(r, species) ? h("span", { class: "warn", title: `The lean compares only ${species[0]} and ${species[1]}; Vision ranks ${otherTop(r, species)} above both` },
          otherTopWords(r, species)) : null)) : null,
      h("span", { class: "mono small muted" }, r.key),
      r.url ? h("a", { href: r.url, target: "_blank", rel: "noopener", class: "btn small" }, r.key.startsWith("mo_") ? "on Mushroom Observer ↗" : "on iNaturalist ↗") : null,
      pinBtn,
      h("span", { class: "spacer" }),
      keys ? h("span", { class: "small muted" }, `${pos + 1} of ${keys.length}`) : null,
      keys ? h("button", { class: "btn small", onclick: () => move(-1), disabled: pos <= 0, title: "previous (←)" }, "←") : null,
      keys ? h("button", { class: "btn small", onclick: () => move(1), disabled: pos >= keys.length - 1, title: "next (→)" }, "→") : null,
      h("button", { class: "btn small", onclick: close, title: "close (Esc)" }, "close"));
  }

  function body(r) {
    const pl = r.photo_list || [];
    const [A, B] = species.map(epithet);
    const big = h("div", { class: "big" }, pl.length ? pl.map((p) => {
      const b = photoBadge(p, species);
      const fig = photoFig(p, r, { size: "large", badge: `photo ${p.i + 1}: ${b.text}`, badgeClass: b.cls,
        badge2: p.photo_type ? p.photo_type : null, href: p.large || p.medium });
      fig.append(h("div", { class: "small", style: "margin-top:2px" },
        leanBar(p.lean ?? lean(p), species), " ", leanWords(p.lean ?? lean(p), species),
        h("span", { class: "muted" }, ` · ${A} ${(100 * (p.p_a || 0)).toFixed(0)}%, ${B} ${(100 * (p.p_b || 0)).toFixed(0)}% · top ${p.top ? short(p.top) : "?"}`),
        p.left_out ? h("span", { class: "chip", style: "margin-left:4px", title: "Vision left this photo out" }, "left out") : null));
      return fig;
    }) : h("p", { class: "muted" }, "Vision scored no single photos for this record."));

    const top5 = h("table", { class: "table compact" }, h("tr", null, h("th", null, "Vision's top names"), h("th", { class: "num" }, "confidence")),
      (r.top5 || []).map((t) => h("tr", null,
        h("td", null, h("i", { class: t.name === species[0] ? "sp-a" : t.name === species[1] ? "sp-b" : "" }, t.name)),
        h("td", { class: "num" }, t.confidence === null || t.confidence === undefined ? "–" : `${(100 * t.confidence).toFixed(1)}%`))));

    const specs = r.specimens || [];
    const specimens = h("div", { class: "specimens" }, specs.length ? specs.map((sp) => h("div", { class: "small" },
      sp.photo_url ? h("figure", { class: "photo" }, h("a", { href: sp.record_url || "#", target: "_blank", rel: "noopener" },
        h("img", { src: sp.photo_url, loading: "lazy", alt: sp.name })), h("figcaption", { title: "photo shown by Vision" }, sp.photo_owner ? `photo: ${sp.photo_owner}` : "Vision's reference photo"))
        : h("div", { class: "photo none" }, h("a", { href: sp.record_url || "#", target: "_blank", rel: "noopener" }, "photo withheld")),
      h("div", null, h("i", { class: sp.name === species[0] ? "sp-a" : sp.name === species[1] ? "sp-b" : "" }, sp.name)),
      h("div", { class: "muted" }, `similarity ${sp.similarity?.toFixed?.(3) ?? "?"}`,
        sp.matched_query_photo !== null && sp.matched_query_photo !== undefined ? ` · to photo ${sp.matched_query_photo + 1}` : ""),
      sp.record_url ? h("a", { href: sp.record_url, target: "_blank", rel: "noopener" }, `${sp.source}/${sp.source_id}`) : null))
      : h("p", { class: "muted" }, "none listed"));

    const fields = r.fields || [];
    return h("div", { class: "dbody", tabindex: "-1" },
      r.photo_mismatch ? h("p", { class: "warn" }, `Vision scored ${pl.length} photos but iNat now lists a different number; photos are matched to Vision's answers by position, which is unreliable here: a photo and its lean may not belong together.`) : null,
      !r.reference ? h("p", { class: "warn" }, "Not a reference record: Vision read this observation's photos from iNat, so it may have seen the record itself. Left out of the report's tables by default.") : null,
      big,
      h("div", { class: "grid2", style: "margin-top:12px" },
        h("div", { class: "card flat" }, top5,
          h("p", { class: "small muted" }, `Combined over ${r.photos ?? "?"} photos. Answer shown to users: ${r.answer ? `${r.answer.name} (${r.answer.rank})` : "none"}.`)),
        h("div", { class: "card flat" }, h("h4", null, "The record"),
          h("table", { class: "table compact" },
            row2("found", [r.observed_on, r.month && !r.observed_on ? MONTHS[r.month - 1] : null].filter(Boolean).join(" ") || "?"),
            row2("place", r.place || (r.lat !== null && r.lat !== undefined ? `${r.lat.toFixed(2)}, ${r.lon.toFixed(2)}` : "?")),
            row2("observer", r.user || "?"),
            row2("posted", r.created || "?"),
            r.tag ? row2("tag", r.tag) : null,
            row2("tree words", r.substrate || "none")),
          r.description ? h("div", null, h("h4", { style: "margin-top:8px" }, "Notes"), h("p", { style: "white-space:pre-wrap" }, r.description)) : null,
          fields.length ? h("details", { open: fields.length <= 8 }, h("summary", null, `Observation fields (${fields.length})`),
            h("table", { class: "table compact" }, fields.map((f) => row2(f.name, linkify(f.value))))) : null)),
      h("h4", { style: "margin-top:12px" }, "Vision's nearest reference records"),
      specimens);
  }

  function row2(k, v) {
    return h("tr", null, h("th", { style: "width:9em" }, k), h("td", null, v));
  }
  function linkify(v) {
    const s = String(v ?? "");
    return /^https?:\/\//.test(s) ? h("a", { href: s, target: "_blank", rel: "noopener" }, s.length > 60 ? s.slice(0, 57) + "…" : s) : s;
  }

  draw();
  return { close };
}
