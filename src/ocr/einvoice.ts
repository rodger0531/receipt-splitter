// Taiwan e-invoice (電子發票證明聯) QR codes: the left code holds the invoice header and the first items, the right
// code (starting "**") the rest of the items. Pure: text in, invoice out.
//
// Left code: invoice number (10) · date, ROC year (7, YYYMMDD) · random code (4) · sales amount before tax (8, hex) ·
// total (8, hex) · buyer ID (8) · seller ID (8) · encrypted check (24), then ":"-separated: the business's own field ·
// items in the codes · items on the invoice · encoding (0 Big5, 1 UTF-8, 2 Base64) · name:quantity:unit price, repeated.

export type InvoiceEncoding = 'big5' | 'utf-8' | 'base64';
export type InvoiceItem = { name: string; quantity: number; unitPrice: number }; // NT$, as printed (may have decimals)

export type EInvoice = {
  number: string; // AB12345678
  date: string; // YYYY-MM-DD
  /** NT$, tax included. */
  total: number;
  sellerId: string;
  buyerId: string | null;
  items: InvoiceItem[];
  /** Every item of the invoice is listed, and they add up to the total. */
  complete: boolean;
  /** Where its codes are in the photo (centres; in pixels from decodeCodes, fractions of the photo from findInvoices), when known. */
  where?: { x: number; y: number }[];
};

const HEADER_RE = /^([A-Z]{2}\d{8})(\d{3})(\d{2})(\d{2})(\d{4})([0-9A-Fa-f]{8})([0-9A-Fa-f]{8})(\d{8})(\d{8})/;

/** A left code: starts with an invoice number and a date. */
export const isLeftCode = (text: string) => HEADER_RE.test(text);
/** A right code: the rest of the items. */
export const isRightCode = (text: string) => text.startsWith('**');

/** How the names are encoded (read from the left code's ASCII header), so the raw bytes can be decoded. */
export function invoiceEncoding(leftAscii: string): InvoiceEncoding {
  const flag = leftAscii.slice(77).split(':')[4];
  return flag === '0' ? 'big5' : flag === '2' ? 'base64' : 'utf-8';
}

/**
 * Parse decoded left (and, if found, right) code text. Null when the left code is not an e-invoice. Base64 item text
 * is decoded here (UTF-8); Big5 and UTF-8 must already be decoded from the code's bytes.
 */
export function parseInvoice(left: string, right: string | null = null): EInvoice | null {
  const m = HEADER_RE.exec(left);
  if (!m) return null;
  const [, number, rocYear, month, day, , , totalHex, buyer, seller] = m as unknown as string[];
  const year = Number(rocYear) + 1911;
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return null;
  const total = parseInt(totalHex!, 16);
  const fields = left.slice(77).split(':');
  // fields[0] is empty (the text after the check starts with ":").
  const listed = Number(fields[2]);
  const onInvoice = Number(fields[3]);
  const encoding = fields[4] === '2' ? 'base64' : null;
  // Each code's item text, without the colons at its ends: the left code may end with one and the right code start
  // with one (or neither), so joining must not leave an empty field between them.
  const trim = (t: string) => t.replace(/^:+|:+$/g, '');
  const pieces = [fields.slice(5).join(':'), right ? right.replace(/^\*\*/, '') : ''].map(trim);
  // Base64: each code's part is decoded on its own (each carries its own padding).
  const itemText = pieces
    .map((t) => (encoding === 'base64' ? trim(decodeBase64Utf8(t.replace(/:/g, ''))) : t))
    .filter(Boolean)
    .join(':');
  const parts = itemText.split(':');
  const items: InvoiceItem[] = [];
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const name = parts[i]!.trim();
    const quantity = Number(parts[i + 1]);
    const unitPrice = Number(parts[i + 2]);
    if (!name || !Number.isFinite(quantity) || !Number.isFinite(unitPrice) || quantity <= 0) continue;
    items.push({ name, quantity, unitPrice });
  }
  const sum = items.reduce((s, it) => s + it.quantity * it.unitPrice, 0);
  return {
    number: number!,
    date: `${year}-${month}-${day}`,
    total,
    sellerId: seller!,
    buyerId: buyer === '00000000' ? null : buyer!,
    items,
    complete: Number.isFinite(listed) && Number.isFinite(onInvoice) && items.length >= onInvoice && Math.abs(sum - total) < 1,
  };
}

function decodeBase64Utf8(b64: string): string {
  try {
    const bin = atob(b64.replace(/\s+/g, ''));
    return new TextDecoder('utf-8').decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return '';
  }
}

/** A code as found in a photo: its raw bytes, and where it sits (centre and width, in pixels), for pairing. */
export type FoundCode = { bytes: Uint8Array; x?: number; y?: number; size?: number };

/**
 * Decode codes found in one photo: each header as ASCII, then the whole as the invoice's encoding. A right code is
 * paired with the left code it sits beside (to its right, on the same row); without positions, a lone pair is paired.
 */
export function decodeCodes(found: readonly (FoundCode | Uint8Array)[]): EInvoice[] {
  const codes = found.map((c) => (c instanceof Uint8Array ? { bytes: c } : c));
  const ascii = (b: Uint8Array) => String.fromCharCode(...b);
  const lefts = codes.filter((c) => isLeftCode(ascii(c.bytes)));
  const rights = codes.filter((c) => isRightCode(ascii(c.bytes)));
  const used = new Set<FoundCode>();
  const partner = (l: FoundCode): FoundCode | null => {
    if (l.x === undefined || l.y === undefined) return lefts.length === 1 && rights.length === 1 ? rights[0]! : null;
    const near = rights
      .filter((r) => !used.has(r) && r.x !== undefined && r.y !== undefined && r.x > l.x! && Math.abs(r.y - l.y!) < (l.size ?? 0))
      .sort((a, b) => a.x! - b.x!);
    // A sideways photo stacks the two codes: with one pair in the photo, they still belong together.
    return near[0] ?? (lefts.length === 1 && rights.length === 1 ? rights[0]! : null);
  };
  // Left to right, so each left code takes the nearest free right code beside it.
  return [...lefts].sort((a, b) => (a.x ?? 0) - (b.x ?? 0)).flatMap((l) => {
    const enc = invoiceEncoding(ascii(l.bytes));
    const text = (bytes: Uint8Array) => (enc === 'base64' ? ascii(bytes) : new TextDecoder(enc).decode(bytes));
    const right = partner(l);
    if (right) used.add(right);
    const inv = parseInvoice(text(l.bytes), right ? text(right.bytes) : null);
    if (!inv) return [];
    const where = [l, right].flatMap((c) => (c && c.x !== undefined && c.y !== undefined ? [{ x: c.x, y: c.y }] : []));
    return [where.length ? { ...inv, where } : inv];
  });
}

/** jsQR's call shape (passed in, so this module stays free of the library, which loads only when a scan needs it). */
export type QrReader = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { inversionAttempts: 'dontInvert' },
) => { binaryData: number[]; location: Record<'topLeftCorner' | 'topRightCorner' | 'bottomLeftCorner' | 'bottomRightCorner', { x: number; y: number }> } | null;

/** An invoice has two codes; a photo may hold two invoices. */
const MAX_CODES = 4;

/**
 * Every invoice whose codes are in an RGBA image (blanked in place as they are found). Code centres come back as
 * fractions of the image, to compare with receipt regions found at another scale.
 */
export function invoicesInImage(read: QrReader, img: { data: Uint8ClampedArray; width: number; height: number }): EInvoice[] {
  const codes: FoundCode[] = [];
  for (let n = 0; n < MAX_CODES; n++) {
    const code = read(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (!code) break;
    // One code per call: note where it is (to pair left and right codes), blank it and look again.
    const l = code.location;
    const xs = [l.topLeftCorner.x, l.topRightCorner.x, l.bottomLeftCorner.x, l.bottomRightCorner.x];
    const ys = [l.topLeftCorner.y, l.topRightCorner.y, l.bottomLeftCorner.y, l.bottomRightCorner.y];
    const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
    codes.push({ bytes: Uint8Array.from(code.binaryData), x: mid(xs), y: mid(ys), size: Math.max(...xs) - Math.min(...xs) });
    const pad = (Math.max(...xs) - Math.min(...xs)) * 0.1;
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), x1 = Math.min(img.width, Math.ceil(Math.max(...xs) + pad));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad)), y1 = Math.min(img.height, Math.ceil(Math.max(...ys) + pad));
    for (let y = y0; y < y1; y++) img.data.fill(255, (y * img.width + x0) * 4, (y * img.width + x1) * 4);
  }
  return decodeCodes(codes).map((inv) => (inv.where ? { ...inv, where: inv.where.map((c) => ({ x: c.x / img.width, y: c.y / img.height })) } : inv));
}
