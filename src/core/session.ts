// Deriving what each receipt charges, how it reconciles, and who owes what.
import { allocate, validateAllocation, type Shares } from './allocation.ts';
import { add, ZERO, type Frac } from './rational.ts';
import type { Allocation, Money, Receipt, ReceiptLine, Session } from './types.ts';

/** Something that gets split: an item with its linked credits, an unlinked credit, or an adjustment. */
export type Chargeable = {
  receiptId: string;
  id: string; // item line id or adjustment id
  label: string;
  quantity?: number;
  lineIds: string[]; // the item plus credits applied to it
  net: Money | null; // null when any part is unknown
  allocation: Allocation | null; // effective (manual, or the session default member)
  origin: 'manual' | 'default' | 'unassigned';
};

export const isCredit = (l: ReceiptLine) => l.kind !== 'item';

/** Credits whose appliesTo points at an existing item of the same receipt. */
function linkedCredits(receipt: Receipt): Map<string, ReceiptLine[]> {
  const items = new Set(receipt.lines.filter((l) => l.kind === 'item').map((l) => l.id));
  const map = new Map<string, ReceiptLine[]>();
  for (const l of receipt.lines) {
    if (isCredit(l) && l.appliesTo && items.has(l.appliesTo)) map.set(l.appliesTo, [...(map.get(l.appliesTo) ?? []), l]);
  }
  return map;
}

export function effectiveAllocation(assignment: { allocation: Allocation } | null, defaultMemberId: string | null): Pick<Chargeable, 'allocation' | 'origin'> {
  if (assignment) return { allocation: assignment.allocation, origin: 'manual' };
  if (defaultMemberId) return { allocation: { kind: 'sole', memberId: defaultMemberId }, origin: 'default' };
  return { allocation: null, origin: 'unassigned' };
}

export function chargeables(receipt: Receipt, defaultMemberId: string | null): Chargeable[] {
  const linked = linkedCredits(receipt);
  const linkedIds = new Set([...linked.values()].flat().map((l) => l.id));
  const out: Chargeable[] = [];
  for (const l of receipt.lines) {
    if (l.kind !== 'item' && linkedIds.has(l.id)) continue; // folded into its item
    const parts = [l, ...(linked.get(l.id) ?? [])];
    const net = parts.some((p) => p.amount === null) ? null : parts.reduce((s, p) => s + p.amount!, 0);
    out.push({ receiptId: receipt.id, id: l.id, label: l.description, ...(l.kind === 'item' && l.quantity && l.quantity > 1 ? { quantity: l.quantity } : {}), lineIds: parts.map((p) => p.id), net, ...effectiveAllocation(l.assignment, defaultMemberId) });
  }
  for (const a of receipt.adjustments) {
    out.push({ receiptId: receipt.id, id: a.id, label: a.label, lineIds: [], net: a.amount, ...effectiveAllocation(a.assignment, defaultMemberId) });
  }
  return out;
}

export type ReceiptStatus = {
  computedTotal: Money | null;
  printedTotal: Money | null;
  difference: Money | null; // computed - printed
  state: 'matched' | 'mismatch' | 'unverified' | 'incomplete';
  unknownLines: string[];
  unconfirmedLines: string[];
  canMarkReviewed: boolean;
};

export function receiptStatus(r: Receipt): ReceiptStatus {
  const unknownLines = r.lines.filter((l) => l.amount === null).map((l) => l.id);
  const unconfirmedLines = r.lines.filter((l) => l.review.flagged && !l.review.confirmed).map((l) => l.id);
  const computedTotal = unknownLines.length ? null : r.lines.reduce((s, l) => s + l.amount!, 0) + r.adjustments.reduce((s, a) => s + a.amount, 0);
  const difference = computedTotal !== null && r.printedTotal !== null ? computedTotal - r.printedTotal : null;
  const state = computedTotal === null ? 'incomplete' : r.printedTotal === null ? 'unverified' : difference === 0 ? 'matched' : 'mismatch';
  return {
    computedTotal,
    printedTotal: r.printedTotal,
    difference,
    state,
    unknownLines,
    unconfirmedLines,
    canMarkReviewed: state !== 'incomplete' && state !== 'mismatch' && unconfirmedLines.length === 0,
  };
}

/** Nothing entered yet: a manual receipt just made. */
export const isBlank = (r: Receipt): boolean => r.lines.length === 0 && r.adjustments.length === 0;

/** Sharing a settlement, or marking it paid, stands by its receipts: those that add up count as reviewed (their prices are kept). */
export function confirmReceipts(s: Session): void {
  for (const r of s.receipts) if (!isBlank(r) && receiptStatus(r).canMarkReviewed) r.reviewed = true;
}

/** The one thing to do next on a receipt, in order of what blocks it most. Null once reviewed (unless it no longer adds up). */
export type ReviewAction =
  | { kind: 'empty' }
  | { kind: 'unknown'; lineId: string; count: number }
  | { kind: 'check'; lineId: string; count: number; suspect: { lineId: string; amount: number } | null }
  /** `suspect`: a line whose alternative reading closes the difference exactly. */
  | { kind: 'difference'; difference: number; suspect: { lineId: string; amount: number } | null }
  | { kind: 'payer' }
  | { kind: 'done' };

export function nextReviewAction(r: Receipt, lineOrder: readonly string[] = r.lines.map((l) => l.id)): ReviewAction | null {
  if (isBlank(r) && r.printedTotal === null) return { kind: 'empty' };
  const st = receiptStatus(r);
  // Reviewed and still sound: nothing to do. A receipt marked reviewed that no longer adds up (an old backup) still says what to fix.
  if (r.reviewed && st.canMarkReviewed) return null;
  const first = (ids: string[]) => lineOrder.find((id) => ids.includes(id)) ?? ids[0]!;
  if (st.unknownLines.length) return { kind: 'unknown', lineId: first(st.unknownLines), count: st.unknownLines.length };
  // A line whose other reading closes the difference exactly (unconfirmed lines first).
  let suspect: { lineId: string; amount: number } | null = null;
  if (st.state === 'mismatch' && st.difference !== null) {
    const fix = -st.difference;
    const candidates = [...r.lines].sort((a, b) => Number(st.unconfirmedLines.includes(b.id)) - Number(st.unconfirmedLines.includes(a.id)));
    for (const l of candidates) {
      const amount = l.amount === null ? undefined : l.review.alternatives.find((alt) => alt - l.amount! === fix);
      if (amount !== undefined) {
        suspect = { lineId: l.id, amount };
        break;
      }
    }
  }
  if (st.unconfirmedLines.length) return { kind: 'check', lineId: suspect?.lineId ?? first(st.unconfirmedLines), count: st.unconfirmedLines.length, suspect };
  if (st.state === 'mismatch' && st.difference !== null) return { kind: 'difference', difference: st.difference, suspect };
  if (!r.payment || r.paymentAuto) return { kind: 'payer' };
  return { kind: 'done' };
}

export type Owed = {
  total: Map<string, Frac>; // exact, per member, whole session
  perReceipt: Map<string, Map<string, Frac>>;
  perChargeable: Map<string, Shares>;
  problems: { chargeableId: string; receiptId: string; message: string }[];
};

/** Exact owed amounts. Problems (unknown amount, unassigned, invalid allocation) block settlement. */
export function computeOwed(session: Session): Owed {
  const memberIds = session.members.map((m) => m.personId);
  const total = new Map<string, Frac>(memberIds.map((m) => [m, ZERO]));
  const perReceipt = new Map<string, Map<string, Frac>>();
  const perChargeable = new Map<string, Shares>();
  const problems: Owed['problems'] = [];
  for (const r of session.receipts) {
    const rMap = new Map<string, Frac>(memberIds.map((m) => [m, ZERO]));
    perReceipt.set(r.id, rMap);
    for (const c of chargeables(r, session.defaultMemberId)) {
      if (c.net === null) {
        problems.push({ chargeableId: c.id, receiptId: r.id, message: 'unknown amount' });
        continue;
      }
      if (c.net === 0) continue; // e.g. an item and its void: nothing to split
      if (!c.allocation) {
        problems.push({ chargeableId: c.id, receiptId: r.id, message: 'unassigned' });
        continue;
      }
      const errors = validateAllocation(c.allocation, c.net, memberIds, c.quantity ?? null);
      if (errors.length) {
        problems.push({ chargeableId: c.id, receiptId: r.id, message: errors.join('; ') });
        continue;
      }
      const shares = allocate(c.net, c.allocation);
      perChargeable.set(c.id, shares);
      for (const [m, v] of shares) {
        total.set(m, add(total.get(m) ?? ZERO, v));
        rMap.set(m, add(rMap.get(m) ?? ZERO, v));
      }
    }
  }
  return { total, perReceipt, perChargeable, problems };
}

/** Receipt total used for settlement: the sum of its lines (equals the printed total once reviewed). */
export function receiptTotal(r: Receipt): Money | null {
  return receiptStatus(r).computedTotal;
}

/**
 * A name for a session from its receipts: the shops (as each receipt names its merchant) and the day of the first
 * dated receipt, "盛禾商行 11/30", "Costco、盛禾商行 12/01", "Costco +2 12/01". Null without receipts.
 */
export function suggestedSessionName(s: Pick<Session, 'receipts' | 'date'>): string | null {
  if (!s.receipts.length) return null;
  const shops = [...new Set(s.receipts.map((r) => r.merchant.trim()).filter(Boolean))];
  const day = s.receipts.find((r) => r.date)?.date ?? s.date;
  const who = shops.length <= 2 ? shops.join('、') : `${shops[0]} +${shops.length - 1}`;
  return `${who}${day ? ` ${day.slice(5).replace('-', '/')}` : ''}`.trim().slice(0, 80) || null;
}

/** What the session's receipts add up to; null while any amount is unknown. */
export function sessionTotal(s: Session): number | null {
  let total = 0;
  for (const r of s.receipts) {
    const t = receiptStatus(r).computedTotal;
    if (t === null) return null;
    total += t;
  }
  return total;
}
