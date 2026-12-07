// E-invoice QR codes found in the scanned photos, put to use: a check on a Costco receipt's total and date, or, on a
// photo with no Costco receipt (another shop), the receipt itself.
import { newLine, newReceipt } from '../core/factory.ts';
import { MINOR_PER_UNIT } from '../core/money.ts';
import type { Receipt, ReceiptLine } from '../core/types.ts';
import type { EInvoice } from './einvoice.ts';
import type { ScanResult } from './pipeline.ts';

const minor = (ntd: number) => Math.round(ntd * MINOR_PER_UNIT);

export type InvoiceLabels = {
  /** Merchant name for another shop's invoice (only its tax ID is in the code). */
  merchant: (sellerId: string) => string;
  /** The line for items the code does not list. */
  unlisted: string;
};

/** A receipt built from an invoice's codes: its items, and one line to check for anything they leave out. */
export function invoiceToReceipt(inv: EInvoice, photoId: string, labels: InvoiceLabels): Receipt {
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
    lines.push(newLine({ description: labels.unlisted, amount: rest, review: { flagged: true, issues: ['qr_partial'], confirmed: false, alternatives: [] } }));
  }
  return newReceipt({
    section: 'manual',
    merchant: labels.merchant(inv.sellerId).slice(0, 60),
    date: inv.date,
    lines,
    printedTotal: minor(inv.total),
    totalEvidence: [{ source: 'einvoice', value: minor(inv.total) }],
    photos: [{ photoId, region: null }],
  });
}

/** Add the invoice's total and date to a scanned receipt: a missing total or date is filled in, a different one is flagged. */
export function attachInvoice(r: Receipt, inv: EInvoice): void {
  const total = minor(inv.total);
  if (r.printedTotal === null) r.printedTotal = total;
  r.date ??= inv.date;
  if (r.printedTotal === total) r.totalEvidence = [...r.totalEvidence.filter((e) => e.source !== 'einvoice'), { source: 'einvoice', value: total }];
  else r.warnings = [...r.warnings, `The e-invoice QR code gives a total of NT$${inv.total}, but the receipt reads NT$${r.printedTotal / MINOR_PER_UNIT}. Check the total.`];
}

/**
 * Put the invoices found in each photo to use. `receipts` are the scan's receipts, in the same order as
 * `scan.receipts`. A photo that is part of a Costco receipt (read with its header) gives that receipt its invoice: the
 * one whose total matches, or its only receipt. A photo without one is another shop's invoice: what OCR made of that
 * photo alone is replaced by the receipt the codes describe.
 */
export function applyInvoices(scan: ScanResult, receipts: Receipt[], invoices: { photo: number; invoice: EInvoice }[], photoIds: string[], labels: InvoiceLabels): Receipt[] {
  let out = [...receipts];
  for (const { photo, invoice } of invoices) {
    const onPhoto = scan.receipts.map((x, i) => ({ x, r: receipts[i]! })).filter(({ x }) => x.photoIndexes.includes(photo));
    const costco = onPhoto.filter(({ x }) => scan.segments.some((s) => x.photoIndexes.includes(s.photo) && (s.region.anchored || s.parsed.hasHeader)));
    if (costco.length) {
      const total = minor(invoice.total);
      const target = costco.find(({ r }) => r.printedTotal === total) ?? (costco.length === 1 ? costco[0] : undefined);
      if (target) attachInvoice(target.r, invoice);
      continue;
    }
    // Another shop: drop what was read from this photo alone, and use the codes.
    const only = new Set(onPhoto.filter(({ x }) => x.photoIndexes.every((p) => p === photo)).map(({ r }) => r));
    out = [...out.filter((r) => !only.has(r)), invoiceToReceipt(invoice, photoIds[photo] ?? '', labels)];
  }
  return out;
}
