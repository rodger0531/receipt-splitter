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
 *  - sat: saturated pixels (red clerk line, blue pen, stamps) take their brightest
 *         channel, so the ink disappears on paper and print under it stays dark.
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
      // Coloured ink absorbs only some channels: its brightest channel shows the paper
      // (or the black print) underneath, so print under a red line stays dark.
      const lo = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (hi - lo > 60) d[p] = d[p + 1] = d[p + 2] = hi;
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

/**
 * Even out lighting: divide by an estimate of the paper brightness (local maximum
 * over blocks, smoothed), so shadows, folds and uneven light become white paper
 * and print keeps its contrast to the paper around it.
 */
export function flatten(img: Gray): Gray {
  const { width: W, height: H, data } = img;
  const block = Math.max(4, Math.round(W / 120));
  const bw = Math.ceil(W / block), bh = Math.ceil(H / block);
  const mx = new Uint8ClampedArray(bw * bh);
  for (let y = 0; y < H; y++) {
    const by = Math.floor(y / block) * bw;
    for (let x = 0; x < W; x++) {
      const i = by + Math.floor(x / block), v = data[y * W + x]!;
      if (v > mx[i]!) mx[i] = v;
    }
  }
  // A block fully covered by print (inverted total box, barcode) has no paper: take its neighbours' paper level.
  const dil = new Uint8ClampedArray(mx.length);
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < bh && xx >= 0 && xx < bw && mx[yy * bw + xx]! > m) m = mx[yy * bw + xx]!;
        }
      dil[y * bw + x] = m;
    }
  const bg = resize(boxMean({ width: bw, height: bh, data: dil }, 1), W, H);
  const out = new Uint8ClampedArray(W * H);
  for (let i = 0; i < out.length; i++) out[i] = (data[i]! * 255) / Math.max(40, bg.data[i]!);
  return { width: W, height: H, data: out };
}

/** EXIF-rotated photo → preprocessed grayscale at TARGET_WIDTH (never wider than 4× the source). Filters `rgba` in place. */
export function prepare(rgba: Rgba, ink: InkFilter = 'sat', opts: { flatten?: boolean } = {}): Gray {
  return prepareBoth(rgba, ink, { flatten: opts.flatten, plain: false }).img;
}

/**
 * One ink filter and greyscale pass for both images the scan uses: `img` (lighting evened out, for
 * reading) and, when asked, `plain` (for the layout pass). Saves a full-size copy of the photo.
 */
export function prepareBoth(rgba: Rgba, ink: InkFilter = 'sat', opts: { flatten?: boolean; plain?: boolean } = {}): { img: Gray; plain: Gray | null } {
  inkFilter(rgba, ink);
  const gray = toGray(rgba);
  const width = Math.round(Math.min(TARGET_WIDTH, rgba.width * 4));
  const scaled = width === gray.width ? gray : resize(gray, width);
  const finish = (g: Gray) => sharpen(normalise(g));
  const flat = opts.flatten ?? true;
  const img = finish(flat ? flatten(scaled) : scaled);
  return { img, plain: opts.plain ? (flat ? finish(scaled) : img) : null };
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

/** Box mean over a (2r+1)² window, via an integral image. */
export function boxMean(img: Gray, r: number): Gray {
  const { width: W, height: H, data } = img;
  const S = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += data[y * W + x]!;
      S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1]! + row;
    }
  }
  const out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(W, x + r + 1);
      const s = S[yb * (W + 1) + xb]! - S[ya * (W + 1) + xb]! - S[yb * (W + 1) + xa]! + S[ya * (W + 1) + xa]!;
      out[y * W + x] = s / ((yb - ya) * (xb - xa));
    }
  }
  return { width: W, height: H, data: out };
}

/**
 * Receipt columns found from the image alone: print is dark ink on bright paper,
 * so count pixels clearly darker than a bright neighbourhood per column and keep
 * the dense bands. Wood grain is too faint and dark objects too dark to count.
 * Returns x-ranges (and the y-range of the print) in `img` coordinates.
 */
export function findPrintColumns(img: Gray): { x0: number; x1: number; y0: number; y1: number }[] {
  const small = resize(img, Math.min(img.width, 600));
  const k = img.width / small.width;
  const { width: W, height: H } = small;
  const bg = boxMean(small, 6);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = bg.data[i]! > 150 && small.data[i]! < bg.data[i]! - 30 ? 1 : 0;
  const colCount = new Float64Array(W);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) colCount[x]! += ink[y * W + x]!;
  const win = Math.max(1, Math.round(W / 60));
  const smooth = Array.from({ length: W }, (_, x) => {
    let s = 0, n = 0;
    for (let d = -win; d <= win; d++) {
      if (x + d < 0 || x + d >= W) continue;
      s += colCount[x + d]!;
      n++;
    }
    return s / n;
  });
  const max = Math.max(...smooth);
  if (max <= 0) return [];
  // Hysteresis: a band is a run above a low threshold (sparse price columns, margins)
  // that contains a dense core (description text).
  const bands: [number, number][] = [];
  let start = -1, core = false;
  for (let x = 0; x <= W; x++) {
    const on = x < W && smooth[x]! >= max * 0.04;
    if (on) {
      if (start < 0) {
        start = x;
        core = false;
      }
      if (smooth[x]! >= max * 0.18) core = true;
    } else if (start >= 0) {
      const prev = bands[bands.length - 1];
      if (core) {
        if (prev && start - prev[1] < W * 0.02) prev[1] = x;
        else bands.push([start, x]);
      }
      start = -1;
    }
  }
  const mass = (b: [number, number]) => smooth.slice(b[0], b[1]).reduce((a, v) => a + v, 0);
  const top = Math.max(...bands.map(mass));
  return bands
    .filter((b) => b[1] - b[0] >= W * 0.12 && mass(b) >= top * 0.25)
    .map(([a, b]) => {
      // Rows of the band holding print (the receipt may not span the whole photo).
      const rows: number[] = [];
      for (let y = 0; y < H; y++) {
        let n = 0;
        for (let x = a; x < b; x++) n += ink[y * W + x]!;
        rows.push(n);
      }
      const ys = rows.map((n, y) => (n >= 2 ? y : -1)).filter((y) => y >= 0);
      const margin = (b - a) * 0.06;
      return {
        x0: Math.max(0, Math.round((a - margin) * k)),
        x1: Math.min(img.width, Math.round((b + margin) * k)),
        y0: Math.max(0, Math.round(((ys[0] ?? 0) - 10) * k)),
        y1: Math.min(img.height, Math.round(((ys[ys.length - 1] ?? H) + 10) * k)),
      };
    });
}

export type Component = { x0: number; y0: number; x1: number; y1: number; area: number; core: number; label: number };

/** 8-connected components of dark pixels (< `threshold`). `core` counts pixels whose 4 neighbours are also dark (thick strokes). */
export function components(img: Gray, threshold = 140): { labels: Int32Array; comps: Component[] } {
  const { width: W, height: H, data } = img;
  const labels = new Int32Array(W * H).fill(-1);
  const comps: Component[] = [];
  const stack: number[] = [];
  const dark = (i: number) => data[i]! < threshold;
  for (let start = 0; start < W * H; start++) {
    if (labels[start] !== -1 || !dark(start)) continue;
    const label = comps.length;
    const c: Component = { x0: W, y0: H, x1: 0, y1: 0, area: 0, core: 0, label };
    labels[start] = label;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % W, y = (i - x) / W;
      c.area++;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      if (x > 0 && x < W - 1 && y > 0 && y < H - 1 && dark(i - 1) && dark(i + 1) && dark(i - W) && dark(i + W)) c.core++;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const j = yy * W + xx;
          if (labels[j] === -1 && dark(j)) {
            labels[j] = label;
            stack.push(j);
          }
        }
      }
    }
    comps.push(c);
  }
  return { labels, comps };
}

/**
 * Remove pen marks: handwriting (initials beside the prices), ticks and the clerk's
 * line. Thermal print is uniform: glyphs about one text height tall with solid
 * strokes, in rows. Pen marks are taller than the print (felt pen, initials) or
 * made of thin strokes (ballpoint). Whitened: components taller than 1.5 text
 * heights, unless they line up in a row of similar glyphs (large printed text), and
 * sizeable thin-stroked components, with the grey fringe around them. Dots, commas
 * and small punctuation are kept.
 */
export function removeMarks(img: Gray, threshold = 140): Gray {
  // Returns `img` itself when there is nothing to remove.
  const { width: W, height: H } = img;
  const { labels, comps } = components(img, threshold);
  const heights = comps
    .filter((c) => c.area > 60 && c.y1 - c.y0 >= 10 && c.y1 - c.y0 < 150 && c.core / c.area >= 0.5)
    .map((c) => c.y1 - c.y0 + 1)
    .sort((a, b) => a - b);
  if (heights.length < 20) return img;
  const hc = heights[Math.floor(heights.length / 2)]!;
  const drop = new Uint8Array(comps.length);
  const tall = comps.filter((c) => c.y1 - c.y0 + 1 > hc * 1.5 && c.x1 - c.x0 + 1 < hc * 6);
  for (const c of tall) {
    const h = c.y1 - c.y0 + 1;
    // Large print (商品數總計, a big date) comes as a row of similar glyphs; initials come alone or in twos and threes.
    const row = tall.filter((o) => Math.min(o.y1, c.y1) - Math.max(o.y0, c.y0) > h * 0.6 && Math.abs(o.y1 - o.y0 + 1 - h) < h * 0.25);
    if (row.length < 5 || c.core / c.area < 0.45) drop[c.label] = 1;
  }
  for (const c of comps) {
    const h = c.y1 - c.y0 + 1, w = c.x1 - c.x0 + 1;
    if (c.core / c.area < 0.45 && (h > hc * 0.6 || w > hc * 0.6) && w < hc * 6) drop[c.label] = 1;
  }
  if (!drop.includes(1)) return img; // nothing to remove: the same image, so callers can skip a second read
  const out = new Uint8ClampedArray(img.data);
  const r = Math.max(1, Math.round(hc / 12)); // the anti-aliased fringe of a stroke
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const l = labels[y * W + x]!;
      if (l < 0 || !drop[l]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const j = yy * W + xx, lj = labels[j]!;
          if (lj < 0 || drop[lj]) out[j] = 255;
        }
      }
    }
  }
  return { ...img, data: out };
}

/**
 * The digit lines printed under barcodes (rows of many tall, narrow bars). Under a
 * Costco receipt barcode they carry the date and total in plain print.
 */
export function findBarcodeDigits(img: Gray, threshold = 140): (BBox & { textHeight: number })[] {
  const { comps } = components(img, threshold);
  const heights = comps
    .filter((c) => c.area > 60 && c.y1 - c.y0 >= 10 && c.y1 - c.y0 < 150 && c.core / c.area >= 0.5)
    .map((c) => c.y1 - c.y0 + 1)
    .sort((a, b) => a - b);
  if (heights.length < 20) return [];
  const hc = heights[Math.floor(heights.length / 2)]!;
  const bars = comps.filter((c) => c.y1 - c.y0 + 1 > hc * 2 && c.x1 - c.x0 + 1 < hc * 0.5).sort((a, b) => a.x0 - b.x0);
  const out: (BBox & { textHeight: number })[] = [];
  const used = new Set<Component>();
  for (const b of bars) {
    if (used.has(b)) continue;
    // Chain bars left to right: each overlaps the previous one vertically (a tilted barcode drifts) and follows closely.
    const row = [b];
    for (const o of bars) {
      const last = row[row.length - 1]!;
      if (used.has(o) || o.x0 <= last.x0) continue;
      if (o.x0 - last.x1 > hc * 1.5) break;
      const overlap = Math.min(o.y1, last.y1) - Math.max(o.y0, last.y0);
      if (overlap > Math.min(o.y1 - o.y0, last.y1 - last.y0) * 0.7) row.push(o);
    }
    if (row.length < 15) continue;
    row.forEach((o) => used.add(o));
    const box = { x0: Math.min(...row.map((o) => o.x0)), y0: Math.min(...row.map((o) => o.y0)), x1: Math.max(...row.map((o) => o.x1)), y1: Math.max(...row.map((o) => o.y1)) };
    // The digit line: glyph-sized components just under the bars (its slant follows the barcode's).
    const glyph = (c: Component) => c.y1 - c.y0 + 1 > hc * 0.4 && c.y1 - c.y0 + 1 < hc * 1.3 && c.x1 - c.x0 + 1 < hc;
    const digits = comps.filter((c) => glyph(c) && c.x0 >= box.x0 - hc && c.x1 <= box.x1 + hc && c.y0 > box.y1 - hc * 0.3 && c.y0 < box.y1 + hc * 1.5);
    if (digits.length < 10) continue;
    // Bars lost to smudges shorten the barcode: follow the digit line sideways from its ends.
    for (const dir of [-1, 1]) {
      for (;;) {
        const end = digits.reduce((e, c) => (dir < 0 ? (c.x0 < e.x0 ? c : e) : c.x1 > e.x1 ? c : e));
        const next = comps
          .filter((c) => glyph(c) && !digits.includes(c) && (dir < 0 ? end.x0 - c.x1 : c.x0 - end.x1) >= -2 && (dir < 0 ? end.x0 - c.x1 : c.x0 - end.x1) < hc * 1.2)
          .filter((c) => Math.min(c.y1, end.y1) - Math.max(c.y0, end.y0) > (end.y1 - end.y0) * 0.5)[0];
        if (!next) break;
        digits.push(next);
      }
    }
    out.push({
      x0: Math.min(...digits.map((c) => c.x0)) - hc * 0.5,
      y0: Math.min(...digits.map((c) => c.y0)) - hc * 0.25,
      x1: Math.max(...digits.map((c) => c.x1)) + hc * 0.5,
      y1: Math.max(...digits.map((c) => c.y1)) + hc * 0.25,
      textHeight: hc,
    });
  }
  return out;
}
