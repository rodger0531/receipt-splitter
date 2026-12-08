// Shared PaddleOCR pieces for the browser worker and the benchmark: the asset
// manifest written by scripts/copy-ocr-assets.ts, detection settings, and
// joining Paddle's text segments into receipt lines.
import type { EngineLine } from './pipeline.ts';

/** public/ocr/paddle.json: file names carry a content hash, so a cached copy is never stale. */
export type PaddleManifest = {
  preset: 'PP-OCRv6_small';
  det: string;
  rec: string;
  dict: string;
  /** Folder of the ONNX Runtime WASM files, versioned. */
  ort: string;
  /** Every file above, for caching ahead of the first scan. */
  files: string[];
  bytes: number;
};

/** Short side text detection runs at: receipt print stays ~12–17 px tall, plenty for finding text. */
export const DETECTION_SHORT_SIDE = 1200;

/**
 * Detection settings for an image: scaled so its short side is `short` px. Detection is most of PaddleOCR's time and
 * grows with pixels; finding where text is needs far less resolution than reading it, and reading always uses
 * full-resolution crops. (`limitType: 'min'` only ever scales up: the prepared 2400 px image was searched at full size.)
 */
export function paddleDetection(width: number, height: number, opts: { fine?: boolean; short?: number } = {}) {
  const short = opts.short ?? DETECTION_SHORT_SIDE;
  const s = Math.min(width, height), l = Math.max(width, height);
  // `fine` (a region not cropped to its receipt, whose print may be small) and small images: full size, scaled up to
  // a 960 px short side when smaller (the setting before), capped at 4000 px on the long side.
  if (opts.fine || s <= short) return { limitType: 'min', maxSideLength: Math.min(960, short), maxSideLimit: 4000 } as const;
  return { limitType: 'resize_long', maxSideLength: Math.round((l * short) / s), maxSideLimit: 4000 } as const;
}

/**
 * Read each text box at its own width. The library pads every box to the width of the widest box in the image, so a
 * three-character price costs as much as a full product line; one box at a time, padding buys nothing. Reaches into
 * the library's recognition service; if a later version changes it, this does nothing and reading stays correct.
 */
export function readBoxesAtOwnWidth(service: unknown): boolean {
  const rec = (service as { recognitionService?: { calculateBatchMaxWhRatio?: unknown } }).recognitionService;
  if (!rec || typeof rec.calculateBatchMaxWhRatio !== 'function') return false;
  rec.calculateBatchMaxWhRatio = () => 0;
  return true;
}

export type PaddleBox = { text: string; confidence: number; x0: number; y0: number; x1: number; y1: number };

/**
 * Paddle returns text segments; a receipt line is several (description, quantity, prices).
 * Segments share a line when, left to right, each is within half a text height of where the line's last segment
 * predicts it, following the text's slope: in a tilted or curled photo one line can rise or fall by more than half a
 * text height across the receipt (it then broke into the line above and a stray product number below).
 * (Overlap alone would chain a line to the one below through tall handwriting.)
 * A segment several lines tall (a pen stroke down the receipt) starts no line of its own: it joins the nearest one,
 * so it never comes between a description and its product line.
 */
export function paddleLines(boxes: PaddleBox[]): EngineLine[] {
  const live = boxes.filter((b) => b.text.trim());
  const hs = live.map((b) => b.y1 - b.y0).sort((a, b) => a - b);
  const h = hs[Math.floor(hs.length / 2)] ?? 20;
  const cx = (b: PaddleBox) => (b.x0 + b.x1) / 2;
  const cy = (b: PaddleBox) => (b.y0 + b.y1) / 2;
  const tall = (b: PaddleBox) => b.y1 - b.y0 > h * 2.5;
  const slope = textSlope(live.filter((b) => !tall(b)), h);
  const level = (b: PaddleBox) => cy(b) - slope * cx(b);
  const rows: PaddleBox[][] = [];
  for (const b of live.filter((b) => !tall(b)).sort((p, q) => p.x0 - q.x0)) {
    let best: { row: PaddleBox[]; d: number } | null = null;
    for (const row of rows) {
      const last = row[row.length - 1]!;
      const d = Math.abs(cy(b) - (cy(last) + slope * (cx(b) - cx(last))));
      if (d < h * 0.5 && (!best || d < best.d)) best = { row, d };
    }
    if (best) best.row.push(b);
    else rows.push([b]);
  }
  const rowLevel = (r: PaddleBox[]) => r.reduce((s, b) => s + level(b), 0) / r.length;
  for (const b of live.filter(tall)) {
    const near = rows.reduce<PaddleBox[] | null>((n, r) => (!n || Math.abs(rowLevel(r) - level(b)) < Math.abs(rowLevel(n) - level(b)) ? r : n), null);
    if (near) near.push(b);
    else rows.push([b]);
  }
  // Top to bottom, measured along the text's slope.
  return rows
    .map((r) => ({ r: r.sort((p, q) => p.x0 - q.x0), y: rowLevel(r.filter((b) => !tall(b)).length ? r.filter((b) => !tall(b)) : r) }))
    .sort((p, q) => p.y - q.y)
    .map(({ r }) => {
      const chars = r.reduce((s, b) => s + b.text.length, 0);
      return {
        text: r.map((b) => b.text).join('  '),
        confidence: (100 * r.reduce((s, b) => s + b.confidence * b.text.length, 0)) / Math.max(1, chars),
        bbox: { x0: Math.min(...r.map((b) => b.x0)), y0: Math.min(...r.map((b) => b.y0)), x1: Math.max(...r.map((b) => b.x1)), y1: Math.max(...r.map((b) => b.y1)) },
      };
    });
}

/** The text's slope (dy/dx): the median over segments and their nearest neighbour to the right on the same line. */
function textSlope(boxes: PaddleBox[], h: number): number {
  const cy = (b: PaddleBox) => (b.y0 + b.y1) / 2;
  const slopes: number[] = [];
  for (const a of boxes) {
    let next: PaddleBox | null = null;
    for (const b of boxes) if (b !== a && b.x0 >= a.x1 - h * 0.5 && Math.abs(cy(b) - cy(a)) < h * 0.5 && (!next || b.x0 < next.x0)) next = b;
    if (next && next.x0 - a.x1 < h * 8) slopes.push((cy(next) - cy(a)) / ((next.x0 + next.x1) / 2 - (a.x0 + a.x1) / 2));
  }
  slopes.sort((a, b) => a - b);
  return slopes[Math.floor(slopes.length / 2)] ?? 0;
}
