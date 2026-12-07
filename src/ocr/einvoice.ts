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
  let itemText = fields.slice(5).join(':') + (right ? `:${right.replace(/^\*\*/, '').replace(/^:/, '')}` : '');
  if (encoding === 'base64') itemText = decodeBase64Utf8(fields.slice(5).join('') + (right ? right.replace(/^\*\*/, '').replace(/:/g, '') : ''));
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

/** Decode a code's raw bytes: its header as ASCII, then the whole as the invoice's encoding. */
export function decodeCodes(codes: readonly Uint8Array[]): EInvoice[] {
  const ascii = (b: Uint8Array) => String.fromCharCode(...b);
  const lefts = codes.filter((b) => isLeftCode(ascii(b)));
  const rights = codes.filter((b) => isRightCode(ascii(b)));
  return lefts.flatMap((b, i) => {
    const enc = invoiceEncoding(ascii(b));
    const text = (bytes: Uint8Array) => (enc === 'base64' ? ascii(bytes) : new TextDecoder(enc).decode(bytes));
    // Codes come in pairs; with several invoices in one photo, pair them in the order found.
    const right = rights[i];
    const inv = parseInvoice(text(b), right ? text(right) : null);
    return inv ? [inv] : [];
  });
}
