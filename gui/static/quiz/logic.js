// Quiz logic: eligibility, the reproducible before/after/practice split, scoring and
// history. Pure: no DOM, runs under node.

// FNV-1a, then a murmur-style finaliser, to a uint32.
export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(arr, seedStr) {
  const rnd = mulberry32(hash32(String(seedStr)));
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function normWho(who) {
  return String(who || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Every record of the run belongs, for each person, to exactly one of three pools,
// fixed by a hash of (run, person, record): 40% "before", 40% "after", 20% "practice".
// The split doesn't depend on the filters, so it is the same every time.
export const SPLIT = { before: 0.4, after: 0.4, practice: 0.2 };

export function poolOf(run, who, key) {
  const u = hash32(`${run}|${normWho(who)}|${key}`) / 4294967296;
  return u < SPLIT.before ? "before" : u < SPLIT.before + SPLIT.after ? "after" : "practice";
}

export function shownPhotos(row) {
  return (row.photo_list || []).filter((p) => p && (p.medium || p.large));
}

export const DEFAULT_FILTER = {
  minPhotos: 1, lonMin: null, lonMax: null, latMin: null, latMax: null, months: null,
};

// Records a quiz may draw: Vision reference records (DNA-validated) labelled A or B, with
// photos the page can show, and inside the chosen region and months. Records without a
// place or month are left out when a region or month filter is set.
export function eligible(rows, f = DEFAULT_FILTER) {
  const months = f.months && f.months.length ? new Set(f.months.map(Number)) : null;
  const num = (x) => (x === "" || x == null || Number.isNaN(Number(x)) ? null : Number(x));
  const lonMin = num(f.lonMin), lonMax = num(f.lonMax), latMin = num(f.latMin), latMax = num(f.latMax);
  return rows.filter((r) => {
    if (!r.reference || (r.label !== "A" && r.label !== "B")) return false;
    if (shownPhotos(r).length < Math.max(1, f.minPhotos || 1)) return false;
    if (lonMin != null || lonMax != null || latMin != null || latMax != null) {
      if (r.lon == null || r.lat == null) return false;
      if (lonMin != null && r.lon < lonMin) return false;
      if (lonMax != null && r.lon > lonMax) return false;
      if (latMin != null && r.lat < latMin) return false;
      if (latMax != null && r.lat > latMax) return false;
    }
    if (months && !months.has(Number(r.month))) return false;
    return true;
  });
}

// Pick the records for a session. phase: "before" | "after" | "practice".
// exclude: keys this person has already been shown (optional).
export function pickRecords(rows, { run, who, phase, n, balanced = true, exclude = new Set() }) {
  const pool = rows.filter((r) => poolOf(run, who, r.key) === phase && !exclude.has(r.key));
  const seed = `${run}|${normWho(who)}|${phase}`;
  let chosen;
  if (balanced) {
    const half = Math.floor(n / 2), extra = n % 2;
    const a = seededShuffle(pool.filter((r) => r.label === "A"), seed + "|A");
    const b = seededShuffle(pool.filter((r) => r.label === "B"), seed + "|B");
    // The odd one goes to whichever species has more left.
    let na = half + (extra && a.length >= b.length ? 1 : 0), nb = n - na;
    na = Math.min(na, a.length); nb = Math.min(nb, b.length);
    chosen = a.slice(0, na).concat(b.slice(0, nb));
  } else {
    chosen = seededShuffle(pool, seed).slice(0, n);
  }
  const order = seededShuffle(chosen.map((r) => r.key), seed + "|order|" + chosen.length);
  const byKey = new Map(chosen.map((r) => [r.key, r]));
  return {
    records: order.map((k) => byKey.get(k)),
    available: { A: pool.filter((r) => r.label === "A").length, B: pool.filter((r) => r.label === "B").length },
    short: chosen.length < n,
  };
}

export function visionCall(row) {
  const lean = typeof row.lean === "number" ? row.lean
    : (row.p_a || 0) + (row.p_b || 0) > 0 ? row.p_b / (row.p_a + row.p_b) : 0.5;
  return lean > 0.5 ? "B" : lean < 0.5 ? "A" : null;
}

// answers: [{key, label, said: "A"|"B"|"?", vision?: "A"|"B"|null}]
export function scoreAnswers(answers, rowsByKey) {
  const per = { A: { n: 0, right: 0, cant: 0, vRight: 0 }, B: { n: 0, right: 0, cant: 0, vRight: 0 } };
  let right = 0, cant = 0, vRight = 0, vNone = 0, agree = 0, bothRight = 0, n = 0;
  for (const a of answers) {
    if (a.label !== "A" && a.label !== "B") continue;
    n++;
    const p = per[a.label];
    p.n++;
    const row = rowsByKey && rowsByKey.get ? rowsByKey.get(a.key) : null;
    const v = a.vision !== undefined ? a.vision : row ? visionCall(row) : null;
    if (a.said === a.label) { right++; p.right++; }
    if (a.said === "?") { cant++; p.cant++; }
    if (v === a.label) { vRight++; p.vRight++; }
    if (v == null) vNone++;
    if (v && a.said === v) agree++;
    if (v === a.label && a.said === a.label) bothRight++;
  }
  const bal = (k) => {
    const parts = ["A", "B"].filter((l) => per[l].n).map((l) => per[l][k] / per[l].n);
    return parts.length ? parts.reduce((s, x) => s + x, 0) / parts.length : null;
  };
  return { n, right, cant, per, balanced: bal("right"), vision: { right: vRight, none: vNone, balanced: bal("vRight") }, agree, bothRight };
}

// History: sessions grouped by person, with pooled before and after counts.
export function historyByPerson(sessions) {
  const people = new Map();
  for (const s of sessions || []) {
    const who = normWho(s.who) || "(no name)";
    if (!people.has(who)) people.set(who, { who, display: s.who || "(no name)", sessions: [] });
    people.get(who).sessions.push(s);
  }
  const out = [];
  for (const p of people.values()) {
    p.sessions.sort((a, b) => String(a.started || "").localeCompare(String(b.started || "")));
    const pooled = {};
    for (const ph of ["before", "after", "practice"]) {
      const answers = p.sessions.filter((s) => s.phase === ph).flatMap((s) => s.answers || []);
      pooled[ph] = answers.length ? scoreAnswers(answers, null) : null;
      if (pooled[ph]) pooled[ph].sessions = p.sessions.filter((s) => s.phase === ph).length;
    }
    p.pooled = pooled;
    out.push(p);
  }
  out.sort((a, b) => a.who.localeCompare(b.who));
  return out;
}

// Fisher's exact test, two-sided, for a 2x2 table [[a, b], [c, d]].
export function fisherExact(a, b, c, d) {
  const n = a + b + c + d, r1 = a + b, c1 = a + c;
  const logf = (k) => { let s = 0; for (let i = 2; i <= k; i++) s += Math.log(i); return s; };
  const lp = (x) => logf(r1) + logf(n - r1) + logf(c1) + logf(n - c1) - logf(n) - logf(x) - logf(r1 - x) - logf(c1 - x) - logf(n - r1 - c1 + x);
  const p0 = lp(a);
  let p = 0;
  for (let x = Math.max(0, r1 + c1 - n); x <= Math.min(r1, c1); x++) {
    const v = lp(x);
    if (v <= p0 + 1e-9) p += Math.exp(v);
  }
  return Math.min(1, p);
}
