// Session progress (the four steps and the named next step) and transfers marked as paid.
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { isTransferPaid, sessionProgress, setTransferPaid, unpaidFirst } from '../../src/core/progress.ts';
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
