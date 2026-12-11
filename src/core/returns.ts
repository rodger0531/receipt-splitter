// Returns: refunds for lines of an earlier session, as a small session of their own. The original is never changed,
// so transfers already marked paid there stay paid; the return settles the refund between the same people.
import { allocate, allocationRatios, validateAllocation } from './allocation.ts';
import { newLine, newReceipt, newSession } from './factory.ts';
import { SETTLEMENT_QUANTUM } from './money.ts';
import { frac, mul } from './rational.ts';
import { chargeables } from './session.ts';
import { roundShares } from './settle.ts';
import type { Allocation, Money, Receipt, ReceiptLine, Session } from './types.ts';

/** One returned line: `amount` is the refund (positive), by default the line's net after its coupons. */
export type ReturnPick = { receiptId: string; lineId: string; amount: Money };

/** What can be returned: item lines of the original that cost something, with their net after coupons. */
export function returnableLines(s: Session): { receiptId: string; line: ReceiptLine; net: Money }[] {
  return s.receipts.flatMap((r) =>
    chargeables(r, s.defaultMemberId).flatMap((c) => {
      const line = r.lines.find((l) => l.id === c.id);
      return line?.kind === 'item' && c.net !== null && c.net > 0 ? [{ receiptId: r.id, line, net: c.net }] : [];
    }),
  );
}

/**
 * The original split, for a credit: sole, equal and shares as they were (the default member made explicit); a split
 * with fixed amounts becomes shares in the proportion each person paid (fixed amounts are not allowed on a credit).
 * Null when nobody was on the line, or the proportions cannot be written as whole-number weights.
 */
function refundAllocation(allocation: Allocation | null, net: Money): Allocation | null {
  if (allocation?.kind === 'shares' && allocation.quantity !== undefined) return { kind: 'shares', shares: allocation.shares };
  if (!allocation || allocation.kind !== 'fixed') return allocation;
  const parts = [...allocate(net, allocation)].filter(([, v]) => v.n > 0n);
  const lcm = parts.reduce((l, [, v]) => (l * v.d) / gcd(l, v.d), 1n);
  const weights = parts.map(([memberId, v]) => ({ memberId, weight: (v.n * lcm) / v.d }));
  const g = weights.reduce((x, w) => gcd(x, w.weight), 0n) || 1n;
  const shares = weights.map((w) => ({ memberId: w.memberId, weight: Number(w.weight / g) }));
  if (!shares.length || shares.some((s) => !Number.isSafeInteger(s.weight))) return null;
  return shares.length === 1 ? { kind: 'sole', memberId: shares[0]!.memberId } : { kind: 'shares', shares };
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

/**
 * Each person's part of a refund of `amount` on a line, given `before` refunded on it by earlier returns: what the
 * line's split gives them for everything refunded so far, rounded, less what it gave them for the earlier refunds.
 * Two NT$51 refunds of a NT$102 line split evenly then give back 26 + 25 and 25 + 26, not 26 to the same person
 * twice. As whole-number weights; null when the split cannot be used (or rounding would take money back from someone).
 */
function cumulativeRefund(allocation: Allocation, net: Money, before: Money, amount: Money, order: readonly string[]): Allocation | null {
  if (validateAllocation(allocation, net, order).length) return null;
  const ratios = allocationRatios(allocation, net);
  if (!ratios) return null;
  const quantum = before % SETTLEMENT_QUANTUM === 0 && amount % SETTLEMENT_QUANTUM === 0 ? SETTLEMENT_QUANTUM : 1;
  const rounded = (x: Money) => (x === 0 ? new Map<string, Money>() : roundShares(new Map([...ratios].map(([id, r]) => [id, mul(r, frac(x))])), x, quantum, order));
  const [was, now] = [rounded(before), rounded(before + amount)];
  const parts = order.map((memberId) => ({ memberId, weight: (now.get(memberId) ?? 0) - (was.get(memberId) ?? 0) })).filter((p) => p.weight !== 0);
  if (!parts.length || parts.some((p) => p.weight < 0)) return null;
  const g = parts.reduce((x, p) => Number(gcd(BigInt(x), BigInt(p.weight))), 0) || 1;
  const shares = parts.map((p) => ({ memberId: p.memberId, weight: p.weight / g }));
  return shares.length === 1 ? { kind: 'sole', memberId: shares[0]!.memberId } : { kind: 'shares', shares };
}

/**
 * A return session: the picked lines as credits split like the original, paid (as a refund) to `receiverId`.
 * `earlier`: returns already made from `original`, so each refund is rounded against what they gave back.
 */
export function buildReturnSession(original: Session, picks: readonly ReturnPick[], receiverId: string, opts: { name: string; date: string; earlier?: readonly Session[] }): Session {
  const done = returnedLines(original, opts.earlier ?? []);
  const order = original.members.map((m) => m.personId);
  // One refund receipt per original receipt, with its section and shop, so a food-court refund comes off food-court
  // spending (Insights) and each shop's refund off that shop.
  const receipts: Receipt[] = [];
  for (const r of original.receipts) {
    const lines: ReceiptLine[] = [];
    for (const p of picks.filter((x) => x.receiptId === r.id)) {
      const c = chargeables(r, original.defaultMemberId).find((x) => x.id === p.lineId);
      const line = r.lines.find((l) => l.id === p.lineId);
      if (!c || !line || p.amount <= 0) continue;
      const allocation = (c.allocation && c.net ? cumulativeRefund(c.allocation, c.net, done.get(line.id) ?? 0, p.amount, order) : null) ?? refundAllocation(c.allocation, c.net ?? p.amount);
      lines.push(
        newLine({
          description: line.description,
          sku: line.sku,
          quantity: null,
          amount: -p.amount,
          assignment: allocation ? { allocation, origin: 'manual' } : null,
          returnOf: { receiptId: r.id, lineId: line.id },
        }),
      );
    }
    if (!lines.length) continue;
    const total = lines.reduce((s, l) => s + l.amount!, 0);
    receipts.push(
      newReceipt({
        section: r.section,
        merchant: r.merchant,
        date: opts.date,
        lines,
        printedTotal: total,
        totalEvidence: [{ source: 'manual', value: total }],
        payment: { kind: 'single', memberId: receiverId },
        reviewed: true,
      }),
    );
  }
  return newSession({
    name: opts.name.slice(0, 80),
    date: opts.date,
    members: original.members,
    defaultMemberId: null,
    receipts,
    returnOf: { sessionId: original.id, name: original.name.slice(0, 80) },
  });
}

/**
 * Picks that cannot be refunded: an amount of zero or less, or more than the line still has after earlier returns.
 * Checked again when saving, against the returns saved by then (another tap or tab may have added one).
 */
export function invalidPicks(original: Session, returns: readonly Session[], picks: readonly ReturnPick[]): string[] {
  const net = new Map(returnableLines(original).map((l) => [l.line.id, l.net]));
  const done = returnedLines(original, returns);
  return picks.filter((p) => p.amount <= 0 || !net.has(p.lineId) || p.amount > net.get(p.lineId)! - (done.get(p.lineId) ?? 0)).map((p) => p.lineId);
}

/** Lines of `original` refunded by its returns (line id → refunded amount, positive). */
export function returnedLines(original: Session, sessions: readonly Session[]): Map<string, Money> {
  const out = new Map<string, Money>();
  for (const s of sessions) {
    if (s.returnOf?.sessionId !== original.id) continue;
    for (const r of s.receipts) for (const l of r.lines) if (l.returnOf && l.amount !== null) out.set(l.returnOf.lineId, (out.get(l.returnOf.lineId) ?? 0) - l.amount);
  }
  return out;
}
