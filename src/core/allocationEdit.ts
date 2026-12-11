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

/** True when every session member is on the allocation (whatever its kind). */
export function hasEveryone(a: Allocation | null, order: readonly string[]): boolean {
  if (!a || order.length === 0) return false;
  const set = new Set(allocationMembers(a));
  return order.every((id) => set.has(id));
}

/** True when 全 would throw away a custom split: everyone is on it, but not as a plain equal split. */
export const clearsCustomSplit = (a: Allocation | null, order: readonly string[]): boolean => hasEveryone(a, order) && (a!.kind === 'shares' || a!.kind === 'fixed');

/** Tap on 全: everyone already on the line → nobody; otherwise an equal split between everyone. */
export const toggleEveryone = (a: Allocation | null, order: readonly string[]): Allocation | null => (hasEveryone(a, order) ? null : everyone(order));

export function describeAllocation(a: Allocation, members: readonly Member[]): string {
  const ini = (id: string) => members.find((m) => m.personId === id)?.initials ?? '?';
  const rest = (r: RemainderAllocation): string => (r.kind === 'sole' ? ini(r.memberId) : r.kind === 'equal' ? r.memberIds.map(ini).join('+') : r.shares.map((s) => `${ini(s.memberId)} ${s.weight}`).join(' : '));
  if (a.kind === 'fixed') return `${a.fixed.map((f) => `${ini(f.memberId)} ${formatMoney(f.amount)}`).join(', ')} + ${rest(a.remainder)}`;
  return rest(a);
}

/**
 * Share weights as typed ("1.5", "1") → a split. Decimals (up to two places) are scaled to whole-number weights
 * (1.5 : 1 → 3 : 2), never dropped. Null when nobody has a share, or a value is not a number.
 */
export function sharesFromInput(weights: { memberId: string; text: string }[]): RemainderAllocation | null {
  const typed = weights.filter((w) => w.text.trim() !== '');
  if (typed.some((w) => !/^\d*\.?\d{0,2}$/.test(w.text.trim()))) return null;
  // Hundredths, as integers: no float error.
  const hundredths = typed.map((w) => {
    const [int = '', dec = ''] = w.text.trim().split('.');
    return { memberId: w.memberId, weight: Number(int || 0) * 100 + Number(dec.padEnd(2, '0')) };
  }).filter((w) => w.weight > 0);
  if (!hundredths.length) return null;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = hundredths.reduce((x, w) => gcd(x, w.weight), 0);
  const shares = hundredths.map((w) => ({ memberId: w.memberId, weight: w.weight / g }));
  return shares.length === 1 ? { kind: 'sole', memberId: shares[0]!.memberId } : { kind: 'shares', shares };
}

/** Percentages (up to one decimal) → integer weights. Null unless they sum to exactly 100. */
export function percentToShares(pcts: { memberId: string; percent: number }[]): RemainderAllocation | null {
  const tenths = pcts.filter((p) => p.percent > 0).map((p) => ({ memberId: p.memberId, weight: Math.round(p.percent * 10) }));
  if (tenths.reduce((s, p) => s + p.weight, 0) !== 1000 || tenths.some((p) => Math.abs(p.weight / 10 - pcts.find((x) => x.memberId === p.memberId)!.percent) > 1e-9)) return null;
  return tenths.length === 1 ? { kind: 'sole', memberId: tenths[0]!.memberId } : { kind: 'shares', shares: tenths };
}

/** Editor values for a saved allocation, so a custom split reopens as it was saved (percent splits are stored as shares). */
export function customEditorValues(a: Allocation | null): { mode: 'shares' | 'percent' | 'fixed' | 'quantity'; weights: Record<string, string>; fixed: Record<string, number | null>; restIds: string[] } {
  const num = (w: number) => String(Number(w.toFixed(4)));
  const weightsOf = (r: RemainderAllocation): Record<string, string> =>
    r.kind === 'sole' ? { [r.memberId]: '1' } : r.kind === 'equal' ? Object.fromEntries(r.memberIds.map((m) => [m, '1'])) : Object.fromEntries(r.shares.map((s) => [s.memberId, num(s.weight)]));
  if (!a) return { mode: 'shares', weights: {}, fixed: {}, restIds: [] };
  if (a.kind === 'fixed') return { mode: 'fixed', weights: {}, fixed: Object.fromEntries(a.fixed.map((f) => [f.memberId, f.amount])), restIds: allocationMembers(a.remainder) };
  if (a.kind === 'shares' && a.quantity !== undefined) return { mode: 'quantity', weights: weightsOf(a), fixed: {}, restIds: [] };
  // Percent splits are saved as shares in tenths of a percent (summing to 1000): reopen them as percent.
  if (a.kind === 'shares' && a.shares.reduce((s, x) => s + x.weight, 0) === 1000) {
    return { mode: 'percent', weights: Object.fromEntries(a.shares.map((s) => [s.memberId, num(s.weight / 10)])), fixed: {}, restIds: [] };
  }
  return { mode: 'shares', weights: weightsOf(a), fixed: {}, restIds: [] };
}

/** Share weights as percentages to one decimal, adding up to exactly 100 (the largest share takes the rounding). */
export function sharesToPercent(weights: Record<string, string>): Record<string, string> {
  const entries = Object.entries(weights).map(([m, w]) => [m, Number(w) || 0] as const).filter(([, w]) => w > 0);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  if (!total) return {};
  const tenths = entries.map(([m, w]) => [m, Math.round((w / total) * 1000)] as [string, number]);
  const largest = tenths.reduce((a, b) => (b[1] > a[1] ? b : a));
  largest[1] += 1000 - tenths.reduce((s, [, x]) => s + x, 0);
  return Object.fromEntries(tenths.map(([m, x]) => [m, String(x / 10)]));
}

export function quantityFromInput(entries: { memberId: string; text: string }[], quantity: number): Allocation | null {
  if (!Number.isSafeInteger(quantity) || quantity < 2 || entries.some((entry) => !/^\d*$/.test(entry.text))) return null;
  const shares = entries.map(({ memberId, text }) => ({ memberId, weight: Number(text) })).filter(({ weight }) => weight > 0);
  if (shares.some(({ weight }) => !Number.isSafeInteger(weight)) || shares.reduce((sum, share) => sum + share.weight, 0) !== quantity) return null;
  return { kind: 'shares', shares, quantity };
}
