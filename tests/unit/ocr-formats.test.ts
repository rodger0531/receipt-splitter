// Receipt formats from the second photo set: food court, pharmacy, several
// receipts per session, footer fields, and OCR variants seen on real photos.
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { isCouponMarker, parseBarcodeDigits, parseDate, parseImage, parseNumericLine, parseStoreLineDate } from '../../src/ocr/parse.ts';
import { buildExtraction, groupSegments, printedTotalOf } from '../../src/ocr/merge.ts';
import type { Footer, OcrLine } from '../../src/ocr/types.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/ocr/${name}`, import.meta.url), 'utf8');
const toLines = (text: string, imageIndex = 0): OcrLine[] => text.split('\n').map((t) => ({ text: t, confidence: 90, bbox: null, imageIndex }));
const session = (...texts: string[]) => groupSegments(texts.map((t, i) => parseImage(toLines(t, i), i))).map((g) => buildExtraction(g));

describe('food court receipt', () => {
  const [r] = session(fixture('clean-food-court.txt'));
  test('section, quantity, total, date, item count', () => {
    expect(r!.section).toBe('food_court');
    expect(r!.entries).toHaveLength(1);
    expect(r!.entries[0]).toMatchObject({ sku: '179556', quantity: 3, unitPrice: 99, amount: 297, needsReview: false });
    expect(r!.reconciliation).toMatchObject({ printedTotal: 297, status: 'matched' });
    expect(r!.reconciliation.agreeing.sort()).toEqual(['barcode', 'printed_total', 'tender_minus_change']);
    expect(r!.date).toBe('2026-07-08');
    expect(r!.checks).toEqual([{ name: 'item_count', printed: 3, found: 3, ok: true }]);
  });
  test('card number and parking text are not payments', () => {
    expect(r!.warnings).toEqual([]);
  });
});

describe('pharmacy receipt', () => {
  const [r] = session(fixture('clean-pharmacy.txt'));
  test('coupons named 回饋金 keep their names and link to the item above', () => {
    expect(r!.section).toBe('pharmacy');
    const coupons = r!.entries.filter((e) => e.kind === 'coupon');
    expect(coupons.map((e) => e.description)).toEqual(['優識立回饋金', '魚油回饋金']);
    expect(coupons.map((e) => e.relatedEntryId)).toEqual([r!.entries[0]!.id, r!.entries[2]!.id]);
    expect(coupons.every((e) => !e.needsReview)).toBe(true); // directly under the item: no review
  });
  test('reconciles; coupon count check passes', () => {
    expect(r!.reconciliation).toMatchObject({ computedTotal: 1858, printedTotal: 1858, status: 'matched' });
    expect(r!.checks).toEqual([{ name: 'coupon_count', printed: 2, found: 2, ok: true }]);
    expect(r!.date).toBe('2026-09-07');
  });
});

describe('main receipt variants', () => {
  const [r] = session(fixture('clean-main-2.txt'));
  test('SKU suffix letter, 3-digit coupon SKU, COUPON FOR#sku without space', () => {
    expect(r!.entries.map((e) => [e.kind, e.sku, e.amount])).toEqual([
      ['item', '47530', 1211], ['item', '157405', 447], ['item', '68677', 499], ['coupon', '100310', -100],
      ['item', '1022330', 319], ['coupon', '444', -80],
    ]);
    expect(r!.entries[5]!.relatedEntryId).toBe(r!.entries[4]!.id);
    expect(r!.reconciliation.status).toBe('matched');
    expect(r!.date).toBe('2026-10-07');
  });
});

describe('several receipts in one session', () => {
  test('a header starts a new receipt; each reconciles on its own', () => {
    const rs = session(fixture('clean-main-2.txt'), fixture('clean-food-court.txt'), fixture('clean-pharmacy.txt'));
    expect(rs.map((r) => [r.section, r.reconciliation.printedTotal, r.reconciliation.status])).toEqual([
      ['main', 2296, 'matched'], ['food_court', 297, 'matched'], ['pharmacy', 1858, 'matched'],
    ]);
  });
  test('photos without a header continue the previous receipt', () => {
    const lines = fixture('clean-main-2.txt').split('\n');
    const rs = session(lines.slice(0, 16).join('\n'), lines.slice(12).join('\n'), fixture('clean-food-court.txt'));
    expect(rs).toHaveLength(2);
    expect(rs[0]!.entries).toHaveLength(6);
    expect(rs[0]!.reconciliation.status).toBe('matched');
  });
});

describe('field parsers', () => {
  test('dates: MM/DD/YYYY as printed, and ISO', () => {
    expect(parseDate('09/15/2026 20:57 872 17 691 1103')).toBe('2026-09-15');
    expect(parseDate('2026/7/8')).toBe('2026-07-08');
    expect(parseDate('15/09/2026')).toBeNull(); // month 15
  });
  test('store-line dates: the inverted slashes read as another character; a date cut at the edge is not guessed', () => {
    expect(parseStoreLineDate('H  12/0172026 20:04 672 20 428 1186')).toBe('2026-12-01');
    expect(parseStoreLineDate('1270172026 20:04 872 20 428 1186')).toBe('2026-12-01');
    expect(parseStoreLineDate('07708Z2026 20:54 872 504 531 6007')).toBe('2026-07-08');
    expect(parseStoreLineDate('270172026 20:04 872 20 428 1186')).toBeNull(); // 02 or 12?
    expect(parseStoreLineDate('70172026.20:04.872.20.428. 1186')).toBeNull();
    expect(parseStoreLineDate('1370172026 20:04 872 20 428 1186')).toBeNull(); // month 13
  });
  test('barcode digits: date, and total only when the digit count is exact', () => {
    expect(parseBarcodeDigits('202609072121320000003971008735')).toEqual({ date: '2026-09-07', total: 3971 });
    expect(parseBarcodeDigits('20260907200216000OOOO416502869')).toEqual({ date: '2026-09-07', total: 416 }); // O read for 0
    expect(parseBarcodeDigits('20260907212132000003971008735')).toEqual({ date: '2026-09-07', total: null }); // a digit lost
    expect(parseBarcodeDigits('202609072121327000003971008735')).toEqual({ date: '2026-09-07', total: null }); // total field not zero-padded
    expect(parseBarcodeDigits('12345')).toBeNull();
  });
  test('coupon marker vs coupon description', () => {
    for (const t of ['***COUPON', '**#C0UPON', '立地二C0UPON', '聞聞克C0UPON', 'UPON']) expect(isCouponMarker(t)).toBe(true);
    for (const t of ['優識立回饋金', 'COUPON FOR #577908', '#79731回饋金', 'IRC #136652']) expect(isCouponMarker(t)).toBe(false);
  });
  test('numeric-line OCR variants from the photo set', () => {
    expect(parseNumericLine('354 1x 80 80-T')).toMatchObject({ sku: '354', amount: 80, negative: true });
    expect(parseNumericLine('354 80 80-T')).toBeNull(); // 3-digit SKU only with an explicit quantity
    expect(parseNumericLine('還還777000 1x 475 475')).toMatchObject({ sku: '777000', skuUncertain: true, amount: 475 });
    expect(parseNumericLine('151165全家 1x 435 435 T')).toMatchObject({ sku: '151165', skuUncertain: true });
    expect(parseNumericLine('97159 1x% 59 59')).toMatchObject({ quantity: 1, amount: 59 });
    expect(parseNumericLine('998437 1lx 979 人 979 1')).toMatchObject({ unitPrice: 979, amount: 979, taxable: true }); // "T" read as "1"
  });
});

describe('total voting', () => {
  const footer = (over: Partial<Footer>): Footer => ({
    printedTotal: null, totalSource: null, rereadTotal: null, tenders: [], change: null, date: null, totalLine: null,
    dateLine: null, couponCount: null, itemCount: null, barcode: null, unlabeledAmounts: [], ...over,
  });
  test('a partial read of the inverted total box loses to the payment line', () => {
    const r = printedTotalOf(footer({ printedTotal: 941, tenders: [{ label: '聯名卡', amount: 4941 }] }));
    expect(r.printedTotal).toBe(4941);
    expect(r.warning?.key).toBe('totalDisagree');
  });
  test('agreeing readings are listed', () => {
    const r = printedTotalOf(footer({ rereadTotal: 3971, tenders: [{ label: '聯名卡', amount: 3971 }], change: 0, barcode: { date: '2026-09-07', total: 3971 } }));
    expect(r).toMatchObject({ printedTotal: 3971 });
    expect(r.agreeing.sort()).toEqual(['barcode', 'printed_total', 'tender_minus_change']);
    expect(r.warning).toBeUndefined();
  });
  test('a tie is broken by the reading that equals the line sum', () => {
    const r = printedTotalOf(footer({ rereadTotal: 4041, tenders: [{ label: '現金', amount: 4941 }] }), 4941);
    expect(r.printedTotal).toBe(4941);
  });
});
