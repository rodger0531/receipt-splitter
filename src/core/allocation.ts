// Splitting one chargeable amount between members, exactly.
import type { Allocation, Money } from './types.ts';
import { add, div, frac, sub, sumFrac, ZERO, type Frac } from './rational.ts';

export type Shares = Map<string, Frac>;

export function allocationMembers(a: Allocation): string[] {
  switch (a.kind) {
    case 'sole':
      return [a.memberId];
    case 'equal':
      return a.memberIds;
    case 'shares':
      return a.shares.map((s) => s.memberId);
    case 'fixed':
      return [...a.fixed.map((f) => f.memberId), ...allocationMembers(a.remainder)];
  }
}

/** Problems that make an allocation unusable for this amount and member list. */
export function validateAllocation(a: Allocation, net: Money, memberIds: readonly string[], quantity?: number | null): string[] {
  const errors: string[] = [];
  const known = new Set(memberIds);
  for (const m of allocationMembers(a)) if (!known.has(m)) errors.push(`unknown member ${m}`);
  switch (a.kind) {
    case 'equal':
      if (a.memberIds.length === 0) errors.push('equal split needs at least one member');
      if (new Set(a.memberIds).size !== a.memberIds.length) errors.push('duplicate member');
      break;
    case 'shares':
      if (a.shares.length === 0) errors.push('shares need at least one member');
      if (a.shares.some((s) => !Number.isSafeInteger(s.weight) || s.weight <= 0)) errors.push('weights must be positive integers');
      if (new Set(a.shares.map((s) => s.memberId)).size !== a.shares.length) errors.push('duplicate member');
      if (a.quantity !== undefined && (a.shares.reduce((total, share) => total + share.weight, 0) !== a.quantity ||
        (quantity !== undefined && quantity !== a.quantity))) errors.push('unit counts must match the item quantity');
      break;
    case 'fixed': {
      if (net < 0) errors.push('fixed amounts are not allowed on a credit');
      if (a.fixed.some((f) => !Number.isSafeInteger(f.amount) || f.amount < 0)) errors.push('fixed amounts must be ≥ 0');
      const total = a.fixed.reduce((s, f) => s + f.amount, 0);
      if (total > net) errors.push('fixed amounts exceed the line amount');
      if (allocationMembers(a.remainder).length === 0) errors.push('remainder needs a member');
      errors.push(...validateAllocation(a.remainder, net - total, memberIds, null).filter((e) => !errors.includes(e)));
      break;
    }
    case 'sole':
      break;
  }
  return errors;
}

/** Exact share of `net` per member. Assumes validateAllocation passed. */
export function allocate(net: Money, a: Allocation): Shares {
  const out: Shares = new Map();
  const put = (m: string, v: Frac) => out.set(m, add(out.get(m) ?? ZERO, v));
  switch (a.kind) {
    case 'sole':
      put(a.memberId, frac(net));
      break;
    case 'equal':
      for (const m of a.memberIds) put(m, frac(net, a.memberIds.length));
      break;
    case 'shares': {
      const total = a.shares.reduce((s, x) => s + x.weight, 0);
      for (const s of a.shares) put(s.memberId, frac(BigInt(net) * BigInt(s.weight), total));
      break;
    }
    case 'fixed': {
      let rest = frac(net);
      for (const f of a.fixed) {
        put(f.memberId, frac(f.amount));
        rest = sub(rest, frac(f.amount));
      }
      // Remainder is an exact fraction only when net is; it always is (integer minor units).
      const remainder = allocate(Number(rest.n), a.remainder);
      for (const [m, v] of remainder) put(m, v);
      break;
    }
  }
  return out;
}

export const sharesTotal = (s: Shares): Frac => sumFrac([...s.values()]);

/**
 * Each member's exact fraction of the line, adding up to 1. Sole, equal and shares
 * splits do not depend on the amount; a fixed split does, so it needs a known, non-zero `net`
 * (null otherwise). Assumes validateAllocation passed.
 */
export function allocationRatios(a: Allocation, net: Money | null): Shares | null {
  if (a.kind !== 'fixed') return allocate(1, a);
  if (!net) return null;
  const out: Shares = new Map();
  for (const [m, v] of allocate(net, a)) out.set(m, div(v, frac(net)));
  return out;
}
