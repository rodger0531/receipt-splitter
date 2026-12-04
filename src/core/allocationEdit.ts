// UI-level allocation edits (chip taps) and short descriptions. Pure.
import { allocationMembers } from './allocation.ts';
import { formatMoney } from './money.ts';
import type { Allocation, Member, RemainderAllocation } from './types.ts';

const fromList = (ids: string[]): Allocation | null => (ids.length === 0 ? null : ids.length === 1 ? { kind: 'sole', memberId: ids[0]! } : { kind: 'equal', memberIds: ids });

/**
 * Tap on a member chip: none → sole; sole X + tap Y → equal X,Y; tapping an
 * included member removes them. Custom splits collapse to an equal split of
 * their members first. Member order follows the session.
 */
export function toggleMember(a: Allocation | null, memberId: string, order: readonly string[]): Allocation | null {
  const current = a ? allocationMembers(a) : [];
  const set = new Set(current);
  if (set.has(memberId)) set.delete(memberId);
  else set.add(memberId);
  return fromList(order.filter((id) => set.has(id)));
}

export const everyone = (order: readonly string[]): Allocation | null => fromList([...order]);

export function describeAllocation(a: Allocation, members: readonly Member[]): string {
  const ini = (id: string) => members.find((m) => m.personId === id)?.initials ?? '?';
  const rest = (r: RemainderAllocation): string => (r.kind === 'sole' ? ini(r.memberId) : r.kind === 'equal' ? r.memberIds.map(ini).join('+') : r.shares.map((s) => `${ini(s.memberId)} ${s.weight}`).join(' : '));
  if (a.kind === 'fixed') return `${a.fixed.map((f) => `${ini(f.memberId)} ${formatMoney(f.amount)}`).join(', ')} + ${rest(a.remainder)}`;
  return rest(a);
}

/** Percentages (up to one decimal) → integer weights. Null unless they sum to exactly 100. */
export function percentToShares(pcts: { memberId: string; percent: number }[]): RemainderAllocation | null {
  const tenths = pcts.filter((p) => p.percent > 0).map((p) => ({ memberId: p.memberId, weight: Math.round(p.percent * 10) }));
  if (tenths.reduce((s, p) => s + p.weight, 0) !== 1000 || tenths.some((p) => Math.abs(p.weight / 10 - pcts.find((x) => x.memberId === p.memberId)!.percent) > 1e-9)) return null;
  return tenths.length === 1 ? { kind: 'sole', memberId: tenths[0]!.memberId } : { kind: 'shares', shares: tenths };
}
