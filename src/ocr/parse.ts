// Costco Taiwan receipt parser: OCR lines of ONE photo -> structured entries.
// Pure: no Node, DOM or network. Layout assumptions (Costco TW, 2026):
//
//   <description line>
//   <SKU> <qty>x <unit price> <extended amount>[-][T]
//   ***COUPON                         -> next entry is a coupon (credit)
//   取消                               -> next entry is a void (credit)
//   商品數小計 = N                     -> ignored
//   (T=含稅) / 總金額 / 聯名卡 / 找零   -> footer
//
// Every number is read twice (unit price and extended amount); disagreement is
// flagged, never silently resolved.

import type { BBox, Entry, EntryKind, Footer, Issue, OcrLine, ParsedImage } from './types.ts';

const HEADER_RE = /COSTCO|WHOLESALE|會員|店\s*#|^\s*SALE\s*$|[市縣]\s*\S{1,4}[區鄉鎮市]\s*\d{3}|[路街].{0,12}號|F[O0]{2,3}D[\W_]*C[O0]U?RT|PHARMAC/i;
const FOOD_COURT_RE = /F[O0]{2,3}D[\W_]*C[O0]U?R/i; // "FOOD _COURT", "F00D COUR"
const PHARMACY_RE = /PHARMAC|藥局/i;
const FOOTER_START_RE = /含稅|總金|金額|總額|\(T=|\(T\s*\S?\s*[含合食]/;
// "TOTAL" starts the footer only on a footer-shaped line ("TOTAL 3,798", "SUB TOTAL"), not inside a
// product name ("COLGATE TOTAL TOOTHPASTE").
const FOOTER_TOTAL_RE = /^[^A-Za-z\p{Script=Han}]*(?:SUB\s*)?TOTAL\b[^A-Za-z\p{Script=Han}]*$/iu;
const isFooterStart = (text: string) => FOOTER_START_RE.test(text) || FOOTER_TOTAL_RE.test(text);
const TOTAL_RE = /總金|金額|總額|TOTAL/i;
const CHANGE_RE = /找零|找|零|CHANGE/i;
const TENDER_RE = /卡|聯名|現金|CASH|禮券|信用|簽帳|支付|PAY/i;
const NOT_TENDER_RE = /卡號|數量|總計|載具|發票|GUI|註記|Parking|Station|scan/i;
const COUPON_COUNT_RE = /折價券數|券數量/;
const ITEM_COUNT_RE = /商品數總計|數總計/;
// "07/08/2026 20:47 872 11 709 1120": date (inverted), time, store, register, txn, operator.
const TIME_RE = /\d{1,2}:\d{2}\s+\d{3}\b|\d{3}\s+\d{1,3}\s+\d{3,4}\s+\d{4}\s*$/;
const VOID_RE = /取消|取[滴銷消悄削]|[收耴]消|^\W*VOID\W*$/i; // OCR variants of 取消
const COUPON_WORD_RE = /UP[O0]N|COUP|回饋|折價|折扣/i;
const SUBTOTAL_COUNT_RE = /商品數|小計/;
const JUNK_PUNCT_RE = /[“”"'‘’`~()[\]{}<>«»。、，；：:;!?_=*^\\/|「」『』]/g;
const LOW_CONFIDENCE = 40;

export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\t/g, ' ')
    .trimEnd();
}

/** "13,899" / "2.800" / "13, 899" -> "13899". Never joins across a period+space. */
export function joinThousands(s: string): string {
  let prev = '';
  let out = s;
  while (out !== prev) {
    prev = out;
    out = out.replace(/(\d)[.,](\d{3})(?!\d)/g, '$1$2').replace(/(\d),\s(\d{3})(?!\d)/g, '$1$2');
  }
  return out;
}

/** "2026/07/08", or "07/08/2026" as Costco TW prints it (MM/DD/YYYY) -> "2026-07-08". */
export function parseDate(text: string): string | null {
  const t = normalizeText(text);
  let y: string, m: string, d: string;
  const ymd = t.match(/(20\d{2})[/\-.](\d{1,2})[/\-.](\d{1,2})/);
  const mdy = t.match(/(\d{1,2})\/(\d{1,2})\/(20\d{2})/);
  if (ymd) [, y, m, d] = ymd as unknown as [string, string, string, string];
  else if (mdy) [, m, d, y] = mdy as unknown as [string, string, string, string];
  else return null;
  if (+m < 1 || +m > 12 || +d < 1 || +d > new Date(Date.UTC(+y, +m, 0)).getUTCDate()) return null; // no 30 February
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

/**
 * The date before the time on the store line ("12/01/2026 20:04 872 20 428 1186") is printed white on black, and its
 * slashes are often read as another character: "12/0172026", "1270172026", "07708Z2026". Taken only when complete
 * (a date cut at the edge of the black box, "270172026", could be any of several months).
 */
export function parseStoreLineDate(text: string): string | null {
  const m = normalizeText(text).match(/(?:^|[^\d])(\d{2})\S(\d{2})\S(20\d{2})[\s.]+\d{1,2}:\d{2}(?!\d)/);
  return m ? parseDate(`${m[1]}/${m[2]}/${m[3]}`) : null;
}

/** Characters that carry meaning in a description: CJK or Latin letters. */
function meaningfulCount(s: string): number {
  return (s.match(/[\p{Script=Han}A-Za-z]/gu) ?? []).length;
}

type Money = { value: number; negative: boolean; taxable: boolean };

/** Extract money tokens; ignores tokens with stray letters (e.g. "7WRY"). */
export function moneyTokens(s: string, opts: { loose?: boolean } = {}): Money[] {
  // Footer amounts may show "3. 798" (separator + space); item lines never join across a space.
  const joined = opts.loose ? joinThousands(s.replace(/(\d)[.,]\s(\d{3})(?!\d)/g, '$1$2')) : joinThousands(s);
  const tokens = joined
    .replace(/[^\x20-\x7e]/g, ' ') // CJK noise between numbers acts as a separator
    .replace(/(\d)[Il|)]T\b/g, '$1 T') // ")T" often read as "IT"
    .replace(JUNK_PUNCT_RE, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out: Money[] = [];
  for (const raw of tokens) {
    const t = raw.replace(/^[^0-9A-Za-z-]+|[^0-9A-Za-z-]+$/g, '');
    if (!t) continue;
    const last = out[out.length - 1];
    if (/^-T?$/i.test(t) && last) {
      last.negative = true;
      if (/T/i.test(t)) last.taxable = true;
      continue;
    }
    if (/^T$/i.test(t) && last) {
      last.taxable = true;
      continue;
    }
    const m = t.match(/^(-)?(\d{1,7})(-)?(T)?$/i);
    if (!m) continue;
    out.push({ value: Number(m[2]), negative: Boolean(m[1] || m[3]), taxable: Boolean(m[4]) });
  }
  return out;
}

export type NumericLine = {
  sku: string;
  quantity: number | null;
  quantityPrinted: boolean;
  unitPrice: number | null;
  amount: number | null;
  negative: boolean;
  taxable: boolean;
  extraTokens: number;
  skuUncertain: boolean;
};

/** Parse "<SKU> <qty>x <unit> <amount>[-][T]", tolerating OCR noise. */
// Letters OCR also reads for digits (S/5, O/0, l/1, B/8, g/9...): a token holding them is a misread number, not handwriting.
const DIGIT_LIKE_RE = /[SOQDIlLBZGgqoT|]/;

/**
 * Handwritten initials glued to a price ("279R+C279", "50R+C50T", "435R+C+", "R479"): split the
 * price out of the token. Only when the token is digits and letters alone, the letters do not look
 * like digits, and either they contain "+" (initials joined) or the price is printed elsewhere on the
 * line too; otherwise the token stays a misread and is ignored as before ("Ca90", "5S99").
 * A "T" right after the last price is the tax flag and stays attached.
 */
export function splitGluedHandwriting(rest: string): string {
  const printed = new Set(moneyTokens(rest).map((m) => m.value));
  return rest.replace(/[!-~]+/g, (raw) => {
    const tok = raw.replace(/^[^0-9A-Za-z+]+|[^0-9A-Za-z+]+$/g, ''); // "79R+J+(" → "79R+J+"
    if (/^-?\d+-?T?$/.test(tok) || !/\d/.test(tok) || !/[A-Za-z]/.test(tok)) return raw;
    const [, body = '', tax = '', tail = ''] = tok.match(/^(.*\d)(T?)(\D*)$/) ?? [];
    const parts = [...body.split(/(\d+)/), tail].filter(Boolean);
    const letters = parts.filter((p) => !/^\d/.test(p));
    const numbers = parts.filter((p) => /^\d/.test(p));
    // Initials joined by "+" are handwriting whatever the letters; a lone letter must not look like a digit.
    if (letters.some((l) => !/^[A-Za-z+]+$/.test(l) || (!l.includes('+') && DIGIT_LIKE_RE.test(l)))) return raw;
    if (numbers.some((n) => n.length < 2)) return raw;
    const joined = letters.some((l) => l.includes('+'));
    if (!joined && !numbers.every((n) => printed.has(Number(n)) || numbers.filter((o) => o === n).length > 1)) return raw;
    return numbers.join(' ') + tax;
  });
}

export function parseNumericLine(text: string): NumericLine | null {
  const s = joinThousands(normalizeText(text));
  const tokens = s.split(/\s+/).filter(Boolean);
  let skuIdx = -1;
  let skuUncertain = false;
  for (let i = 0; i < Math.min(tokens.length, 4); i++) {
    const tok = tokens[i]!;
    const cleaned = tok.replace(/^[^0-9]+|[^0-9]+$/g, '');
    if (/^\d{3,8}$/.test(cleaned) && /^[^\p{Script=Han}A-Za-z]*\d+[^\p{Script=Han}A-Za-z]*$/u.test(tok)) {
      skuIdx = i;
      break;
    }
    // "了36652", "還還777000", "151165全家": margin noise glued to the SKU (may hide a digit).
    if (/^[^\d\s]{1,3}\d{4,8}$/u.test(tok) || /^\d{5,8}[^\d\s]{1,3}$/u.test(tok)) {
      skuIdx = i;
      skuUncertain = true;
      break;
    }
    // Only short margin noise (e.g. "區", "|", "區2") may precede the SKU.
    if (/\d{2,}/.test(tok) || [...tok].length > 3) return null;
  }
  if (skuIdx < 0) return null;
  const sku = tokens[skuIdx]!.replace(/\D/g, '');
  let rest = tokens.slice(skuIdx + 1).join(' ');

  let quantity: number | null = null;
  let quantityPrinted = false;
  const qm = rest.match(/^[^\dlIiJ|\]!xX×]*([\dlIiJ|\]!]{0,3})\s*[xX×](?=[^A-Za-z]|$)/);
  if (qm) {
    const digits = qm[1]!.replace(/\D/g, '');
    quantity = digits ? Number(digits) : 1; // "lx", "]X" are OCR for "1x"
    quantityPrinted = true;
    rest = rest.slice(qm[0].length);
  }

  rest = splitGluedHandwriting(rest);
  let nums = moneyTokens(rest);
  if (nums.length === 0) return null;
  if (sku.length === 3 && !quantityPrinted) return null; // 3-digit SKUs (coupons) only with an explicit "1x"
  if (!quantityPrinted && nums.length >= 3 && nums[0]!.value >= 1 && nums[0]!.value <= 99 && !nums[0]!.negative) {
    quantity = nums[0]!.value; // "x" was lost but the digit survived
    quantityPrinted = true;
    nums = nums.slice(1);
  }

  // The amount is the last number, unless a later stray token (a "T" read as "1",
  // pen marks) follows a number that agrees with qty x unit price.
  let last = nums[nums.length - 1]!;
  if (nums.length >= 3) {
    const unit = nums[0]!.value;
    const agreeing = nums.slice(1).filter((n) => n.value === unit * (quantity ?? 1));
    if (agreeing.length && agreeing[agreeing.length - 1] !== last) {
      const keep = agreeing[agreeing.length - 1]!;
      keep.taxable ||= last.taxable || /^[1lI7]$/.test(String(last.value));
      keep.negative ||= last.negative;
      nums = nums.slice(0, nums.indexOf(keep) + 1);
      last = keep;
    }
  }
  // "13," at the end of the line: the number was cut (fold, pen stroke, photo edge).
  const truncated = /\d,\s*$/.test(rest.replace(/[^\x20-\x7e]/g, ' ').trimEnd());
  return {
    sku,
    quantity,
    quantityPrinted,
    unitPrice: nums.length >= 2 ? nums[0]!.value : null,
    amount: truncated ? null : last.value,
    negative: last.negative,
    taxable: nums.some((n) => n.taxable),
    extraTokens: Math.max(0, nums.length - 2),
    skuUncertain,
  };
}

/** The bare "***COUPON" line (OCR: "**#C0UPON", "立地二C0UPON", "UPON"), not "COUPON FOR #123". */
export function sectionFromHeader(lines: string[]): ParsedImage['section'] {
  const text = lines.map(normalizeText).join(' ');
  if (FOOD_COURT_RE.test(text)) return 'food_court';
  if (PHARMACY_RE.test(text)) return 'pharmacy';
  return null;
}

export function isCouponMarker(text: string): boolean {
  const t = normalizeText(text).replace(/[^A-Za-z0-9\p{Script=Han}]/gu, '');
  return /(UP[O0]N|C[O0]UP[O0]?N?)$/i.test(t) && t.length <= 11 && !/F[O0]R/i.test(t) && !/\d{2,}/.test(t) && !/回饋|折價|折扣/.test(t);
}

function cleanDescription(text: string): string {
  const segments = normalizeText(text)
    .split(/\s{2,}/)
    .map((seg) => seg.replace(/^[\s|\\「」『』。、“”"'`~()[\]{}<>!*_=;:,]+|[\s|\\「」『』。、“”"'`~()[\]{}<>!*_=;:,]+$/g, ''))
    .filter(Boolean);
  let best = '';
  for (const seg of segments) if (meaningfulCount(seg) > meaningfulCount(best)) best = seg;
  return maskLongDigits(best);
}

/** Membership / card numbers must never leave the parser. */
export function maskLongDigits(s: string): string {
  return s.replace(/\d{9,}/g, '•••');
}

function unionBBox(a: BBox | null, b: BBox | null): BBox | null {
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

function relatedSkuFrom(description: string): string | null {
  const m = description.match(/F[O0]R\s*#?\s*(\S+)/i) ?? description.match(/#\s*(\S+)/);
  if (!m) return null;
  const digits = m[1]!.replace(/\D/g, '');
  return digits.length >= 4 ? digits : null;
}

/**
 * The digits printed under the receipt barcode, 30 of them:
 * YYYYMMDD hhmmss <total, 10 digits> <register, 3> <transaction, 3>,
 * e.g. "202609072121320000003971008735". A plain-print source for the date and total.
 */
export function parseBarcodeDigits(text: string): { date: string; total: number | null } | null {
  const digits = normalizeText(text)
    .replace(/[OoQD]/g, '0').replace(/[Il|]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/B/g, '8')
    .replace(/\D/g, '');
  if (digits.length < 24 || digits.length > 32) return null;
  const date = parseDate(`${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`);
  if (!date || +digits.slice(8, 10) > 23 || +digits.slice(10, 12) > 59 || +digits.slice(12, 14) > 59) return null;
  // The total is only trusted when the digit count is exact (no dropped or extra digit) and
  // the zero-padded total field starts with zeros.
  const field = digits.slice(14, 24);
  const total = digits.length === 30 && /^000/.test(field) ? Number(field) : null;
  return { date, total };
}

type FooterState = { zone: 'before_total' | 'tender' | 'after' };

function parseFooterLine(text: string, line: OcrLine, footer: Footer, state: FooterState): void {
  const nums = moneyTokens(text, { loose: true });
  const value = nums.length ? nums[nums.length - 1]!.value : null;
  if (COUPON_COUNT_RE.test(text)) {
    if (value !== null) footer.couponCount = value;
    return;
  }
  if (ITEM_COUNT_RE.test(text)) {
    if (value !== null) footer.itemCount = value;
    return;
  }
  const barcode = parseBarcodeDigits(text);
  if (barcode) {
    footer.barcode ??= barcode;
    return;
  }
  const date = parseDate(text) ?? (TIME_RE.test(text) ? parseStoreLineDate(text) : null);
  if (date && !footer.date) footer.date = date;
  if (TIME_RE.test(text)) {
    footer.dateLine ??= line;
    return;
  }
  if (TOTAL_RE.test(text)) {
    footer.totalLine = line;
    state.zone = 'tender';
    // "4 941": the comma of the inverted total is often lost; the total line holds one amount.
    const spaced = text.match(/(\d{1,3})\s(\d{3})\D*$/);
    const value = spaced ? Number(spaced[1]! + spaced[2]!) : nums.length ? nums[nums.length - 1]!.value : null;
    if (value !== null) {
      footer.printedTotal = value;
      footer.totalSource = 'first_pass';
    }
  } else if (CHANGE_RE.test(text) && state.zone !== 'after') {
    if (value !== null) footer.change = value;
    state.zone = 'after';
  } else if (state.zone === 'tender' && TENDER_RE.test(text) && !NOT_TENDER_RE.test(text) && value !== null) {
    const label = text.replace(/[^\p{Script=Han}A-Za-z ]/gu, '').trim() || 'tender';
    footer.tenders.push({ label, amount: value });
  } else if (state.zone === 'tender' && value !== null && value > 0 && nums.length === 1 && !NOT_TENDER_RE.test(text)) {
    footer.unlabeledAmounts.push(value); // label unreadable: total or payment, used as a weak vote
  }
}

export function parseImage(lines: OcrLine[], imageIndex: number): ParsedImage {
  const entries: Entry[] = [];
  const warnings: string[] = [];
  const footer: Footer = {
    printedTotal: null, totalSource: null, rereadTotal: null, tenders: [], change: null, date: null,
    totalLine: null, dateLine: null, couponCount: null, itemCount: null, barcode: null, unlabeledAmounts: [],
  };
  const footerState: FooterState = { zone: 'before_total' };
  let section: ParsedImage['section'] = null;
  let hasHeader = false;
  let hasFooter = false;
  let inFooter = false;
  let pendingText: OcrLine[] = [];
  let pendingCoupon = false;
  let pendingVoid = false;
  let n = 0;

  for (const line of lines) {
    const text = normalizeText(line.text);
    if (!text.trim()) continue;
    if (entries.length === 0 && HEADER_RE.test(text)) {
      hasHeader = true;
      if (FOOD_COURT_RE.test(text)) section = 'food_court';
      else if (PHARMACY_RE.test(text)) section = 'pharmacy';
    }
    if (inFooter) {
      parseFooterLine(text, line, footer, footerState);
      continue;
    }
    if (isFooterStart(text) && !parseNumericLine(text)) {
      inFooter = hasFooter = true;
      footerState.zone = 'tender';
      parseFooterLine(text, line, footer, footerState);
      continue;
    }
    if (VOID_RE.test(text) && meaningfulCount(text) <= 4) {
      pendingVoid = true;
      continue;
    }
    if (isCouponMarker(text)) {
      pendingCoupon = true; // the "***COUPON" line
      continue;
    }
    if (SUBTOTAL_COUNT_RE.test(text)) continue;

    const num = parseNumericLine(text);
    if (!num) {
      pendingText.push(line);
      continue;
    }

    // Description: the last meaningful text line since the previous entry.
    let descLine: OcrLine | null = null;
    for (let i = pendingText.length - 1; i >= 0; i--) {
      const candidate = pendingText[i]!;
      if (meaningfulCount(candidate.text) >= 2 && !HEADER_RE.test(candidate.text)) {
        descLine = candidate;
        break;
      }
    }
    const description = descLine ? cleanDescription(descLine.text) : '';
    const issues: Issue[] = [];
    if (!description) issues.push(entries.length === 0 && imageIndex > 0 ? 'edge_partial' : 'description_missing');

    let kind: EntryKind = 'item';
    if (pendingVoid) kind = 'void';
    else if (pendingCoupon || COUPON_WORD_RE.test(description)) kind = 'coupon';
    else if (num.negative) kind = 'coupon'; // a printed credit that is not a void is a coupon

    // Resolve quantity / unit / amount using the two printed readings.
    const { unitPrice } = num;
    let { quantity, amount } = num;
    const altAmounts: number[] = [];
    if (!num.quantityPrinted) {
      if (amount !== null && unitPrice) {
        if (amount % unitPrice === 0) quantity = amount / unitPrice;
        issues.push('quantity_inferred');
      }
    }
    if (unitPrice === null) {
      issues.push('unit_price_missing');
      // "133616 2x 50": with a printed quantity above 1, the one number read may be the unit price.
      if (num.quantityPrinted && quantity !== null && quantity > 1 && amount !== null) altAmounts.push(amount * quantity);
    } else if (amount !== null && quantity !== null && unitPrice * quantity !== amount) {
      const q = amount / unitPrice;
      if (Number.isInteger(q) && q >= 1 && q <= 99) {
        quantity = q;
        issues.push('quantity_inferred');
      } else {
        // Columns disagree. The extended amount column stays primary (it is
        // what the total is built from); qty x unit price is offered as the
        // alternative. The user decides; reconciliation may suggest one.
        const expected = unitPrice * quantity;
        // A reading that is the tail of qty x unit ("19" for 419) was cut on the left: prefer qty x unit.
        if (String(expected).endsWith(String(amount)) && String(amount).length < String(expected).length) {
          altAmounts.push(amount);
          amount = expected;
        } else {
          altAmounts.push(expected);
        }
        issues.push('amount_mismatch');
      }
    } else if (amount !== null && quantity === null) {
      issues.push('amount_mismatch'); // amount is not a whole multiple of the unit price
    } else if (amount === null && quantity !== null) {
      amount = unitPrice * quantity;
      issues.push('amount_from_unit_price');
    }
    if (amount === null) issues.push('amount_missing');

    const credit = kind !== 'item';
    let signed = amount;
    if (signed !== null && credit) {
      if (!num.negative) issues.push('sign_inferred');
      signed = -Math.abs(signed);
    }
    const signedAlts = altAmounts.map((a) => (credit ? -Math.abs(a) : a));

    if (num.skuUncertain) issues.push('sku_uncertain');
    const confidence = Math.min(line.confidence, descLine?.confidence ?? line.confidence);
    // Low engine confidence only matters when the two printed readings could not confirm each other.
    const crossChecked = unitPrice !== null && amount !== null && quantity !== null && unitPrice * quantity === Math.abs(amount) && !altAmounts.length;
    if (confidence < LOW_CONFIDENCE && !crossChecked) issues.push('low_confidence');

    const needsReview =
      issues.some((i) =>
        ['amount_mismatch', 'amount_from_unit_price', 'amount_missing', 'unit_price_missing', 'low_confidence', 'edge_partial'].includes(i),
      );

    entries.push({
      id: `s${imageIndex}-e${n++}`,
      kind,
      description,
      sku: num.sku,
      quantity,
      unitPrice,
      amount: signed,
      altAmounts: signedAlts,
      taxable: num.taxable,
      relatedSku: kind === 'coupon' ? relatedSkuFrom(description) : null,
      relatedEntryId: null,
      sourceImageIndex: line.imageIndex,
      bbox: unionBBox(descLine?.bbox ?? null, line.bbox),
      confidence: Math.round(confidence),
      descriptionConfidence: Math.round(descLine?.confidence ?? 0),
      issues,
      needsReview,
      rawLines: [descLine?.text ?? '', line.text].filter(Boolean).map(maskLongDigits),
    });
    pendingText = [];
    pendingCoupon = false;
    pendingVoid = false;
  }

  if (pendingCoupon || pendingVoid) {
    warnings.push(`Photo ${imageIndex + 1} ends with a ${pendingVoid ? '取消' : 'COUPON'} marker; the next photo should overlap it.`);
  }
  return { imageIndex, photoIndex: lines[0]?.imageIndex ?? imageIndex, section, hasHeader, hasFooter, entries, footer, warnings };
}
