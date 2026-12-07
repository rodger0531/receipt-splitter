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
      if (l.kind !== 'item' || l.amount === null || l.amount <= 0) continue;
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

/** Items whose latest price differs from the price on the trip before; most recent first. */
export function priceChanges(records: readonly PriceRecord[]): PriceChange[] {
  const byKey = new Map<string, PriceRecord[]>();
  for (const r of records) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  const out: PriceChange[] = [];
  for (const list of byKey.values()) {
    const sorted = [...list].sort(newestFirst);
    const latest = sorted[0]!;
    const previous = sorted.find((r) => r.date < latest.date);
    if (previous && previous.unitPrice !== latest.unitPrice) out.push({ latest, previous, change: latest.unitPrice - previous.unitPrice });
  }
  return out.sort((a, b) => newestFirst(a.latest, b.latest));
}

/** Every price of one item, newest first, one per day (the last line read that day). */
export function priceHistory(records: readonly PriceRecord[], key: string): PriceRecord[] {
  const seen = new Set<string>();
  return records
    .filter((r) => r.key === key)
    .sort(newestFirst)
    .filter((r) => !seen.has(r.date) && !!seen.add(r.date));
}
