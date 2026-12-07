// PaddleOCR settings: where text is looked for, and reading each box at its own width (a patch on the library).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RecognitionService } from 'paddleocr';
import { describe, expect, test } from 'vitest';
import { paddleDetection, readBoxesAtOwnWidth } from '../../src/ocr/paddle.ts';

describe('text detection resolution', () => {
  test('a receipt crop is searched with its short side at 1200 px', () => {
    expect(paddleDetection(2400, 3943)).toEqual({ limitType: 'resize_long', maxSideLength: 1972, maxSideLimit: 4000 });
  });
  test('a region not cropped to its receipt, or a small image, is searched at full size (as before)', () => {
    const full = { limitType: 'min', maxSideLength: 960, maxSideLimit: 4000 };
    expect(paddleDetection(2400, 3943, { fine: true })).toEqual(full);
    expect(paddleDetection(1100, 3000)).toEqual(full);
  });
});

describe('reading each text box at its own width', () => {
  test('the patch applies to the library\'s recognition service', () => {
    const rec = new RecognitionService({} as never, {} as never, {});
    expect(readBoxesAtOwnWidth({ recognitionService: rec })).toBe(true);
    expect((rec as unknown as { calculateBatchMaxWhRatio: () => number }).calculateBatchMaxWhRatio()).toBe(0);
    expect(readBoxesAtOwnWidth({})).toBe(false);
  });
  test('the installed library still pads through that method and keeps the service under that name', () => {
    // If an update renames either, the patch silently stops applying: this fails instead.
    const src = readFileSync(fileURLToPath(new URL('../../node_modules/paddleocr/dist/index.mjs', import.meta.url)), 'utf8');
    expect(src).toContain('this.calculateBatchMaxWhRatio(');
    expect(src).toMatch(/this\.recognitionService\b/);
  });
});
