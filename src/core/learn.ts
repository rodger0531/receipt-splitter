// Suggested splits: how an item was split on earlier trips. Only ever a suggestion: nothing counts until accepted.
import { itemKey } from './items.ts';
import type { Allocation, ReceiptLine, Session } from './types.ts';

/** Per item, its last few manual splits, newest first. */
export type SplitHistory = Map<string, Allocation[]>;

const KEEP = 3;

/** The same split however it was entered (member order does not matter). */
function canonical(a: Allocation): string {
  switch (a.kind) {
    case 'sole':
      return `sole:${a.memberId}`;
    case 'equal':
      return `equal:${[...a.memberIds].sort().join(',')}`;
    case 'shares':
      return `shares:${[...a.shares].sort((x, y) => x.memberId.localeCompare(y.memberId)).map((s) => `${s.memberId}=${s.weight}`).join(',')}`;
    case 'fixed':
      return `fixed:${JSON.stringify(a)}`;
  }
}

const dayOf = (s: Session) => s.date ?? s.createdAt.slice(0, 10);

/** Splits from every other session (returns excluded), newest trip first. */
export function splitHistory(sessions: readonly Session[], currentId: string): SplitHistory {
  const history: SplitHistory = new Map();
  const others = sessions.filter((s) => s.id !== currentId && !s.returnOf).sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || b.updatedAt.localeCompare(a.updatedAt));
  for (const s of others) {
    for (const r of s.receipts) {
      for (const l of r.lines) {
        if (l.kind !== 'item' || !l.assignment) continue;
        const key = itemKey(l);
        if (!key) continue;
        const list = history.get(key) ?? [];
        if (list.length < KEEP) history.set(key, [...list, l.assignment.allocation]);
      }
    }
  }
  return history;
}

export type Suggestion = { allocation: Allocation; /** How many of the last few trips split it this way (1 = last time only). */ times: number };

/**
 * The most recent split of this item, when it still applies: everyone in it is in this session, and it is not a
 * fixed amount (that was for a different total).
 */
export function suggestFor(history: SplitHistory, line: Pick<ReceiptLine, 'sku' | 'description'>, memberIds: readonly string[]): Suggestion | null {
  const key = itemKey(line);
  const list = key ? history.get(key) : undefined;
  const newest = list?.[0];
  if (!newest || newest.kind === 'fixed') return null;
  const people = newest.kind === 'sole' ? [newest.memberId] : newest.kind === 'equal' ? newest.memberIds : newest.shares.map((s) => s.memberId);
  if (!people.every((id) => memberIds.includes(id))) return null;
  const c = canonical(newest);
  return { allocation: newest, times: list.filter((a) => canonical(a) === c).length };
}
