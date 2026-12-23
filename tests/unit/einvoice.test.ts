// E-invoice QR codes: parsing, decoding real codes (zxing-cpp on generated images), and putting them to use after a scan.
import QRCode from 'qrcode';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt } from '../../src/core/factory.ts';
import { receiptStatus } from '../../src/core/session.ts';
import { decodeCodes, invoiceEncoding, invoicesInImage, parseInvoice } from '../../src/ocr/einvoice.ts';
import { applyInvoices, invoiceToReceipt, onlyAnInvoice, skipTextRead } from '../../src/ocr/einvoiceReceipt.ts';
import { storeNameFrom, type ScanResult } from '../../src/ocr/pipeline.ts';
import { readQr } from '../../bench/qr-node.ts';

// Invoice AB12345678 of 2024-12-07 (ROC 113), NT$1,000 before tax, NT$1,050 total, no buyer, seller 12345675.
const HEADER = 'AB12345678' + '1131207' + '1234' + '000003E8' + '0000041A' + '00000000' + '12345675' + 'ABCDEFGHIJKLMNOPQRSTUVWX';
const labels = { merchant: (id: string) => `統編 ${id}`, unlisted: 'QR 未列出的品項', discount: 'QR 未列出的折扣' };

/** A code drawn as pixels (4 px a module, quiet zone), for the QR reader. */
function render(bytes: Uint8Array, scale = 4) {
  const qr = QRCode.create([{ data: bytes, mode: 'byte' }], { errorCorrectionLevel: 'L' });
  const n = qr.modules.size, quiet = 4, size = (n + quiet * 2) * scale;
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
const readBack = async (bytes: Uint8Array) => {
  const { data, size } = render(bytes);
  const [code] = await readQr({ data, width: size, height: size });
  return Uint8Array.from(code!.bytes);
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

  test('the official two-code layout: the left code ends with ":", the right code continues with or without one', () => {
    const left = `${HEADER}:**********:2:3:1:乾電池:1:105:口罩:1:210:`;
    for (const right of ['**牛奶:1:735', '**:牛奶:1:735']) {
      const inv = parseInvoice(left, right)!;
      expect(inv.items.map((i) => i.name)).toEqual(['乾電池', '口罩', '牛奶']);
      expect(inv.complete).toBe(true);
    }
  });

  test('two invoices in one photo: each right code goes with the left code beside it, whatever the order found', () => {
    const header = (n: string, totalHex: string) => `${n}1131207` + '1234' + '00000000' + totalHex + '00000000' + '12345675' + 'ABCDEFGHIJKLMNOPQRSTUVWX';
    const a = new TextEncoder().encode(`${header('AA00000001', '0000012C')}:**********:1:2:1:甲:1:100:`);
    const aRight = new TextEncoder().encode('**乙:1:200');
    const b = new TextEncoder().encode(`${header('BB00000002', '00000190')}:**********:1:2:1:丙:1:150:`);
    const bRight = new TextEncoder().encode('**丁:1:250');
    // Found in the order A left, B right, B left, A right; A's codes on the top row, B's below.
    const found = [
      { bytes: a, x: 100, y: 100, size: 80 },
      { bytes: bRight, x: 200, y: 400, size: 80 },
      { bytes: b, x: 100, y: 400, size: 80 },
      { bytes: aRight, x: 200, y: 100, size: 80 },
    ];
    const invoices = decodeCodes(found);
    expect(invoices.map((i) => [i.number, i.items.map((x) => x.name)])).toEqual([
      ['AA00000001', ['甲', '乙']],
      ['BB00000002', ['丙', '丁']],
    ]);
  });

  test('Base64 item text', () => {
    const b64 = Buffer.from('鮮奶:1:1050', 'utf8').toString('base64');
    expect(invoiceEncoding(`${HEADER}:**********:1:1:2:${b64}`)).toBe('base64');
    expect(parseInvoice(`${HEADER}:**********:1:1:2:${b64}`)?.items).toEqual([{ name: '鮮奶', quantity: 1, unitPrice: 1050 }]);
  });

  test('real codes read back: Big5 names, and a UTF-8 pair', async () => {
    // 中文 in Big5: A4 A4 A4 E5.
    const big5 = Uint8Array.from([...ascii(`${HEADER}:**********:1:1:0:`), 0xa4, 0xa4, 0xa4, 0xe5, ...ascii(':1:1050')]);
    expect(decodeCodes([await readBack(big5)])[0]?.items).toEqual([{ name: '中文', quantity: 1, unitPrice: 1050 }]);
    const left = new TextEncoder().encode(`${HEADER}:**********:1:2:1:鮮奶:1:600`);
    const right = new TextEncoder().encode('**:麵包:1:450');
    const [inv] = decodeCodes([await readBack(right), await readBack(left)]);
    expect(inv?.items.map((i) => i.name)).toEqual(['鮮奶', '麵包']);
    expect(inv?.complete).toBe(true);
  });
});

describe('codes as stores print them (from real invoices; numbers changed)', () => {
  test('all items in the left code, a right code of spaces; a ™ the store printed as "?" stays as printed', () => {
    const left = 'XY12345678' + '1151112' + '6400' + '00000000' + '000013b0' + '00000000' + '88324074' + 'NU4rJBtNSFlWqJb6XOQoGw==' +
      ':**********:3:3:1:lululemon Align? No Line HR Short 6" PIAR 2:1:1580:FlexyFlex Double-Strap Yoga Bra A-C PIAR XXS/XS:1:1180:lululemon Align? No Line HR Short 6" BLK 4:1:2280:';
    const inv = parseInvoice(left, `**${' '.repeat(249)}`)!;
    expect(inv.items.map((i) => i.unitPrice)).toEqual([1580, 1180, 2280]);
    expect(inv.items[0]!.name).toBe('lululemon Align? No Line HR Short 6" PIAR 2');
    expect(inv.complete).toBe(true);
  });
  test('no items in the left code, product numbers for names and decimal prices in the right, a discount left out', () => {
    const left = 'XY87654321' + '1151012' + '0056' + '00000000' + '00002288' + '00000000' + '69390600' + '+L2tLK+lS/YUbVOLPkMYKA==' + ':**********:1:0:1';
    const inv = parseInvoice(left, `**:81480012:1:4650.000:81480254:2:580.000:81480329:1:4099.000${' '.repeat(35)}`)!;
    expect(inv.items).toEqual([
      { name: '81480012', quantity: 1, unitPrice: 4650 },
      { name: '81480254', quantity: 2, unitPrice: 580 },
      { name: '81480329', quantity: 1, unitPrice: 4099 },
    ]);
    expect(inv.total).toBe(8840);
    expect(inv.complete).toBe(false); // 9,909 of items for 8,840
    // The receipt adds up to the total through one line to check, named for what it is: a discount.
    const r = invoiceToReceipt(inv, 'p0', labels);
    expect(r.lines.map((l) => [l.description, l.amount])).toEqual([['81480012', 465000], ['81480254', 116000], ['81480329', 409900], ['QR 未列出的折扣', -106900]]);
    expect(r.lines[3]!.review.flagged).toBe(true);
    expect(invoiceToReceipt(parseInvoice(`${HEADER}:**********:1:2:1:鮮奶:1:600`)!, 'p0', labels).lines.at(-1)?.description).toBe('QR 未列出的品項');
  });
});

describe("the shop's name above an invoice's title", () => {
  const line = (text: string, y0: number, y1: number) => ({ text, bbox: { x0: 0, x1: 1000, y0, y1 } });
  test('the line above the title, its longest segment: print showing through from the back and stray marks dropped', () => {
    expect(storeNameFrom([line('盛禾商行  す  批式', 189, 298), line('電子發票證明聯', 300, 420)])).toBe('盛禾商行');
    expect(storeNameFrom([line('六 到', 0, 60), line('富澤電子商務(股)  一  ・マンコ', 71, 281), line('電子發四證明聯', 290, 420)])).toBe('富澤電子商務(股)');
    expect(storeNameFrom([line('n  lululemon', 58, 269), line('電子發票證明聯', 280, 420)])).toBe('lululemon');
  });
  test('read as one line with the title: the segment beside it', () => {
    expect(storeNameFrom([line('電子發票證明聯  盛禾商行', 194, 407)])).toBe('盛禾商行');
  });
  test('no title read (the strip ends in it): the lowest line, not the sliver of the title', () => {
    expect(storeNameFrom([line('富澤電子商務(股)', 674, 825), line('雪工發西器明', 818, 889)])).toBe('富澤電子商務(股)');
    expect(storeNameFrom([line('_盛禾商行', 0, 100)])).toBe('盛禾商行');
  });
  test('nothing when only the title or marks were read', () => {
    expect(storeNameFrom([line('電子發票證明聯', 0, 100)])).toBeNull();
    expect(storeNameFrom([line('— . 1', 0, 100)])).toBeNull();
    expect(storeNameFrom([])).toBeNull();
  });
  test('a name someone gave this seller before wins over the one read; the tax ID is kept on the receipt', () => {
    const inv = { ...parseInvoice(`${HEADER}:**********:1:1:1:鮮奶:1:1050`)!, where: [{ x: 0.3, y: 0.7 }] };
    const scan = { receipts: [], segments: [], uncoveredColumns: 0, stores: [{ photo: 0, name: '盛禾商行', x0: 0.1, x1: 0.9, y0: 0.2, y1: 0.95 }] } as ScanResult;
    const known = { ...labels, knownName: (id: string) => (id === '12345675' ? '巷口早餐' : undefined) };
    expect(applyInvoices(scan, [], [{ photo: 0, invoice: inv }], ['p0'], known)[0]).toMatchObject({ merchant: '巷口早餐', sellerId: '12345675' });
    expect(applyInvoices({ ...scan, stores: [] }, [], [{ photo: 0, invoice: inv }], ['p0'], known)[0]!.merchant).toBe('巷口早餐');
  });
  test('an invoice receipt takes the name read in its photo, over its tax ID', () => {
    const inv = { ...parseInvoice(`${HEADER}:**********:1:1:1:鮮奶:1:1050`)!, where: [{ x: 0.3, y: 0.7 }] };
    const scan = { receipts: [], segments: [], uncoveredColumns: 0, stores: [{ photo: 0, name: '盛禾商行', x0: 0.1, x1: 0.9, y0: 0.2, y1: 0.95 }] } as ScanResult;
    expect(applyInvoices(scan, [], [{ photo: 0, invoice: inv }], ['p0'], labels)[0]!.merchant).toBe('盛禾商行');
    expect(applyInvoices({ ...scan, stores: [] }, [], [{ photo: 0, invoice: inv }], ['p0'], labels)[0]!.merchant).toBe('統編 12345675');
  });
});

describe('invoices after a scan', () => {
  const invoice = parseInvoice(`${HEADER}:**********:1:2:1:鮮奶:1:600`)!;
  const scan = (headerText: string[], anchored = headerText.length > 0): ScanResult =>
    ({
      receipts: [{ photoIndexes: [0] }],
      segments: [{ photo: 0, region: { anchored, headerText }, parsed: { hasHeader: anchored } }],
      uncoveredColumns: 0,
    }) as unknown as ScanResult;
  const costcoLines = (amount: number) => [newLine({ sku: '123456', amount })];

  test('on a Costco receipt: one more reading of its total (and a missing date)', () => {
    const r = newReceipt({ printedTotal: 105000, lines: costcoLines(105000) });
    const [out] = applyInvoices(scan(['COSTCO WHOLESALE']), [r], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out!.totalEvidence).toEqual([{ source: 'einvoice', value: 105000 }]);
    expect(out!.date).toBe('2024-12-07');
  });

  test('a different QR total wins and the receipt must be checked (never added unseen)', () => {
    // OCR misread a line and the total the same way: the lines match the misread total.
    const r = newReceipt({ printedTotal: 99900, totalEvidence: [{ source: 'printed_total', value: 99900 }], lines: costcoLines(99900) });
    const [out] = applyInvoices(scan(['COSTCO WHOLESALE']), [r], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out!.printedTotal).toBe(105000);
    expect(out!.totalEvidence).toEqual([{ source: 'einvoice', value: 105000 }]);
    expect(out!.warnings).toEqual([{ key: 'invoiceTotal', vars: { qr: 1050, read: 999 } }]);
    expect(receiptStatus(out!).state).toBe('mismatch');
  });

  test('a Costco receipt whose header was not read keeps its lines (its items carry Costco numbers)', () => {
    const r = newReceipt({ printedTotal: 105000, lines: costcoLines(105000) });
    const out = applyInvoices(scan([], false), [r], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out).toEqual([r]);
    expect(r.totalEvidence).toEqual([{ source: 'einvoice', value: 105000 }]);
  });

  test('another shop (even with an address read as a header): the codes become the receipt, with a line to check for what they leave out', () => {
    const junk = newReceipt({ printedTotal: 105000, lines: [newLine({ description: '民生東路100號', amount: 105000 })] });
    const out = applyInvoices(scan(['台北市松山區民生東路100號']), [junk], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out).toHaveLength(1);
    const r = out[0]!;
    expect(r).toMatchObject({ merchant: '統編 12345675', section: 'manual', printedTotal: 105000, date: '2024-12-07', photos: [{ photoId: 'p0', region: null }] });
    expect(r.lines.map((l) => [l.description, l.amount, l.review.flagged])).toEqual([
      ['鮮奶', 60000, false],
      ['QR 未列出的品項', 45000, true],
    ]);
    expect(receiptStatus(r).state).toBe('matched');
  });

  test('another shop\'s invoice beside a Costco receipt whose total is certain: both receipts, Costco untouched', () => {
    const costco = newReceipt({ printedTotal: 99900, totalEvidence: [{ source: 'printed_total', value: 99900 }, { source: 'barcode', value: 99900 }], lines: costcoLines(99900) });
    const out = applyInvoices(scan(['COSTCO WHOLESALE']), [costco], [{ photo: 0, invoice }], ['p0'], labels);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(costco);
    expect(costco.printedTotal).toBe(99900);
    expect(out[1]).toMatchObject({ merchant: '統編 12345675', printedTotal: 105000, invoiceNumber: 'AB12345678' });
  });

  test('the same invoice in two photos is one receipt', () => {
    const twoPhotos = { receipts: [], segments: [], uncoveredColumns: 0 } as unknown as ScanResult;
    const out = applyInvoices(twoPhotos, [], [{ photo: 0, invoice }, { photo: 1, invoice }], ['p0', 'p1'], labels);
    expect(out).toHaveLength(1);
  });
});

describe('photos that need no text read', () => {
  const size = { width: 1000, height: 1000 };
  const at = (inv: ReturnType<typeof parseInvoice>, ...where: [number, number][]) => ({ ...inv!, where: where.map(([x, y]) => ({ x, y })) });
  const complete = at(parseInvoice(`${HEADER}:**********:1:1:1:鮮奶:1:1050`), [0.3, 0.6], [0.7, 0.6]);
  const partial = at(parseInvoice(`${HEADER}:**********:1:2:1:鮮奶:1:600`), [0.3, 0.6], [0.7, 0.6]);
  const region = (x0: number, x1: number, headerText: string[] = []) => ({ x0, y0: 0, x1, y1: 1000, anchored: headerText.length > 0, headerText });
  const title = ['全聯福利中心', '電子發票證明聯', '台北市松山區民生東路100號'];
  test('one complete invoice headed by the e-invoice title, every region holding one of its codes, no Costco header: skip', () => {
    // The paper with the left code, and a column made by the right code beside it.
    expect(onlyAnInvoice([complete], [region(100, 520, title), region(520, 900)], size)).toBe(true);
    expect(onlyAnInvoice([complete], [region(100, 520, ['電子發票證', '115年01-02月'])], size)).toBe(true); // partly read
  });
  test('no e-invoice title at the top: read as usual (a Costco receipt whose header was missed, its invoice below)', () => {
    // Its column holds the codes, printed under the items; the layout pass read neither COSTCO nor a title.
    expect(onlyAnInvoice([complete], [region(100, 900, ['#1234567 KS 衛生紙', '#7654321 鮮奶'])], size)).toBe(false);
    expect(onlyAnInvoice([complete], [region(100, 520, ['台北市松山區民生東路100號']), region(520, 900)], size)).toBe(false);
    expect(onlyAnInvoice([complete], [], size)).toBe(false); // nothing found to say what it is
  });
  test('anything less certain is read as usual', () => {
    expect(onlyAnInvoice([], [region(0, 1000)], size)).toBe(false); // no invoice
    expect(onlyAnInvoice([partial], [region(0, 1000)], size)).toBe(false); // items left out: may be a Costco receipt
    expect(onlyAnInvoice([complete], [region(0, 1000, ['COSTCO WHOLESALE', '電子發票證明聯'])], size)).toBe(false); // a Costco receipt
    expect(onlyAnInvoice([complete], [region(100, 900, title), region(900, 1000)], size)).toBe(false); // another receipt beside it
    expect(onlyAnInvoice([complete, complete], [region(0, 1000)], size)).toBe(false); // two invoices
    // Where the codes are unknown: only a photo with a single region.
    const nowhere = { ...complete, where: undefined };
    expect(onlyAnInvoice([nowhere], [region(0, 1000, title)], size)).toBe(true);
    expect(onlyAnInvoice([nowhere], [region(0, 500, title), region(500, 1000)], size)).toBe(false);
  });
  test('only in a scan of that one photo: in several, it may be the bottom of a long receipt started in another', () => {
    const regions = [region(100, 520, title), region(520, 900)];
    expect(skipTextRead(1, [complete], regions, size)).toBe(true);
    expect(skipTextRead(2, [complete], regions, size)).toBe(false);
  });
});

test('both codes of an invoice found in one image, paired, with where they are', async () => {
  // Same module size side by side, as on many invoices (it defeated jsQR, which read neither code of such a photo).
  const left = render(new TextEncoder().encode(`${HEADER}:**********:1:2:1:鮮奶:1:600:`), 4);
  const right = render(new TextEncoder().encode('**麵包:1:450'), 4);
  // Side by side on a white image: left code, gap, right code.
  const gap = 40, w = left.size + gap + right.size, h = Math.max(left.size, right.size);
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const put = (src: ReturnType<typeof render>, dx: number) => {
    for (let y = 0; y < src.size; y++) data.set(src.data.subarray(y * src.size * 4, (y + 1) * src.size * 4), (y * w + dx) * 4);
  };
  put(left, 0);
  put(right, left.size + gap);
  const [inv] = await invoicesInImage(readQr, { data, width: w, height: h });
  expect(inv?.items.map((i) => i.name)).toEqual(['鮮奶', '麵包']);
  expect(inv?.complete).toBe(true);
  expect(inv?.where?.map((c) => c.x < 0.5)).toEqual([true, false]);
});
