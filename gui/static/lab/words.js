// Shared plain-word helpers for the lab and the quiz (no DOM).

// "Pluteus cervinus" -> "P. cervinus"
export function shortName(name) {
  const parts = String(name || "").trim().split(/\s+/);
  if (parts.length < 2) return name || "";
  return `${parts[0][0]}. ${parts.slice(1).join(" ")}`;
}

// "Pluteus cervinus" -> "cervinus" (for "leans cervinus")
export function epithet(name) {
  const parts = String(name || "").trim().split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(" ") : (name || "");
}

export function leanOf(p_a, p_b) {
  const a = p_a || 0, b = p_b || 0;
  return a + b > 0 ? b / (a + b) : 0.5;
}

// The lean in words. lean: 0 = all A, 1 = all B.
export function leanWords(lean, species, p_a, p_b) {
  const [A, B] = species.map(epithet);
  if (p_a != null && p_b != null && (p_a || 0) + (p_b || 0) < 0.02) return "neither name likely";
  if (lean == null || Number.isNaN(lean)) return "no answer";
  if (lean <= 0.15) return `strongly ${A}`;
  if (lean < 0.4) return `leans ${A}`;
  if (lean <= 0.6) return lean === 0.5 ? "undecided" : `undecided (${lean < 0.5 ? A : B} by a little)`;
  if (lean < 0.85) return `leans ${B}`;
  return `strongly ${B}`;
}

export function shiftWords(shift, species) {
  const [A, B] = species.map(epithet);
  if (shift == null || Number.isNaN(shift)) return "";
  if (Math.abs(shift) < 0.05) return `barely moved (${fmtSigned(shift)})`;
  return `${Math.abs(shift).toFixed(2)} toward ${shift > 0 ? B : A}`;
}

export function fmtSigned(x, d = 2) {
  if (x == null || Number.isNaN(x)) return "";
  const s = x.toFixed(d);
  return x > 0 ? `+${s}` : s;
}

export function fmtConf(p) {
  if (p == null) return "—";
  if (p < 0.001 && p > 0) return "<0.001";
  return p.toFixed(3);
}

export function pctStr(k, n) {
  return n ? `${Math.round((100 * k) / n)}%` : "—";
}

export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : (many || one + "s")}`;
}

// Words for small counts.
export function numberWord(n) {
  return ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][n] ?? String(n);
}

// Normalise the gate field of an answer: a string, an object with .verdict, or null.
export function gateVerdict(g) {
  if (!g) return null;
  if (typeof g === "string") return g;
  return g.verdict || null;
}

// Two-sided exact sign test: probability of a split at least this uneven by chance.
export function signTestP(k, n) {
  if (!n) return 1;
  const kk = Math.max(k, n - k);
  let tail = 0;
  for (let i = kk; i <= n; i++) tail += binom(n, i);
  return Math.min(1, (2 * tail) / 2 ** n);
}

function binom(n, k) {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

// Wilson 95% interval for k of n.
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
