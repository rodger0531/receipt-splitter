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

/** Detection runs on the image scaled so its short side is 960 px (receipt print stays ~20 px tall). */
export const PADDLE_DETECTION = { limitType: 'min', maxSideLength: 960, maxSideLimit: 4000 } as const;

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
