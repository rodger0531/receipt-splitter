// Robustness steps added after the October photo set: lighting, pen marks,
// receipt columns, barcode digits, combining two reads, total voting, and
// joining PaddleOCR segments into lines.
import { describe, expect, test } from 'vitest';
import { findBarcodeDigits, findPrintColumns, flatten, removeMarks, type Gray } from '../../src/ocr/image.ts';
import { groupSegments, mergeReadings, printedTotalOf } from '../../src/ocr/merge.ts';
import { parseBarcodeDigits, parseDate, parseImage, parseNumericLine, sectionFromHeader, splitGluedHandwriting } from '../../src/ocr/parse.ts';
import { paddleLines, type PaddleBox } from '../../src/ocr/paddle.ts';
import { memoEngine, scanPhotos, uncoveredPrint, type OcrEngine, type OcrMemo } from '../../src/ocr/pipeline.ts';
import type { Footer, OcrLine } from '../../src/ocr/types.ts';

const page = (w: number, h: number, fill = 255): Gray => ({ width: w, height: h, data: new Uint8ClampedArray(w * h).fill(fill) });
const rect = (img: Gray, x0: number, y0: number, x1: number, y1: number, v = 0) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data[y * img.width + x] = v;
};
const at = (img: Gray, x: number, y: number) => img.data[y * img.width + x]!;
/** Rows of solid 10×20 "glyphs" (thermal print: thick strokes, one text height). */
const printRows = (img: Gray, x0: number, x1: number, y0: number, rows: number) => {
  for (let r = 0; r < rows; r++) for (let x = x0; x + 10 <= x1; x += 16) rect(img, x, y0 + r * 40, x + 10, y0 + r * 40 + 20);
};
const toLines = (text: string): OcrLine[] => text.split('\n').map((t) => ({ text: t, confidence: 90, bbox: null, imageIndex: 0 }));

describe('flatten', () => {
  test('a shadow over half the paper becomes paper white; print stays dark', () => {
    const img = page(240, 240, 230);
    rect(img, 120, 0, 240, 240, 120); // shadowed half
    rect(img, 40, 100, 50, 120, 20); // print in the light
    rect(img, 180, 100, 190, 120, 10); // print in the shadow
    const out = flatten(img);
    expect(at(out, 20, 20)).toBeGreaterThan(240);
    expect(at(out, 220, 20)).toBeGreaterThan(240);
    expect(at(out, 45, 110)).toBeLessThan(60);
    expect(at(out, 185, 110)).toBeLessThan(60);
  });
});

describe('removeMarks', () => {
  test('tall handwriting and thin strokes go; print and small dots stay', () => {
    const img = page(400, 300);
    printRows(img, 10, 390, 10, 6);
    rect(img, 200, 230, 204, 290); // a tall pen stroke (initial "J")
    for (let i = 0; i < 40; i++) rect(img, 300 + i, 240 + (i >> 1), 302 + i, 242 + (i >> 1)); // a thin diagonal tick
    rect(img, 50, 250, 53, 253); // a dot (comma, period)
    const out = removeMarks(img);
    expect(at(out, 202, 280)).toBe(255);
    expect(at(out, 320, 251)).toBe(255);
    expect(at(out, 51, 251)).toBe(0);
    expect(at(out, 15, 15)).toBe(0);
  });
  test('large printed text in a row is kept', () => {
    const img = page(400, 300);
    printRows(img, 10, 390, 10, 4);
    for (let x = 10; x < 300; x += 50) rect(img, x, 200, x + 30, 260); // a row of big glyphs (商品數總計: 3)
    expect(at(removeMarks(img), 20, 230)).toBe(0);
  });
  test('nothing to remove returns the same image', () => {
    const img = page(400, 300);
    printRows(img, 10, 390, 10, 6);
    expect(removeMarks(img)).toBe(img);
  });
});

describe('findPrintColumns', () => {
  test('two receipts side by side on a darker table', () => {
    const img = page(1200, 800, 90);
    rect(img, 100, 50, 500, 750, 240);
    rect(img, 650, 100, 1100, 780, 240);
    printRows(img, 140, 460, 80, 16);
    printRows(img, 690, 1060, 130, 16);
    const cols = findPrintColumns(img);
    expect(cols).toHaveLength(2);
    expect(cols[0]!.x0).toBeLessThanOrEqual(140);
    expect(cols[0]!.x1).toBeGreaterThanOrEqual(455);
    expect(cols[1]!.x0).toBeLessThanOrEqual(690);
    expect(cols[1]!.x1).toBeGreaterThan(1050);
  });
});

describe('findBarcodeDigits', () => {
  test('the digit line under a barcode', () => {
    const img = page(600, 400);
    printRows(img, 20, 580, 10, 5);
    for (let x = 100; x < 500; x += 9) rect(img, x, 230, x + 3 + (x % 2), 320); // bars
    for (let x = 100; x < 500; x += 16) rect(img, x, 326, x + 10, 344); // digits
    const [line] = findBarcodeDigits(img);
    expect(line).toBeDefined();
    expect(line!.y0).toBeGreaterThan(315);
    expect(line!.y1).toBeLessThan(360);
    expect(line!.x0).toBeLessThan(100);
    expect(line!.x1).toBeGreaterThan(490);
  });
});

describe('mergeReadings', () => {
  const read = (text: string) => parseImage(toLines(text), 0);
  test('each line takes the reading whose numbers agree; a line only one read found is kept', () => {
    const a = read(['台灣松阪豬肉', '47530 1x 1,211 R 21', 'DON SIMON柳橙汁', '157405 1x 447 447 T'].join('\n'));
    const b = read(['台灣松阪豬肉', '47530 1x 1,211 1,211', 'DON SIMON柳橙汁', '157405 1x 447 447 T', '有機杏鮑菇', '98772 1x 155 155'].join('\n'));
    const m = mergeReadings(a, b);
    expect(m.entries.map((e) => [e.sku, e.amount])).toEqual([['47530', 1211], ['157405', 447], ['98772', 155]]);
    expect(new Set(m.entries.map((e) => e.id)).size).toBe(3);
  });
  test('a misread item number still aligns by amount; no duplicate line', () => {
    const a = read(['亞細亞智利藍莓', '2446 1x 179 179'].join('\n'));
    const b = read(['亞細亞智利藍莓', '162446 1x 179 179'].join('\n'));
    expect(mergeReadings(a, b).entries).toHaveLength(1);
  });
  test('the description comes from the clearer read', () => {
    const a = parseImage([{ text: '有機杏飽菇', confidence: 40, bbox: null, imageIndex: 0 }, { text: '98772 1x 155 155', confidence: 90, bbox: null, imageIndex: 0 }], 0);
    const b = parseImage([{ text: '有機杏鮑菇', confidence: 85, bbox: null, imageIndex: 0 }, { text: '98772 1x 155 R 15', confidence: 60, bbox: null, imageIndex: 0 }], 0);
    const [e] = mergeReadings(a, b).entries;
    expect(e).toMatchObject({ amount: 155, description: '有機杏鮑菇' });
  });
});

describe('total voting with the line sum', () => {
  const footer = (over: Partial<Footer>): Footer => ({
    printedTotal: null, totalSource: null, rereadTotal: null, tenders: [], change: null, date: null, totalLine: null,
    dateLine: null, couponCount: null, itemCount: null, barcode: null, unlabeledAmounts: [], ...over,
  });
  test('the box edge read as a leading 1 is dropped when the rest matches', () => {
    expect(printedTotalOf(footer({ rereadTotal: 14941, tenders: [{ label: '聯名卡', amount: 5749 }] }), 4941).printedTotal).toBe(4941);
  });
  test('single-digit fragments do not outvote a full reading', () => {
    expect(printedTotalOf(footer({ printedTotal: 4, unlabeledAmounts: [4, 68062], rereadTotal: 4941 }), 4941).printedTotal).toBe(4941);
  });
});

describe('parser details', () => {
  test('"FOOD _COURT" is a food court header', () => {
    expect(sectionFromHeader(['FOOD _COURT'])).toBe('food_court');
  });
  test('with quantity 2 and one number, quantity × number is offered', () => {
    const [e] = parseImage(toLines('豬肉熱狗&汽水\n133616 2x 50 Re'), 0).entries;
    expect(e).toMatchObject({ amount: 50, altAmounts: [100] });
  });
});

describe('footer start', () => {
  test('a product name containing TOTAL is an item; a TOTAL line starts the footer', () => {
    const r = parseImage(toLines(['COLGATE TOTAL TOOTHPASTE', '12345 1x 299 299', '舒潔衛生紙', '67890 1x 459 459', 'TOTAL 758', '聯名卡 758'].join('\n')), 0);
    expect(r.entries.map((e) => [e.description, e.amount])).toEqual([['COLGATE TOTAL TOOTHPASTE', 299], ['舒潔衛生紙', 459]]);
    expect(r.hasFooter).toBe(true);
  });
});

describe('handwriting glued to prices', () => {
  test.each([
    ['41033 1x 279R+C279', 279, 279, false],
    ['133616 1x 50R+C50T', 50, 50, true],
    ['151185 1x 435R+C+ 435 T', 435, 435, true],
    ['333010 1x 79R+J+', null, 79, false],
    ['333010 1x 79R+J+(  79', 79, 79, false], // punctuation around the token
    ['133616 2x 50 R+T100', 50, 100, false], // "+" marks initials even when a letter looks like a digit
    ['12345 2x 99 198T+', 99, 198, true], // the tax flag stays with the price before the handwriting
    ['162845 1x 479 R479', 479, 479, false], // a lone initial: the price is printed on the line too
    ['83175 1x 419R 419', 419, 419, false],
  ])('split: %s', (line, unit, amount, taxable) => {
    expect(parseNumericLine(line)).toMatchObject({ unitPrice: unit, amount, taxable });
  });
  test.each([
    ['383333 1x 290 Ca90', 290], // misread price, not handwriting: "a90" is no price of its own
    ['1990040 1x 59 5S99 T', 59], // S read for 5
    ['163415 1x 13,899 13,8gg9', 13899],
    ['133816 1x 50 L451', 50],
    ['138420 1x 3905 BRS6BIT', 3905],
  ])('misreads stay ignored: %s', (line, amount) => {
    expect(parseNumericLine(line)).toMatchObject({ amount });
  });
  test('")T" read as "IT" keeps the tax flag', () => {
    expect(parseNumericLine('83175 1x 419 419IT')).toMatchObject({ amount: 419, taxable: true });
    expect(splitGluedHandwriting('419IT')).toBe('419IT');
  });
});

describe('dates and totals: edge cases', () => {
  test('impossible days are no date', () => {
    expect(parseDate('2026/02/30')).toBeNull();
    expect(parseBarcodeDigits('202602301234560000001000010010')).toBeNull();
    expect(parseDate('2028/02/29')).toBe('2028-02-29');
    expect(parseDate('04/31/2026')).toBeNull();
  });
  const footer = (over: Partial<Footer>): Footer => ({
    printedTotal: null, totalSource: null, rereadTotal: null, tenders: [], change: null, date: null, totalLine: null,
    dateLine: null, couponCount: null, itemCount: null, barcode: null, unlabeledAmounts: [], ...over,
  });
  test('a stray amount equal to the line sum does not outvote readings that agree', () => {
    const r = printedTotalOf(footer({ tenders: [{ label: '聯名卡', amount: 4941 }], barcode: { date: '2026-01-01', total: 4941 }, unlabeledAmounts: [4900] }), 4900);
    expect(r.printedTotal).toBe(4941);
  });
  test('"10" is not the box edge plus 0; "1049" is not "049"', () => {
    expect(printedTotalOf(footer({ printedTotal: 10, unlabeledAmounts: [0] }), 0).printedTotal).toBe(10);
    // Not rewritten to 49: it stays a disagreeing reading (the payment line wins the tie on its own).
    expect(printedTotalOf(footer({ rereadTotal: 1049, tenders: [{ label: '現金', amount: 49 }], change: 0 }), 49).warning).toEqual({ key: 'totalDisagree', vars: { values: '49, 1049', value: 49 } });
  });
  test('the total box read twice is one vote, also when the reads agree only after the edge correction', () => {
    const r = printedTotalOf(footer({ printedTotal: 1100, rereadTotal: 100, tenders: [{ label: '聯名卡', amount: 400 }], barcode: { date: '2026-01-01', total: 400 } }), 100);
    expect(r.printedTotal).toBe(400);
    expect(r.agreeing.sort()).toEqual(['barcode', 'tender_minus_change']);
  });
  test('an unlabeled footer amount cannot tie payment and barcode (with a misread total box)', () => {
    const r = printedTotalOf(footer({ printedTotal: 100, tenders: [{ label: '聯名卡', amount: 400 }], barcode: { date: '2026-01-01', total: 400 }, unlabeledAmounts: [100] }), 100);
    expect(r.printedTotal).toBe(400);
  });
  test('unlabeled amounts are still used when nothing else was read', () => {
    expect(printedTotalOf(footer({ unlabeledAmounts: [3798] }), 3798).printedTotal).toBe(3798);
  });
  test('a small real total survives the single-digit filter when nothing longer was read', () => {
    expect(printedTotalOf(footer({ printedTotal: 5, tenders: [{ label: '現金', amount: 5 }], change: 0 }), 5).printedTotal).toBe(5);
  });
});

describe('PaddleOCR segments → lines', () => {
  const box = (text: string, x0: number, y0: number, h = 20, confidence = 0.9): PaddleBox => ({ text, confidence, x0, y0, x1: x0 + text.length * 12, y1: y0 + h });
  test('segments on one row join left to right; rows stay apart', () => {
    const lines = paddleLines([box('179', 400, 52), box('1x', 300, 50), box('41033', 100, 48), box('柯克蘭蘋果', 100, 10), box('', 600, 50)]);
    expect(lines.map((l) => l.text)).toEqual(['柯克蘭蘋果', '41033  1x  179']);
    expect(lines[1]!.bbox).toMatchObject({ x0: 100, y0: 48, y1: 72 });
    expect(lines[1]!.confidence).toBeCloseTo(90);
  });
  test('a tall handwritten mark between rows does not chain them, nor come between a description and its product line', () => {
    const lines = paddleLines([box('有機杏鮑菇', 100, 10), box('J', 500, 10, 70), box('98772  1x  155', 100, 50)]);
    expect(lines.map((l) => l.text)).toEqual(['有機杏鮑菇', '98772  1x  155  J']);
  });
  test('a tilted row stays one row though it rises more than half a text height across the receipt', () => {
    // From a curled photo (boxes as read): the product line climbs 34 px over the page, its description sits above.
    const b = (text: string, x0: number, x1: number, y0: number, y1: number): PaddleBox => ({ text, confidence: 0.95, x0, x1, y0, y1 });
    const lines = paddleLines([
      b('產銷履歷菠菜600G', 150, 480, 1585, 1630), b('85829', 107, 229, 1634, 1681), b('1x', 359, 417, 1626, 1673), b('79', 572, 626, 1622, 1665), b('79', 813, 865, 1617, 1656),
      b('松露菌菇雞胸肉', 151, 483, 1669, 1722), b('138420', 95, 240, 1722, 1761), b('1x', 354, 409, 1713, 1749), b('365', 544, 662, 1690, 1744), b('365 T', 794, 929, 1685, 1729),
      b('FOR #138420', 281, 577, 1779, 1834),
    ]);
    expect(lines.map((l) => l.text)).toEqual(['產銷履歷菠菜600G', '85829  1x  79  79', '松露菌菇雞胸肉', '138420  1x  365  365 T', 'FOR #138420']);
  });
});

describe('engines that read through pen marks', () => {
  test('one read per region, even with marks on the photo', async () => {
    const reads: number[] = [];
    const rgba = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300 * 4).fill(255) };
    const gray = page(400, 300);
    printRows(gray, 10, 390, 10, 6);
    rect(gray, 200, 230, 204, 290); // a pen stroke
    for (let i = 0; i < gray.data.length; i++) rgba.data.fill(gray.data[i]!, i * 4, i * 4 + 3);
    const engine = (readsThroughMarks: boolean): OcrEngine => ({
      readsThroughMarks,
      async lines() {
        reads[reads.length - 1]!++;
        return [];
      },
      async text() {
        return '';
      },
    });
    for (const through of [false, true]) {
      reads.push(0);
      await scanPhotos(engine(through), [rgba], { localize: false, flatten: false });
    }
    expect(reads).toEqual([2, 1]);
  });
});

describe('remembered reads across scans', () => {
  const rgbaOf = (gray: Gray) => {
    const data = new Uint8ClampedArray(gray.data.length * 4).fill(255);
    for (let i = 0; i < gray.data.length; i++) data.fill(gray.data[i]!, i * 4, i * 4 + 3);
    return { width: gray.width, height: gray.height, data };
  };
  const photo = () => {
    const g = page(400, 300);
    printRows(g, 10, 390, 10, 6);
    return rgbaOf(g);
  };
  test('a second scan of the same photo reads nothing again; photos are decoded when reached', async () => {
    let reads = 0;
    const engine: OcrEngine = { readsThroughMarks: true, lines: async () => (reads++, []), text: async () => (reads++, '') };
    const memo: OcrMemo = new Map();
    const decoded: number[] = [];
    const load = (i: number) => async () => (decoded.push(i), photo());
    await scanPhotos(memoEngine(engine, memo), [load(0)]);
    const first = reads;
    expect(first).toBeGreaterThan(0);
    await scanPhotos(memoEngine(engine, memo), [load(0), load(1)]);
    expect(reads).toBe(first); // photo 1 is the same picture: nothing new to read
    expect(decoded).toEqual([0, 0, 1]);
  });
  test('a retry reads through its own worker while an aborted read is still pending', async () => {
    const memo: OcrMemo = new Map();
    const controller = new AbortController();
    const previous = Promise.withResolvers<Awaited<ReturnType<OcrEngine['lines']>>>();
    const img = page(10, 10);
    const first = memoEngine({ lines: () => previous.promise, text: async () => '' }, memo, controller.signal);
    const abandoned = first.lines(img, 'auto');
    controller.abort();

    let reads = 0;
    const fresh = [{ text: 'Retry', confidence: 1, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } }];
    const retry = memoEngine({ lines: async () => { reads++; return fresh; }, text: async () => '' }, memo);
    expect(await retry.lines(img, 'auto')).toEqual(fresh);
    previous.resolve([]);
    await abandoned;
    expect(await retry.lines(img, 'auto')).toEqual(fresh);
    expect(reads).toBe(1);
  });

  test('failed reads, and reads during which the engine fell back, are not remembered', async () => {
    let n = 0, through = true;
    const engine: OcrEngine = {
      get readsThroughMarks() { return through; },
      lines: async () => {
        n++;
        if (n === 1) throw new Error('worker crashed');
        through = n === 2 ? false : through; // the second read falls back mid-way
        return [];
      },
      text: async () => '',
    };
    const memo: OcrMemo = new Map();
    const m = memoEngine(engine, memo);
    const img = page(10, 10);
    await expect(m.lines(img, 'block')).rejects.toThrow('crashed');
    await m.lines(img, 'block');
    await new Promise((r) => setTimeout(r));
    await m.lines(img, 'block');
    expect(n).toBe(3);
    await m.lines(img, 'block');
    expect(n).toBe(3);
  });
});

describe('a second receipt beside a recognised one', () => {
  test('print outside the found regions is reported, even when both receipts form one band', () => {
    const img = page(1200, 800, 90);
    rect(img, 60, 50, 560, 750, 240); // receipt with a readable header
    rect(img, 600, 60, 1120, 760, 240); // receipt right next to it, header unread
    printRows(img, 100, 520, 80, 16);
    printRows(img, 640, 1080, 90, 16);
    const left = { x0: 40, x1: 580, y0: 0, y1: 800 };
    const extra = uncoveredPrint(img, [left]);
    expect(extra).toHaveLength(1);
    expect(extra[0]!.x0).toBeGreaterThanOrEqual(580);
    expect(extra[0]!.x1).toBeGreaterThan(1050);
    expect(uncoveredPrint(img, [left, { x0: 580, x1: 1160, y0: 0, y1: 800 }])).toEqual([]);
  });
  test('such a region starts a receipt of its own, not a continuation of the one before', () => {
    const a = parseImage(toLines('台灣松阪豬肉\n47530 1x 1,211 1,211'), 0);
    const b = { ...parseImage(toLines('牛肉捲\n179556 1x 99 99'), 1), separate: true };
    expect(groupSegments([a, b])).toHaveLength(2);
    expect(groupSegments([a, { ...b, separate: false }])).toHaveLength(1);
  });
});
