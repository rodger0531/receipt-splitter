// What makes two receipt lines "the same item" across sessions: used by price history and suggested splits.
import type { Money, ReceiptLine } from './types.ts';

/** The product number when there is one; else the name, normalised (food-court lines have no number). Null for a line with neither. */
export function itemKey(line: Pick<ReceiptLine, 'sku' | 'description'>): string | null {
  if (line.sku?.trim()) return line.sku.trim();
  const name = line.description.trim().toLowerCase().replace(/\s+/g, ' ');
  return name ? `n:${name}` : null;
}

/** Price of one unit as printed (before coupons): the unit price, else amount ÷ quantity, else the amount. */
export function unitPriceOf(line: Pick<ReceiptLine, 'unitPrice' | 'amount' | 'quantity'>): Money | null {
  if (line.unitPrice !== null) return line.unitPrice;
  if (line.amount === null) return null;
  const q = line.quantity && line.quantity > 0 ? line.quantity : 1;
  return Math.round(line.amount / q);
}
