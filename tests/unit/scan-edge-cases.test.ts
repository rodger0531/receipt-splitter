// Scanning: cancellation, photos that complete a receipt, and coupons linked to the item they reduce.
import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { scanPhotos, type OcrEngine } from '../../src/ocr/pipeline.ts';
import { linkCredits } from '../../src/ocr/merge.ts';
import { extractionToReceipt } from '../../src/ocr/toReceipt.ts';
import type { Entry } from '../../src/ocr/types.ts';

describe('scan cancellation', () => {
  test('cancel rejects even if the engine never answers', async () => {
    const hung: OcrEngine = { lines: () => new Promise(() => {}), text: () => new Promise(() => {}) };
    const ctrl = new AbortController();
    const photo = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
    const p = scanPhotos(hung, [photo], { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    await expect(p).rejects.toThrow(/cancelled/);
  });
});

describe('scanning', () => {
  test('a footer-only photo is recorded on the receipt it completed', async () => {
    const pages = [
      'COSTCO\n台北市 內湖區 114\nSALE\n台灣松阪豬肉\n47530 1x 1,211 1,211',
      '(T=含稅)\n總金額 (T) 1,211\n聯名卡 1,211\n找零 0',
    ];
    let i = 0;
    const engine: OcrEngine = {
      lines: async () => (pages[i++] ?? '').split('\n').map((text, n) => ({ text, confidence: 90, bbox: { x0: 0, y0: n * 10, x1: 100, y1: n * 10 + 9 } })),
      text: async () => '',
    };
    const photo = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
    const res = await scanPhotos(engine, [photo, photo], { localize: false });
    expect(res.receipts).toHaveLength(1);
    expect(res.receipts[0]!.reconciliation.status).toBe('matched');
    expect(extractionToReceipt(res.receipts[0]!, ['p1', 'p2']).photos.map((p) => p.photoId)).toEqual(['p1', 'p2']);
  });

  const entry = (id: string, kind: Entry['kind'], sku: string, amount: number, relatedSku: string | null = null): Entry => ({
    id, kind, description: id, sku, quantity: 1, unitPrice: Math.abs(amount), amount, altAmounts: [], taxable: true, relatedSku, relatedEntryId: null,
    sourceImageIndex: 0, bbox: null, confidence: 90, descriptionConfidence: 90, issues: [], needsReview: false, rawLines: [],
  });
  test('a coupon whose SKU approximately matches two items is flagged', () => {
    const out = linkCredits([entry('a', 'item', '1990040', 599), entry('b', 'item', '1990041', 599), entry('c', 'coupon', '165112', -120, '1990042')]);
    expect(out[2]).toMatchObject({ needsReview: true });
    expect(out[2]!.issues).toContain('link_ambiguous');
  });
  test('a coupon whose printed SKU matches nothing is flagged even when adjacent', () => {
    const out = linkCredits([entry('a', 'item', '47530', 1211), entry('c', 'coupon', '444', -80, '9999999')]);
    expect(out[1]).toMatchObject({ relatedEntryId: 'a', needsReview: true });
  });
  test('an exact SKU match directly above needs no review', () => {
    const out = linkCredits([entry('a', 'item', '1022330', 319), entry('c', 'coupon', '444', -80, '1022330')]);
    expect(out[1]).toMatchObject({ relatedEntryId: 'a', needsReview: false });
  });
});
