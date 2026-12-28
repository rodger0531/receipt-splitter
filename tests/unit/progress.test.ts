// Session progress (the four steps and the named next step) and transfers marked as paid.
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { isTransferPaid, sessionProgress, setTransferPaid, unpaidFirst } from '../../src/core/progress.ts';
import { tripStepRoute } from '../../src/app/router.ts';
import { settleSession } from '../../src/core/settle.ts';
import type { Member } from '../../src/core/types.ts';
import { sessionSchema } from '../../src/storage/schemas.ts';

const member = (id: string): Member => ({ personId: id, name: id, initials: id, color: '' });
const sole = (memberId: string) => ({ allocation: { kind: 'sole' as const, memberId }, origin: 'manual' as const });
const members = [member('R'), member('J')];

describe('next step', () => {
  test('no receipts: scan', () => {
    expect(sessionProgress(newSession({ members })).next).toBe('scan');
  });
  test('a receipt that does not add up comes first, and is the one named', () => {
    const bad = newReceipt({ section: 'pharmacy', printedTotal: 10000, lines: [newLine({ amount: 9000 })] });
    const ok = newReceipt({ printedTotal: 5000, lines: [newLine({ amount: 5000 })] });
    const p = sessionProgress(newSession({ members, receipts: [ok, bad] }));
    expect(p.next).toBe('review');
    expect(p.toCheck?.id).toBe(bad.id);
    expect([p.checked, p.receipts]).toEqual([1, 2]);
  });
  test('then unassigned lines; a default member counts as assigned for settling but not as picked', () => {
    const r = newReceipt({ printedTotal: 5000, lines: [newLine({ amount: 3000, assignment: sole('J') }), newLine({ amount: 2000 })], payment: { kind: 'single', memberId: 'R' } });
    const p = sessionProgress(newSession({ members, receipts: [r] }));
    expect(p).toMatchObject({ next: 'assign', unassigned: 1, picked: 1, lines: 2 });
    const withDefault = sessionProgress(newSession({ members, defaultMemberId: 'R', receipts: [r] }));
    expect(withDefault).toMatchObject({ next: 'settle', unassigned: 0, picked: 1, lines: 2, settled: true });
  });
});

describe('a receipt with nothing on it yet', () => {
  const real = () => newReceipt({ printedTotal: 5000, lines: [newLine({ amount: 5000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' } });
  test('alone, it is what to do next, not a finished trip', () => {
    const blank = newReceipt();
    const p = sessionProgress(newSession({ members, receipts: [blank] }));
    expect(p).toMatchObject({ next: 'review', checked: 0, settled: false });
    expect(tripStepRoute('s', p)).toEqual({ name: 'receipt', id: 's', receiptId: blank.id });
  });
  test('left blank beside a real one, it holds nothing up', () => {
    expect(sessionProgress(newSession({ members, receipts: [newReceipt(), real()] }))).toMatchObject({ next: 'settle', toCheck: null, settled: true });
  });
});

describe('a default member covering every line', () => {
  const trip = (payment: { kind: 'single'; memberId: string } | null = null) =>
    newSession({ members, defaultMemberId: 'R', receipts: [newReceipt({ printedTotal: 5000, lines: [newLine({ amount: 3000 }), newLine({ amount: 2000 })], payment })] });
  test('leads to Assign until someone picks a line, and never blocks settling', () => {
    const s = trip({ kind: 'single', memberId: 'J' });
    expect(sessionProgress(s)).toMatchObject({ next: 'assign', unassigned: 0, settled: true });
    s.receipts[0]!.lines[0]!.assignment = sole('J');
    expect(sessionProgress(s).next).toBe('settle');
  });
  test('a trip already paid, or with one member, goes to Settle', () => {
    const s = trip({ kind: 'single', memberId: 'J' });
    const { transfers } = settleSession(s);
    setTransferPaid(s, transfers, transfers[0]!, true);
    expect(sessionProgress(s).next).toBe('settle');
    expect(sessionProgress({ ...trip(), members: [member('R')] }).next).toBe('settle');
  });
});

test('every step has a page; Check without anything to check is the trip itself', () => {
  const p = { next: 'settle' as const, toCheck: null };
  expect((['scan', 'review', 'assign', 'settle'] as const).map((step) => tripStepRoute('s', p, step).name)).toEqual(['capture', 'session', 'assign', 'settle']);
});

describe('transfers marked as paid', () => {
  const r = newReceipt({ printedTotal: 5000, lines: [newLine({ amount: 5000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' } });
  test('both settlement displays show unpaid transfers first', () => {
    const receipt = newReceipt({
      printedTotal: 9000,
      lines: [newLine({ amount: 5000, assignment: sole('J') }), newLine({ amount: 4000, assignment: sole('C') })],
      payment: { kind: 'single', memberId: 'R' },
    });
    const session = newSession({ members: [...members, member('C')], receipts: [receipt] });
    const transfers = settleSession(session).transfers;
    expect(transfers.map((tr) => tr.from)).toEqual(['J', 'C']);
    setTransferPaid(session, transfers, transfers[0]!, true);
    expect(unpaidFirst(session, transfers).map((tr) => tr.from)).toEqual(['C', 'J']);
    expect(sessionProgress(session).transfers).toEqual([transfers[1], transfers[0]]);
  });
  test('once everyone has paid, the receipts that add up are reviewed; not before', () => {
    const line = (amount: number, memberId: string) => newLine({ amount, assignment: sole(memberId) });
    const s = newSession({ members: [...members, member('C')], receipts: [
      newReceipt({ printedTotal: 9000, lines: [line(5000, 'J'), line(4000, 'C')], payment: { kind: 'single', memberId: 'R' } }),
      newReceipt(), // left blank
    ] });
    const { transfers } = settleSession(s);
    setTransferPaid(s, transfers, transfers[0]!, true);
    expect(s.receipts.map((x) => x.reviewed)).toEqual([false, false]);
    setTransferPaid(s, transfers, transfers[1]!, true);
    expect(s.receipts.map((x) => x.reviewed)).toEqual([true, false]);
  });
  test('a mark holds only while the same transfer is due', () => {
    const s = newSession({ members, receipts: [r] });
    const [tr] = settleSession(s).transfers;
    expect(tr).toEqual({ from: 'J', to: 'R', amount: 5000 });
    setTransferPaid(s, [tr!], tr!, true);
    expect(isTransferPaid(s, tr!)).toBe(true);
    expect(sessionProgress(s).paid).toBe(1);
    expect(sessionSchema.safeParse(s).success).toBe(true);
    // The amount changes: the old mark no longer counts, and is dropped at the next change.
    r.lines[0]!.amount = 6000;
    r.printedTotal = 6000;
    const [changed] = settleSession(s).transfers;
    expect(isTransferPaid(s, changed!)).toBe(false);
    setTransferPaid(s, [changed!], changed!, true);
    expect(s.paidTransfers).toEqual([{ from: 'J', to: 'R', amount: 6000 }]);
    setTransferPaid(s, [changed!], changed!, false);
    expect(s.paidTransfers).toEqual([]);
  });
});

describe('review findings', () => {
  test('an empty session is not settled (it shows as in progress, with Scan next)', () => {
    const p = sessionProgress(newSession({ members }));
    expect(p).toMatchObject({ settled: false, next: 'scan' });
  });
  test('a split that no longer fits the line sends the user to Assign', () => {
    // Fixed NT$300 + rest on a line now read as NT$250.
    const line = newLine({ amount: 25000, assignment: { allocation: { kind: 'fixed', fixed: [{ memberId: 'J', amount: 30000 }], remainder: { kind: 'sole', memberId: 'R' } }, origin: 'manual' } });
    const r = newReceipt({ printedTotal: 25000, lines: [line], payment: { kind: 'single', memberId: 'R' } });
    expect(sessionProgress(newSession({ members, receipts: [r] }))).toMatchObject({ next: 'assign', unassigned: 1, settled: false });
  });
});
