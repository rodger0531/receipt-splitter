// Returns: refunds for lines of an earlier session, as a small session of their own. The original is never changed,
// so transfers already marked paid there stay paid; the return settles the refund between the same people.
import { allocate } from './allocation.ts';
import { newLine, newReceipt, newSession } from './factory.ts';
import { chargeables } from './session.ts';
import type { Allocation, Money, ReceiptLine, Session } from './types.ts';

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

/** A return session: the picked lines as credits split like the original, paid (as a refund) to `receiverId`. */
export function buildReturnSession(original: Session, picks: readonly ReturnPick[], receiverId: string, opts: { name: string; date: string }): Session {
  const lines: ReceiptLine[] = [];
  let merchant = 'Costco';
  for (const p of picks) {
    const r = original.receipts.find((x) => x.id === p.receiptId);
    const c = r && chargeables(r, original.defaultMemberId).find((x) => x.id === p.lineId);
    const line = r?.lines.find((l) => l.id === p.lineId);
    if (!r || !c || !line || p.amount <= 0) continue;
    merchant = r.merchant;
    const allocation = refundAllocation(c.allocation, c.net ?? p.amount);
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
  const total = lines.reduce((s, l) => s + l.amount!, 0);
  const receipt = newReceipt({
    section: 'manual',
    merchant,
    date: opts.date,
    lines,
    printedTotal: total,
    totalEvidence: [{ source: 'manual', value: total }],
    payment: { kind: 'single', memberId: receiverId },
    reviewed: true,
  });
  return newSession({
    name: opts.name.slice(0, 80),
    date: opts.date,
    members: original.members,
    defaultMemberId: null,
    receipts: [receipt],
    returnOf: { sessionId: original.id, name: original.name.slice(0, 80) },
  });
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
