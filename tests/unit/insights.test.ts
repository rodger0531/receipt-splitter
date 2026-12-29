// Monthly spending per person and per place.
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { monthlySpending, monthsEnding, monthsWithData } from '../../src/core/insights.ts';
import { sessionOverview } from '../../src/core/overview.ts';
import { buildReturnSession } from '../../src/core/returns.ts';
import type { Member, Receipt } from '../../src/core/types.ts';

const member = (id: string): Member => ({ personId: id, name: id, initials: id, color: '' });
const members = [member('R'), member('J')];
const equal = { allocation: { kind: 'equal' as const, memberIds: ['R', 'J'] }, origin: 'manual' as const };
const receipt = (amount: number, p: Partial<Receipt> = {}) =>
  newReceipt({ lines: [newLine({ description: 'x', amount, assignment: equal })], printedTotal: amount, payment: { kind: 'single', memberId: 'R' }, ...p });

describe('monthly spending', () => {
  test('per person and per place, settled sessions only; returns count against their month', () => {
    const a = newSession({ date: '2026-12-01', members, receipts: [receipt(100000, { section: 'main' }), receipt(20000, { section: 'food_court' })] });
    const b = newSession({ date: '2026-12-20', members, receipts: [receipt(30000, { section: 'manual', merchant: '全聯' })] });
    const open = newSession({ date: '2026-12-21', members, receipts: [newReceipt({ lines: [newLine({ amount: 500 })], printedTotal: 500 })] });
    const nov = newSession({ date: '2026-11-03', members, receipts: [receipt(10000)] });
    const ret = buildReturnSession(a, [{ receiptId: a.receipts[0]!.id, lineId: a.receipts[0]!.lines[0]!.id, amount: 40000 }], 'R', { name: 'r', date: '2026-12-22' });
    const m = monthlySpending([a, b, open, nov, ret], '2026-12');
    expect(m.total).toBe(110000);
    expect(m.people).toEqual([{ personId: 'R', amount: 55000 }, { personId: 'J', amount: 55000 }]);
    expect(m.places).toEqual([
      { place: { kind: 'section', section: 'main' }, amount: 60000 },
      { place: { kind: 'merchant', name: '全聯' }, amount: 30000 },
      { place: { kind: 'section', section: 'food_court' }, amount: 20000 },
    ]);
    expect([m.sessions, m.unsettled]).toEqual([3, 1]);
    expect(monthsWithData([a, nov, open].map(sessionOverview))).toEqual(['2026-12', '2026-11']);
  });
  test('months ending with a month, across a year', () => {
    expect(monthsEnding('2027-02', 4)).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
});

test('spending by place keeps cents', () => {
  const s = newSession({ date: '2026-12-01', members, receipts: [receipt(4950)] });
  expect(monthlySpending([s], '2026-12').places).toEqual([{ place: { kind: 'section', section: 'main' }, amount: 4950 }]);
});

test('a bill typed by hand is spent at Costco only when its shop says so', () => {
  const s = newSession({ date: '2026-12-01', members, receipts: [receipt(3000, { merchant: '' }), receipt(2000, { merchant: 'costco 中和' })] });
  expect(monthlySpending([s], '2026-12').places).toEqual([
    { place: { kind: 'section', section: 'manual' }, amount: 3000 },
    { place: { kind: 'section', section: 'main' }, amount: 2000 },
  ]);
});
