// Report: the interactive report.md. Every filter is in the URL; most numbers open the gallery.
import { h, s, clear, epithet, short, leanWords, MONTHS, errorCard, labelMark, fmt2 } from "../ui.js";
import * as F from "../filters.js";
import { lean, isRight, isTie, callAt, score, scoreAt, bestThreshold, histogram } from "../stats.js";

// The CLI's keyword lists (vision_checker.CONIFER / HARDWOOD), for highlighting the notes.
const CONIFER = /\b(conifer\w*|pine|pinus|fir|abies|douglas|pseudotsuga|spruce|picea|hemlock|tsuga|redwood|sequoia|cedar|thuja|cypress|larch|juniper|softwood)\b/gi;
const HARDWOOD = /\b(hardwood|oak|quercus|alder|alnus|maple|acer|beech|fagus|birch|betula|cottonwood|populus|poplar|aspen|eucalyptus|tanoak|madrone|willow|salix|elm|ash|hickory|bay|laurel|deciduous|broadlea\w+|angiosperm)\b/gi;

export default {
  id: "report",
  title: "Report",
  async mount(el, ctx) {
    el.append(h("p", { class: "muted" }, "loading records…"));
    let data;
    try { data = await ctx.rows(); } catch (e) { if (ctx.alive()) { clear(el); el.append(errorCard("Could not load the records", e)); } return; }
    if (!ctx.alive()) return;
    const species = data.species || ctx.species;
    ctx.species = species;
    const [A, B] = species.map(epithet);
    const all = data.rows;
    const held = data.held || {};
    const model = data.model || {};
    const snapshot = model.data && model.data.snapshot;
    let params = { ...ctx.params };
    let showAllObs = false, showText = false;

    const setParams = (p) => { params = p; ctx.setParams(params); draw(); };
    // the lean threshold; absent, null (reset) or not a number is 0.5 ("more confidence")
    const thr = () => (params.t == null || params.t === "" || Number.isNaN(Number(params.t)) ? 0.5 : Number(params.t));
    const setFilters = (f) => {
      const keep = {};
      for (const k of ["t", "bm"]) if (params[k]) keep[k] = params[k];
      setParams({ ...keep, ...F.toParams(F.pageOnly(f)) });
    };

    function draw() {
      const y = window.scrollY;
      clear(el);
      const f = F.pageOnly(F.parse(params));
      const rows = F.apply(all, f, { snapshot, drill: false });
      const fp = F.toParams(f);
      // a link into the gallery: these filters plus a drill-down
      const gal = (extra, base = fp) => ctx.go("gallery", { ...base, ...extra });
      const n = (text, extra, title, base) => h("button", { class: "n", title: title || "show these records in the gallery", onclick: () => gal(extra, base) }, text);

      el.append(header(rows), filterCard(f), headline(rows, f, n), worth(rows, n));
      el.append(h("div", { class: "grid2" }, histCard(rows, gal), monthCard(rows, n, gal)));
      el.append(h("div", { class: "grid2" }, mapCard(rows, f, gal), observerCard(rows, n)));
      el.append(h("div", { class: "grid2" }, substrateCard(rows, n), topNamesCard(rows, n)));
      el.append(tagCard(), reachCard(n));
      window.scrollTo(0, y);
    }

    // ---------------------------------------------------------- header + caveats
    function header(rows) {
      const ref = all.filter((r) => r.reference);
      const nA = ref.filter((r) => r.label === "A").length, nB = ref.length - nA;
      return h("div", { class: "card" },
        h("h2", null, h("i", { class: "sp-a" }, species[0]), " vs ", h("i", { class: "sp-b" }, species[1])),
        h("p", { class: "small" },
          `${ref.length} reference records scored (${A} ${nA} of ${held[species[0]] ?? "?"} Vision holds, ${B} ${nB} of ${held[species[1]] ?? "?"}), `,
          `each answered with itself left out, place and date off. Model ${model.version || "?"}. `,
          `A record is right when Vision gives its DNA name more confidence than the other name, whatever else it lists. `,
          h("span", { class: "muted" }, `Showing ${rows.length} records with the filters below.`)),
        h("details", { class: "caveats" },
          h("summary", null, "Read before quoting a number: probably trained on · not every record reached · place and date can't be used · keyword substrate · public locations"),
          h("ul", { style: "margin:4px 0 2px 18px; padding:0" },
            h("li", null, h("b", null, "Probably trained on. "), "Leaving a record out removes it from the reference set, not from the fine-tuned weights. Only records posted after the training snapshot are clean (counted at the bottom)."),
            h("li", null, h("b", null, "Not every record is reached. "), "A record no other record lists as a nearest match is never found, and those are likely the odd-looking, harder ones."),
            h("li", null, h("b", null, "Place and date can't be switched on "), "for a reference record, so region and season are compared from iNat's data here, not through Vision's prior."),
            h("li", null, h("b", null, "Seeds should be reference records. "), "A seed that isn't one had its photos read from iNat; it is left out unless you untick “reference records only”."),
            h("li", null, h("b", null, "Substrate is keyword matching "), "on notes and habitat fields; most hits name nearby trees, not the wood. Read the text."),
            h("li", null, h("b", null, "Locations are iNat's public ones, "), "obscured where iNat obscures them. Report regions only."))));
    }

    function filterCard(f) {
      return h("div", { class: "card" }, F.filterBar(f, all, species, setFilters));
    }

    // ---------------------------------------------------------- headline table
    function headline(rows, f, n) {
      const allRef = F.apply(all, f.ref === "0" ? { ref: "0" } : {}, { drill: false });
      const lines = [];
      lines.push({ title: "These records (with the filters)", rows, base: F.toParams(f) });
      if (Object.keys(F.describe(f, species)).length) lines.push({ title: f.ref === "0" ? "All records, no filters" : "All reference records, no filters", rows: allRef, base: f.ref === "0" ? { ref: "0" } : {} });
      if (f.split) {
        for (const side of ["west", "east"]) {
          const g = { ...f, side };
          lines.push({ title: `${side === "west" ? "West" : "East"} of ${f.split}°`, rows: F.apply(all, g, { drill: false }), base: F.toParams(g), sub: true });
        }
      }
      const bm = F.monthsOf(params, "bm");
      if (bm.size) {
        const inb = rows.filter((r) => bm.has(r.month)), outb = rows.filter((r) => r.month && !bm.has(r.month));
        // drill-downs, not page filters: they pick these months out of the records scored above
        // (a month filter and the observer filters stay as they are)
        lines.push({ title: `Within the ${B} months (${monthList(bm)})`, rows: inb, base: { ...F.toParams(f), month: [...bm].join(",") }, sub: true });
        const other = [...Array(12).keys()].map((i) => i + 1).filter((m) => !bm.has(m));
        lines.push({ title: "Within the other months", rows: outb, base: { ...F.toParams(f), month: other.join(",") }, sub: true });
      }
      const tbl = h("table", { class: "table" },
        h("tr", null, h("th", null, "Records"), h("th", { class: "num" }, `${A} right`), h("th", { class: "num" }, `${B} right`),
          h("th", { class: "num", title: "the mean of the two right rates, so the commoner species doesn't dominate" }, "balanced"),
          h("th", { class: "num" }, h("abbr", { title: aucHelp() }, "AUC"), " (95%)")),
        lines.map((L) => {
          const sc = score(L.rows);
          return h("tr", null,
            h("td", null, L.sub ? h("span", { class: "muted" }, "· ") : null, L.title, h("span", { class: "muted small" }, ` (${sc.n})`)),
            h("td", { class: "num" }, sc.aN ? [n(`${sc.aRight}/${sc.aN}`, { label: "A", right: "1" }, `${A} records Vision got right`, L.base), ` (${pctN(sc.aRight, sc.aN)})`] : "none"),
            h("td", { class: "num" }, sc.bN ? [n(`${sc.bRight}/${sc.bN}`, { label: "B", right: "1" }, `${B} records Vision got right`, L.base), ` (${pctN(sc.bRight, sc.bN)})`] : "none"),
            h("td", { class: "num" }, sc.balanced === null ? "n/a" : pctN(sc.balanced, 1)),
            h("td", { class: "num" }, sc.auc === null ? "n/a" : `${fmt2(sc.auc)} (${fmt2(sc.ci[0])}–${fmt2(sc.ci[1])})`));
        }));
      return h("div", { class: "card" }, h("h3", null, "Photos alone"), h("div", { class: "table-wrap" }, tbl),
        h("p", { class: "help" }, h("b", null, "AUC"), `: pick one ${A} and one ${B} record at random; AUC is how often Vision leans further towards ${B} on the ${B} one (0.5 = a coin toss, 1 = always). `,
          "The interval is from 1,000 bootstrap resamples. Click a count to see those records; ",
          h("button", { class: "n", onclick: () => ctx.go("gallery", { ...F.toParams(f), cols: "sure-b,a-called-b,sure-a" }) }, "compare the mistakes side by side"), "."));
    }

    // ---------------------------------------------------------- what a call is worth
    function worth(rows, n) {
      const sc = score(rows, { ci: false });
      const t = thr();
      const at = scoreAt(rows, t);
      const best = bestThreshold(rows);
      const c = (k, sc2) => sc2.calls[k];
      const slider = h("input", { type: "range", min: 0, max: 1, step: 0.01, value: t, style: "width:220px", "aria-label": "lean threshold",
        oninput: (e) => { lbl.textContent = thLabel(Number(e.target.value)); },
        onchange: (e) => setParams({ ...params, t: Number(e.target.value) === 0.5 ? null : e.target.value }) });
      const lbl = h("span", { class: "mono small" }, thLabel(t));
      const fp = F.toParams(F.pageOnly(F.parse(params)));
      // the records behind a call count at this threshold, cut exactly as scoreAt cuts them
      const called = (k) => (t === 0.5 ? { call: k } : { ...(k === "B" ? { gt: String(t) } : { le: String(t) }), tie: "0" });
      return h("div", { class: "card" }, h("h3", null, "What a call is worth"),
        h("p", null, `When Vision leans `, h("span", { class: "sp-a" }, A), ` (gives it more confidence), the record is ${A} `,
          n(`${c("A", sc).right} of ${c("A", sc).n}`, { call: "A" }), ` times (${pctN(c("A", sc).right, c("A", sc).n)}); when it leans `, h("span", { class: "sp-b" }, B),
          `, it is ${B} `, n(`${c("B", sc).right} of ${c("B", sc).n}`, { call: "B" }), ` times (${pctN(c("B", sc).right, c("B", sc).n)}).`,
          h("span", { class: "muted small" }, " These depend on how common each species is in this set.")),
        h("div", { class: "row" }, h("span", null, "Call ", h("span", { class: "sp-b" }, B), " only when its share is above"), slider, lbl,
          h("button", { class: "btn small", onclick: () => setParams({ ...params, t: null }) }, "reset to 50%"),
          best ? h("button", { class: "btn small", title: "the threshold with the best balanced accuracy on these same records: optimistic, not a rule to use",
            onclick: () => setParams({ ...params, t: String(best.t) }) }, `use the tuned one (${Math.round(100 * best.t)}%)`) : null),
        h("p", { class: "small" }, `At ${Math.round(100 * t)}%: ${A} calls right `,
          n(`${c("A", at).right} of ${c("A", at).n}`, called("A"), null, fp), ` (${pctN(c("A", at).right, c("A", at).n)}), ${B} calls right `,
          n(`${c("B", at).right} of ${c("B", at).n}`, called("B"), null, fp), ` (${pctN(c("B", at).right, c("B", at).n)}); `,
          `${A} right ${at.aRight}/${at.aN}, ${B} right ${at.bRight}/${at.bN}, balanced ${at.balanced === null ? "n/a" : pctN(at.balanced, 1)}.`),
        best ? h("p", { class: "warn small" }, `Tuned on these same records (optimistic): the best threshold here is ${Math.round(100 * best.t)}% ${B}, `,
          `balanced ${pctN(best.balanced, 1)} against ${sc.balanced === null ? "n/a" : pctN(sc.balanced, 1)} at “more confidence”. A threshold chosen on the records it is scored on always looks better than it will on new finds.`) : null);
      function thLabel(v) { return `${Math.round(100 * v)}% ${B}`; }
    }

    // ---------------------------------------------------------- histogram
    function histCard(rows, gal) {
      const bins = 20;
      const hg = histogram(rows, bins);
      const W = 560, H = 230, ml = 34, mr = 8, mt = 12, mb = 34, mid = mt + (H - mt - mb) / 2;
      const max = Math.max(1, ...hg.A, ...hg.B);
      const bw = (W - ml - mr) / bins;
      const sc = (v) => ((H - mt - mb) / 2) * (v / max);
      const t = thr();
      const svg = s("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `histogram of lean for ${A} above and ${B} below` });
      for (let i = 0; i < bins; i++) {
        const x = ml + i * bw, l0 = i / bins, l1 = (i + 1) / bins;
        const rng = { l0: l0 ? String(l0) : null, l1: i === bins - 1 ? "1" : String(l1) };
        if (hg.A[i]) svg.append(s("rect", { class: "fa hit", x: x + 1, y: mid - sc(hg.A[i]), width: bw - 2, height: sc(hg.A[i]),
          onclick: () => gal({ label: "A", ...rng }) }, s("title", null, `${hg.A[i]} ${A} records with ${B}'s share ${Math.round(100 * l0)}–${Math.round(100 * l1)}%`)));
        if (hg.B[i]) svg.append(s("rect", { class: "fb hit", x: x + 1, y: mid, width: bw - 2, height: sc(hg.B[i]),
          onclick: () => gal({ label: "B", ...rng }) }, s("title", null, `${hg.B[i]} ${B} records with ${B}'s share ${Math.round(100 * l0)}–${Math.round(100 * l1)}%`)));
      }
      svg.append(s("line", { class: "axis", x1: ml, x2: W - mr, y1: mid, y2: mid }));
      const tx = ml + t * (W - ml - mr);
      svg.append(s("line", { class: "ink", x1: tx, x2: tx, y1: mt - 4, y2: H - mb + 4, "stroke-dasharray": "3 3" }),
        s("text", { x: tx + 3, y: mt + 2, class: "ink" }, t === 0.5 ? "more confidence" : `threshold ${Math.round(100 * t)}%`));
      for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        const x = ml + v * (W - ml - mr);
        svg.append(s("text", { x, y: H - mb + 16, "text-anchor": v === 0 ? "start" : v === 1 ? "end" : "middle" }, `${Math.round(v * 100)}%`));
      }
      svg.append(s("text", { x: ml, y: H - 4 }, `← all ${A}`), s("text", { x: W - mr, y: H - 4, "text-anchor": "end" }, `all ${B} →`),
        s("text", { x: (ml + W - mr) / 2, y: H - 4, "text-anchor": "middle" }, `${B}'s share of the two names`));
      svg.append(s("text", { x: ml - 4, y: mt + 8, "text-anchor": "end" }, max), s("text", { x: ml - 4, y: H - mb, "text-anchor": "end" }, max),
        s("text", { x: ml - 4, y: mid + 4, "text-anchor": "end" }, "0"));
      return h("div", { class: "card" }, h("h3", null, "How far Vision leans"),
        h("div", { class: "legend" }, h("span", null, labelMark("A"), `DNA ${A} (above the line)`), h("span", null, labelMark("B"), `DNA ${B} (below)`)),
        svg, h("p", { class: "help" }, "Each bar is a group of records by how much of the two names' confidence Vision gives ", h("b", null, B),
          ". Well separated piles mean Vision tells them apart; click a bar to see its records."));
    }

    // ---------------------------------------------------------- months + season rule
    function monthCard(rows, n, gal) {
      const bm = F.monthsOf(params, "bm");
      const cA = Array(12).fill(0), cB = Array(12).fill(0);
      for (const r of rows) if (r.month) (r.label === "A" ? cA : cB)[r.month - 1]++;
      const W = 560, H = 190, ml = 30, mr = 6, mt = 10, mb = 26;
      const max = Math.max(1, ...cA, ...cB);
      const gw = (W - ml - mr) / 12, bw = (gw - 6) / 2;
      const yv = (v) => H - mb - (H - mt - mb) * (v / max);
      const svg = s("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "records per month" });
      for (const v of niceTicks(max)) svg.append(s("line", { class: "grid", x1: ml, x2: W - mr, y1: yv(v), y2: yv(v) }), s("text", { x: ml - 4, y: yv(v) + 4, "text-anchor": "end" }, v));
      for (let m = 0; m < 12; m++) {
        const x = ml + m * gw + 3;
        if (bm.has(m + 1)) svg.append(s("rect", { x: ml + m * gw, y: mt - 6, width: gw, height: H - mb - mt + 6, fill: "var(--b-soft)", opacity: 0.6 }));
        svg.append(s("rect", { class: "fa hit", x, y: yv(cA[m]), width: bw, height: H - mb - yv(cA[m]), onclick: () => gal({ label: "A", month: String(m + 1) }) },
          s("title", null, `${cA[m]} ${A} in ${MONTHS[m]}`)));
        svg.append(s("rect", { class: "fb hit", x: x + bw, y: yv(cB[m]), width: bw, height: H - mb - yv(cB[m]), onclick: () => gal({ label: "B", month: String(m + 1) }) },
          s("title", null, `${cB[m]} ${B} in ${MONTHS[m]}`)));
        svg.append(s("text", { x: ml + m * gw + gw / 2, y: H - 8, "text-anchor": "middle" }, MONTHS[m].slice(0, 3)));
      }
      svg.append(s("line", { class: "axis", x1: ml, x2: W - mr, y1: H - mb, y2: H - mb }));
      const noMonth = rows.filter((r) => !r.month).length;

      const toggles = h("div", { class: "row", style: "gap:3px" }, h("span", { class: "small" }, `Season rule: call `, h("span", { class: "sp-b" }, B), ` in`),
        MONTHS.map((m, i) => h("button", { class: "btn small", "aria-pressed": String(bm.has(i + 1)), onclick: () => {
          const nb = new Set(bm);
          nb.has(i + 1) ? nb.delete(i + 1) : nb.add(i + 1);
          setParams({ ...params, bm: [...nb].sort((a, b) => a - b).join(",") || null });
        } }, m.slice(0, 3))),
        bm.size ? h("button", { class: "btn small", onclick: () => setParams({ ...params, bm: null }) }, "clear") : null);

      let rule = h("p", { class: "help" }, `Click the months you expect `, h("b", null, B), ` in: the rule calls ${B} in those months and ${A} in the rest, and is scored against the DNA, alone and together with Vision.`);
      if (bm.size) {
        const dated = rows.filter((r) => r.month);
        const seasonCall = (r) => (bm.has(r.month) ? "B" : "A");
        const t = thr();
        const visCall = (r) => callAt(r, t);   // a tie is no call at 50%
        const a = dated.filter((r) => r.label === "A"), b = dated.filter((r) => r.label === "B");
        const ra = a.filter((r) => seasonCall(r) === "A").length, rb = b.filter((r) => seasonCall(r) === "B").length;
        const va = a.filter((r) => visCall(r) === "A").length, vb = b.filter((r) => visCall(r) === "B").length;
        const called = dated.filter((r) => !isTie(r));   // ties are no call: neither agree nor disagree
        const agree = called.filter((r) => seasonCall(r) === visCall(r));
        const agreeRight = agree.filter((r) => seasonCall(r) === r.label).length;
        const dis = called.filter((r) => seasonCall(r) !== visCall(r));
        const disVis = dis.filter((r) => visCall(r) === r.label).length;
        const bal = (x, nx, y, ny) => (nx && ny ? pctN((x / nx + y / ny) / 2, 1) : "n/a");
        const tbl = h("table", { class: "table compact" },
          h("tr", null, h("th", null, `on ${dated.length} dated records`), h("th", { class: "num" }, `${A} right`), h("th", { class: "num" }, `${B} right`), h("th", { class: "num" }, "balanced")),
          h("tr", null, h("td", null, "Season rule alone"), h("td", { class: "num" }, `${ra}/${a.length}`), h("td", { class: "num" }, `${rb}/${b.length}`), h("td", { class: "num" }, bal(ra, a.length, rb, b.length))),
          h("tr", null, h("td", null, `Vision${t === 0.5 ? "" : ` (threshold ${Math.round(100 * t)}%)`}`), h("td", { class: "num" }, `${va}/${a.length}`), h("td", { class: "num" }, `${vb}/${b.length}`), h("td", { class: "num" }, bal(va, a.length, vb, b.length))));
        rule = h("div", null, tbl,
          h("p", { class: "small" }, `Where Vision and the rule agree (${agree.length} of ${dated.length} records${called.length < dated.length ? `; ${dated.length - called.length} ties, where Vision makes no call, left out` : ""}), the call is right `,
            h("b", null, `${agreeRight} times (${pctN(agreeRight, agree.length)})`), `. Where they disagree (${dis.length}), Vision is right ${disVis} times and the rule ${dis.length - disVis}.`),
          h("p", { class: "help" }, "The months are your choice; if you chose them by looking at this chart, the rule is tuned on these records and optimistic."));
      }
      return h("div", { class: "card" }, h("h3", null, "Month found"),
        h("div", { class: "legend" }, h("span", null, labelMark("A"), A), h("span", null, labelMark("B"), B),
          noMonth ? h("span", { class: "muted" }, `${noMonth} records have no date`) : null, bm.size ? h("span", null, "shaded: the rule's ", B, " months") : null),
        svg, toggles, rule);
    }

    // ---------------------------------------------------------- map
    function mapCard(rows, f, gal) {
      const pts = rows.filter((r) => r.lat !== null && r.lat !== undefined && r.lon !== null && r.lon !== undefined);
      const card = h("div", { class: "card" }, h("h3", null, "Where (iNat's public locations)"));
      if (!pts.length) { card.append(h("p", { class: "empty" }, "No locations (run meta for iNat's data).")); return card; }
      let lo0 = Math.min(...pts.map((r) => r.lon)), lo1 = Math.max(...pts.map((r) => r.lon));
      let la0 = Math.min(...pts.map((r) => r.lat)), la1 = Math.max(...pts.map((r) => r.lat));
      const padLo = Math.max(1, (lo1 - lo0) * 0.04), padLa = Math.max(1, (la1 - la0) * 0.06);
      lo0 -= padLo; lo1 += padLo; la0 -= padLa; la1 += padLa;
      const k = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
      const W = 560, ml = 30, mb = 20, mt = 6, mr = 6;
      const pw = W - ml - mr;
      const ph = Math.min(420, Math.max(160, pw * (la1 - la0) / ((lo1 - lo0) * k)));
      const H = ph + mt + mb;
      const X = (lon) => ml + ((lon - lo0) / (lo1 - lo0)) * pw;
      const Y = (lat) => mt + ((la1 - lat) / (la1 - la0)) * ph;
      const svg = s("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "map of records" });
      svg.append(s("rect", { x: ml, y: mt, width: pw, height: ph, fill: "none", class: "axis" }));
      for (const v of niceRange(lo0, lo1, 6)) svg.append(s("line", { class: "grid", x1: X(v), x2: X(v), y1: mt, y2: mt + ph }), s("text", { x: X(v), y: H - 5, "text-anchor": "middle" }, `${v}°`));
      for (const v of niceRange(la0, la1, 5)) svg.append(s("line", { class: "grid", x1: ml, x2: ml + pw, y1: Y(v), y2: Y(v) }), s("text", { x: ml - 3, y: Y(v) + 4, "text-anchor": "end" }, `${v}°`));
      if (f.split && Number(f.split) > lo0 && Number(f.split) < lo1) {
        const x = X(Number(f.split));
        svg.append(s("line", { class: "ink", x1: x, x2: x, y1: mt, y2: mt + ph, "stroke-dasharray": "5 4" }), s("text", { x: x + 3, y: mt + 12, class: "ink" }, `${f.split}°`));
      }
      // wrong ones drawn last, on top
      const order = [...pts].sort((a, b) => Number(isRight(b)) - Number(isRight(a)));
      for (const r of order) {
        const ok = isRight(r), x = X(r.lon), y = Y(r.lat);
        const cls = r.label === "A" ? "a" : "b";
        const style = ok ? `fill:var(--${cls});stroke:var(--panel);stroke-width:0.8` : `fill:var(--panel);stroke:var(--${cls});stroke-width:1.8`;
        const shape = r.label === "A" ? s("circle", { cx: x, cy: y, r: 3.6, style }) : s("rect", { x: x - 3.3, y: y - 3.3, width: 6.6, height: 6.6, style });
        shape.setAttribute("class", "hit");
        shape.append(s("title", null, `${r.key}: DNA ${r.label === "A" ? A : B}, ${leanWords(lean(r), species)}${ok ? "" : " (wrong)"}${r.place ? " · " + r.place : ""}`));
        shape.addEventListener("click", () => gal({ open: r.key }));
        svg.append(shape);
      }
      card.append(h("div", { class: "legend" },
        h("span", null, labelMark("A"), `${A} right`), h("span", null, labelMark("A", { wrong: true }), `${A} wrong`),
        h("span", null, labelMark("B"), `${B} right`), h("span", null, labelMark("B", { wrong: true }), `${B} wrong`),
        rows.length > pts.length ? h("span", { class: "muted" }, `${rows.length - pts.length} without a location`) : null),
        svg, h("p", { class: "help" }, "Plain longitude / latitude, no map. Locations may be obscured by iNat. Click a point to open its record. Set a split longitude in the filters to draw it."));
      return card;
    }

    // ---------------------------------------------------------- observers
    function observerCard(rows, n) {
      const by = new Map();
      const known = rows.filter((r) => r.user);   // no observer (e.g. Mushroom Observer) is not one observer
      for (const r of known) {
        const u = r.user;
        if (!by.has(u)) by.set(u, { u, a: 0, ar: 0, b: 0, br: 0 });
        const o = by.get(u);
        if (r.label === "A") { o.a++; if (isRight(r)) o.ar++; } else { o.b++; if (isRight(r)) o.br++; }
      }
      const list = [...by.values()].sort((x, y) => y.a + y.b - (x.a + x.b));
      const both = list.filter((o) => o.a && o.b).length;
      const shown = showAllObs ? list : list.slice(0, 12);
      const cell = (o, lab) => {
        const nn = lab === "A" ? o.a : o.b, rr = lab === "A" ? o.ar : o.br;
        if (!nn) return h("td", { class: "num muted" }, "–");
        return h("td", { class: "num" }, n(`${rr}/${nn}`, { user: o.u, label: lab }, `${o.u}'s ${lab === "A" ? A : B} records`));
      };
      return h("div", { class: "card" }, h("h3", null, "Observers"),
        h("p", { class: "small" }, `${list.length} observers, ${both} with both species${known.length < rows.length ? ` (${rows.length - known.length} records with no observer left out)` : ""}. `,
          h("span", { class: "muted" }, "Right / records for each species. A few busy observers can carry a result: try “leave out busiest” in the filters.")),
        h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
          h("tr", null, h("th", null, "observer"), h("th", { class: "num" }, "records"), h("th", { class: "num" }, `${A} right`), h("th", { class: "num" }, `${B} right`)),
          shown.map((o) => h("tr", null, h("td", null, n(o.u, { user: o.u }, `all of ${o.u}'s records`)), h("td", { class: "num" }, o.a + o.b), cell(o, "A"), cell(o, "B"))))),
        list.length > 12 ? h("button", { class: "btn small", style: "margin-top:6px", onclick: () => { showAllObs = !showAllObs; draw(); } },
          showAllObs ? "show the 12 busiest" : `show all ${list.length}`) : null);
    }

    // ---------------------------------------------------------- substrate
    function substrateCard(rows, n) {
      const kinds = ["conifer", "hardwood", "both", "none"];
      const c = (lab, k) => rows.filter((r) => r.label === lab && (r.substrate || "none") === k).length;
      const withText = rows.filter((r) => r.substrate);
      const card = h("div", { class: "card" }, h("h3", null, "Tree words in notes and habitat fields"),
        h("table", { class: "table compact" }, h("tr", null, h("th", null, ""), kinds.map((k) => h("th", { class: "num" }, k))),
          ["A", "B"].map((lab) => h("tr", null, h("td", null, labelMark(lab), lab === "A" ? A : B),
            kinds.map((k) => h("td", { class: "num" }, n(String(c(lab, k)), { label: lab, sub: k })))))),
        h("p", { class: "help" }, "Keyword matches only, often nearby trees rather than the wood it grew on. Read the text."),
        h("button", { class: "btn small", onclick: () => { showText = !showText; draw(); } }, showText ? "hide the text" : `show the ${withText.length} notes with tree words`));
      if (showText) {
        card.append(h("div", { style: "max-height:420px;overflow:auto;margin-top:6px" }, h("table", { class: "table compact" },
          withText.sort((a, b) => a.label.localeCompare(b.label) || a.substrate.localeCompare(b.substrate)).map((r) => h("tr", null,
            h("td", null, labelMark(r.label, { wrong: !isRight(r) }), r.label === "A" ? A : B), h("td", null, r.substrate),
            h("td", null, highlight(r.text.replace(/\s+/g, " ").slice(0, 400)), " ", n("open", { open: r.key }, "open this record")))))));
      }
      return card;
    }

    // ---------------------------------------------------------- top names
    function topNamesCard(rows, n) {
      const by = { A: new Map(), B: new Map() };
      for (const r of rows) by[r.label].set(r.top, (by[r.label].get(r.top) || 0) + 1);
      const col = (lab) => {
        const nn = rows.filter((r) => r.label === lab).length;
        return h("div", null, h("h4", null, labelMark(lab), `DNA ${lab === "A" ? A : B} (${nn})`),
          h("table", { class: "table compact" }, [...by[lab]].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, k]) =>
            h("tr", null, h("td", null, h("i", { class: name === species[0] ? "sp-a" : name === species[1] ? "sp-b" : "" }, name ? short(name) : "(none)")),
              h("td", { class: "num" }, n(String(k), { label: lab, top: name || "" }, `DNA ${lab === "A" ? A : B} records whose top name is ${name}`)),
              h("td", { class: "num muted" }, pctN(k, nn))))));
      };
      return h("div", { class: "card" }, h("h3", null, "Vision's top name"),
        h("div", { class: "grid2", style: "grid-template-columns:repeat(auto-fit,minmax(200px,1fr))" }, col("A"), col("B")),
        h("p", { class: "help" }, "The species Vision ranks first among all its names. A third species here means the photos look like neither."));
    }

    // ---------------------------------------------------------- tagged seeds
    function tagCard() {
      const tagged = all.filter((r) => r.tag).sort((a, b) => a.tag.localeCompare(b.tag));
      if (!tagged.length) return h("span");
      return h("div", { class: "card" }, h("h3", null, "Tagged seeds"),
        h("p", { class: "help" }, "All tagged records, whatever the filters. Records that are not reference records were read from iNat by Vision and are not in the tables above."),
        h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
          h("tr", null, h("th", null, "tag"), h("th", null, "record"), h("th", null, "DNA"), h("th", null, "reference"), h("th", { class: "num" }, A), h("th", { class: "num" }, B), h("th", null, "Vision"), h("th", null, "top name")),
          tagged.map((r) => h("tr", null, h("td", null, r.tag),
            h("td", null, h("button", { class: "n mono", onclick: () => ctx.go("gallery", { ref: "0", tag: r.tag, open: r.key }) }, r.key)),
            h("td", null, labelMark(r.label, { wrong: !isRight(r) }), r.label === "A" ? A : B),
            h("td", null, r.reference ? "yes" : h("span", { class: "warn" }, "no")),
            h("td", { class: "num" }, (r.p_a || 0).toFixed(2)), h("td", { class: "num" }, (r.p_b || 0).toFixed(2)),
            h("td", null, leanWords(lean(r), species), isRight(r) ? "" : h("span", { class: "no-mark", style: "margin-left:4px" })),
            h("td", null, r.top ? short(r.top) : "?"))))),
        h("p", null, h("button", { class: "n", onclick: () => ctx.go("gallery", { ref: "0", tag: "*" }) }, "see the tagged seeds in the gallery")));
    }

    // ---------------------------------------------------------- reach + snapshot
    function reachCard(n) {
      const ref = all.filter((r) => r.reference);
      const other = all.length - ref.length;
      const nA = ref.filter((r) => r.label === "A").length, nB = ref.length - nA;
      const hA = held[species[0]], hB = held[species[1]];
      const items = [
        h("li", null, `${A}: ${nA} of ${hA ?? "?"} reference records reached`, hA ? ` (${pctN(nA, hA)}; ${hA - nA} never reached)` : ""),
        h("li", null, `${B}: ${nB} of ${hB ?? "?"} reached`, hB ? ` (${pctN(nB, hB)}; ${hB - nB} never reached)` : ""),
        other ? h("li", null, `${other} answered records are not reference records (seeds Vision read from iNat): `, n("see them", { ref: "0", keys: all.filter((r) => !r.reference).map((r) => r.key).join(",") }, null, {})) : null,
      ];
      const after = all.filter((r) => r.reference && snapshot && r.created && r.created > snapshot);
      const aA = after.filter((r) => r.label === "A").length;
      let snap = h("p", { class: "muted" }, "The model's training snapshot date is unknown.");
      if (snapshot) {
        const sc = score(after, { ci: false });
        snap = h("p", null, `Posted to iNat after the training snapshot (${snapshot}), so never trained on: ${A} ${aA}, ${B} ${after.length - aA}. `,
          after.length ? n("see them", { after: "1" }, null, {}) : null,
          sc.aN && sc.bN ? ` On those: ${A} right ${sc.aRight}/${sc.aN}, ${B} right ${sc.bRight}/${sc.bN}, AUC ${fmt2(sc.auc)}.` : "",
          after.length < 30 ? h("span", { class: "muted" }, " Too few for a clean test yet.") : null);
      }
      return h("div", { class: "card" }, h("h3", null, "How much of Vision's set this covers"),
        h("ul", { style: "margin:0 0 6px 18px;padding:0" }, items), snap,
        h("p", { class: "help" }, "Records no other record lists as a nearest match are never found; they are likely the odd-looking, harder ones, so the numbers above are probably optimistic."));
    }

    draw();
  },
};

function highlight(text) {
  const out = [];
  const re = new RegExp(`${CONIFER.source}|${HARDWOOD.source}`, "gi");
  let last = 0, m;
  while ((m = re.exec(text))) {
    out.push(text.slice(last, m.index), h("mark", { title: CONIFER.test(m[0]) ? "conifer word" : "hardwood word" }, m[0]));
    CONIFER.lastIndex = 0;
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

function pctN(n, m) {
  return m ? `${Math.round((100 * n) / m)}%` : "n/a";
}
function monthList(set) {
  return [...set].sort((a, b) => a - b).map((m) => MONTHS[m - 1].slice(0, 3)).join(", ");
}
function aucHelp() {
  return "Pick one record of each species at random: AUC is the chance Vision leans further towards the second species on the second species' record. 0.5 = a coin toss, 1 = always. Ties count half.";
}
function niceTicks(max) {
  const step = max <= 5 ? 1 : max <= 12 ? 2 : max <= 30 ? 5 : max <= 60 ? 10 : max <= 150 ? 25 : 50;
  const out = [];
  for (let v = 0; v <= max; v += step) out.push(v);
  return out;
}
function niceRange(a, b, n) {
  const span = b - a;
  const raw = span / n;
  const step = [1, 2, 5, 10, 20, 30, 45].find((x) => x >= raw) || 60;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(Math.round(v));
  return out;
}
