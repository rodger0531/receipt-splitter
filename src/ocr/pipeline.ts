// Photos → receipts, independent of the OCR engine (tesseract.js in a browser
// worker, or in Node for the benchmark).
//
//   photo ─► prepare ─► find receipts (header anchors, low-res layout pass)
//         ─► read each region ─► parse ─► second reads (total, date)
//         ─► group regions into receipts ─► merge photos ─► reconcile
import { binarise, crop, findDarkBox, LAYOUT_WIDTH, mean, normalise, prepare, resize, type Gray, type InkFilter, type Rgba } from './image.ts';
import { buildExtraction, groupSegments } from './merge.ts';
import { moneyTokens, parseDate, parseImage, sectionFromHeader } from './parse.ts';
import type { BBox, OcrLine, ParsedImage, ReceiptExtraction } from './types.ts';

export type EngineLine = { text: string; confidence: number; bbox: BBox };

export interface OcrEngine {
  /** 'auto' = layout analysis (several blocks); 'block' = one uniform text block. */
  lines(img: Gray, mode: 'auto' | 'block'): Promise<EngineLine[]>;
  /** One line of text restricted to `whitelist`. */
  text(img: Gray, whitelist: string): Promise<string>;
}

export type Region = BBox & { anchored: boolean; headerText: string[] };
export type Segment = { photo: number; region: Region; parsed: ParsedImage };
export type ScanResult = { receipts: ReceiptExtraction[]; segments: Segment[] };
export type ScanStage = 'prepare' | 'layout' | 'read' | 'verify';
export type ScanOptions = {
  ink?: InkFilter;
  localize?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: { photo: number; photos: number; stage: ScanStage }) => void;
};

const POSTCODE_RE = /[市縣]\s*\S{1,4}[區鄉鎮市]\s*\d{3}/; // "台北市 內湖區 114"
const ADDRESS_RE = /[路街].{0,12}號|段\s*\d{2,4}/;
const SECTION_RE = /F[O0]{2,3}D\s*C[O0]U?R|PHARMAC/i;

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

export async function scanPhotos(engine: OcrEngine, photos: Rgba[], opts: ScanOptions = {}): Promise<ScanResult> {
  const { signal, onProgress } = opts;
  const segments: Segment[] = [];
  const check = () => {
    if (signal?.aborted) throw new DOMException('Scan cancelled', 'AbortError');
  };
  const guarded: OcrEngine = {
    lines: (img, mode) => abortable(engine.lines(img, mode), signal),
    text: (img, whitelist) => abortable(engine.text(img, whitelist), signal),
  };
  for (const [photo, rgba] of photos.entries()) {
    const progress = (stage: ScanStage) => onProgress?.({ photo, photos: photos.length, stage });
    check();
    progress('prepare');
    const img = prepare(rgba, opts.ink ?? 'sat');

    let regions: Region[] = [{ x0: 0, y0: 0, x1: img.width, y1: img.height, anchored: false, headerText: [] }];
    if (opts.localize ?? true) {
      check();
      progress('layout');
      const k = img.width / LAYOUT_WIDTH;
      const layout = await guarded.lines(resize(img, LAYOUT_WIDTH), 'auto');
      regions = regionsFromLayout(offsetLines(layout, photo, 0, 0, k) as EngineLine[], img.width, img.height);
    }
    for (const region of regions) {
      check();
      progress('read');
      const lines = offsetLines(await guarded.lines(crop(img, region), 'block'), photo, region.x0, region.y0);
      const parsed = parseImage(lines, segments.length);
      parsed.photoIndex = photo; // also for regions where nothing was read
      parsed.section ??= sectionFromHeader(region.headerText);
      progress('verify');
      if (parsed.footer.totalLine) {
        const t = await rereadInverted(guarded, img, parsed.footer.totalLine, 'right', '0123456789,', (s) => /\d/.test(s));
        const nums = t ? moneyTokens(t) : [];
        parsed.footer.rereadTotal = nums.length ? nums[nums.length - 1]!.value : null;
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
  return { receipts, segments };
}
