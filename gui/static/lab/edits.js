// The edit vocabulary: step catalogue, variant names (deterministic, so the same edit on
// different photos gets the same name and can be compared), plain descriptions and the
// standard battery. Pure: no DOM.

export const BLUR_WORDS = { 2: "light", 5: "medium", 12: "heavy" };

export const FILLS = {
  kept: "the mean colour of what stays",
  grey: "mid grey",
  blur: "a heavy blur of itself",
};

// What the step builder offers. `kind` groups edits in the summary.
export const STEP_TYPES = [
  { op: "gray", label: "Grayscale", kind: "colour", params: [] },
  { op: "desat", label: "Desaturate", kind: "colour", params: [{ key: "amount", label: "colour taken out", min: 0.1, max: 0.9, step: 0.1, value: 0.5, pct: true }] },
  { op: "bright", label: "Brightness", kind: "colour", params: [{ key: "amount", label: "darker (−) / lighter (+)", min: -0.6, max: 0.6, step: 0.1, value: -0.3, pct: true }] },
  { op: "contrast", label: "Contrast", kind: "colour", params: [{ key: "amount", label: "less (−) / more (+)", min: -0.6, max: 0.6, step: 0.1, value: 0.3, pct: true }] },
  { op: "hue", label: "Hue shift", kind: "colour", params: [{ key: "deg", label: "degrees", min: -180, max: 180, step: 10, value: 30 }] },
  { op: "blur", label: "Gaussian blur", kind: "detail", params: [{ key: "sigma", label: "sigma, px at 1024", min: 1, max: 24, step: 1, value: 5 }] },
  { op: "downup", label: "Downscale then upscale", kind: "detail", params: [{ key: "factor", label: "factor", min: 2, max: 32, step: 1, value: 8 }] },
  { op: "crop", label: "Crop to region", kind: "region", params: [{ key: "region", region: true }] },
  { op: "hide", label: "Hide region", kind: "region", params: [{ key: "region", region: true }, { key: "fill", fill: true, value: "kept" }] },
  { op: "keep", label: "Keep only region", kind: "region", params: [{ key: "region", region: true }, { key: "fill", fill: true, value: "kept" }] },
];

// Region names the editor offers. Variant names with only these regions stay plain words.
export const REGION_NAMES = ["mushroom", "cap", "gills", "stem", "base"];

export function slug(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "region";
}

const pct = (x) => Math.round(Math.abs(x) * 100);

export function stepName(st) {
  switch (st.op) {
    case "gray": return "grayscale";
    case "desat": return `desat-${pct(st.amount)}`;
    case "bright": return `${st.amount < 0 ? "darker" : "lighter"}-${pct(st.amount)}`;
    case "contrast": return `contrast-${st.amount < 0 ? "minus" : "plus"}-${pct(st.amount)}`;
    case "hue": return `hue-${st.deg < 0 ? "minus-" : ""}${Math.abs(Math.round(st.deg))}`;
    case "blur": return BLUR_WORDS[st.sigma] ? `blur-${BLUR_WORDS[st.sigma]}` : `blur-${st.sigma}`;
    case "downup": return `pixelate-${st.factor}`;
    case "crop": return `crop-${slug(st.region)}`;
    case "hide": return slug(st.region) === "mushroom" && (st.fill || "kept") === "kept"
      ? "background-only" : `hide-${slug(st.region)}${fillSuffix(st.fill)}`;
    case "keep": return `${slug(st.region)}-only${fillSuffix(st.fill)}`;
    default: return st.op;
  }
}

function fillSuffix(fill) {
  return !fill || fill === "kept" ? "" : `-${fill}`;
}

// Plain names are unambiguous only for the built-in regions: a custom region name (say
// "cap-grey" or "background") could read like another edit, so a step on one, or a name
// over the server's 80 characters, gets "+" and a hash of the ordered steps.
export const NAME_MAX = 80;

export function variantName(steps) {
  if (!steps || !steps.length) return "original";
  const name = steps.map(stepName).join("--");
  const plain = steps.every((st) => st.region == null || REGION_NAMES.includes(slug(st.region)));
  return plain && name.length <= NAME_MAX ? name : `${name.slice(0, NAME_MAX - 9)}+${stepsHash(steps)}`;
}

function stepsHash(steps) {
  const canon = JSON.stringify(steps.map((st) => {
    const n = { ...st };
    if (n.region != null) n.region = slug(n.region);
    if ((n.op === "hide" || n.op === "keep") && !n.fill) n.fill = "kept";
    return Object.keys(n).sort().map((k) => [k, n[k]]);
  }));
  let h = 0x811c9dc5;   // FNV-1a
  for (let i = 0; i < canon.length; i++) h = Math.imul(h ^ canon.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function describeStep(st) {
  switch (st.op) {
    case "gray": return "grayscale (all colour removed)";
    case "desat": return `${pct(st.amount)}% of the colour taken out`;
    case "bright": return `${pct(st.amount)}% ${st.amount < 0 ? "darker" : "lighter"}`;
    case "contrast": return `${pct(st.amount)}% ${st.amount < 0 ? "less" : "more"} contrast`;
    case "hue": return `hue turned ${Math.round(st.deg)}°`;
    case "blur": return `${BLUR_WORDS[st.sigma] ? BLUR_WORDS[st.sigma] + " " : ""}blur (${st.sigma} px at 1024; fine texture gone, shape and colour kept)`;
    case "downup": return `shrunk ${st.factor}× and enlarged again (detail gone, blocky)`;
    case "crop": return `cropped to the ${st.region}`;
    case "hide": return slug(st.region) === "mushroom" && (st.fill || "kept") === "kept"
      ? "mushroom hidden (background only)"
      : `${st.region} hidden, filled with ${FILLS[st.fill || "kept"]}`;
    case "keep": return `only the ${st.region} kept, the rest filled with ${FILLS[st.fill || "kept"]}`;
    default: return st.op;
  }
}

export function describeSteps(steps) {
  if (!steps || !steps.length) return "the photo as it is (re-encoded like the others)";
  return steps.map(describeStep).join(", then ");
}

// A short label for summaries: "Grayscale", "Heavy blur", "Crop to cap, then grayscale".
export function shortLabel(steps) {
  if (!steps || !steps.length) return "Original";
  const s = steps.map((st) => {
    switch (st.op) {
      case "gray": return "grayscale";
      case "desat": return `${pct(st.amount)}% desaturated`;
      case "bright": return `${pct(st.amount)}% ${st.amount < 0 ? "darker" : "lighter"}`;
      case "contrast": return `${pct(st.amount)}% ${st.amount < 0 ? "less" : "more"} contrast`;
      case "hue": return `hue ${Math.round(st.deg)}°`;
      case "blur": return BLUR_WORDS[st.sigma] ? `${BLUR_WORDS[st.sigma]} blur` : `blur ${st.sigma}`;
      case "downup": return `pixelated ×${st.factor}`;
      case "crop": return `crop to ${st.region}`;
      case "hide": return slug(st.region) === "mushroom" && (st.fill || "kept") === "kept" ? "background only" : `${st.region} hidden`;
      case "keep": return `${st.region} only`;
      default: return st.op;
    }
  }).join(", then ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// A sentence-ready phrase for what the edit removes: "removing colour", "a heavy blur".
export function actionPhrase(steps) {
  if (steps && steps.length === 1) {
    const st = steps[0];
    if (st.op === "gray") return "Removing all colour";
    if (st.op === "hide" && slug(st.region) === "mushroom") return "Hiding the mushroom (background only)";
    if (st.op === "keep" && slug(st.region) === "mushroom") return "Hiding the background (mushroom only)";
  }
  return shortLabel(steps);
}

export function kindOf(steps) {
  if (!steps || !steps.length) return "original";
  const kinds = new Set(steps.map((st) => (STEP_TYPES.find((t) => t.op === st.op) || {}).kind || "other"));
  return kinds.size === 1 ? [...kinds][0] : "combined";
}

// The standard battery. "mushroom only" / "background only" need a region named
// "mushroom" (boxed or brushed).
export function standardBattery(regionNames = []) {
  const v = [
    [],
    [{ op: "gray" }],
    [{ op: "desat", amount: 0.5 }],
    [{ op: "bright", amount: -0.3 }],
    [{ op: "bright", amount: 0.3 }],
    [{ op: "blur", sigma: 2 }],
    [{ op: "blur", sigma: 5 }],
    [{ op: "blur", sigma: 12 }],
  ];
  if (regionNames.includes("mushroom")) {
    v.push([{ op: "keep", region: "mushroom", fill: "kept" }]);
    v.push([{ op: "hide", region: "mushroom", fill: "kept" }]);
  }
  return v.map((steps) => ({ name: variantName(steps), steps }));
}

export function regionsUsed(steps) {
  return [...new Set((steps || []).filter((s) => s.region).map((s) => s.region))];
}
