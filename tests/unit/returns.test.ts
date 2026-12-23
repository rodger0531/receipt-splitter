// Returns: a small session of refunds, split like the original lines, settled on its own.
import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { buildReturnSession, invalidPicks, returnableLines, returnedLines } from '../../src/core/returns.ts';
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
    expect(steak!.assignment?.allocation).toEqual({ kind: 'shares', shares: [{ memberId: 'R', weight: 2 }, { memberId: 'J', weight: 1 }] });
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

describe('returns: amounts, rounding, places, copies', () => {
  test('a full refund gives each person back exactly what the purchase charged them', () => {
    const line = newLine({ description: '雞蛋', amount: 10100, assignment: manual({ kind: 'equal', memberIds: ['R', 'J'] }) });
    const r = newReceipt({ lines: [line], printedTotal: 10100, payment: { kind: 'single', memberId: 'R' }, reviewed: true });
    const s = newSession({ members: [member('R'), member('J')], receipts: [r] });
    const bought = settleSession(s).owed;
    const ret = buildReturnSession(s, [{ receiptId: r.id, lineId: line.id, amount: 10100 }], 'R', { name: 'x', date: '2026-12-07' });
    const back = settleSession(ret).owed;
    expect([...bought].map(([id, v]) => v + back.get(id)!)).toEqual([0, 0]);
  });

  test('one refund receipt per original receipt, with its section and shop', () => {
    const a = newLine({ description: '熱狗', amount: 5000, assignment: manual({ kind: 'sole', memberId: 'J' }) });
    const b = newLine({ description: '牛奶', amount: 9000, assignment: manual({ kind: 'sole', memberId: 'J' }) });
    const fc = newReceipt({ section: 'food_court', lines: [a], printedTotal: 5000, payment: { kind: 'single', memberId: 'R' }, reviewed: true });
    const shop = newReceipt({ section: 'manual', merchant: '全聯', lines: [b], printedTotal: 9000, payment: { kind: 'single', memberId: 'R' }, reviewed: true });
    const s = newSession({ members: [member('R'), member('J')], receipts: [fc, shop] });
    const ret = buildReturnSession(s, [{ receiptId: fc.id, lineId: a.id, amount: 5000 }, { receiptId: shop.id, lineId: b.id, amount: 9000 }], 'R', { name: 'x', date: '2026-12-07' });
    expect(ret.receipts.map((r) => [r.section, r.merchant, r.printedTotal])).toEqual([
      ['food_court', 'Costco', -5000],
      ['manual', '全聯', -9000],
    ]);
  });

  test('a refund may not exceed what the line has left after earlier returns', () => {
    const { s, r, shared } = original();
    const first = buildReturnSession(s, [{ receiptId: r.id, lineId: shared.id, amount: 15000 }], 'R', { name: 'x', date: '2026-12-07' });
    expect(invalidPicks(s, [first], [{ receiptId: r.id, lineId: shared.id, amount: 25000 }])).toEqual([]);
    expect(invalidPicks(s, [first], [{ receiptId: r.id, lineId: shared.id, amount: 25001 }])).toEqual([shared.id]);
    expect(invalidPicks(s, [first], [{ receiptId: r.id, lineId: shared.id, amount: 0 }])).toEqual([shared.id]);
  });
});

test('a return\'s summary speaks of refunds, without minus signs', async () => {
  const { settlementText } = await import('../../src/core/export.ts');
  const { s, r, shared } = original();
  const ret = buildReturnSession(s, [{ receiptId: r.id, lineId: shared.id, amount: 40000 }], 'R', { name: '退貨', date: '2026-12-07' });
  const text = settlementText(ret, settleSession(ret), (key) => key);
  expect(text).toContain('refundTotal NT$400');
  expect(text).toContain('👤 R｜refundShare NT$200｜refundReceived NT$400');
  expect(text).not.toMatch(/-NT\$|[ =]-\d/); // (the date has dashes)
});

describe('returns: cumulative rounding and checks on save', () => {
  const twoWay = () => {
    const line = newLine({ description: '雞蛋', amount: 10200, assignment: manual({ kind: 'equal', memberIds: ['R', 'J'] }) });
    const r = newReceipt({ lines: [line], printedTotal: 10200, payment: { kind: 'single', memberId: 'R' }, reviewed: true });
    return { s: newSession({ members: [member('R'), member('J')], receipts: [r] }), r, line };
  };

  test('two half refunds of an even NT$102 split give each person back NT$51 in all', () => {
    const { s, r, line } = twoWay();
    const pick = { receiptId: r.id, lineId: line.id, amount: 5100 };
    const first = buildReturnSession(s, [pick], 'R', { name: 'x', date: '2026-12-07' });
    const second = buildReturnSession(s, [pick], 'R', { name: 'y', date: '2026-12-08', earlier: [first] });
    const a = settleSession(first).owed, b = settleSession(second).owed;
    expect(['R', 'J'].map((id) => -(a.get(id)! + b.get(id)!))).toEqual([5100, 5100]);
  });

  test('saving a return that exceeds what the line has left is refused, also when edited later', async () => {
    const { AppDB } = await import('../../src/storage/db.ts');
    const { saveSession, RefundTooLargeError } = await import('../../src/storage/repo.ts');
    const db = new AppDB(`test-${crypto.randomUUID()}`);
    const { s, r, line } = twoWay();
    await saveSession(db, s);
    const full = { receiptId: r.id, lineId: line.id, amount: 10200 };
    const first = buildReturnSession(s, [full], 'R', { name: 'x', date: '2026-12-07' });
    const second = buildReturnSession(s, [full], 'R', { name: 'y', date: '2026-12-07' });
    // Two saves at once: one goes through, the other is refused.
    const results = await Promise.allSettled([saveSession(db, first), saveSession(db, second)]);
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((results.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(RefundTooLargeError);
    // Editing the saved refund up past the line's amount is refused too.
    const saved = (await db.sessions.where('returnOf.sessionId').equals(s.id).first())!;
    saved.receipts[0]!.lines[0]!.amount = -10300;
    saved.receipts[0]!.printedTotal = -10300;
    await expect(saveSession(db, saved)).rejects.toBeInstanceOf(RefundTooLargeError);
  });

  test('a return stays editable after its trip was corrected below the refund', async () => {
    const { AppDB } = await import('../../src/storage/db.ts');
    const { saveSession, RefundTooLargeError } = await import('../../src/storage/repo.ts');
    const db = new AppDB(`test-${crypto.randomUUID()}`);
    const { s, r, line } = twoWay();
    await saveSession(db, s);
    const ret = await saveSession(db, buildReturnSession(s, [{ receiptId: r.id, lineId: line.id, amount: 10200 }], 'R', { name: 'x', date: '2026-12-07' }));
    const corrected = structuredClone(s);
    corrected.receipts[0]!.lines[0]!.amount = 10000;
    await saveSession(db, corrected);
    await expect(saveSession(db, { ...ret, name: 'renamed' })).resolves.toMatchObject({ name: 'renamed' });
    // A changed refund is still checked against the corrected price.
    ret.receipts[0]!.lines[0]!.amount = -10100;
    await expect(saveSession(db, ret)).rejects.toBeInstanceOf(RefundTooLargeError);
  });
});
