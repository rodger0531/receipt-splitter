// Settlement only from trustworthy receipts, settlement edge cases, and what exports keep.
import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession, localDate } from '../../src/core/factory.ts';
import { assignmentPreview, checkSettlement, settleSession } from '../../src/core/settle.ts';
import { csvCell, settlementCsv, displayName, settlementJson } from '../../src/core/export.ts';
import type { Member, Session } from '../../src/core/types.ts';

const member = (id: string, name = id): Member => ({ personId: id, name, initials: id, color: '' });
const sole = (memberId: string) => ({ allocation: { kind: 'sole' as const, memberId }, origin: 'manual' as const });
const session = (r: ReturnType<typeof newReceipt>): Session => newSession({ members: [member('R'), member('J')], receipts: [r] });

describe('settlement edge cases', () => {
  test('assignment previews balance odd splits and include a default only once', () => {
    const s = session(newReceipt({
      payment: { kind: 'single', memberId: 'R' },
      lines: [
        newLine({ amount: 39900, assignment: { origin: 'manual', allocation: { kind: 'equal', memberIds: ['R', 'J'] } } }),
        newLine({ amount: 9900 }),
      ],
    }));
    expect([...assignmentPreview(s).owed.values()]).toEqual([20000, 19900]);
    s.defaultMemberId = 'R';
    expect([...assignmentPreview(s).owed.values()]).toEqual([29900, 19900]);
    expect(assignmentPreview(s).owed).toEqual(settleSession(s).owed);
  });
  test('a payer outside the session is named as a problem of the receipt, once', () => {
    const line = newLine({ amount: 100, assignment: sole('R') });
    for (const payment of [{ kind: 'single' as const, memberId: 'X' }, { kind: 'split' as const, parts: [{ memberId: 'X', amount: 50 }, { memberId: 'Y', amount: 50 }] }]) {
      const st = settleSession(session(newReceipt({ lines: [line], payment })));
      expect(st.ok).toBe(false);
      expect(st.receiptIssues.map((x) => x.kind)).toEqual(['payer_not_member']);
    }
  });
  test('assignment preview identifies invalid splits separately from unassigned items', () => {
    const item = newLine({ amount: 10000, assignment: { origin: 'manual', allocation: {
      kind: 'fixed', fixed: [{ memberId: 'J', amount: 20000 }], remainder: { kind: 'sole', memberId: 'R' },
    } } });
    const s = session(newReceipt({ lines: [item, newLine({ amount: 9000 }), newLine({ amount: 500, assignment: sole('J') })] }));
    const preview = assignmentPreview(s);
    expect(preview.invalid).toEqual(new Set([item.id]));
    expect(preview.owed.get('J')).toBe(500);
    item.amount = 25000;
    expect(assignmentPreview(s).invalid.size).toBe(0);
  });
  test('a voided item (net 0) does not need an assignment, even without a default member', () => {
    const item = newLine({ amount: 79900 });
    const receipt = newReceipt({
      lines: [item, newLine({ kind: 'void', amount: -79900, appliesTo: item.id }), newLine({ amount: 10000, assignment: sole('R') })],
      payment: { kind: 'single', memberId: 'R' },
    });
    const s = settleSession(newSession({ members: [member('R'), member('J')], receipts: [receipt] }));
    expect(s.ok).toBe(true);
    expect(s.owed.get('R')).toBe(10000);
  });
  test('an empty receipt without a payer does not block the session', () => {
    const real = newReceipt({ lines: [newLine({ amount: 10000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' } });
    const s = settleSession(newSession({ members: [member('R'), member('J')], receipts: [real, newReceipt()] }));
    expect(s.ok).toBe(true);
    expect(s.transfers).toEqual([{ from: 'J', to: 'R', amount: 10000 }]);
  });
  test('split payment: two payers on one receipt', () => {
    const receipt = newReceipt({
      lines: [newLine({ amount: 397100, assignment: { allocation: { kind: 'equal', memberIds: ['R', 'J'] }, origin: 'manual' } })],
      payment: { kind: 'split', parts: [{ memberId: 'R', amount: 300000 }, { memberId: 'J', amount: 97100 }] },
    });
    const s = settleSession(newSession({ members: [member('R'), member('J')], receipts: [receipt] }));
    expect(s.ok).toBe(true);
    expect(checkSettlement(s)).toEqual([]);
    // 3,971 / 2 = 1,985.5 each; the tie goes to R (member order): R owes 1,986, J 1,985.
    // Paid R 3,000, J 971 → J pays R 1,014.
    expect(s.transfers).toEqual([{ from: 'J', to: 'R', amount: 101400 }]);
  });
});

describe('settlement only from trustworthy receipts', () => {
  test('a known total mismatch blocks settlement', () => {
    const r = newReceipt({ printedTotal: 10000, lines: [newLine({ amount: 9000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' } });
    const st = settleSession(session(r));
    expect(st.ok).toBe(false);
    expect(st.transfers).toEqual([]);
    expect(st.receiptIssues).toContainEqual({ receiptId: r.id, kind: 'total_mismatch', count: undefined });
  });
  test('unconfirmed OCR flags block settlement until confirmed', () => {
    const line = newLine({ amount: 9000, assignment: sole('J'), review: { flagged: true, issues: ['amount_mismatch'], confirmed: false, alternatives: [] } });
    const r = newReceipt({ printedTotal: 9000, lines: [line], payment: { kind: 'single', memberId: 'R' } });
    expect(settleSession(session(r)).receiptIssues.map((x) => x.kind)).toEqual(['unconfirmed_lines']);
    line.review.confirmed = true;
    expect(settleSession(session(r)).ok).toBe(true);
  });
  test('a payer pre-filled from last time must be confirmed', () => {
    const r = newReceipt({ lines: [newLine({ amount: 9000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' }, paymentAuto: true });
    const st = settleSession(session(r));
    expect(st.ok).toBe(false);
    expect(st.paid.get('R')).toBe(0); // never credited before confirmation
    expect(st.receiptIssues.map((x) => x.kind)).toEqual(['payer_unconfirmed']);
    r.paymentAuto = false;
    expect(settleSession(session(r)).transfers).toEqual([{ from: 'J', to: 'R', amount: 9000 }]);
  });
});

describe('CSV', () => {
  test('numbers stay numeric; text with a leading minus is still escaped', () => {
    expect(csvCell(-419)).toBe('-419');
    expect(csvCell('-cmd')).toBe("'-cmd");
    const s = newSession({
      members: [member('R'), member('J')],
      receipts: [newReceipt({ lines: [newLine({ description: 'x', amount: 41900, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' } })],
    });
    const csv = settlementCsv(s, settleSession(s));
    expect(csv).toContain('balance,,419,-419');
    expect(csv).not.toContain("'-");
  });
});

describe('exports and dates', () => {
  test('members sharing a name stay distinct in JSON and transfers', () => {
    const s = newSession({
      members: [member('A', 'Alex'), member('B', 'Alex')],
      receipts: [newReceipt({ lines: [newLine({ amount: 1000, assignment: sole('B') })], payment: { kind: 'single', memberId: 'A' } })],
    });
    const json = settlementJson(s, settleSession(s));
    expect(json.members.map((m) => [m.id, m.balance])).toEqual([['A', 10], ['B', -10]]);
    expect(json.transfers).toEqual([{ fromId: 'B', from: 'Alex (B)', toId: 'A', to: 'Alex (A)', amount: 10 }]);
    expect(displayName(s, 'A')).toBe('Alex (A)');
  });
  test('the default date is the local calendar day', () => {
    expect(localDate(new Date(2026, 11, 5, 0, 30))).toBe('2026-12-05'); // 00:30 local is still the 5th
  });
});
