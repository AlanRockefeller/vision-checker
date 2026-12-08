// Shifts and the across-photo summary for the edit lab. Pure: no DOM.
import { actionPhrase, kindOf, shortLabel, standardBattery } from "./edits.js";
import { epithet, gateVerdict, leanOf, numberWord, shortName, signTestP } from "./words.js";

export const FLAT = 0.05;   // a shift smaller than this counts as "barely moved"

// Each variant's latest result (results may repeat when a variant was re-run).
export function latestByVariant(exp) {
  const m = new Map();
  for (const r of exp.variants || []) {
    const prev = m.get(r.variant);
    if (!prev || String(r.at || "") >= String(prev.at || "")) m.set(r.variant, r);
  }
  return m;
}

export function countRuns(exp, variant) {
  return (exp.variants || []).filter((r) => r.variant === variant).length;
}

export function stepsOf(result, fallback) {
  const p = result && result.params;
  const parsed = typeof p === "string" ? safeJson(p) : p;
  if (parsed && Array.isArray(parsed.steps)) return parsed.steps;
  return fallback || null;
}

function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

export function resultLean(r) {
  if (!r) return null;
  return typeof r.lean === "number" ? r.lean : leanOf(r.p_a, r.p_b);
}

// Is this experiment unusable, and why. Any self-match spoils the photo.
export function selfMatchOf(exp) {
  const hits = (exp.variants || []).filter((r) => r.self_match);
  if (!hits.length) return null;
  const best = Math.max(...hits.map((r) => r.max_similarity || 0));
  return { variants: [...new Set(hits.map((r) => r.variant))], similarity: best };
}

// Rows of one experiment with shifts from the original.
export function experimentRows(exp, stepsLookup = () => null) {
  const latest = latestByVariant(exp);
  const orig = latest.get("original");
  const oLean = resultLean(orig);
  const oGate = orig ? gateVerdict(orig.gate) : null;
  const rows = [];
  for (const [name, r] of latest) {
    const lean = resultLean(r);
    const gate = gateVerdict(r.gate);
    const steps = stepsOf(r, stepsLookup(exp.experiment, name)) || (name === "original" ? [] : null);
    rows.push({
      name, result: r, steps, lean, gate,
      shift: orig && name !== "original" ? lean - oLean : null,
      gateOk: gate === "fungus",           // no verdict = not counted either
      origGateOk: oGate === "fungus",
      weak: (r.p_a || 0) + (r.p_b || 0) < 0.02,
      runs: countRuns(exp, name),
    });
  }
  rows.sort((a, b) => (a.name === "original" ? -1 : b.name === "original" ? 1 : 0));
  return { rows, original: orig || null, selfMatch: selfMatchOf(exp) };
}

// Across experiments: one group per variant name (the same edit on different photos).
export function summarise(experiments, species, stepsLookup = () => null) {
  const groups = new Map();
  const unusable = [], noOriginal = [], usable = [];
  for (const exp of experiments) {
    const { rows, original, selfMatch } = experimentRows(exp, stepsLookup);
    if (selfMatch) { unusable.push(exp.experiment); continue; }
    if (!original) { if (rows.length) noOriginal.push(exp.experiment); continue; }
    usable.push(exp.experiment);
    for (const row of rows) {
      if (row.name === "original") continue;
      let g = groups.get(row.name);
      if (!g) {
        g = { name: row.name, steps: row.steps, n: 0, up: 0, down: 0, flat: 0, flips: 0, sum: 0,
              gated: 0, noGate: 0, origGated: 0, shifts: [] };
        groups.set(row.name, g);
      }
      if (!g.steps && row.steps) g.steps = row.steps;
      if (!row.origGateOk) { g.origGated++; continue; }
      if (!row.gateOk) { if (row.gate == null) g.noGate++; else g.gated++; continue; }
      g.n++; g.sum += row.shift; g.shifts.push(row.shift);
      if (row.shift >= FLAT) g.up++; else if (row.shift <= -FLAT) g.down++; else g.flat++;
      const oLean = row.lean - row.shift;
      if ((oLean - 0.5) * (row.lean - 0.5) < 0) g.flips++;
    }
  }
  const out = [...groups.values()].map((g) => {
    const moved = g.up + g.down;
    return {
      ...g,
      mean: g.n ? g.sum / g.n : null,
      label: g.steps ? shortLabel(g.steps) : g.name,
      kind: g.steps ? kindOf(g.steps) : "other",
      p: moved ? signTestP(Math.max(g.up, g.down), moved) : 1,
      sentence: groupSentence(g, species),
    };
  });
  const order = { colour: 0, detail: 1, region: 2, combined: 3, other: 4 };
  const battery = standardBattery(["mushroom"]).map((v) => v.name);
  const rank = (g) => { const i = battery.indexOf(g.name); return i < 0 ? 99 : i; };
  out.sort((a, b) => (order[a.kind] - order[b.kind]) || (rank(a) - rank(b)) || a.name.localeCompare(b.name));
  const head = summaryHead(usable, unusable, noOriginal, species);
  return { groups: out, usable, unusable, noOriginal, head,
           text: `${head.join("\n\n")}\n\n${out.map((g) => `- ${g.sentence}`).join("\n")}` };
}

export function groupSentence(g, species) {
  const [A, B] = species.map(shortName);
  const what = g.steps ? actionPhrase(g.steps) : g.name;
  const gatedNote = g.gated
    ? ` In ${g.gated} more ${g.gated === 1 ? "photo" : "photos"} Vision stopped seeing a fungus at all, so those are left out.`
    : "";
  const noGateNote = g.noGate
    ? ` In ${g.noGate} more ${g.noGate === 1 ? "photo" : "photos"} Vision gave no fungus verdict, so those are left out.`
    : "";
  const origNote = g.origGated   // the pair can't be compared: the original itself has no fungus verdict
    ? ` In ${g.origGated} more ${g.origGated === 1 ? "photo" : "photos"} Vision saw no fungus (or gave no verdict) on the original, so those are left out.`
    : "";
  if (!g.n) {
    return (g.gated && !g.noGate && !g.origGated
      ? `${what}: Vision stopped seeing a fungus in all ${g.gated} ${g.gated === 1 ? "photo" : "photos"}; no shift to report.`
      : `${what}: no usable result yet.${gatedNote}`) + noGateNote + origNote;
  }
  const main = g.up >= g.down ? { k: g.up, to: B, other: g.down, otherTo: A } : { k: g.down, to: A, other: g.up, otherTo: B };
  const mean = g.sum / g.n;
  const dir = Math.abs(mean) < FLAT ? (g.n === 1 ? "a small shift" : "about no shift on average") :
    `by ${Math.abs(mean).toFixed(2)}${g.n === 1 ? "" : " on average"} toward ${mean > 0 ? B : A}`;
  let s;
  if (main.k === 0) {
    s = `${what} barely moved Vision (under ${FLAT} either way) in ${g.n === 1 ? "the one photo" : `all ${g.n} photos`}.`;
  } else {
    s = `${what} moved Vision toward ${main.to} in ${main.k} of ${g.n} ${g.n === 1 ? "photo" : "photos"}`;
    if (main.other) s += `, toward ${main.otherTo} in ${main.other}`;
    if (g.flat) s += `${main.other ? "," : ""} and barely (under ${FLAT}) in ${g.flat}`;
    s += `; ${dir}.`;
  }
  if (g.flips) s += ` It flipped Vision's call in ${g.flips}.`;
  const moved = g.up + g.down;
  if (g.n < 3) s += ` Only ${numberWord(g.n)} ${g.n === 1 ? "photo" : "photos"}: too few to say anything yet.`;
  else if (g.n < 8) s += ` That is few photos: a hint, not a finding.`;
  else if (moved >= 5) {
    const p = signTestP(Math.max(g.up, g.down), moved);
    s += p < 0.05
      ? ` A split this one-sided would come by chance about ${p < 0.001 ? "less than 1 time in 1000" : `${fmtOdds(p)}`} (sign test).`
      : ` A split like this could easily be chance (sign test p = ${p.toFixed(2)}).`;
  }
  return s + gatedNote + noGateNote + origNote;
}

function fmtOdds(p) {
  const n = Math.round(1 / p);
  return `1 time in ${n}`;
}

// The opening lines of the summary (plain text, Markdown-safe).
export function summaryHead(usable, unusable, noOriginal, species) {
  const [A, B] = species.map(shortName);
  const lines = [];
  lines.push(`Edit lab: ${A} vs ${B}. ${usable.length} usable ${usable.length === 1 ? "photo" : "photos"}` +
    (unusable.length ? `; ${unusable.length} left out because Vision matched the photo to itself (it is in the reference set)` : "") +
    (noOriginal.length ? `; ${noOriginal.length} without an "original" result, so no shift` : "") + ".");
  lines.push(`Shift = Vision's lean between the two names on the edited copy minus on the original (0 = all ${epithet(species[0])}, 1 = all ${epithet(species[1])}). It says what moves Vision, not whether Vision is right.`);
  if (usable.length && usable.length < 5) lines.push(`With ${numberWord(usable.length)} ${usable.length === 1 ? "photo" : "photos"} every line below is anecdote.`);
  return lines;
}
