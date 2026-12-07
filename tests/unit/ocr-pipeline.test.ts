import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { binarise, crop, findDarkBox, inkFilter, normalise, resize, toGray, type Gray, type Rgba } from '../../src/ocr/image.ts';
import { regionsFromLayout, scanPhotos, type EngineLine, type OcrEngine } from '../../src/ocr/pipeline.ts';
import { extractionToReceipt } from '../../src/ocr/toReceipt.ts';
import { receiptStatus } from '../../src/core/session.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/ocr/${name}`, import.meta.url), 'utf8');
const gray = (w: number, h: number, fill = 255): Gray => ({ width: w, height: h, data: new Uint8ClampedArray(w * h).fill(fill) });
const rgba = (w: number, h: number, rgb: [number, number, number]): Rgba => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...rgb, 255], i * 4);
  return { width: w, height: h, data };
};

describe('image ops', () => {
  test('sat ink filter turns coloured ink into its brightest channel: paper under it light, print under it dark', () => {
    const red = rgba(1, 1, [220, 40, 50]); // red line on paper
    inkFilter(red, 'sat');
    expect([...red.data.slice(0, 3)]).toEqual([220, 220, 220]);
    const darkRed = rgba(1, 1, [90, 20, 20]); // red line over black print
    inkFilter(darkRed, 'sat');
    expect([...darkRed.data.slice(0, 3)]).toEqual([90, 90, 90]);
    const black = rgba(1, 1, [20, 20, 20]);
    inkFilter(black, 'sat');
    expect(toGray(black).data[0]).toBe(20);
  });
  test('resize up and down keeps flat images flat', () => {
    expect(resize(gray(10, 10, 100), 25).data.every((v) => v === 100)).toBe(true);
    expect(resize(gray(40, 40, 100), 10).data.every((v) => v === 100)).toBe(true);
    expect(resize(gray(40, 20), 10).height).toBe(5);
  });
  test('normalise stretches contrast', () => {
    const g = gray(100, 1, 100);
    g.data.fill(150, 50);
    const n = normalise(g);
    expect(n.data[0]).toBe(0);
    expect(n.data[99]).toBe(255);
  });
  test('findDarkBox locates an inverted box next to grey background', () => {
    const g = gray(200, 40, 140);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 50; x++) g.data[y * 200 + x] = 70; // grey table edge
    for (let y = 10; y < 30; y++) for (let x = 100; x < 180; x++) g.data[y * 200 + x] = 20; // black box
    const box = findDarkBox(g)!;
    expect(box.x0).toBeGreaterThanOrEqual(100);
    expect(box.x1).toBeLessThanOrEqual(180);
    expect(binarise(crop(g, box), true).data.includes(255)).toBe(true);
  });
});

describe('receipt localisation', () => {
  const line = (text: string, x0: number, x1: number, y0: number): EngineLine => ({ text, confidence: 90, bbox: { x0, x1, y0, y1: y0 + 40 } });
  test('two receipts side by side become two regions split between them', () => {
    const regions = regionsFromLayout([line('台北市 內湖區 114', 636, 1008, 376), line('雷宗路1 段268稻、民善街255駛', 1490, 2168, 872), line('FOOD COURT', 1546, 2042, 934)], 2400, 3200);
    expect(regions).toHaveLength(2);
    expect(regions[0]!.x1).toBe(regions[1]!.x0);
    expect(regions[0]!.x0).toBeLessThan(636);
    expect(regions[1]!.headerText.join(' ')).toMatch(/FOOD COURT/);
  });
  test('no header: the whole photo', () => {
    expect(regionsFromLayout([line('149878 1x 349 349 T', 0, 900, 100)], 1000, 2000)).toEqual([{ x0: 0, y0: 0, x1: 1000, y1: 2000, anchored: false, headerText: [] }]);
  });
});

/** Engine that "reads" fixture text: one line per text line, regardless of the image. */
function fakeEngine(pages: string[]): OcrEngine & { calls: number } {
  let i = 0;
  return {
    calls: 0,
    async lines(_img, mode) {
      this.calls++;
      if (mode === 'auto') return [];
      const text = pages[i++] ?? '';
      return text.split('\n').map((t, n) => ({ text: t, confidence: 90, bbox: { x0: 0, y0: n * 10, x1: 100, y1: n * 10 + 9 } }));
    },
    async text() {
      return '';
    },
  };
}

describe('scan pipeline with a fake engine', () => {
  test('a session of photos becomes reconciled receipts', async () => {
    const photo = rgba(40, 60, [240, 240, 240]);
    const res = await scanPhotos(fakeEngine([fixture('clean-main-2.txt'), fixture('clean-food-court.txt')]), [photo, photo], { localize: false });
    expect(res.receipts.map((r) => [r.section, r.reconciliation.status])).toEqual([['main', 'matched'], ['food_court', 'matched']]);
    const receipt = extractionToReceipt(res.receipts[0]!, ['p1', 'p2']);
    expect(receipt.printedTotal).toBe(229600);
    expect(receiptStatus(receipt).state).toBe('matched');
    const coupon = receipt.lines.find((l) => l.sku === '444')!;
    expect(receipt.lines.find((l) => l.id === coupon.appliesTo)!.sku).toBe('1022330');
  });
  test('remembered SKU names replace OCR names and are marked', async () => {
    const res = await scanPhotos(fakeEngine([fixture('clean-food-court.txt')]), [rgba(10, 10, [255, 255, 255])], { localize: false });
    const receipt = extractionToReceipt(res.receipts[0]!, ['p1'], new Map([['179556', '牛肉捲 (memory)']]));
    expect(receipt.lines[0]!.description).toBe('牛肉捲 (memory)');
    expect(receipt.lines[0]!.review.issues).toContain('name_from_memory');
  });
  test('a photo the caller skips is not read (an invoice read from its QR codes)', async () => {
    const engine = fakeEngine([fixture('clean-food-court.txt'), fixture('clean-food-court.txt')]);
    const blank = rgba(10, 10, [255, 255, 255]);
    const asked: number[] = [];
    const res = await scanPhotos(engine, [blank, blank], { localize: false, skipRead: (photo, regions) => (asked.push(regions.length), photo === 0) });
    expect(asked).toEqual([1, 1]);
    expect(engine.calls).toBe(1); // photo 2 only
    expect(res.receipts).toHaveLength(1);
  });
  test('cancellation stops the scan', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(scanPhotos(fakeEngine(['']), [rgba(10, 10, [255, 255, 255])], { signal: ctrl.signal })).rejects.toThrow(/cancelled/);
  });
});
