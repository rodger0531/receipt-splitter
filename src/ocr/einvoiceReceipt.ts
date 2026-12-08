// E-invoice QR codes found in the scanned photos, put to use: a check on a Costco receipt's total and date, or, on a
// photo with no Costco receipt (another shop), the receipt itself.
import { newLine, newReceipt } from '../core/factory.ts';
import { MINOR_PER_UNIT } from '../core/money.ts';
import { receiptStatus } from '../core/session.ts';
import type { Receipt, ReceiptLine } from '../core/types.ts';
import { INVOICE_TITLE_RE, type EInvoice } from './einvoice.ts';
import type { Region, ScanResult } from './pipeline.ts';

const minor = (ntd: number) => Math.round(ntd * MINOR_PER_UNIT);

export type InvoiceLabels = {
  /** Merchant name for another shop's invoice (only its tax ID is in the code). */
  merchant: (sellerId: string) => string;
  /** The line for items the code does not list (the total is more than its items). */
  unlisted: string;
  /** The line for a discount the code does not list (the total is less than its items). */
  discount: string;
  /** The name someone gave this seller's shop before (by tax ID), which wins over what the scan read. */
  knownName?: (sellerId: string) => string | undefined;
};

/** A receipt built from an invoice's codes: its items, and one line to check for anything they leave out. */
export function invoiceToReceipt(inv: EInvoice, photoId: string, labels: InvoiceLabels, storeName?: string): Receipt {
  const lines: ReceiptLine[] = inv.items.map((it) => {
    const whole = Number.isInteger(it.quantity);
    return newLine({
      description: it.name.slice(0, 200),
      quantity: whole ? it.quantity : null,
      unitPrice: whole ? minor(it.unitPrice) : null,
      amount: minor(it.quantity * it.unitPrice),
    });
  });
  const rest = minor(inv.total) - lines.reduce((s, l) => s + l.amount!, 0);
  if (rest !== 0) {
    lines.push(newLine({ description: rest < 0 ? labels.discount : labels.unlisted, amount: rest, review: { flagged: true, issues: ['qr_partial'], confirmed: false, alternatives: [] } }));
  }
  return newReceipt({
    section: 'manual',
    // The name someone gave this shop before, else the one printed above the invoice title (when it was read), else
    // its tax ID (all the codes carry).
    merchant: (labels.knownName?.(inv.sellerId) || storeName || labels.merchant(inv.sellerId)).slice(0, 60),
    sellerId: inv.sellerId,
    date: inv.date,
    lines,
    printedTotal: minor(inv.total),
    totalEvidence: [{ source: 'einvoice', value: minor(inv.total) }],
    photos: [{ photoId, region: null }],
    invoiceNumber: inv.number,
  });
}

/**
 * Add the invoice's total and date to a scanned receipt. The code is the invoice itself, so its total wins: a missing
 * total is filled in, and a different reading is replaced (with a warning naming both). Lines that added up to the
 * misread total then no longer match, so the receipt asks to be checked instead of going straight to Assign.
 */
export function attachInvoice(r: Receipt, inv: EInvoice): void {
  const total = minor(inv.total);
  r.date ??= inv.date;
  if (r.printedTotal !== null && r.printedTotal !== total) {
    r.warnings = [...r.warnings, `The e-invoice QR code gives a total of NT$${inv.total}; the receipt was read as NT$${r.printedTotal / MINOR_PER_UNIT}. The QR total is used: check the lines.`];
    r.totalEvidence = []; // those readings agreed with the replaced total
  }
  r.printedTotal = total;
  r.totalEvidence = [...r.totalEvidence.filter((e) => e.source !== 'einvoice'), { source: 'einvoice', value: total }];
  r.invoiceNumber = inv.number;
}

/**
 * A receipt whose own total is settled without the code: its lines add up to it and two independent readings (the
 * total box, the barcode digits, payment less change) agree. A QR code with another total then belongs to something
 * else in the photo (another shop's invoice beside it), not to this receipt.
 */
function totalIsCertain(r: Receipt): boolean {
  return receiptStatus(r).state === 'matched' && new Set(r.totalEvidence.map((e) => e.source)).size >= 2;
}

/** Printed in a Costco receipt's header (as read by the layout pass). */
const COSTCO_RE = /costco|好市多|wholesale/i;

/**
 * A photo whose text need not be read: it holds one invoice whose QR codes list every item and add up to its total,
 * every receipt region the layout pass found in it is that invoice (holds one of its codes; the two codes side by
 * side often make a print column each), none with a Costco header, and one of them is headed by the e-invoice title.
 * Its OCR would only be replaced by the codes (see applyInvoices). Anything less certain is read as usual: another
 * region, a Costco header, a partial item list, or no title at the top, which may be a Costco receipt whose header
 * the layout pass missed, with its invoice (and codes) printed at the bottom of the same column. `size`: the image
 * the regions are in.
 */
export function onlyAnInvoice(invoices: readonly EInvoice[], regions: readonly Region[], size: { width: number; height: number }): boolean {
  const inv = invoices[0];
  if (invoices.length !== 1 || !inv!.complete || regions.some((r) => COSTCO_RE.test(r.headerText.join(' ')))) return false;
  if (!regions.some((r) => INVOICE_TITLE_RE.test(r.headerText.join('')))) return false;
  if (!inv!.where?.length) return regions.length === 1; // where the codes are is unknown: only a photo with one region
  const holdsCode = (r: Region) => inv!.where!.some((c) => c.x * size.width >= r.x0 && c.x * size.width <= r.x1 && c.y * size.height >= r.y0 && c.y * size.height <= r.y1);
  return regions.every(holdsCode);
}

/**
 * Whether a scan may skip a photo's text read: only in a scan of that one photo. With several photos, a photo may be
 * the bottom of a long receipt that starts in another (its header there): skipped, the receipt would lose its lower
 * half and the codes would add the same items again as a receipt of their own.
 */
export function skipTextRead(photosInScan: number, invoices: readonly EInvoice[], regions: readonly Region[], size: { width: number; height: number }): boolean {
  return photosInScan === 1 && onlyAnInvoice(invoices, regions, size);
}

/**
 * Whether what OCR read is a Costco receipt: its header names Costco, or most of its items carry Costco item numbers.
 * Not "a header was found": a shop's address alone looks like a receipt header to the layout pass.
 */
function looksLikeCostco(scan: ScanResult, x: ScanResult['receipts'][number], r: Receipt): boolean {
  if (scan.segments.some((s) => x.photoIndexes.includes(s.photo) && COSTCO_RE.test(s.region.headerText.join(' ')))) return true;
  const items = r.lines.filter((l) => l.kind === 'item');
  return items.length > 0 && items.filter((l) => l.sku).length / items.length >= 0.5;
}

/**
 * Put the invoices found in each photo to use. `receipts` are the scan's receipts, in the same order as
 * `scan.receipts`. A photo holding a Costco receipt gives it its invoice: the receipt whose total matches, else its
 * only one. A photo without one is another shop's invoice: what OCR made of that photo alone is replaced by the
 * receipt the codes describe (its items, and its seller).
 */
export function applyInvoices(scan: ScanResult, receipts: Receipt[], invoices: { photo: number; invoice: EInvoice }[], photoIds: string[], labels: InvoiceLabels): Receipt[] {
  let out = [...receipts];
  const seen = new Set<string>();
  for (const { photo, invoice } of invoices) {
    // The same invoice in two photos (taken twice, or overlapping photos of a long receipt) is one purchase.
    if (seen.has(invoice.number)) continue;
    seen.add(invoice.number);
    const onPhoto = scan.receipts.map((x, i) => ({ x, r: receipts[i]! })).filter(({ x }) => x.photoIndexes.includes(photo));
    const costco = onPhoto.filter(({ x, r }) => looksLikeCostco(scan, x, r));
    const total = minor(invoice.total);
    const target = costco.find(({ r }) => r.printedTotal === total || receiptStatus(r).computedTotal === total) ?? (costco.length === 1 && !totalIsCertain(costco[0]!.r) ? costco[0] : undefined);
    if (target) {
      attachInvoice(target.r, invoice);
      continue;
    }
    // Another shop's invoice: what was read from this photo alone, other than Costco receipts, is replaced by the codes.
    const only = new Set(onPhoto.filter(({ x, r }) => !costco.some((c) => c.r === r) && x.photoIndexes.every((p) => p === photo)).map(({ r }) => r));
    const store = scan.stores?.find((s) => s.photo === photo && invoice.where?.some((c) => c.x >= s.x0 && c.x <= s.x1 && c.y >= s.y0 && c.y <= s.y1));
    out = [...out.filter((r) => !only.has(r)), invoiceToReceipt(invoice, photoIds[photo] ?? '', labels, store?.name)];
  }
  return out;
}
