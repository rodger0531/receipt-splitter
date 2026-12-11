// Suggested splits: how an item was split on earlier trips. Only ever a suggestion: nothing counts until accepted.
import { validateAllocation } from './allocation.ts';
import { sessionDay } from './factory.ts';
import { itemKey } from './items.ts';
import type { Allocation, ItemRule, ReceiptLine, Session } from './types.ts';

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

export type SplitSummary = Pick<Session, 'id' | 'date' | 'createdAt' | 'updatedAt'> & {
  items: [key: string, sessionId: string, marker: 0][];
  splits: SplitHistory;
};

export function splitSummary(s: Session): SplitSummary {
  const splits: SplitHistory = new Map();
  if (!s.returnOf) {
    for (const r of s.receipts) {
      for (const line of r.lines) {
        if (line.kind !== 'item' || !line.assignment) continue;
        const key = itemKey(line, r.merchant);
        if (!key) continue;
        const list = splits.get(key) ?? [];
        if (list.length < KEEP) splits.set(key, [...list, line.assignment.allocation]);
      }
    }
  }
  const items: SplitSummary['items'] = Array.from(splits.keys(), (key) => [key, s.id, 0]);
  return { id: s.id, date: s.date, createdAt: s.createdAt, updatedAt: s.updatedAt, items, splits };
}

/** A trip entered late never learns from purchases made after it. */
export function splitHistory(summaries: readonly SplitSummary[], id: string, day: string, keys: readonly string[]): SplitHistory {
  const history: SplitHistory = new Map();
  const wanted = new Set(keys);
  const others = summaries
    .filter((s) => s.id !== id && sessionDay(s) <= day)
    .sort((a, b) => sessionDay(b).localeCompare(sessionDay(a)) || b.updatedAt.localeCompare(a.updatedAt));
  for (const s of others) {
    for (const [key, allocations] of s.splits) {
      if (!wanted.has(key)) continue;
      const list = [...(history.get(key) ?? []), ...allocations].slice(0, KEEP);
      history.set(key, list);
      if (list.length === KEEP) wanted.delete(key);
    }
    if (!wanted.size) break;
  }
  return history;
}

export type Suggestion = { allocation: Allocation; rule?: true; /** How many of the last few trips split it this way (1 = last time only). */ times: number };

/**
 * The most recent split of this item, when it still applies: everyone in it is in this session, and it is not a
 * fixed amount (that was for a different total).
 */
export function suggestFor(history: SplitHistory, line: Pick<ReceiptLine, 'sku' | 'description'>, merchant: string, memberIds: readonly string[]): Suggestion | null {
  const key = itemKey(line, merchant);
  const list = key ? history.get(key) : undefined;
  const newest = list?.[0];
  if (!newest || newest.kind === 'fixed' || (newest.kind === 'shares' && newest.quantity !== undefined)) return null;
  const people = newest.kind === 'sole' ? [newest.memberId] : newest.kind === 'equal' ? newest.memberIds : newest.shares.map((s) => s.memberId);
  if (!people.every((id) => memberIds.includes(id))) return null;
  const c = canonical(newest);
  return { allocation: newest, times: list.filter((a) => canonical(a) === c).length };
}

export function suggestRule(rule: ItemRule | undefined, memberIds: readonly string[]): Suggestion | null {
  return rule && validateAllocation(rule.allocation, 0, memberIds, null).length === 0
    ? { allocation: rule.allocation, rule: true, times: 0 }
    : null;
}
