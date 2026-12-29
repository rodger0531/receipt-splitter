import { itemKey } from './items.ts';
import { receiptTotal } from './session.ts';
import type { Receipt, Session } from './types.ts';

export type DuplicateMatch = { tripId: string; receiptId: string; name: string; date: string };
const normalized = (merchant: string) => merchant.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');

function signature(receipt: Receipt): Map<string, number> {
  const items = new Map<string, number>();
  for (const line of receipt.lines) {
    if (line.kind !== 'item' || line.amount === null) continue;
    const key = itemKey(line, '');
    if (!key) continue;
    const token = JSON.stringify([key, line.amount, line.quantity]);
    items.set(token, (items.get(token) ?? 0) + 1);
  }
  return items;
}

export function likelyReceiptDuplicate(receipt: Receipt, sessions: readonly Session[], currentId: string): DuplicateMatch | undefined {
  const date = receipt.date;
  const total = receipt.printedTotal ?? receiptTotal(receipt);
  const shop = normalized(receipt.merchant);
  const items = signature(receipt);
  let best: DuplicateMatch | undefined;
  let confidence = 0;
  for (const session of sessions) {
    if (session.returnOf) continue;
    for (const previous of session.receipts) {
      const match = { tripId: session.id, receiptId: previous.id, name: session.name || previous.merchant, date: previous.date ?? session.date ?? '' };
      // The same invoice in this trip is refused when saving (acceptReceipts), so there is nothing to ask.
      if (receipt.invoiceNumber && receipt.invoiceNumber === previous.invoiceNumber) return session.id === currentId ? undefined : match;
      if (!date || total === null || total <= 0 || !items.size || previous.date !== date || (previous.printedTotal ?? receiptTotal(previous)) !== total ||
        // (One typed by hand may not say its shop: then the rest decides.)
        (receipt.sellerId && previous.sellerId ? receipt.sellerId !== previous.sellerId : !shop || (previous.merchant && shop !== normalized(previous.merchant)))) continue;
      const prior = signature(previous);
      let overlap = 0;
      for (const [token, count] of items) overlap += Math.min(count, prior.get(token) ?? 0);
      const count = (tokens: Map<string, number>) => [...tokens.values()].reduce((sum, n) => sum + n, 0);
      const score = overlap / Math.max(count(items), count(prior));
      if (score >= 0.8 && score > confidence) {
        best = match;
        confidence = score;
      }
    }
  }
  return best;
}
