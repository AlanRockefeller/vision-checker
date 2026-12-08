// Browser-side image plumbing for the lab: file -> ImageData, ImageData -> JPEG / thumb.
// Re-encoding through a canvas drops every byte of the original file but the pixels,
// EXIF and GPS included.

export const WORK_LONG = 2048;     // edits are made at up to this long side
export const PREVIEW_LONG = 720;   // the editor and previews
export const SEND_LONG = 1024;     // what Vision receives
export const SEND_QUALITY = 0.85;

export function canvasOf(img) {
  const c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  c.getContext("2d").putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return c;
}

function scaledCanvas(source, sw, sh, maxLong) {
  const k = Math.min(1, maxLong / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#fff";     // transparent PNGs become white, as JPEG would anyway
  g.fillRect(0, 0, w, h);
  g.drawImage(source, 0, 0, w, h);
  return c;
}

export function toImageData(canvas) {
  const d = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  return { data: d.data, width: d.width, height: d.height };
}

export async function loadFile(file, maxLong = WORK_LONG) {
  let src, w, h;
  try {
    src = await createImageBitmap(file, { imageOrientation: "from-image" });
    w = src.width; h = src.height;
  } catch {
    src = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`can't read ${file.name} as an image (use JPEG or PNG)`)); };
      im.src = url;
    });
    w = src.naturalWidth; h = src.naturalHeight;
  }
  const work = toImageData(scaledCanvas(src, w, h, maxLong));
  if (src.close) src.close();
  return { work, original: { width: w, height: h } };
}

export function downscale(img, maxLong) {
  if (Math.max(img.width, img.height) <= maxLong) return img;
  return toImageData(scaledCanvas(canvasOf(img), img.width, img.height, maxLong));
}

export function encodeJpeg(img, maxLong = SEND_LONG, quality = SEND_QUALITY) {
  const c = scaledCanvas(canvasOf(img), img.width, img.height, maxLong);
  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve({ blob: b, width: c.width, height: c.height }) : reject(new Error("JPEG encoding failed"))),
      "image/jpeg", quality);
  });
}

// A small data-URL thumbnail, kept under the server's 40 KB.
export function thumbDataUrl(img, long = 160) {
  for (const [L, q] of [[long, 0.75], [120, 0.6], [80, 0.5]]) {
    const url = scaledCanvas(canvasOf(img), img.width, img.height, L).toDataURL("image/jpeg", q);
    if (url.length <= 38000) return url;
  }
  return null;
}

export async function fileId(file) {
  const buf = await file.arrayBuffer();
  try {
    if (crypto && crypto.subtle) {
      const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
      return "x-" + [...d.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch { /* fall through */ }
  const u = new Uint8Array(buf);
  let a = 0x811c9dc5, b = 0x01000193 ^ u.length;
  for (let i = 0; i < u.length; i++) { a = Math.imul(a ^ u[i], 0x01000193); b = Math.imul(b ^ u[i], 0x5bd1e995); }
  return "x-" + (a >>> 0).toString(16).padStart(8, "0") + ((b >>> 0) & 0xffff).toString(16).padStart(4, "0");
}
