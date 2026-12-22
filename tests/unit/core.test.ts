import { describe, expect, test } from 'vitest';
import * as fc from 'fast-check';
import { formatMoney, parseMoney, toDecimalString } from '../../src/core/money.ts';
import { frac, floor, add, eq } from '../../src/core/rational.ts';
import { allocate, allocationRatios, validateAllocation } from '../../src/core/allocation.ts';
import { chargeables, receiptStatus } from '../../src/core/session.ts';
import { checkSettlement, roundShares, settleSession } from '../../src/core/settle.ts';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import type { Allocation, Member, ReceiptLine, Session } from '../../src/core/types.ts';

const NT = (dollars: number) => dollars * 100;
const member = (id: string): Member => ({ personId: id, name: id, initials: id, color: '#000' });
const sole = (memberId: string): { allocation: Allocation; origin: 'manual' } => ({ allocation: { kind: 'sole', memberId }, origin: 'manual' });

describe('money', () => {
  test('parses decimal strings exactly', () => {
    expect(parseMoney('1,349')).toBe(134900);
    expect(parseMoney('-2800')).toBe(-280000);
    expect(parseMoney('12.5')).toBe(1250);
    expect(parseMoney('0.07')).toBe(7);
    expect(parseMoney('NT$100')).toBe(10000);
    expect(parseMoney('1.234')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('')).toBeNull();
  });
  test('full-width input from Chinese keyboards and partial decimals', () => {
    expect(parseMoney('１２３')).toBe(12300);
    expect(parseMoney('－５０')).toBe(-5000);
    expect(parseMoney('NT＄1，349')).toBe(134900);
    expect(parseMoney('12.')).toBe(1200);
    expect(parseMoney('.5')).toBe(50);
    expect(parseMoney('-')).toBeNull();
    expect(parseMoney('.')).toBeNull();
  });
  test('formats', () => {
    expect(formatMoney(134900)).toBe('NT$1,349');
    expect(formatMoney(-8000)).toBe('-NT$80');
    expect(formatMoney(288167)).toBe('NT$2,881.67');
    expect(toDecimalString(12550)).toBe('125.5');
  });
});

describe('rational', () => {
  test('floor toward -infinity and normalisation', () => {
    expect(floor(frac(7, 2))).toBe(3n);
    expect(floor(frac(-7, 2))).toBe(-4n);
    expect(eq(add(frac(1, 3), frac(1, 6)), frac(1, 2))).toBe(true);
  });
});

describe('allocation', () => {
  test('sole, equal, shares, fixed + remainder are exact', () => {
    const sum = (m: Map<string, ReturnType<typeof frac>>) => [...m.values()].reduce(add, frac(0));
    expect(eq(sum(allocate(29900, { kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 2 }] })), frac(29900))).toBe(true);
    const eqSplit = allocate(10000, { kind: 'equal', memberIds: ['a', 'b', 'c'] });
    expect(eqSplit.get('a')).toEqual(frac(10000, 3));
    const fixed = allocate(NT(1000), { kind: 'fixed', fixed: [{ memberId: 'J', amount: NT(100) }], remainder: { kind: 'sole', memberId: 'R' } });
    expect(fixed.get('J')).toEqual(frac(NT(100)));
    expect(fixed.get('R')).toEqual(frac(NT(900)));
  });
  test('validation rejects bad allocations', () => {
    const ids = ['J', 'R'];
    expect(validateAllocation({ kind: 'sole', memberId: 'X' }, 100, ids)).toContain('unknown member X');
    expect(validateAllocation({ kind: 'shares', shares: [{ memberId: 'J', weight: 0 }] }, 100, ids)).toContain('weights must be positive integers');
    expect(validateAllocation({ kind: 'fixed', fixed: [{ memberId: 'J', amount: 200 }], remainder: { kind: 'sole', memberId: 'R' } }, 100, ids)).toContain('fixed amounts exceed the line amount');
    expect(validateAllocation({ kind: 'fixed', fixed: [{ memberId: 'J', amount: 0 }], remainder: { kind: 'sole', memberId: 'R' } }, -100, ids)).toContain('fixed amounts are not allowed on a credit');
    expect(validateAllocation({ kind: 'equal', memberIds: [] }, 100, ids).length).toBeGreaterThan(0);
  });
  test('ratios: each member’s exact part of the line, adding up to 1', () => {
    const shares = allocationRatios({ kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 3 }] }, null)!;
    expect(shares.get('J')).toEqual(frac(1, 4));
    expect(shares.get('R')).toEqual(frac(3, 4));
    expect(allocationRatios({ kind: 'equal', memberIds: ['a', 'b', 'c'] }, NT(100))!.get('b')).toEqual(frac(1, 3));
    expect(allocationRatios({ kind: 'sole', memberId: 'J' }, null)!.get('J')).toEqual(frac(1));
    // Fixed NT$100 of NT$1,000, the rest split R and C: J 1/10, R and C 9/20 each.
    const fixed: Allocation = { kind: 'fixed', fixed: [{ memberId: 'J', amount: NT(100) }], remainder: { kind: 'equal', memberIds: ['R', 'C'] } };
    const f = allocationRatios(fixed, NT(1000))!;
    expect([f.get('J'), f.get('R'), f.get('C')]).toEqual([frac(1, 10), frac(9, 20), frac(9, 20)]);
    expect(eq([...f.values()].reduce(add, frac(0)), frac(1))).toBe(true);
    // A fixed split needs the amount.
    expect(allocationRatios(fixed, null)).toBeNull();
    expect(allocationRatios(fixed, 0)).toBeNull();
  });
});

/** The Costco regression fixture: R default, J items, bread J1:R2, coupons linked, one void. */
function costcoSession(payer: 'R' | 'J'): Session {
  const L = (desc: string, dollars: number, extra: Partial<ReceiptLine> = {}) => newLine({ description: desc, amount: NT(dollars), ...extra });
  const winix = L('WINIX', 13899), hurley = L('HURLEY', 599, { assignment: sole('J') }), chicken = L('雞胸肉', 365, { assignment: sole('J') }), icecream = L('雪酥', 799);
  const J = ['可樂', '優格', '燕麥', '燕麥', '豆奶', '藍莓'];
  const jPrices = [419, 499, 349, 349, 149, 249];
  const lines: ReceiptLine[] = [
    winix, L('coupon', -2800, { kind: 'coupon', appliesTo: winix.id }),
    ...J.map((d, i) => L(d, jPrices[i]!, { assignment: sole('J') })),
    hurley, L('coupon', -120, { kind: 'coupon', appliesTo: hurley.id }),
    L('拌麵', 299), L('黑麥酸麵包', 299, { assignment: { allocation: { kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 2 }] }, origin: 'manual' } }),
    icecream, L('void', -799, { kind: 'void', appliesTo: icecream.id }),
    L('菠菜', 79), chicken, L('coupon', -76, { kind: 'coupon', appliesTo: chicken.id }),
    L('乾酪點心', 489), L('去骨雞腿', 509), L('嫩豆苗', 129), L('生蝦仁', 475), L('櫛瓜', 165),
  ];
  const receipt = newReceipt({ lines, printedTotal: NT(16325), payment: { kind: 'single', memberId: payer } });
  return newSession({ members: [member('R'), member('J')], defaultMemberId: 'R', receipts: [receipt] });
}

describe('Costco regression (plan §10)', () => {
  test('exact shares, whole-dollar settlement and transfer when R paid', () => {
    const s = settleSession(costcoSession('R'));
    expect(s.ok).toBe(true);
    expect(s.total).toBe(NT(16325));
    // J = 2,782 + 299/3 = 2,881.666…; R = 13,443.333…
    expect(s.owedExact.get('J')).toEqual(frac(NT(2782) * 3 + NT(299), 3));
    expect(s.owed.get('J')).toBe(NT(2882));
    expect(s.owed.get('R')).toBe(NT(13443));
    expect(s.transfers).toEqual([{ from: 'J', to: 'R', amount: NT(2882) }]);
    expect(checkSettlement(s)).toEqual([]);
  });
  test('when J paid', () => {
    const s = settleSession(costcoSession('J'));
    expect(s.transfers).toEqual([{ from: 'R', to: 'J', amount: NT(13443) }]);
  });
  test('receipt reconciles and voided pair drops out', () => {
    const r = costcoSession('R').receipts[0]!;
    expect(receiptStatus(r)).toMatchObject({ state: 'matched', computedTotal: NT(16325), canMarkReviewed: true });
    const ice = chargeables(r, 'R').find((c) => c.label === '雪酥')!;
    expect(ice.net).toBe(0);
  });
});

describe('default member', () => {
  test('unassigned lines follow the default; manual choices stay', () => {
    const s = costcoSession('R');
    s.defaultMemberId = 'J';
    const settled = settleSession(s);
    // Everything not manually assigned now goes to J; the bread split stays J1:R2.
    expect(settled.owed.get('R')).toBe(NT(199)); // 2/3 of 299 = 199.33 → 199
    expect(settled.owed.get('J')).toBe(NT(16126));
  });
  test('no default member: unassigned lines block settlement', () => {
    const s = costcoSession('R');
    s.defaultMemberId = null;
    const settled = settleSession(s);
    expect(settled.ok).toBe(false);
    expect(settled.blockers.some((b) => b.startsWith('unassigned'))).toBe(true);
  });
});

describe('multi-receipt session with H as a party', () => {
  test('main + food court, different payers, one rounding across the session', () => {
    const main = newReceipt({
      lines: [
        newLine({ description: '衛生紙', amount: NT(419), assignment: sole('H') }),
        newLine({ description: '櫻桃', amount: NT(399), assignment: { allocation: { kind: 'equal', memberIds: ['R', 'J'] }, origin: 'manual' } }),
        newLine({ description: '乾酪', amount: NT(499), assignment: { allocation: { kind: 'equal', memberIds: ['C', 'J'] }, origin: 'manual' } }),
      ],
      payment: { kind: 'single', memberId: 'R' },
    });
    const food = newReceipt({
      lines: [
        newLine({ description: '牛肉捲', quantity: 3, unitPrice: NT(99), amount: NT(297), assignment: { allocation: { kind: 'equal', memberIds: ['R', 'H', 'J'] }, origin: 'manual' } }),
        newLine({ description: '熱狗', amount: NT(50), assignment: { allocation: { kind: 'equal', memberIds: ['R', 'C'] }, origin: 'manual' } }),
      ],
      payment: { kind: 'single', memberId: 'J' },
    });
    const s = settleSession(newSession({ members: ['R', 'J', 'C', 'H'].map(member), receipts: [main, food] }));
    expect(s.ok).toBe(true);
    expect(s.total).toBe(NT(1664));
    // R: 199.5 + 99 + 25 = 323.5; J: 199.5 + 249.5 + 99 = 548; C: 249.5 + 25 = 274.5; H: 419 + 99 = 518.
    expect([...s.owed.values()].reduce((a, b) => a + b, 0)).toBe(NT(1664));
    expect(s.owed.get('H')).toBe(NT(518));
    expect(s.owed.get('J')).toBe(NT(548));
    expect(s.owed.get('R')! + s.owed.get('C')!).toBe(NT(598)); // 323.5 + 274.5, one of them rounds up
    expect(checkSettlement(s)).toEqual([]);
    expect(s.paid.get('R')).toBe(NT(1317));
    expect(s.paid.get('J')).toBe(NT(347));
  });
});

describe('rounding', () => {
  test('rounds once on the aggregate, not per item (double-rounding counterexample)', () => {
    // Three items of NT$1 split equally between A and B: per-item rounding would give A 3, B 0 (or 2/1 imbalance);
    // aggregate exact is 1.5 each.
    const lines = [1, 1, 1].map(() => newLine({ amount: NT(1), assignment: { allocation: { kind: 'equal', memberIds: ['A', 'B'] }, origin: 'manual' } }));
    const s = settleSession(newSession({ members: [member('A'), member('B')], receipts: [newReceipt({ lines, payment: { kind: 'single', memberId: 'A' } })] }));
    expect([...s.owed.values()].sort()).toEqual([NT(1), NT(2)]);
  });
  test('ties broken by member order', () => {
    const out = roundShares(new Map([['A', frac(150)], ['B', frac(150)]]), 300, 100, ['B', 'A']);
    expect(out.get('B')).toBe(200);
    expect(out.get('A')).toBe(100);
  });
  test('non-whole totals settle in cents', () => {
    const s = settleSession(newSession({ members: [member('A')], receipts: [newReceipt({ lines: [newLine({ amount: 1050, assignment: sole('A') })], payment: { kind: 'single', memberId: 'A' } })] }));
    expect(s.quantum).toBe(1);
  });
});

describe('invariants (property-based)', () => {
  const ids = ['A', 'B', 'C', 'D'];
  const allocArb: fc.Arbitrary<Allocation> = fc.oneof(
    fc.constantFrom(...ids).map((m): Allocation => ({ kind: 'sole', memberId: m })),
    fc.subarray(ids, { minLength: 1 }).map((ms): Allocation => ({ kind: 'equal', memberIds: ms })),
    fc.subarray(ids, { minLength: 1 }).chain((ms) => fc.tuple(...ms.map(() => fc.integer({ min: 1, max: 7 }))).map((ws): Allocation => ({ kind: 'shares', shares: ms.map((m, i) => ({ memberId: m, weight: ws[i]! })) }))),
  );
  const receiptArb = fc.record({
    lines: fc.array(fc.record({ dollars: fc.integer({ min: -500, max: 20000 }), alloc: allocArb }), { minLength: 1, maxLength: 12 }),
    payer: fc.constantFrom(...ids),
  });
  test('settlements conserve money and clear every balance', () => {
    fc.assert(
      fc.property(fc.array(receiptArb, { minLength: 1, maxLength: 3 }), (receipts) => {
        const session = newSession({
          members: ids.map(member),
          receipts: receipts.map((r) =>
            newReceipt({ lines: r.lines.map((l) => newLine({ amount: NT(l.dollars), assignment: { allocation: l.alloc, origin: 'manual' } })), payment: { kind: 'single', memberId: r.payer } }),
          ),
        });
        const s = settleSession(session);
        expect(s.ok).toBe(true);
        expect(checkSettlement(s)).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});
