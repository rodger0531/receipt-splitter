// Returns: a small session of refunds, split like the original lines, settled on its own.
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { buildReturnSession, returnableLines, returnedLines } from '../../src/core/returns.ts';
import { checkSettlement, settleSession } from '../../src/core/settle.ts';
import type { Allocation, Member } from '../../src/core/types.ts';
import { sessionSchema } from '../../src/storage/schemas.ts';

const member = (id: string): Member => ({ personId: id, name: id, initials: id, color: '' });
const manual = (allocation: Allocation) => ({ allocation, origin: 'manual' as const });

function original() {
  const shared = newLine({ description: '洗衣精', sku: '1', amount: 50000, assignment: manual({ kind: 'equal', memberIds: ['R', 'J'] }) });
  const coupon = newLine({ kind: 'coupon', description: 'COUPON', amount: -10000, appliesTo: shared.id });
  const fixed = newLine({ description: '牛排', sku: '2', amount: 90000, assignment: manual({ kind: 'fixed', fixed: [{ memberId: 'J', amount: 30000 }], remainder: { kind: 'sole', memberId: 'R' } }) });
  const byDefault = newLine({ description: '鮮奶', sku: '3', amount: 9900 });
  const r = newReceipt({ lines: [shared, coupon, fixed, byDefault], printedTotal: 139900, payment: { kind: 'single', memberId: 'R' }, reviewed: true });
  return { s: newSession({ name: 'Costco 12/01', members: [member('R'), member('J')], defaultMemberId: 'J', receipts: [r] }), r, shared, fixed, byDefault };
}

describe('returns', () => {
  test('returnable lines carry their net after coupons', () => {
    const { s, shared } = original();
    expect(returnableLines(s).find((x) => x.line.id === shared.id)?.net).toBe(40000);
  });

  test('a shared line refunded to the payer: the payer passes on the other half', () => {
    const { s, r, shared } = original();
    const ret = buildReturnSession(s, [{ receiptId: r.id, lineId: shared.id, amount: 40000 }], 'R', { name: '退貨 · Costco 12/01', date: '2026-12-07' });
    expect(sessionSchema.safeParse(ret).success).toBe(true);
    expect(ret.returnOf).toEqual({ sessionId: s.id, name: 'Costco 12/01' });
    const st = settleSession(ret);
    expect(st.ok).toBe(true);
    expect(checkSettlement(st)).toEqual([]);
    expect(st.total).toBe(-40000);
    expect(st.transfers).toEqual([{ from: 'R', to: 'J', amount: 20000 }]);
  });

  test('fixed splits refund in the proportion paid; the default member becomes explicit', () => {
    const { s, r, fixed, byDefault } = original();
    const ret = buildReturnSession(s, [{ receiptId: r.id, lineId: fixed.id, amount: 90000 }, { receiptId: r.id, lineId: byDefault.id, amount: 9900 }], 'J', { name: 'x', date: '2026-12-07' });
    const [steak, milk] = ret.receipts[0]!.lines;
    expect(steak!.assignment?.allocation).toEqual({ kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 2 }] });
    expect(milk!.assignment?.allocation).toEqual({ kind: 'sole', memberId: 'J' });
    const st = settleSession(ret);
    expect(st.ok).toBe(true);
    // J received NT$999 back: R's part of the steak is NT$600.
    expect(st.transfers).toEqual([{ from: 'J', to: 'R', amount: 60000 }]);
  });

  test('partial refunds, and the original lines marked as returned', () => {
    const { s, r, shared } = original();
    const ret = buildReturnSession(s, [{ receiptId: r.id, lineId: shared.id, amount: 15000 }], 'R', { name: 'x', date: '2026-12-07' });
    expect(settleSession(ret).transfers).toEqual([{ from: 'R', to: 'J', amount: 7500 }]);
    expect(returnedLines(s, [s, ret])).toEqual(new Map([[shared.id, 15000]]));
  });
});
