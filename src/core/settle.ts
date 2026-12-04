// Rounding once at the end, balances and transfers for a whole session.
import { SETTLEMENT_QUANTUM } from './money.ts';
import { cmp, div, floor, frac, sub, sumFrac, type Frac } from './rational.ts';
import { computeOwed, receiptTotal, type Owed } from './session.ts';
import type { Money, Session } from './types.ts';

/**
 * Largest-remainder rounding of exact shares to multiples of `quantum`, so the
 * rounded values sum exactly to `total`. Ties: larger fraction first, then the
 * order of `order` (stable member order).
 */
export function roundShares(exact: Map<string, Frac>, total: Money, quantum: Money, order: readonly string[]): Map<string, Money> {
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
};

export function settleSession(session: Session): Settlement {
  const order = session.members.map((m) => m.personId);
  const owedDetail = computeOwed(session);
  const blockers = owedDetail.problems.map((p) => `${p.message} (${p.chargeableId})`);
  const paid = new Map<string, Money>(order.map((id) => [id, 0]));
  let total = 0;
  let wholeUnitsOnly = true;
  for (const r of session.receipts) {
    const t = receiptTotal(r);
    if (t === null) {
      blockers.push(`receipt ${r.id} has unknown amounts`);
      continue;
    }
    total += t;
    if (t % SETTLEMENT_QUANTUM) wholeUnitsOnly = false;
    if (t === 0 && !r.payment) continue; // nothing was paid (e.g. an empty receipt)
    if (!r.payment) {
      blockers.push(`receipt ${r.id} has no payer`);
    } else if (r.payment.kind === 'single') {
      if (!paid.has(r.payment.memberId)) blockers.push(`payer of receipt ${r.id} is not a member`);
      else paid.set(r.payment.memberId, paid.get(r.payment.memberId)! + t);
    } else {
      const sum = r.payment.parts.reduce((s, p) => s + p.amount, 0);
      if (sum !== t) blockers.push(`payments for receipt ${r.id} do not add up to its total`);
      for (const p of r.payment.parts) {
        if (!paid.has(p.memberId)) blockers.push(`payer of receipt ${r.id} is not a member`);
        else paid.set(p.memberId, paid.get(p.memberId)! + p.amount);
        if (p.amount % SETTLEMENT_QUANTUM) wholeUnitsOnly = false;
      }
    }
  }
  // Settle in whole NT$ when every total and payment allows it; otherwise in cents, consistently.
  const quantum = wholeUnitsOnly ? SETTLEMENT_QUANTUM : 1;
  const empty = { ok: false, blockers, total, quantum, owedExact: owedDetail.total, owed: new Map(), paid, balance: new Map(), transfers: [], owedDetail };
  if (blockers.length) return empty;
  if (cmp(sumFrac([...owedDetail.total.values()]), frac(total)) !== 0) return { ...empty, blockers: ['owed does not add up to the receipts total'] };

  const owed = roundShares(owedDetail.total, total, quantum, order);
  const balance = new Map(order.map((id) => [id, (paid.get(id) ?? 0) - (owed.get(id) ?? 0)]));
  const tx = transfers(balance, order);
  return { ok: true, blockers: [], total, quantum, owedExact: owedDetail.total, owed, paid, balance, transfers: tx, owedDetail };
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
