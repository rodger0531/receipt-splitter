// Spending over time: what each person's share came to per month, and where it was spent.
import { sessionDay } from './factory.ts';
import type { SessionOverview } from './overview.ts';
import { toNumber } from './rational.ts';
import { settleSession } from './settle.ts';
import type { Money, Receipt, Session } from './types.ts';

/** YYYY-MM of a session: its date, else the day it was made. */
export const monthOf = (s: Session): string => sessionDay(s).slice(0, 7);

/** Where a receipt was spent: a Costco section, or the merchant for anything else ("manual" when nobody named it). */
export type Place = { kind: 'section'; section: Receipt['section'] } | { kind: 'merchant'; name: string };

function placeOf(r: Receipt): Place {
  const shop = r.merchant.trim();
  if (r.section !== 'manual' || !shop) return { kind: 'section', section: r.section };
  return /costco/i.test(shop) ? { kind: 'section', section: 'main' } : { kind: 'merchant', name: shop };
}
const placeKey = (p: Place) => (p.kind === 'section' ? `section:${p.section}` : `merchant:${p.name}`);

export type MonthSpending = {
  month: string;
  total: Money;
  /** Each person's share (rounded as settled), largest first. Returns count as negative. */
  people: { personId: string; amount: Money }[];
  places: { place: Place; amount: Money }[];
  sessions: number;
  /** Sessions of this month that cannot settle yet (not counted). */
  unsettled: number;
};

/**
 * One month: only sessions that settle are counted (their shares are final). `monthOfSession`: the month a session
 * counts in; Insights passes the one stored in its overview, so a change of time zone never moves an undated trip
 * between the month it was loaded for and the month it is counted in.
 */
export function monthlySpending(sessions: readonly Session[], month: string, monthOfSession: (s: Session) => string = monthOf): MonthSpending {
  const people = new Map<string, Money>();
  const places = new Map<string, { place: Place; amount: number }>();
  let total = 0;
  let counted = 0;
  let unsettled = 0;
  for (const s of sessions) {
    if (monthOfSession(s) !== month || !s.receipts.length) continue;
    const st = settleSession(s);
    if (!st.ok) {
      unsettled++;
      continue;
    }
    counted++;
    total += st.total;
    for (const [pid, v] of st.owed) people.set(pid, (people.get(pid) ?? 0) + v);
    for (const r of s.receipts) {
      const exact = st.owedDetail.perReceipt.get(r.id);
      const amount = exact ? [...exact.values()].reduce((sum, v) => sum + toNumber(v), 0) : 0;
      const place = placeOf(r);
      const k = placeKey(place);
      places.set(k, { place, amount: (places.get(k)?.amount ?? 0) + amount });
    }
  }
  const largest = <T extends { amount: number }>(a: T, b: T) => b.amount - a.amount;
  return {
    month,
    total,
    people: [...people].map(([personId, amount]) => ({ personId, amount })).filter((p) => p.amount !== 0).sort(largest),
    // Receipt amounts are exact fractions (a third of NT$100): kept to the cent, like the month's total.
    places: [...places.values()].map((p) => ({ place: p.place, amount: Math.round(p.amount) })).filter((p) => p.amount !== 0).sort(largest),
    sessions: counted,
    unsettled,
  };
}

/** Months with at least one session that has receipts, newest first (from the sessions' overviews). */
export function monthsWithData(overviews: readonly Pick<SessionOverview, 'month' | 'receipts'>[]): string[] {
  return [...new Set(overviews.filter((o) => o.receipts > 0).map((o) => o.month))].sort().reverse();
}

/** The month `n` months after `month` (before, for negative `n`). */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The `n` months ending with `month` (oldest first), e.g. for a trend. */
export function monthsEnding(month: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => shiftMonth(month, i - (n - 1)));
}
