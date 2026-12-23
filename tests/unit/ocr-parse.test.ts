import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { joinThousands, maskLongDigits, moneyTokens, parseImage, parseNumericLine } from '../../src/ocr/parse.ts';
import { buildExtraction } from '../../src/ocr/merge.ts';
import type { OcrLine } from '../../src/ocr/types.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/ocr/${name}`, import.meta.url), 'utf8');
const toLines = (text: string, imageIndex = 0): OcrLine[] =>
  text.split('\n').map((t) => ({ text: t, confidence: 90, bbox: null, imageIndex }));
const extract = (...chunks: string[]) => buildExtraction(chunks.map((c, i) => parseImage(toLines(c, i), i)));

describe('number handling', () => {
  test('thousands separators, including OCR "." and a stray space', () => {
    expect(joinThousands('13,899')).toBe('13899');
    expect(joinThousands('2.800')).toBe('2800');
    expect(joinThousands('13, 899')).toBe('13899');
    expect(joinThousands('1,234,567')).toBe('1234567');
    expect(joinThousands('419. 419')).toBe('419. 419'); // period+space never joins
  });

  test('money tokens ignore letter noise and keep credit signs', () => {
    expect(moneyTokens('799      7WRY').map((m) => m.value)).toEqual([799]);
    expect(moneyTokens('2,800-T')[0]).toEqual({ value: 2800, negative: true, taxable: true });
    expect(moneyTokens('4190引劇加419IT').map((m) => m.value)).toEqual([4190, 419]);
    expect(moneyTokens('419)T')[0]!.taxable).toBe(true);
  });

  test('numeric line variants seen in OCR', () => {
    expect(parseNumericLine('163415     1x 13, 899    13,899T')).toMatchObject({ sku: '163415', quantity: 1, unitPrice: 13899, amount: 13899, taxable: true });
    expect(parseNumericLine('|    164634   Ix 時 2.800   2,800-T')).toMatchObject({ sku: '164634', quantity: 1, unitPrice: 2800, amount: 2800, negative: true });
    expect(parseNumericLine('區2             1297419 1x     489      489 T')).toMatchObject({ sku: '1297419', amount: 489 });
    expect(parseNumericLine('     357554     ]X     249  生   249')).toMatchObject({ quantity: 1, unitPrice: 249, amount: 249 });
    expect(parseNumericLine('123345     1     165      165')).toMatchObject({ quantity: 1, quantityPrinted: true, amount: 165 });
    expect(parseNumericLine('149878 2x 349 698 T')).toMatchObject({ quantity: 2, unitPrice: 349, amount: 698 });
    expect(parseNumericLine('163415     x 13,')).toMatchObject({ amount: null }); // cut-off number is unknown, not 13
  });

  test('non-item lines are not numeric lines', () => {
    for (const t of ['台北市 內湖區 114', '金星會員 12345678901', '聯名卡 16,325', 'COUPON FOR 1990040', '#163415回饋金', '找零 0']) {
      expect(parseNumericLine(t)).toBeNull();
    }
  });

  test('membership-length digit runs are masked', () => {
    expect(maskLongDigits('金星會員 12345678901')).toBe('金星會員 •••');
  });
});

describe('clean Costco receipt (regression fixture)', () => {
  const r = extract(fixture('clean-costco.txt'));

  test('all printed lines, in order, with kinds', () => {
    expect(r.entries).toHaveLength(22);
    expect(r.entries.filter((e) => e.kind === 'coupon').map((e) => e.amount)).toEqual([-2800, -120, -76]);
    expect(r.entries.filter((e) => e.kind === 'void').map((e) => e.amount)).toEqual([-799]);
    expect(r.entries.every((e) => !e.needsReview)).toBe(true);
  });

  test('coupons and void link to their items', () => {
    const bySku = (sku: string) => r.entries.find((e) => e.kind === 'item' && e.sku === sku)!.id;
    const links = r.entries.filter((e) => e.kind !== 'item').map((e) => e.relatedEntryId);
    expect(links).toEqual([bySku('163415'), bySku('1990040'), bySku('160877'), bySku('138420')]);
  });

  test('duplicate products stay distinct', () => {
    expect(r.entries.filter((e) => e.sku === '149878')).toHaveLength(2);
  });

  test('reconciles to the printed total 16,325', () => {
    expect(r.reconciliation).toMatchObject({ computedTotal: 16325, printedTotal: 16325, status: 'matched' });
    expect(r.reconciliation.agreeing.sort()).toEqual(['printed_total', 'tender_minus_change']);
  });

  test('no membership number in any output', () => {
    expect(JSON.stringify(r)).not.toMatch(/\d{9,}/);
  });
});

describe('multi-photo merge', () => {
  const lines = fixture('clean-costco.txt').split('\n');
  const full = extract(fixture('clean-costco.txt'));
  const sig = (r: ReturnType<typeof extract>) => r.entries.map((e) => `${e.kind}:${e.sku}:${e.amount}`);

  test('two photos with overlap give the same result as one', () => {
    const r = extract(lines.slice(0, 34).join('\n'), lines.slice(24).join('\n'));
    expect(sig(r)).toEqual(sig(full));
    expect(r.reconciliation.status).toBe('matched');
  });

  test('three photos with overlap give the same result as one', () => {
    const r = extract(lines.slice(0, 22).join('\n'), lines.slice(16, 46).join('\n'), lines.slice(40).join('\n'));
    expect(sig(r)).toEqual(sig(full));
  });

  test('overlap made only of the duplicated oatmeal is resolved by the total', () => {
    // Photo 1 ends after the first oatmeal, photo 2 starts with the second one: no real overlap,
    // but a naive matcher would merge the two identical oatmeal lines into one.
    const r = extract(lines.slice(0, 25).join('\n'), lines.slice(25).join('\n'));
    expect(r.entries.filter((e) => e.sku === '149878')).toHaveLength(2);
    expect(r.reconciliation.status).toBe('matched');
  });

  test('no overlap at all is reported', () => {
    const r = extract(lines.slice(0, 21).join('\n'), lines.slice(27).join('\n'));
    expect(r.warnings).toContainEqual({ key: 'noOverlap', vars: { a: 1, b: 2 } });
    expect(r.reconciliation.status).toBe('mismatch');
  });

  test('photos out of order are reported', () => {
    const r = extract(lines.slice(24).join('\n'), lines.slice(0, 34).join('\n'));
    expect(r.warnings).toContainEqual({ key: 'photoOrder', vars: { photo: 1 } });
  });
});

describe('real OCR output of the sample photo (with handwriting noise)', () => {
  const r = extract(fixture('ocr-sample-noisy.txt'));

  test('finds all 22 lines and reconciles, flagging what it resolved', () => {
    expect(r.entries).toHaveLength(22);
    expect(r.reconciliation.status).toBe('matched');
    const resolved = r.entries.filter((e) => e.issues.includes('resolved_by_total'));
    expect(resolved.map((e) => [e.kind, e.amount])).toEqual([['void', -799]]);
    expect(resolved.every((e) => e.needsReview)).toBe(true);
  });

  test('falls back to payment minus change when the total box is unreadable', () => {
    expect(r.reconciliation.totalSource).toBe('tender_minus_change');
  });
});
