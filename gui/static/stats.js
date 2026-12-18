// stats.js: the numbers, defined exactly as vision_checker.py defines them.
//
// - lean(row) = p_b / (p_a + p_b), 0.5 when neither name is listed (vision_checker.lean_b).
// - A record is right when its DNA name has more confidence than the other name:
//   A right: p_a > p_b; B right: p_b > p_a (a tie is right for neither).
// - AUC: the chance that a B record leans further to B than an A record, ties counted half.
// - aucCI: 1,000 bootstrap resamples, A and B resampled separately, the 26th and 975th of the
//   sorted values (as the CLI's boot[25], boot[974]), from a seeded generator so the numbers
//   are the same every time the page is drawn. (The CLI uses Python's generator, so its
//   interval can differ from this one in the second decimal; the AUC itself is identical.)
//
// Rows are anything with {label: "A"|"B", p_a, p_b}: records, or single photos.

export function lean(r) {
  const s = (r.p_a || 0) + (r.p_b || 0);
  return s > 0 ? (r.p_b || 0) / s : 0.5;
}

export function isRight(r) {
  return r.label === "A" ? r.p_a > r.p_b : r.label === "B" ? r.p_b > r.p_a : false;
}

// Vision's call as the CLI's "what a call is worth" counts it: the name with more confidence;
// null for a tie (equal confidence, including neither name listed), which the CLI leaves out.
export const isTie = (r) => (r.p_a || 0) === (r.p_b || 0);
export function call(r) {
  return isTie(r) ? null : (r.p_b || 0) > (r.p_a || 0) ? "B" : "A";
}

// A small seeded generator (mulberry32). rng(seed)() -> [0, 1).
export function rng(seed = 1) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Groups of equal lean, in ascending order, with which A and B records fall in each.
function groups(rows) {
  const a = [], b = [];
  for (const r of rows) {
    if (r.label === "A") a.push(lean(r));
    else if (r.label === "B") b.push(lean(r));
  }
  const vals = [...new Set(a.concat(b))].sort((x, y) => x - y);
  const idx = new Map(vals.map((v, i) => [v, i]));
  return { a: a.map((v) => idx.get(v)), b: b.map((v) => idx.get(v)), g: vals.length };
}

// AUC from per-group weights: sum over B of (A below + half A level) / (nA * nB).
function aucFromWeights(wa, wb, nA, nB) {
  let below = 0, s = 0;
  for (let i = 0; i < wa.length; i++) {
    if (wb[i]) s += wb[i] * (below + 0.5 * wa[i]);
    below += wa[i];
  }
  return s / (nA * nB);
}

export function auc(rows) {
  const { a, b, g } = groups(rows);
  if (!a.length || !b.length) return null;
  const wa = new Float64Array(g), wb = new Float64Array(g);
  for (const i of a) wa[i]++;
  for (const i of b) wb[i]++;
  return aucFromWeights(wa, wb, a.length, b.length);
}

export function aucCI(rows, { n = 1000, seed = 1 } = {}) {
  const { a, b, g } = groups(rows);
  if (!a.length || !b.length) return null;
  const rand = rng(seed);
  const wa = new Float64Array(g), wb = new Float64Array(g);
  const boot = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    wa.fill(0);
    wb.fill(0);
    for (let j = 0; j < a.length; j++) wa[a[Math.floor(rand() * a.length)]]++;
    for (let j = 0; j < b.length; j++) wb[b[Math.floor(rand() * b.length)]]++;
    boot[k] = aucFromWeights(wa, wb, a.length, b.length);
  }
  boot.sort();
  return [boot[Math.round(0.025 * n)], boot[Math.round(0.975 * n) - 1]];
}

// {aRight, aN, bRight, bN, balanced, auc, ci: [lo, hi]|null,
//  calls: {A: {n, right}, B: {n, right}}}  (calls: when Vision leans A it is A `right` of `n`)
export function score(rows, { ci = true } = {}) {
  let aRight = 0, aN = 0, bRight = 0, bN = 0;
  const calls = { A: { n: 0, right: 0 }, B: { n: 0, right: 0 } };
  for (const r of rows) {
    if (r.label !== "A" && r.label !== "B") continue;
    if (r.label === "A") { aN++; if (r.p_a > r.p_b) aRight++; }
    else { bN++; if (r.p_b > r.p_a) bRight++; }
    const c = call(r);
    if (!c) continue;
    calls[c].n++;
    if (c === r.label) calls[c].right++;
  }
  const balanced = aN && bN ? (aRight / aN + bRight / bN) / 2 : null;
  const v = auc(rows);
  return { aRight, aN, bRight, bN, balanced, auc: v, ci: ci && v !== null ? aucCI(rows) : null, calls, n: aN + bN };
}

// Vision's call at a lean threshold t: B when lean > t, else A. At t = 0.5 it is call(), the
// "more confidence" rule, so a tie (equal confidence, including neither name listed) is no call
// there; at any other threshold a tie has a lean of 0.5 like any record and falls on one side.
export function callAt(r, t) {
  return t === 0.5 ? call(r) : lean(r) > t ? "B" : "A";
}

// The same counts with a lean threshold t instead of "more confidence" (callAt). At t = 0.5
// this is exactly score(): a tie is right for neither. `calls` leaves ties (p_a == p_b) out at
// every threshold, as score() and the CLI do.
export function scoreAt(rows, t) {
  let aRight = 0, aN = 0, bRight = 0, bN = 0;
  const calls = { A: { n: 0, right: 0 }, B: { n: 0, right: 0 } };
  for (const r of rows) {
    if (r.label !== "A" && r.label !== "B") continue;
    const c = callAt(r, t);
    if (r.label === "A") { aN++; if (c === "A") aRight++; } else { bN++; if (c === "B") bRight++; }
    if (isTie(r)) continue;
    calls[c].n++;
    if (c === r.label) calls[c].right++;
  }
  return { t, aRight, aN, bRight, bN, balanced: aN && bN ? (aRight / aN + bRight / bN) / 2 : null, calls };
}

// The threshold that maximises balanced accuracy on these rows (tuned on the same records, so
// optimistic). Tries a cut between every pair of neighbouring lean values, plus 0 and 1 (all
// A calls); ties broken towards 0.5.
export function bestThreshold(rows) {
  const vals = [...new Set(rows.map(lean))].sort((x, y) => x - y);
  const cuts = [0];
  for (let i = 0; i + 1 < vals.length; i++) cuts.push((vals[i] + vals[i + 1]) / 2);
  cuts.push(1);
  let best = null;
  for (const t of cuts) {
    const s = scoreAt(rows, t);
    if (s.balanced === null) return null;
    if (!best || s.balanced > best.balanced + 1e-12 ||
        (Math.abs(s.balanced - best.balanced) <= 1e-12 && Math.abs(t - 0.5) < Math.abs(best.t - 0.5))) best = s;
  }
  return best;
}

// Counts of lean in `bins` equal bins over [0, 1], for A and for B.
export function histogram(rows, bins = 20) {
  const A = new Array(bins).fill(0), B = new Array(bins).fill(0);
  for (const r of rows) {
    const i = Math.min(bins - 1, Math.floor(lean(r) * bins));
    if (r.label === "A") A[i]++; else if (r.label === "B") B[i]++;
  }
  return { A, B, bins };
}

export function pct(n, m, digits = 0) {
  return m ? `${((100 * n) / m).toFixed(digits)}%` : "n/a";
}

export default { lean, isRight, isTie, call, callAt, rng, auc, aucCI, score, scoreAt, bestThreshold, histogram, pct };
