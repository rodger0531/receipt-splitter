// Photos → receipts, independent of the OCR engine (PaddleOCR for the receipt
// text and tesseract.js for layout and digit lines, in browser workers or in
// Node for the benchmark).
//
//   photo ─► prepare (ink filter, even out lighting)
//         ─► find receipts (header anchors in a low-res layout pass, else print columns)
//         ─► read each region (Tesseract only: again with pen marks removed if there were any, merged) ─► parse
//         ─► second reads (total box, barcode digits, date)
//         ─► group regions into receipts ─► merge photos ─► reconcile
import { INVOICE_PERIOD_RE, INVOICE_TITLE_RE } from './einvoice.ts';
import { binarise, crop, findBarcodeDigits, findDarkBox, findPrintColumns, LAYOUT_WIDTH, removeMarks, mean, normalise, prepareBoth, resize, type Gray, type InkFilter, type Rgba } from './image.ts';
import { buildExtraction, groupSegments, mergeReadings } from './merge.ts';
import { moneyTokens, parseBarcodeDigits, parseDate, parseImage, sectionFromHeader } from './parse.ts';
import type { BBox, OcrLine, ParsedImage, ReceiptExtraction } from './types.ts';

export type EngineLine = { text: string; confidence: number; bbox: BBox };

/**
 * `fine`: look for text at full resolution. For a region not anchored on a receipt header (the whole photo, or a print
 * column), whose print may be small: an anchored region is cropped to its receipt, and its text is searched for at a
 * lower resolution (faster, and plenty for print that fills the crop).
 */
export type ReadOptions = { fine?: boolean };

export interface OcrEngine {
  /** 'auto' = layout analysis (several blocks); 'block' = one uniform text block. */
  lines(img: Gray, mode: 'auto' | 'block', opts?: ReadOptions): Promise<EngineLine[]>;
  /** One line of text restricted to `whitelist`. */
  text(img: Gray, whitelist: string): Promise<string>;
  /** True when 'block' reads see past handwriting by themselves: no second read with pen marks removed. */
  readonly readsThroughMarks?: boolean;
}

/** Results remembered across scans: adding a photo re-scans the others without reading them again. */
export type OcrMemo = Map<string, Promise<unknown>>;

/** FNV-1a over the pixels and size: the same crop of the same photo gives the same key. */
function imageKey(img: Gray): string {
  let h = 0x811c9dc5;
  const d = img.data;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i]!, 0x01000193);
  return `${img.width}x${img.height}:${(h >>> 0).toString(36)}:${d.length}`;
}

/** Share completed reads across scans. Pending jobs belong to the worker that started them. */
export function memoEngine(engine: OcrEngine, memo: OcrMemo, signal?: AbortSignal): OcrEngine {
  const pending: OcrMemo = new Map();
  const remember = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const hit = (memo.get(key) ?? pending.get(key)) as Promise<T> | undefined;
    if (hit) return hit;
    const before = engine.readsThroughMarks;
    const result = read();
    pending.set(key, result);
    void result.then(
      () => {
        pending.delete(key);
        if (!signal?.aborted && engine.readsThroughMarks === before) memo.set(key, result);
      },
      () => pending.delete(key),
    );
    return result;
  };
  return {
    // The text engine may change mid-scan (fallback), and with it what a read returns: part of the key.
    lines: (img, mode, opts) => remember(`lines|${mode}|${opts?.fine ? 'fine|' : ''}${engine.readsThroughMarks ? 'p' : 't'}|${imageKey(img)}`, () => engine.lines(img, mode, opts)),
    text: (img, whitelist) => remember(`text|${whitelist}|${imageKey(img)}`, () => engine.text(img, whitelist)),
    get readsThroughMarks() {
      return engine.readsThroughMarks;
    },
  };
}

/** `separate`: a print column beside an anchored receipt whose own header was not read: a receipt of its own. */
export type Region = BBox & { anchored: boolean; headerText: string[]; separate?: boolean };
export type Segment = { photo: number; region: Region; parsed: ParsedImage };
/** `uncoveredColumns`: print columns read without a header of their own. Never accept such a scan unseen. */
/** A shop's name read above an e-invoice's title, and the region it heads (fractions of its photo). */
export type StoreName = { photo: number; name: string; x0: number; y0: number; x1: number; y1: number };
export type ScanResult = { receipts: ReceiptExtraction[]; segments: Segment[]; uncoveredColumns: number; stores?: StoreName[] };
export type ScanStage = 'prepare' | 'layout' | 'read' | 'verify';
export type ScanOptions = {
  ink?: InkFilter;
  localize?: boolean;
  flatten?: boolean;
  marks?: boolean;
  /** How a photo is prepared: the app does it in a worker. */
  prepare?: (...args: Parameters<typeof prepareBoth>) => ReturnType<typeof prepareBoth> | Promise<ReturnType<typeof prepareBoth>>;
  signal?: AbortSignal;
  onProgress?: (p: { photo: number; photos: number; stage: ScanStage }) => void;
  /**
   * Asked once a photo's receipt regions are found: true skips reading their text (a photo that is only an e-invoice,
   * whose QR codes already give the whole receipt). The photo then yields no receipts here.
   */
  skipRead?: (photo: number, regions: readonly Region[], size: { width: number; height: number }) => boolean;
};

const POSTCODE_RE = /[市縣]\s*\S{1,4}[區鄉鎮市]\s*\d{3}/; // "台北市 內湖區 114"
const ADDRESS_RE = /[路街].{0,12}號|段\s*\d{2,4}/;
const SECTION_RE = /F[O0]{2,3}D[\W_]*C[O0]U?R|PHARMAC/i;

/** Receipt columns from layout-pass lines (coordinates in the full image). */
export function regionsFromLayout(lines: EngineLine[], width: number, height: number): Region[] {
  type Anchor = { cx: number; y: number; w: number };
  const anchors: Anchor[] = [];
  for (const l of lines) {
    if (l.confidence <= 30) continue;
    const b = l.bbox, lw = b.x1 - b.x0, cx = (b.x0 + b.x1) / 2;
    if (POSTCODE_RE.test(l.text)) anchors.push({ cx, y: b.y0, w: lw * 2.6 });
    else if (ADDRESS_RE.test(l.text)) anchors.push({ cx, y: b.y0, w: lw * 1.55 });
    else if (SECTION_RE.test(l.text) && lw < width * 0.4) anchors.push({ cx, y: b.y0 - lw * 0.4, w: lw * 2.0 });
  }
  const merged: Anchor[] = [];
  for (const a of anchors.sort((p, q) => p.cx - q.cx)) {
    const m = merged.find((x) => Math.abs(x.cx - a.cx) < x.w * 0.35 && Math.abs(x.y - a.y) < x.w * 0.5);
    if (m) {
      m.y = Math.min(m.y, a.y);
      m.w = Math.max(m.w, a.w);
    } else merged.push({ ...a });
  }
  if (!merged.length) return [{ x0: 0, y0: 0, x1: width, y1: height, anchored: false, headerText: [] }];

  const regions: Region[] = merged.map((a) => ({
    x0: Math.max(0, Math.round(a.cx - a.w * 0.62)),
    x1: Math.min(width, Math.round(a.cx + a.w * 0.62)),
    y0: Math.max(0, Math.round(a.y - a.w * 0.45)), // logo and store name sit above
    y1: height,
    anchored: true,
    headerText: [],
  }));
  // Side by side: split overlaps at the midpoint. Stacked: end at the next header.
  regions.sort((p, q) => p.x0 - q.x0 || p.y0 - q.y0);
  for (const a of regions) {
    for (const b of regions) {
      if (a === b) continue;
      const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (overlap <= 0) continue;
      const sameColumn = overlap > Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.6;
      if (sameColumn && b.y0 > a.y0) a.y1 = Math.min(a.y1, b.y0);
      else if (!sameColumn && a.x0 < b.x0) a.x1 = b.x0 = Math.round((a.x1 + b.x0) / 2);
    }
  }
  // Large header text (FOOD COURT, PHARMACY) reads better in the layout pass.
  for (const r of regions) {
    r.headerText = lines.filter((l) => l.bbox.x0 < r.x1 && l.bbox.x1 > r.x0 && l.bbox.y0 >= r.y0 && l.bbox.y0 < r.y0 + (r.x1 - r.x0) * 1.2).map((l) => l.text.trim());
  }
  return regions;
}

/**
 * Receipt regions: the print columns found in the image, each split further where
 * the layout pass found stacked receipt headers. Falls back to the layout anchors
 * alone when no column stands out.
 */
export function regionsFromColumns(cols: BBox[], lines: EngineLine[], width: number, height: number): Region[] {
  if (!cols.length) return regionsFromLayout(lines, width, height);
  const out: Region[] = [];
  for (const c of cols) {
    const inside = lines.filter((l) => {
      const cx = (l.bbox.x0 + l.bbox.x1) / 2;
      return cx >= c.x0 && cx <= c.x1;
    });
    const sub = regionsFromLayout(inside, width, height).filter((r) => r.anchored);
    // Only stacked receipts split a column; side-by-side ones were already separated by the column finder.
    const tops = sub.map((r) => r.y0).sort((a, b) => a - b).filter((y, i, a) => i === 0 || y - a[i - 1]! > (c.x1 - c.x0) * 0.5);
    const starts = tops.length > 1 ? tops : [c.y0];
    starts.forEach((y0, i) => {
      const r: Region = { x0: c.x0, x1: c.x1, y0: Math.min(y0, i === 0 ? c.y0 : y0), y1: starts[i + 1] ?? c.y1, anchored: sub.length > 0, headerText: [] };
      r.headerText = inside.filter((l) => l.bbox.y0 >= r.y0 && l.bbox.y0 < r.y0 + (r.x1 - r.x0) * 1.2).map((l) => l.text.trim());
      out.push(r);
    });
  }
  return out;
}

/** Re-read a white-on-black field (total box, date): the detected black box first, then a proportional crop. */
async function rereadInverted(engine: OcrEngine, img: Gray, line: OcrLine, side: 'left' | 'right', whitelist: string, accept: (t: string) => boolean): Promise<string | null> {
  if (!line.bbox) return null;
  const { x0, y0, x1, y1 } = line.bbox;
  const h = y1 - y0, w = x1 - x0;
  const search: BBox = side === 'right' ? { x0: x0 + w * 0.4, y0: y0 - h * 0.3, x1: x1 + h * 2, y1: y1 + h * 0.3 } : { x0: x0 - h * 2, y0: y0 - h * 0.3, x1: x0 + w * 0.45, y1: y1 + h * 0.3 };
  const candidates: BBox[] = [];
  const area = crop(img, search);
  const box = findDarkBox(area);
  const sx = Math.max(0, Math.round(search.x0)), sy = Math.max(0, Math.round(search.y0));
  if (box) candidates.push({ x0: sx + box.x0, y0: sy + box.y0, x1: sx + box.x1, y1: sy + box.y1 });
  candidates.push(side === 'right' ? { x0: x0 + w * 0.55, y0: y0 - 2, x1: x1 + 4, y1: y1 + 2 } : { x0, y0: y0 - 2, x1: x0 + w * 0.36, y1: y1 + 2 });
  for (const c of candidates) {
    if (c.x1 - c.x0 < 10 || c.y1 - c.y0 < 6) continue;
    const part = normalise(crop(img, c));
    const text = (await engine.text(binarise(part, mean(part) < 128), whitelist)).trim();
    if (text && accept(text)) return text;
  }
  return null;
}

const offsetLines = (lines: EngineLine[], photo: number, dx: number, dy: number, k = 1): OcrLine[] =>
  lines.map((l) => ({
    text: l.text.replace(/\n$/, ''),
    confidence: l.confidence,
    bbox: { x0: Math.round(l.bbox.x0 * k + dx), y0: Math.round(l.bbox.y0 * k + dy), x1: Math.round(l.bbox.x1 * k + dx), y1: Math.round(l.bbox.y1 * k + dy) },
    imageIndex: photo,
  }));

/** Rejects as soon as `signal` aborts, even if the engine call never settles (a terminated worker drops its jobs). */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Scan cancelled', 'AbortError'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** A decoded photo, or a loader that decodes it when its turn comes (so only one full-size photo is in memory). */
export type PhotoInput = Rgba | (() => Promise<Rgba>);

export async function scanPhotos(engine: OcrEngine, photos: PhotoInput[], opts: ScanOptions = {}): Promise<ScanResult> {
  const { signal, onProgress } = opts;
  let uncovered = 0;
  const segments: Segment[] = [];
  const stores: StoreName[] = [];
  const check = () => {
    if (signal?.aborted) throw new DOMException('Scan cancelled', 'AbortError');
  };
  const guarded: OcrEngine = {
    lines: (img, mode, o) => abortable(engine.lines(img, mode, o), signal),
    text: (img, whitelist) => abortable(engine.text(img, whitelist), signal),
  };
  for (const [photo, input] of photos.entries()) {
    const progress = (stage: ScanStage) => onProgress?.({ photo, photos: photos.length, stage });
    check();
    progress('prepare');
    // The layout pass finds receipt headers better on the plain image; the text is read from the flattened one.
    const { img, plain } = await (opts.prepare ?? prepareBoth)(typeof input === 'function' ? await input() : input, opts.ink ?? 'sat', { flatten: opts.flatten ?? true, plain: opts.localize ?? true });

    let regions: Region[] = [{ x0: 0, y0: 0, x1: img.width, y1: img.height, anchored: false, headerText: [] }];
    if (opts.localize ?? true) {
      check();
      progress('layout');
      const k = img.width / LAYOUT_WIDTH;
      const layout = offsetLines(await guarded.lines(resize(plain!, LAYOUT_WIDTH), 'auto'), photo, 0, 0, k) as EngineLine[];
      regions = regionsFromLayout(layout, img.width, img.height);
      const columns = findPrintColumns(img);
      // No header found: take the print columns found in the image instead of the whole photo.
      if (!regions.some((r) => r.anchored)) regions = regionsFromColumns(columns, layout, img.width, img.height);
      else {
        // One header read, another receipt beside it unread: a column no anchored region covers is read too.
        for (const c of uncoveredPrint(img, regions, columns)) {
          regions.push({ ...c, anchored: false, headerText: [], separate: true });
          uncovered++;
        }
      }
      // An e-invoice names its shop above its title, 電子發票證明聯, which is above its period, 115年09-10月. The layout
      // pass reads the name poorly and can miss the title (it reads the period well): the text engine reads that part
      // again, the title and two of its heights above it, or the four line heights above the period.
      for (const region of regions) {
        const inRegion = (l: EngineLine) => l.bbox.x0 < region.x1 && l.bbox.x1 > region.x0 && l.bbox.y0 >= region.y0 && l.bbox.y0 < region.y1;
        const title = layout.find((l) => INVOICE_TITLE_RE.test(l.text) && inRegion(l));
        const period = title ? undefined : layout.find((l) => INVOICE_PERIOD_RE.test(l.text) && inRegion(l));
        const anchor = title ?? period;
        if (!anchor) continue;
        check();
        const h = anchor.bbox.y1 - anchor.bbox.y0;
        // With the title: the name is found against the title as the text engine reads it (the layout pass's box for the
        // title can be off, stretched by a stray mark).
        const [above, below] = title ? [h * 2, anchor.bbox.y1] : [h * 4, anchor.bbox.y0];
        const strip = { x0: region.x0, x1: region.x1, y0: Math.max(0, Math.round(anchor.bbox.y0 - above)), y1: Math.min(img.height, Math.round(below)) };
        if (strip.y1 - strip.y0 < 8) continue;
        const name = storeNameFrom(await guarded.lines(crop(img, strip), 'block'));
        if (name) stores.push({ photo, name, x0: region.x0 / img.width, x1: region.x1 / img.width, y0: region.y0 / img.height, y1: region.y1 / img.height });
      }
    }
    if (opts.skipRead?.(photo, regions, { width: img.width, height: img.height })) continue;
    for (const region of regions) {
      check();
      progress('read');
      const part = crop(img, region);
      // Two reads: as photographed, and with pen marks removed. Handwriting beside the
      // prices garbles some lines in the first; the second can lose print touching a mark.
      const read = async (gray: Gray) => {
        const lines = offsetLines(await guarded.lines(gray, 'block', { fine: !region.anchored }), photo, region.x0, region.y0);
        return parseImage(lines, segments.length);
      };
      let parsed = await read(part);
      const clean = (opts.marks ?? true) && !engine.readsThroughMarks ? removeMarks(part) : part;
      if (clean !== part) parsed = mergeReadings(parsed, await read(clean));
      parsed.photoIndex = photo; // also for regions where nothing was read
      parsed.section ??= sectionFromHeader(region.headerText);
      if (region.separate) {
        parsed.separate = true;
        parsed.warnings.push({ key: 'separate' });
      }
      progress('verify');
      if (parsed.footer.totalLine) {
        const t = await rereadInverted(guarded, img, parsed.footer.totalLine, 'right', '0123456789,', (s) => /\d/.test(s));
        const nums = t ? moneyTokens(t) : [];
        parsed.footer.rereadTotal = nums.length ? nums[nums.length - 1]!.value : null;
      }
      // The digits under the barcode (date and total in plain print), read digits-only.
      if (!parsed.footer.barcode?.total) {
        for (const line of findBarcodeDigits(part)) {
          // These digits are smaller than the body text: enlarge them; greyscale reads them better than a binarised crop.
          const digits = normalise(crop(part, line));
          const found = parseBarcodeDigits(await guarded.text(resize(digits, digits.width * 2), '0123456789'));
          // Only a complete read (all 30 digits, zero-padded total) is trusted, for its date too.
          if (found?.total != null) {
            parsed.footer.barcode = found;
            break;
          }
        }
      }
      if (parsed.footer.dateLine && !parsed.footer.date) {
        const t = await rereadInverted(guarded, img, parsed.footer.dateLine, 'left', '0123456789/', (s) => parseDate(s) !== null);
        if (t) parsed.footer.date = parseDate(t);
      }
      segments.push({ photo, region, parsed });
    }
  }
  const receipts = groupSegments(segments.map((s) => s.parsed))
    .filter((g) => g.some((s) => s.entries.length || s.hasFooter))
    .map((g) => buildExtraction(g));
  return { receipts, segments, uncoveredColumns: uncovered, stores };
}

/**
 * The shop's name in the lines read around an e-invoice's title. A line's longest segment with a name on it (print
 * from the back of thin paper shows through beside it as segments of its own), without stray marks at its ends
 * ("_盛禾商行", "Q》lululemon"): on the nearest line above the title, else beside the title (read as one line with it).
 * Without the title, on the lowest line at least `minHeight` and 60% of the tallest line's height (not a sliver of
 * the title cut off at the strip's edge).
 */
export function storeNameFrom(lines: readonly { text: string; bbox: BBox }[], minHeight = 0): string | null {
  const letters = (s: string) => (s.match(/[\p{Script=Han}A-Za-z]/gu) ?? []).length;
  const read = [...lines]
    .sort((a, b) => a.bbox.y1 - b.bbox.y1)
    .map((l) => {
      const segs = l.text.normalize('NFKC').split(/\s{2,}/).map((seg) => seg.trim().replace(/^[^\p{L}\p{N}(]+|[^\p{L}\p{N})]+$/gu, ''));
      const name = segs.filter((seg) => !INVOICE_TITLE_RE.test(seg) && letters(seg) >= 2).sort((a, b) => b.length - a.length)[0];
      return { box: l.bbox, isTitle: segs.some((seg) => INVOICE_TITLE_RE.test(seg)), name };
    });
  const title = read.find((r) => r.isTitle);
  if (!title) {
    const least = Math.max(minHeight, 0.6 * Math.max(0, ...read.map((r) => r.box.y1 - r.box.y0)));
    return read.filter((r) => r.name && r.box.y1 - r.box.y0 >= least).at(-1)?.name?.slice(0, 60) ?? null;
  }
  const height = title.box.y1 - title.box.y0;
  const above = read.filter((r) => !r.isTitle && r.name && r.box.y1 <= title.box.y0 + height / 2 && r.box.y1 - r.box.y0 >= height / 3).at(-1);
  return (above ?? title).name?.slice(0, 60) ?? null;
}

/**
 * Print beside the regions found: parts of the print columns that no region covers, at least half a
 * receipt wide, holding print of their own (searched again within that part: two receipts lying close
 * together can form one band). Returned in `img` coordinates.
 */
export function uncoveredPrint(img: Gray, regions: BBox[], columns: BBox[] = findPrintColumns(img)): BBox[] {
  const widths = regions.map((r) => r.x1 - r.x0).sort((p, q) => p - q);
  const receiptWidth = widths[Math.floor(widths.length / 2)] ?? img.width;
  const out: BBox[] = [];
  for (const c of columns) {
    const spans = regions
      .map((r) => [Math.max(c.x0, r.x0), Math.min(c.x1, r.x1)] as const)
      .filter(([a, b]) => b > a)
      .sort((p, q) => p[0] - q[0]);
    // Gaps of the column between the regions.
    const gaps: [number, number][] = [];
    let at = c.x0;
    for (const [a, b] of spans) {
      if (a > at) gaps.push([at, a]);
      at = Math.max(at, b);
    }
    if (c.x1 > at) gaps.push([at, c.x1]);
    for (const [a, b] of gaps) {
      if (b - a < receiptWidth * 0.5) continue;
      const part: BBox = { x0: a, x1: b, y0: c.y0, y1: c.y1 };
      for (const p of findPrintColumns(crop(img, part))) {
        if (p.x1 - p.x0 < receiptWidth * 0.4) continue;
        out.push({ x0: a + p.x0, x1: Math.min(b, a + p.x1), y0: c.y0 + p.y0, y1: Math.min(c.y1, c.y0 + p.y1) });
      }
    }
  }
  return out;
}
