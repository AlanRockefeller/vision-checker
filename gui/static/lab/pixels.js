// Pure pixel maths for the edit lab. Every function takes and returns plain
// ImageData-like objects {data: Uint8ClampedArray (RGBA), width, height} and never
// touches the DOM, so it runs under node as well as in the page.
//
// Regions are kept in fractions of the photo (0..1) so one region can be drawn on a
// small preview and applied to the full-size photo:
//   {kind: "box", rect: {x, y, w, h}}
//   {kind: "brush", strokes: [{r, erase, pts: [[x, y], ...]}]}   (r: fraction of the long side)
// Masks are Uint8Array(width * height), 1 inside.

export function makeImage(width, height, fill) {
  const data = new Uint8ClampedArray(width * height * 4);
  if (fill) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = fill[0]; data[i + 1] = fill[1]; data[i + 2] = fill[2]; data[i + 3] = fill.length > 3 ? fill[3] : 255;
    }
  }
  return { data, width, height };
}

export function clone(img) {
  return { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
}

const LR = 0.2126, LG = 0.7152, LB = 0.0722;   // Rec. 709 luma weights

export function grayscale(img) {
  return saturate(img, 1);
}

// amount 0..1: the share of colour taken out (1 = grayscale).
export function saturate(img, amount) {
  const out = clone(img), d = out.data, k = 1 - amount;
  for (let i = 0; i < d.length; i += 4) {
    const y = LR * d[i] + LG * d[i + 1] + LB * d[i + 2];
    d[i] = y + (d[i] - y) * k; d[i + 1] = y + (d[i + 1] - y) * k; d[i + 2] = y + (d[i + 2] - y) * k;
  }
  return out;
}

// amount -1..1: below 0 scales toward black, above 0 toward white.
export function brightness(img, amount) {
  const out = clone(img), d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = d[i + c];
      d[i + c] = amount < 0 ? v * (1 + amount) : v + (255 - v) * amount;
    }
  }
  return out;
}

// amount -1..1: 0 unchanged, +0.3 thirty per cent more contrast around mid grey.
export function contrast(img, amount) {
  const out = clone(img), d = out.data, f = 1 + amount;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = (d[i] - 128) * f + 128; d[i + 1] = (d[i + 1] - 128) * f + 128; d[i + 2] = (d[i + 2] - 128) * f + 128;
  }
  return out;
}

// Rotate hue by deg degrees, keeping luma (the matrix CSS hue-rotate() uses).
export function hueShift(img, deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const m = [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
  const out = clone(img), d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    d[i] = m[0] * r + m[1] * g + m[2] * b;
    d[i + 1] = m[3] * r + m[4] * g + m[5] * b;
    d[i + 2] = m[6] * r + m[7] * g + m[8] * b;
  }
  return out;
}

// Box sizes whose three passes approximate a Gaussian of this sigma (Kovesi's method).
export function boxesForGauss(sigma, n = 3) {
  const wIdeal = Math.sqrt((12 * sigma * sigma / n) + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes = [];
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
  return sizes;
}

function boxPass(src, dst, w, h, r, horizontal) {
  // One running-sum box blur along rows (horizontal) or columns, edges clamped.
  const len = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 4 : w * 4, lineStep = horizontal ? w * 4 : 4;
  const norm = 1 / (2 * r + 1);
  for (let ln = 0; ln < lines; ln++) {
    const base = ln * lineStep;
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) {
        const j = Math.min(len - 1, Math.max(0, k));
        acc += src[base + j * step + c];
      }
      for (let j = 0; j < len; j++) {
        dst[base + j * step + c] = acc * norm;
        const add = Math.min(len - 1, j + r + 1), sub = Math.max(0, j - r);
        acc += src[base + add * step + c] - src[base + sub * step + c];
      }
    }
    for (let j = 0; j < len; j++) dst[base + j * step + 3] = src[base + j * step + 3];
  }
}

function kernelPass(src, dst, w, h, k, horizontal) {
  const r = (k.length - 1) >> 1, len = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 4 : w * 4, lineStep = horizontal ? w * 4 : 4;
  for (let ln = 0; ln < lines; ln++) {
    const base = ln * lineStep;
    for (let j = 0; j < len; j++) {
      let r0 = 0, g0 = 0, b0 = 0;
      for (let t = -r; t <= r; t++) {
        const jj = Math.min(len - 1, Math.max(0, j + t)), i = base + jj * step, wt = k[t + r];
        r0 += src[i] * wt; g0 += src[i + 1] * wt; b0 += src[i + 2] * wt;
      }
      const o = base + j * step;
      dst[o] = r0; dst[o + 1] = g0; dst[o + 2] = b0; dst[o + 3] = src[o + 3];
    }
  }
}

export function gaussKernel(sigma) {
  const r = Math.ceil(3 * sigma), k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

// Gaussian blur of the given sigma in pixels: an exact kernel up to sigma 3, above that
// three box passes each way (O(pixels), within a few per cent of the true Gaussian).
export function gaussianBlur(img, sigma) {
  if (!(sigma > 0.3)) return clone(img);
  const { width: w, height: h } = img;
  if (sigma <= 3) {
    const k = gaussKernel(sigma);
    const a = new Float32Array(img.data), b = new Float32Array(img.data.length);
    kernelPass(a, b, w, h, k, true);
    kernelPass(b, a, w, h, k, false);
    const out = makeImage(w, h);
    out.data.set(a);
    return out;
  }
  let a = new Float32Array(img.data), b = new Float32Array(img.data.length);
  for (const size of boxesForGauss(sigma)) {
    const r = (size - 1) >> 1;
    if (r < 1) continue;
    boxPass(a, b, w, h, r, true); [a, b] = [b, a];
    boxPass(a, b, w, h, r, false); [a, b] = [b, a];
  }
  const out = makeImage(w, h);
  out.data.set(a);   // Uint8ClampedArray rounds and clamps
  return out;
}

// Area-average downscale to (w2, h2).
export function resizeArea(img, w2, h2) {
  const { width: w, height: h, data: s } = img;
  const out = makeImage(w2, h2), d = out.data;
  const sx = w / w2, sy = h / h2;
  for (let y = 0; y < h2; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w2; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) {
        for (let xx = x0; xx < x1 && xx < w; xx++) {
          const i = (yy * w + xx) * 4;
          r += s[i]; g += s[i + 1]; b += s[i + 2]; a += s[i + 3]; n++;
        }
      }
      const o = (y * w2 + x) * 4;
      d[o] = r / n; d[o + 1] = g / n; d[o + 2] = b / n; d[o + 3] = a / n;
    }
  }
  return out;
}

// Bilinear resize (used to scale a small image back up).
export function resizeBilinear(img, w2, h2) {
  const { width: w, height: h, data: s } = img;
  const out = makeImage(w2, h2), d = out.data;
  for (let y = 0; y < h2; y++) {
    const fy = Math.max(0, Math.min(h - 1, (y + 0.5) * h / h2 - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w2; x++) {
      const fx = Math.max(0, Math.min(w - 1, (x + 0.5) * w / w2 - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      const i00 = (y0 * w + x0) * 4, i01 = (y0 * w + x1) * 4, i10 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
      const o = (y * w2 + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = s[i00 + c] * (1 - tx) + s[i01 + c] * tx;
        const bot = s[i10 + c] * (1 - tx) + s[i11 + c] * tx;
        d[o + c] = top * (1 - ty) + bot * ty;
      }
    }
  }
  return out;
}

// Shrink by `factor` (area average) then scale back up: detail finer than `factor`
// pixels is gone, in a blockier way than a blur.
export function downUp(img, factor) {
  if (!(factor > 1)) return clone(img);
  const w2 = Math.max(1, Math.round(img.width / factor)), h2 = Math.max(1, Math.round(img.height / factor));
  return resizeBilinear(resizeArea(img, w2, h2), img.width, img.height);
}

export function clampRect(rect, w, h) {
  const x = Math.max(0, Math.min(w - 1, Math.floor(rect.x)));
  const y = Math.max(0, Math.min(h - 1, Math.floor(rect.y)));
  const x2 = Math.max(x + 1, Math.min(w, Math.ceil(rect.x + rect.w)));
  const y2 = Math.max(y + 1, Math.min(h, Math.ceil(rect.y + rect.h)));
  return { x, y, w: x2 - x, h: y2 - y };
}

export function crop(img, rect) {
  const r = clampRect(rect, img.width, img.height);
  const out = makeImage(r.w, r.h);
  for (let y = 0; y < r.h; y++) {
    const from = ((r.y + y) * img.width + r.x) * 4;
    out.data.set(img.data.subarray(from, from + r.w * 4), y * r.w * 4);
  }
  return out;
}

export function cropMask(mask, w, rect) {
  const out = new Uint8Array(rect.w * rect.h);
  for (let y = 0; y < rect.h; y++) {
    const from = (rect.y + y) * w + rect.x;
    out.set(mask.subarray(from, from + rect.w), y * rect.w);
  }
  return out;
}

// Mean colour over the mask (or the whole image); null if the mask is empty.
export function meanColour(img, mask) {
  const d = img.data; let r = 0, g = 0, b = 0, n = 0;
  for (let p = 0, i = 0; p < img.width * img.height; p++, i += 4) {
    if (mask && !mask[p]) continue;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : null;
}

export function fillMask(img, mask, colour) {
  const out = clone(img), d = out.data;
  for (let p = 0, i = 0; p < img.width * img.height; p++, i += 4) {
    if (mask[p]) { d[i] = colour[0]; d[i + 1] = colour[1]; d[i + 2] = colour[2]; }
  }
  return out;
}

export function blurMask(img, mask, sigma) {
  const blurred = gaussianBlur(img, sigma), out = clone(img);
  for (let p = 0, i = 0; p < img.width * img.height; p++, i += 4) {
    if (mask[p]) { out.data[i] = blurred.data[i]; out.data[i + 1] = blurred.data[i + 1]; out.data[i + 2] = blurred.data[i + 2]; }
  }
  return out;
}

export function invertMask(mask) {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : 1;
  return out;
}

export function maskArea(mask) {
  let n = 0; for (let i = 0; i < mask.length; i++) n += mask[i] ? 1 : 0;
  return n;
}

export function maskBBox(mask, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function paintDisc(mask, w, h, cx, cy, r, val) {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) mask[y * w + x] = val;
    }
  }
}

// Rasterise a region (fractions of the photo) at w x h.
export function regionMask(region, w, h) {
  const mask = new Uint8Array(w * h);
  if (!region) return mask;
  if (region.kind === "box") {
    const r = clampRect({ x: region.rect.x * w, y: region.rect.y * h, w: region.rect.w * w, h: region.rect.h * h }, w, h);
    for (let y = r.y; y < r.y + r.h; y++) mask.fill(1, y * w + r.x, y * w + r.x + r.w);
    return mask;
  }
  const long = Math.max(w, h);
  for (const s of region.strokes || []) {
    const rad = Math.max(0.5, s.r * long), val = s.erase ? 0 : 1, pts = s.pts || [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = [pts[i][0] * w, pts[i][1] * h];
      if (i === 0) { paintDisc(mask, w, h, ax, ay, rad, val); continue; }
      const [bx, by] = [pts[i - 1][0] * w, pts[i - 1][1] * h];
      const n = Math.max(1, Math.ceil(Math.hypot(ax - bx, ay - by) / Math.max(1, rad / 2)));
      for (let k = 1; k <= n; k++) paintDisc(mask, w, h, bx + (ax - bx) * k / n, by + (ay - by) * k / n, rad, val);
    }
  }
  return mask;
}

// Region bounding box in fractions, or null when empty (measured at a modest size).
export function regionBBox(region) {
  if (!region) return null;
  if (region.kind === "box") return { ...region.rect };
  const S = 256, m = regionMask(region, S, S), b = maskBBox(m, S, S);
  return b ? { x: b.x / S, y: b.y / S, w: b.w / S, h: b.h / S } : null;
}

// Fill for a hidden area: "kept" = mean colour of what stays visible (carries nothing of
// what is hidden), "grey" = mid grey, "blur" = the hidden area itself, heavily blurred.
function neutralise(img, mask, fill, scale) {
  if (fill === "blur") return blurMask(img, mask, 16 * scale);
  if (fill === "grey") return fillMask(img, mask, [128, 128, 128]);
  const keep = invertMask(mask);
  const c = meanColour(img, keep) || meanColour(img) || [128, 128, 128];
  return fillMask(img, mask, c);
}

// Apply a stack of edit steps. `regions` maps names to regions (fractions of the
// ORIGINAL photo); crops earlier in the stack are tracked, so a later region still lands
// on the same part of the photo. Blur sizes are in pixels of the photo shown with its
// long side at 1024 px, so a preview and the full-size photo get the same look.
//
// steps: {op: "gray"} | {op: "desat", amount} | {op: "bright", amount} |
//        {op: "contrast", amount} | {op: "hue", deg} | {op: "blur", sigma} |
//        {op: "downup", factor} | {op: "crop", region} | {op: "hide", region, fill} |
//        {op: "keep", region, fill}
export function applyStack(img, steps, regions = {}) {
  const W = img.width, H = img.height;
  const scale = Math.max(W, H) / 1024;
  let cur = img, frame = { x: 0, y: 0, w: W, h: H };
  const masks = {};
  const fullMask = (name) => {
    if (!masks[name]) masks[name] = regionMask(regions[name], W, H);
    return masks[name];
  };
  const missing = [];
  for (const st of steps || []) {
    switch (st.op) {
      case "gray": cur = grayscale(cur); break;
      case "desat": cur = saturate(cur, st.amount); break;
      case "bright": cur = brightness(cur, st.amount); break;
      case "contrast": cur = contrast(cur, st.amount); break;
      case "hue": cur = hueShift(cur, st.deg); break;
      case "blur": cur = gaussianBlur(cur, st.sigma * scale); break;
      case "downup": cur = downUp(cur, st.factor); break;
      case "crop": {
        if (!regions[st.region]) { missing.push(st.region); break; }
        const m = cropMask(fullMask(st.region), W, frame);
        const b = maskBBox(m, frame.w, frame.h);
        if (!b) { missing.push(st.region); break; }
        cur = crop(cur, b);
        frame = { x: frame.x + b.x, y: frame.y + b.y, w: b.w, h: b.h };
        break;
      }
      case "hide":
      case "keep": {
        if (!regions[st.region]) { missing.push(st.region); break; }
        let m = cropMask(fullMask(st.region), W, frame);
        if (st.op === "keep") m = invertMask(m);
        cur = neutralise(cur, m, st.fill || "kept", scale);
        break;
      }
      default: throw new Error(`unknown edit step: ${st.op}`);
    }
  }
  return { img: cur, frame, missing };
}

// Mean absolute difference per channel, 0..255 (for tests and for "did anything change").
export function meanAbsDiff(a, b) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let s = 0, n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    s += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    n += 3;
  }
  return n ? s / n : 0;
}

// Variance of luma: a rough measure of fine texture.
export function lumaVariance(img) {
  const d = img.data; let s = 0, s2 = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const y = LR * d[i] + LG * d[i + 1] + LB * d[i + 2];
    s += y; s2 += y * y; n++;
  }
  const m = s / n; return s2 / n - m * m;
}
