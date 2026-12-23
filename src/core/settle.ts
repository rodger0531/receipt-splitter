// Rounding once at the end, balances and transfers for a whole session.
import { SETTLEMENT_QUANTUM } from './money.ts';
import { cmp, div, floor, frac, sub, sumFrac, type Frac } from './rational.ts';
import { computeOwed, receiptStatus, type Owed } from './session.ts';
import type { Money, Session } from './types.ts';

/**
 * Largest-remainder rounding of exact shares to multiples of `quantum`, so the
 * rounded values sum exactly to `total`. Ties: larger fraction first, then the
 * order of `order` (stable member order).
 */
export function roundShares(exact: Map<string, Frac>, total: Money, quantum: Money, order: readonly string[]): Map<string, Money> {
  // A refund rounds as the mirror of the purchase it reverses: a full return gives each person back exactly what the
  // same split charged them (NT$101 between two is 51 + 50 both ways), not the other way round.
  if (total < 0) {
    const flipped = roundShares(new Map([...exact].map(([id, v]) => [id, { n: -v.n, d: v.d }])), -total, quantum, order);
    return new Map([...flipped].map(([id, v]) => [id, v === 0 ? 0 : -v]));
  }
  const ids = order.filter((id) => exact.has(id));
  const q = frac(quantum);
  const units = total / quantum;
  if (!Number.isInteger(units)) throw new RangeError('total is not a multiple of the quantum');
  const base = new Map<string, bigint>();
  const rem: { id: string; r: Frac; idx: number }[] = [];
  ids.forEach((id, idx) => {
    const x = div(exact.get(id)!, q);
    const f = floor(x);
    base.set(id, f);
    rem.push({ id, r: sub(x, frac(f)), idx });
  });
  let left = BigInt(units) - [...base.values()].reduce((s, v) => s + v, 0n);
  rem.sort((a, b) => cmp(b.r, a.r) || a.idx - b.idx);
  for (const { id } of rem) {
    if (left <= 0n) break;
    base.set(id, base.get(id)! + 1n);
    left--;
  }
  return new Map([...base].map(([id, v]) => [id, Number(v) * quantum]));
}

export type Transfer = { from: string; to: string; amount: Money };

/** Match debtors to creditors in member order until every balance is zero. */
export function transfers(balance: Map<string, Money>, order: readonly string[]): Transfer[] {
  const debtors = order.filter((id) => (balance.get(id) ?? 0) < 0).map((id) => ({ id, left: -balance.get(id)! }));
  const creditors = order.filter((id) => (balance.get(id) ?? 0) > 0).map((id) => ({ id, left: balance.get(id)! }));
  const out: Transfer[] = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const d = debtors[i]!, c = creditors[j]!;
    const amount = Math.min(d.left, c.left);
    if (amount > 0) out.push({ from: d.id, to: c.id, amount });
    d.left -= amount;
    c.left -= amount;
    if (d.left === 0) i++;
    if (c.left === 0) j++;
  }
  return out;
}

export type Settlement = {
  ok: boolean;
  blockers: string[];
  total: Money;
  quantum: Money;
  owedExact: Map<string, Frac>;
  owed: Map<string, Money>;
  paid: Map<string, Money>;
  balance: Map<string, Money>;
  transfers: Transfer[];
  owedDetail: Owed;
  /** Per-receipt reasons settlement is blocked, for the UI to offer the right fix. */
  receiptIssues: ReceiptIssue[];
};

export type ReceiptIssue = { receiptId: string; kind: 'unknown_amounts' | 'total_mismatch' | 'unconfirmed_lines' | 'no_payer' | 'payer_unconfirmed' | 'payer_not_member' | 'split_mismatch'; count?: number };

/** Preview only valid assigned amounts while a receipt or payment is incomplete. */
export function assignmentPreview(session: Session) {
  const st = settleSession(session);
  const invalid = new Set(st.owedDetail.problems
    .filter((p) => p.message !== 'unknown amount' && p.message !== 'unassigned')
    .map((p) => p.chargeableId));
  if (st.ok) return { owed: st.owed, invalid };
  const sum = sumFrac([...st.owedExact.values()]);
  const total = Number(sum.n / sum.d);
  const owed = roundShares(st.owedExact, total, total % st.quantum ? 1 : st.quantum, session.members.map((m) => m.personId));
  return { owed, invalid };
}

export function settleSession(session: Session): Settlement {
  const order = session.members.map((m) => m.personId);
  const owedDetail = computeOwed(session);
  const blockers = owedDetail.problems.map((p) => `${p.message} (${p.chargeableId})`);
  // A member listed twice (an old or hand-edited backup) would be charged twice and shown twice.
  const duplicate = order.find((pid, i) => order.indexOf(pid) !== i);
  if (duplicate) blockers.push(`member ${session.members.find((m) => m.personId === duplicate)?.name ?? duplicate} is listed twice`);
  // A receipt saved twice (an older version allowed a double tap) would be charged and paid twice: the balance
  // check cannot see it, since both sides double.
  const receiptIds = session.receipts.map((r) => r.id);
  const twice = receiptIds.find((rid, i) => receiptIds.indexOf(rid) !== i);
  if (twice) blockers.push(`receipt ${twice} is listed twice`);
  const paid = new Map<string, Money>(order.map((id) => [id, 0]));
  let total = 0;
  let wholeUnitsOnly = true;
  const receiptIssues: ReceiptIssue[] = [];
  const issue = (receiptId: string, kind: ReceiptIssue['kind'], count?: number) => {
    receiptIssues.push({ receiptId, kind, count });
    blockers.push(`receipt ${receiptId}: ${kind}${count ? ` (${count})` : ''}`);
  };
  for (const r of session.receipts) {
    const status = receiptStatus(r);
    const t = status.computedTotal;
    if (t === null) {
      issue(r.id, 'unknown_amounts', status.unknownLines.length);
      continue;
    }
    // Never share transfers built on a receipt that disagrees with its printed total,
    // or on OCR readings nobody has confirmed (they can move money between people).
    if (status.state === 'mismatch') issue(r.id, 'total_mismatch');
    if (status.unconfirmedLines.length) issue(r.id, 'unconfirmed_lines', status.unconfirmedLines.length);
    total += t;
    if (t % SETTLEMENT_QUANTUM) wholeUnitsOnly = false;
    if (t === 0 && !r.payment) continue; // nothing was paid (e.g. an empty receipt)
    if (!r.payment) {
      issue(r.id, 'no_payer');
    } else if (r.paymentAuto) {
      issue(r.id, 'payer_unconfirmed'); // pre-filled from last time: someone must confirm who paid this trip
    } else if (r.payment.kind === 'single') {
      if (!paid.has(r.payment.memberId)) issue(r.id, 'payer_not_member');
      else paid.set(r.payment.memberId, paid.get(r.payment.memberId)! + t);
    } else {
      const sum = r.payment.parts.reduce((s, p) => s + p.amount, 0);
      if (sum !== t) issue(r.id, 'split_mismatch');
      if (r.payment.parts.some((p) => !paid.has(p.memberId))) issue(r.id, 'payer_not_member');
      for (const p of r.payment.parts) {
        if (paid.has(p.memberId)) paid.set(p.memberId, paid.get(p.memberId)! + p.amount);
        if (p.amount % SETTLEMENT_QUANTUM) wholeUnitsOnly = false;
      }
    }
  }
  // Settle in whole NT$ when every total and payment allows it; otherwise in cents, consistently.
  const quantum = wholeUnitsOnly ? SETTLEMENT_QUANTUM : 1;
  const empty = { ok: false, blockers, total, quantum, owedExact: owedDetail.total, owed: new Map(), paid, balance: new Map(), transfers: [], owedDetail, receiptIssues };
  if (blockers.length) return empty;
  if (cmp(sumFrac([...owedDetail.total.values()]), frac(total)) !== 0) return { ...empty, blockers: ['owed does not add up to the receipts total'] };

  const owed = roundShares(owedDetail.total, total, quantum, order);
  const balance = new Map(order.map((id) => [id, (paid.get(id) ?? 0) - (owed.get(id) ?? 0)]));
  const tx = transfers(balance, order);
  return { ok: true, blockers: [], total, quantum, owedExact: owedDetail.total, owed, paid, balance, transfers: tx, owedDetail, receiptIssues };
}

/** Invariants every settlement must satisfy (used by tests and as a runtime guard). */
export function checkSettlement(s: Settlement): string[] {
  if (!s.ok) return [];
  const errors: string[] = [];
  const sum = (m: Map<string, Money>) => [...m.values()].reduce((a, b) => a + b, 0);
  if (sum(s.owed) !== s.total) errors.push('rounded owed != total');
  if (sum(s.paid) !== s.total) errors.push('paid != total');
  if (s.transfers.some((t) => t.amount <= 0)) errors.push('non-positive transfer');
  const after = new Map(s.balance);
  for (const t of s.transfers) {
    after.set(t.from, after.get(t.from)! + t.amount);
    after.set(t.to, after.get(t.to)! - t.amount);
  }
  if ([...after.values()].some((v) => v !== 0)) errors.push('transfers do not clear balances');
  return errors;
}
