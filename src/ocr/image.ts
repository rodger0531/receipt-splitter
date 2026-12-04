// Pixel operations shared by the browser and the Node benchmark, so both
// preprocess identically. Images are plain typed arrays (ImageData-compatible).
import type { BBox } from './types.ts';

export type Rgba = { width: number; height: number; data: Uint8ClampedArray }; // 4 bytes per pixel
export type Gray = { width: number; height: number; data: Uint8ClampedArray }; // 1 byte per pixel

export type InkFilter = 'sat' | 'max' | 'none';

export const TARGET_WIDTH = 2400; // body text ~25–35 px tall
export const LAYOUT_WIDTH = 1200;

/**
 * Remove coloured ink, in place.
 *  - sat: light, saturated pixels (red clerk line, blue pen, stamps) become white;
 *         dark pixels where a line crosses black print are kept.
 *  - max: every pixel becomes max(R,G,B).
 */
export function inkFilter(img: Rgba, mode: InkFilter): void {
  if (mode === 'none') return;
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    const r = d[p]!, g = d[p + 1]!, b = d[p + 2]!;
    const hi = r > g ? (r > b ? r : b) : g > b ? g : b;
    if (mode === 'max') {
      d[p] = d[p + 1] = d[p + 2] = hi;
    } else {
      const lo = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (hi - lo > 60 && hi > 120) d[p] = d[p + 1] = d[p + 2] = 255;
    }
  }
}

export function toGray(img: Rgba): Gray {
  const out = new Uint8ClampedArray(img.width * img.height);
  const d = img.data;
  for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = (d[p]! * 299 + d[p + 1]! * 587 + d[p + 2]! * 114) / 1000;
  return { width: img.width, height: img.height, data: out };
}

/** Bilinear when enlarging, area average when shrinking. */
export function resize(img: Gray, width: number, height = Math.round((img.height * width) / img.width)): Gray {
  const out = new Uint8ClampedArray(width * height);
  const sx = img.width / width, sy = img.height / height;
  const src = img.data, W = img.width, H = img.height;
  if (sx <= 1 && sy <= 1) {
    for (let y = 0; y < height; y++) {
      const fy = Math.max(0, (y + 0.5) * sy - 0.5);
      const y0 = Math.min(H - 1, Math.floor(fy)), y1 = Math.min(H - 1, y0 + 1), wy = fy - y0;
      for (let x = 0; x < width; x++) {
        const fx = Math.max(0, (x + 0.5) * sx - 0.5);
        const x0 = Math.min(W - 1, Math.floor(fx)), x1 = Math.min(W - 1, x0 + 1), wx = fx - x0;
        const top = src[y0 * W + x0]! * (1 - wx) + src[y0 * W + x1]! * wx;
        const bot = src[y1 * W + x0]! * (1 - wx) + src[y1 * W + x1]! * wx;
        out[y * width + x] = top * (1 - wy) + bot * wy;
      }
    }
  } else {
    for (let y = 0; y < height; y++) {
      const ya = Math.floor(y * sy), yb = Math.max(ya + 1, Math.min(H, Math.floor((y + 1) * sy)));
      for (let x = 0; x < width; x++) {
        const xa = Math.floor(x * sx), xb = Math.max(xa + 1, Math.min(W, Math.floor((x + 1) * sx)));
        let s = 0;
        for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) s += src[yy * W + xx]!;
        out[y * width + x] = s / ((yb - ya) * (xb - xa));
      }
    }
  }
  return { width, height, data: out };
}

/** Stretch contrast so the 1st/99th percentiles map to black/white. */
export function normalise(img: Gray): Gray {
  const hist = new Uint32Array(256);
  for (const v of img.data) hist[v]!++;
  const n = img.data.length;
  let lo = 0, hi = 255, acc = 0;
  for (; lo < 255; lo++) if ((acc += hist[lo]!) > n * 0.01) break;
  acc = 0;
  for (; hi > 0; hi--) if ((acc += hist[hi]!) > n * 0.01) break;
  if (hi <= lo) return img;
  const out = new Uint8ClampedArray(n);
  const k = 255 / (hi - lo);
  for (let i = 0; i < n; i++) out[i] = (img.data[i]! - lo) * k;
  return { ...img, data: out };
}

/** Mild 3×3 sharpen. */
export function sharpen(img: Gray, amount = 0.3): Gray {
  const { width: W, height: H, data: s } = img;
  const out = new Uint8ClampedArray(s);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      out[i] = s[i]! * (1 + 4 * amount) - amount * (s[i - 1]! + s[i + 1]! + s[i - W]! + s[i + W]!);
    }
  }
  return { ...img, data: out };
}

export function crop(img: Gray, b: BBox): Gray {
  const x0 = Math.max(0, Math.round(b.x0)), y0 = Math.max(0, Math.round(b.y0));
  const x1 = Math.min(img.width, Math.round(b.x1)), y1 = Math.min(img.height, Math.round(b.y1));
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) out.set(img.data.subarray((y0 + y) * img.width + x0, (y0 + y) * img.width + x0 + w), y * w);
  return { width: w, height: h, data: out };
}

export function mean(img: Gray): number {
  let s = 0;
  for (const v of img.data) s += v;
  return s / img.data.length;
}

/** Binarise; optionally invert first (white-on-black print). Adds a white border. */
export function binarise(img: Gray, invert: boolean, pad = 16): Gray {
  const W = img.width + pad * 2, H = img.height + pad * 2;
  const out = new Uint8ClampedArray(W * H).fill(255);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const v = img.data[y * img.width + x]!;
      out[(y + pad) * W + x + pad] = (invert ? 255 - v : v) < 128 ? 0 : 255;
    }
  }
  return { width: W, height: H, data: out };
}

/** EXIF-rotated photo → preprocessed grayscale at TARGET_WIDTH (never wider than 4× the source). */
export function prepare(rgba: Rgba, ink: InkFilter = 'sat'): Gray {
  inkFilter(rgba, ink);
  const gray = toGray(rgba);
  const width = Math.round(Math.min(TARGET_WIDTH, rgba.width * 4));
  const scaled = width === gray.width ? gray : resize(gray, width);
  return sharpen(normalise(scaled));
}

/**
 * Solid black (inverted-print) box in a crop: strict darkness threshold and the
 * longest contiguous run of dark rows/columns, so grey background is ignored.
 */
export function findDarkBox(img: Gray): BBox | null {
  const { width: w, height: h, data: px } = img;
  const DARK = 60;
  const longestRun = (flags: boolean[], gap: number): [number, number] | null => {
    let best: [number, number] | null = null;
    let start = -1, last = -1;
    for (let i = 0; i < flags.length; i++) {
      if (!flags[i]) continue;
      if (start < 0 || i - last > gap + 1) start = i;
      last = i;
      if (!best || last - start > best[1] - best[0]) best = [start, last];
    }
    return best;
  };
  const rowDark = Array.from({ length: h }, (_, y) => {
    let n = 0;
    for (let x = 0; x < w; x++) if (px[y * w + x]! < DARK) n++;
    return n;
  });
  const maxRow = Math.max(...rowDark);
  if (maxRow < w * 0.08) return null;
  const rows = longestRun(rowDark.map((n) => n >= maxRow * 0.5), 1);
  if (!rows || rows[1] - rows[0] < 4) return null;
  const [ry0, ry1] = rows;
  const cols = longestRun(
    Array.from({ length: w }, (_, x) => {
      let n = 0;
      for (let y = ry0; y <= ry1; y++) if (px[y * w + x]! < DARK) n++;
      return n >= (ry1 - ry0 + 1) * 0.45;
    }),
    4,
  );
  if (!cols || cols[1] - cols[0] < 10) return null;
  return { x0: cols[0] + 2, y0: ry0 + 2, x1: cols[1] - 2, y1: ry1 - 2 };
}
