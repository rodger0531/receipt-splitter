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
 * Segments whose vertical centres are within half a text height share a line, left to right.
 * (Overlap alone would chain a line to the one below through tall handwriting.)
 */
export function paddleLines(boxes: PaddleBox[]): EngineLine[] {
  const hs = boxes.map((b) => b.y1 - b.y0).sort((a, b) => a - b);
  const h = hs[Math.floor(hs.length / 2)] ?? 20;
  const cy = (b: PaddleBox) => (b.y0 + b.y1) / 2;
  const rows: { cy: number; boxes: PaddleBox[] }[] = [];
  for (const b of [...boxes].filter((b) => b.text.trim()).sort((p, q) => cy(p) - cy(q))) {
    const row = rows.find((r) => Math.abs(r.cy - cy(b)) < h * 0.5);
    if (row) {
      row.boxes.push(b);
      row.cy = row.boxes.reduce((s, o) => s + cy(o), 0) / row.boxes.length;
    } else rows.push({ cy: cy(b), boxes: [b] });
  }
  return rows
    .sort((p, q) => p.cy - q.cy)
    .map(({ boxes: r }) => {
      r.sort((p, q) => p.x0 - q.x0);
      const chars = r.reduce((s, b) => s + b.text.length, 0);
      return {
        text: r.map((b) => b.text).join('  '),
        confidence: (100 * r.reduce((s, b) => s + b.confidence * b.text.length, 0)) / Math.max(1, chars),
        bbox: { x0: Math.min(...r.map((b) => b.x0)), y0: Math.min(...r.map((b) => b.y0)), x1: Math.max(...r.map((b) => b.x1)), y1: Math.max(...r.map((b) => b.y1)) },
      };
    });
}
