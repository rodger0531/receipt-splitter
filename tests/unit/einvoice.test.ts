// E-invoice QR codes: parsing, decoding real codes (jsQR on generated images), and putting them to use after a scan.
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt } from '../../src/core/factory.ts';
import { receiptStatus } from '../../src/core/session.ts';
import { decodeCodes, invoiceEncoding, parseInvoice } from '../../src/ocr/einvoice.ts';
import { applyInvoices } from '../../src/ocr/einvoiceReceipt.ts';
import type { ScanResult } from '../../src/ocr/pipeline.ts';

// Invoice AB12345678 of 2024-12-07 (ROC 113), NT$1,000 before tax, NT$1,050 total, no buyer, seller 12345675.
const HEADER = 'AB12345678' + '1131207' + '1234' + '000003E8' + '0000041A' + '00000000' + '12345675' + 'ABCDEFGHIJKLMNOPQRSTUVWX';
const labels = { merchant: (id: string) => `統編 ${id}`, unlisted: 'QR 未列出的品項' };

/** A code drawn as pixels (4 px a module, quiet zone), for jsQR. */
function render(bytes: Uint8Array) {
  const qr = QRCode.create([{ data: bytes, mode: 'byte' }], { errorCorrectionLevel: 'L' });
  const n = qr.modules.size, scale = 4, quiet = 4, size = (n + quiet * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (qr.modules.get(y, x))
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const i = (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4;
            data[i] = data[i + 1] = data[i + 2] = 0;
          }
  return { data, size };
}
const readBack = (bytes: Uint8Array) => {
  const { data, size } = render(bytes);
  return Uint8Array.from(jsQR(data, size, size)!.binaryData);
};
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('e-invoice codes', () => {
  test('header, items over both codes, completeness', () => {
    const inv = parseInvoice(`${HEADER}:**********:3:3:1:鮮奶:2:150:麵包:1:300`, '**:雞蛋:1:450');
    expect(inv).toEqual({
      number: 'AB12345678',
      date: '2024-12-07',
      total: 1050,
      sellerId: '12345675',
      buyerId: null,
      items: [
        { name: '鮮奶', quantity: 2, unitPrice: 150 },
        { name: '麵包', quantity: 1, unitPrice: 300 },
        { name: '雞蛋', quantity: 1, unitPrice: 450 },
      ],
      complete: true,
    });
    // Without the right code, the list is incomplete.
    expect(parseInvoice(`${HEADER}:**********:2:3:1:鮮奶:2:150:麵包:1:300`)?.complete).toBe(false);
    expect(parseInvoice('not an invoice')).toBeNull();
  });

  test('Base64 item text', () => {
    const b64 = Buffer.from('鮮奶:1:1050', 'utf8').toString('base64');
    expect(invoiceEncoding(`${HEADER}:**********:1:1:2:${b64}`)).toBe('base64');
    expect(parseInvoice(`${HEADER}:**********:1:1:2:${b64}`)?.items).toEqual([{ name: '鮮奶', quantity: 1, unitPrice: 1050 }]);
  });

  test('real codes read back by jsQR: Big5 names, and a UTF-8 pair', () => {
    // 中文 in Big5: A4 A4 A4 E5.
    const big5 = Uint8Array.from([...ascii(`${HEADER}:**********:1:1:0:`), 0xa4, 0xa4, 0xa4, 0xe5, ...ascii(':1:1050')]);
    expect(decodeCodes([readBack(big5)])[0]?.items).toEqual([{ name: '中文', quantity: 1, unitPrice: 1050 }]);
    const left = new TextEncoder().encode(`${HEADER}:**********:1:2:1:鮮奶:1:600`);
    const right = new TextEncoder().encode('**:麵包:1:450');
    const [inv] = decodeCodes([readBack(right), readBack(left)]);
    expect(inv?.items.map((i) => i.name)).toEqual(['鮮奶', '麵包']);
    expect(inv?.complete).toBe(true);
  });
});

describe('invoices after a scan', () => {
  const invoice = parseInvoice(`${HEADER}:**********:1:2:1:鮮奶:1:600`)!;
  const scan = (anchored: boolean): ScanResult =>
    ({
      receipts: [{ photoIndexes: [0] }],
      segments: [{ photo: 0, region: { anchored }, parsed: { hasHeader: anchored } }],
      uncoveredColumns: 0,
    }) as unknown as ScanResult;

  test('on a Costco receipt: a check on its total (and a missing date); a different total is flagged, never overwritten', () => {
    const r = newReceipt({ printedTotal: 105000, lines: [newLine({ amount: 105000 })] });
    const [out] = applyInvoices(scan(true), [r], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out!.totalEvidence).toEqual([{ source: 'einvoice', value: 105000 }]);
    expect(out!.date).toBe('2024-12-07');
    const other = newReceipt({ printedTotal: 99900 });
    const [flagged] = applyInvoices(scan(true), [other], [{ photo: 0, invoice }], ['p0'], labels);
    expect(flagged!.printedTotal).toBe(99900);
    expect(flagged!.warnings).toHaveLength(1);
  });

  test('another shop: the codes become the receipt, with a line to check for what they leave out', () => {
    const junk = newReceipt({ lines: [newLine({ amount: 1 })] });
    const out = applyInvoices(scan(false), [junk], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out).toHaveLength(1);
    const r = out[0]!;
    expect(r).toMatchObject({ merchant: '統編 12345675', section: 'manual', printedTotal: 105000, date: '2024-12-07', photos: [{ photoId: 'p0', region: null }] });
    expect(r.lines.map((l) => [l.description, l.amount, l.review.flagged])).toEqual([
      ['鮮奶', 60000, false],
      ['QR 未列出的品項', 45000, true],
    ]);
    expect(receiptStatus(r).state).toBe('matched');
  });
});
