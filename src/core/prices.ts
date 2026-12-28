// Price history: what each item cost on each trip, kept by item (product number, or name without one).
import { sessionDay } from './factory.ts';
import { itemKey, unitPriceOf } from './items.ts';
import { chargeables, receiptStatus } from './session.ts';
import type { Money, Session } from './types.ts';

export type PriceRecord = {
  id: string; // receiptId:lineId
  key: string; // itemKey
  sku: string | null;
  description: string;
  date: string; // YYYY-MM-DD
  /** One unit as printed, before coupons. */
  unitPrice: Money;
  quantity: number;
  /** What the line came to after its linked coupons and voids. */
  net: Money;
  sessionId: string;
  receiptId: string;
};

/** A line's note that it stands for whatever the receipt does not list (or for all of it), not for one item with a price. */
export const isRest = (issue: string): boolean => issue === 'rest' || issue === 'qr_partial';

/**
 * One record per item line of every receipt that is reviewed and still adds up (its numbers are trusted).
 * Returns are not prices: a return session gives none.
 */
export function priceRecords(s: Session): PriceRecord[] {
  if (s.returnOf) return [];
  const out: PriceRecord[] = [];
  for (const r of s.receipts) {
    if (!r.reviewed || !receiptStatus(r).canMarkReviewed) continue;
    const date = r.date ?? sessionDay(s);
    const net = new Map(chargeables(r, null).map((c) => [c.id, c.net]));
    for (const l of r.lines) {
      if (l.kind !== 'item' || l.amount === null || l.amount <= 0 || l.review.issues.some(isRest)) continue;
      const key = itemKey(l, r.merchant);
      const unitPrice = unitPriceOf(l);
      if (!key || unitPrice === null) continue;
      out.push({
        id: `${r.id}:${l.id}`,
        key,
        sku: l.sku,
        description: l.description,
        date,
        unitPrice,
        quantity: l.quantity && l.quantity > 0 ? l.quantity : 1,
        net: net.get(l.id) ?? l.amount,
        sessionId: s.id,
        receiptId: r.id,
      });
    }
  }
  return out;
}

const newestFirst = (a: PriceRecord, b: PriceRecord) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id);

/** The most recent price of `key` from a day before `before` (another trip). */
export function previousPrice(records: readonly PriceRecord[], key: string, before: string): PriceRecord | null {
  return records.filter((r) => r.key === key && r.date < before).sort(newestFirst)[0] ?? null;
}

export type PriceChange = { latest: PriceRecord; previous: PriceRecord; change: Money };

/** One price per day and item, newest first. Keep the last line read on each day. */
export function priceInsights(records: readonly PriceRecord[]) {
  const histories = new Map<string, PriceRecord[]>();
  for (const record of records) {
    const list = histories.get(record.key);
    if (list) list.push(record);
    else histories.set(record.key, [record]);
  }
  const changes: PriceChange[] = [];
  for (const [key, list] of histories) {
    const daily = list.sort(newestFirst).filter((r, i) => r.date !== list[i - 1]?.date);
    histories.set(key, daily);
    const [latest, previous] = daily;
    if (latest && previous && previous.unitPrice !== latest.unitPrice) {
      changes.push({ latest, previous, change: latest.unitPrice - previous.unitPrice });
    }
  }
  changes.sort((a, b) => newestFirst(a.latest, b.latest));
  return { histories, changes };
}
