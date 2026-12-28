// What makes two receipt lines "the same item" across sessions: used by price history and suggested splits.
import type { Money, ReceiptLine } from './types.ts';

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** A line's note that it stands for whatever the receipt does not list (or for a whole bill), not for one item. */
export const isRest = (issue: string): boolean => issue === 'rest' || issue === 'qr_partial';

/**
 * The product number when there is one (Costco's are its own); else the shop and the name, normalised, so 鮮奶 at
 * 全聯 is never compared with 鮮奶 at Costco (food-court, manual and invoice-QR lines have no number). Null for a
 * line with neither, and for one that stands for the rest of a receipt.
 */
export function itemKey(line: Pick<ReceiptLine, 'sku' | 'description'> & Partial<Pick<ReceiptLine, 'review'>>, merchant: string): string | null {
  if (line.review?.issues.some(isRest)) return null;
  if (line.sku?.trim()) return line.sku.trim();
  const name = norm(line.description);
  return name ? `n:${norm(merchant) || 'costco'}:${name}` : null;
}

/** Price of one unit as printed (before coupons): the unit price, else amount ÷ quantity, else the amount. */
export function unitPriceOf(line: Pick<ReceiptLine, 'unitPrice' | 'amount' | 'quantity'>): Money | null {
  if (line.unitPrice !== null) return line.unitPrice;
  if (line.amount === null) return null;
  const q = line.quantity && line.quantity > 0 ? line.quantity : 1;
  return Math.round(line.amount / q);
}
