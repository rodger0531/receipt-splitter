import { afterEach, describe, expect, test, vi } from 'vitest';
import { newLine, newReceipt, suggestInitials } from '../../src/core/factory.ts';
import { nextReviewAction } from '../../src/core/session.ts';
import type { Allocation, ReceiptLine } from '../../src/core/types.ts';
import { clearsCustomSplit, customEditorValues, describeAllocation, everyone, hasEveryone, percentToShares, sharesToPercent, toggleEveryone, toggleMember } from '../../src/core/allocationEdit.ts';
import { parseRoute, routePath, type Route } from '../../src/app/router.ts';
import { translate } from '../../src/app/i18n.ts';
import { readThemePref, resolveMode } from '../../src/app/theme.ts';
import { readPref, writePref } from '../../src/app/localPrefs.ts';
import { en } from '../../src/locales/en.ts';
import { zhTW } from '../../src/locales/zh-TW.ts';

const order = ['R', 'J', 'C'];
const members = order.map((id) => ({ personId: id, name: id, initials: id, color: '' }));

describe('chip toggling', () => {
  test('none → sole → equal → back', () => {
    let a = toggleMember(null, 'J', order);
    expect(a).toEqual({ kind: 'sole', memberId: 'J' });
    a = toggleMember(a, 'R', order);
    expect(a).toEqual({ kind: 'equal', memberIds: ['R', 'J'] }); // session order, not tap order
    a = toggleMember(a, 'J', order);
    expect(a).toEqual({ kind: 'sole', memberId: 'R' });
    expect(toggleMember(a, 'R', order)).toBeNull();
  });
  test('custom split collapses to its members when tapped', () => {
    expect(toggleMember({ kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 2 }] }, 'C', order)).toEqual({ kind: 'equal', memberIds: ['R', 'J', 'C'] });
    expect(everyone(order)).toEqual({ kind: 'equal', memberIds: order });
  });
  test('全 toggles between everyone and nobody', () => {
    expect(toggleEveryone(null, order)).toEqual({ kind: 'equal', memberIds: order });
    expect(toggleEveryone({ kind: 'sole', memberId: 'J' }, order)).toEqual({ kind: 'equal', memberIds: order });
    expect(toggleEveryone({ kind: 'equal', memberIds: order }, order)).toBeNull();
    // A custom split that already includes everyone counts as everyone, so 全 clears it.
    const custom = { kind: 'fixed', fixed: [{ memberId: 'J', amount: 100 }], remainder: { kind: 'equal', memberIds: ['R', 'C'] } } satisfies Allocation;
    expect(hasEveryone(custom, order)).toBe(true);
    expect(toggleEveryone(custom, order)).toBeNull();
    // …and that loses the custom numbers, so the page asks first; a plain equal split or a partial one does not.
    expect(clearsCustomSplit(custom, order)).toBe(true);
    expect(clearsCustomSplit({ kind: 'shares', shares: order.map((memberId) => ({ memberId, weight: 1 })) }, order)).toBe(true);
    expect(clearsCustomSplit({ kind: 'equal', memberIds: order }, order)).toBe(false);
    expect(clearsCustomSplit({ kind: 'shares', shares: [{ memberId: 'R', weight: 1 }, { memberId: 'J', weight: 3 }] }, order)).toBe(false);
    expect(clearsCustomSplit(null, order)).toBe(false);
    expect(hasEveryone(null, order)).toBe(false);
    expect(hasEveryone({ kind: 'equal', memberIds: ['R', 'J'] }, order)).toBe(false);
    expect(toggleEveryone(null, ['R'])).toEqual({ kind: 'sole', memberId: 'R' });
    expect(toggleEveryone({ kind: 'sole', memberId: 'R' }, ['R'])).toBeNull();
  });
  test('percent → integer weights, only when it sums to 100', () => {
    expect(percentToShares([{ memberId: 'R', percent: 50 }, { memberId: 'J', percent: 50 }])).toEqual({ kind: 'shares', shares: [{ memberId: 'R', weight: 500 }, { memberId: 'J', weight: 500 }] });
    expect(percentToShares([{ memberId: 'R', percent: 33.3 }, { memberId: 'J', percent: 66.7 }])).not.toBeNull();
    expect(percentToShares([{ memberId: 'R', percent: 60 }, { memberId: 'J', percent: 50 }])).toBeNull();
    expect(percentToShares([{ memberId: 'R', percent: 100 }])).toEqual({ kind: 'sole', memberId: 'R' });
  });
  test('descriptions', () => {
    expect(describeAllocation({ kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 2 }] }, members)).toBe('J 1 : R 2');
    expect(describeAllocation({ kind: 'fixed', fixed: [{ memberId: 'J', amount: 10000 }], remainder: { kind: 'equal', memberIds: ['R', 'C'] } }, members)).toBe('J NT$100 + R+C');
  });
});

describe('router', () => {
  test('round-trips every route', () => {
    const routes: Route[] = [
      { name: 'home' }, { name: 'people' }, { name: 'settings' }, { name: 'newSession' },
      { name: 'session', id: 'a' }, { name: 'capture', id: 'a' }, { name: 'receipt', id: 'a', receiptId: 'b' }, { name: 'assign', id: 'a' }, { name: 'settle', id: 'a' },
    ];
    for (const r of routes) expect(parseRoute(routePath(r))).toEqual(r);
    expect(parseRoute('#/nonsense')).toEqual({ name: 'home' });
  });
});

describe('i18n', () => {
  test('zh-TW covers every key and placeholders match', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(vars(zhTW[key]), key).toEqual(vars(en[key]));
    }
    expect(translate('en', 'home.receipts', { n: 1 })).toBe('1 receipt');
    expect(translate('en', 'receipt.lines', { n: 1 })).toBe('1 line');
    expect(translate('en', 'home.receipts', { n: 3 })).toBe('3 receipts');
  });
});

describe('custom split editor reopens as saved', () => {
  test('shares, fixed + remainder, and plain splits', () => {
    expect(customEditorValues({ kind: 'shares', shares: [{ memberId: 'a', weight: 1 }, { memberId: 'b', weight: 2 }] })).toEqual({ mode: 'shares', weights: { a: '1', b: '2' }, fixed: {}, restIds: [] });
    expect(customEditorValues({ kind: 'fixed', fixed: [{ memberId: 'a', amount: 5000 }], remainder: { kind: 'equal', memberIds: ['b', 'c'] } })).toEqual({ mode: 'fixed', weights: {}, fixed: { a: 5000 }, restIds: ['b', 'c'] });
    expect(customEditorValues({ kind: 'equal', memberIds: ['a', 'b'] }).weights).toEqual({ a: '1', b: '1' });
    expect(customEditorValues({ kind: 'shares', shares: [{ memberId: 'a', weight: 33.333333 }, { memberId: 'b', weight: 66.666667 }] }).weights).toEqual({ a: '33.3333', b: '66.6667' });
    expect(customEditorValues(null)).toEqual({ mode: 'shares', weights: {}, fixed: {}, restIds: [] });
    // Entered as 30% / 70%: saved in tenths of a percent, reopened as percent.
    expect(customEditorValues(percentToShares([{ memberId: 'a', percent: 30 }, { memberId: 'b', percent: 70 }]))).toMatchObject({ mode: 'percent', weights: { a: '30', b: '70' } });
  });
});

describe('receipt review: one next action', () => {
  const line = (amount: number | null, extra: Partial<ReceiptLine> = {}) => newLine({ amount, ...extra });
  const flagged = (alternatives: number[] = []) => ({ flagged: true, issues: [], confirmed: false, alternatives });
  test('in order: unknown amounts, lines to check, a difference (with the line that explains it), payer, done', () => {
    const a = line(null), b = line(10000, { review: flagged() }), c = line(5000);
    expect(nextReviewAction(newReceipt({ lines: [c, b, a] }))).toEqual({ kind: 'unknown', lineId: a.id, count: 1 });
    expect(nextReviewAction(newReceipt({ lines: [c, b] }))).toMatchObject({ kind: 'check', lineId: b.id, count: 1 });
    const d = line(10000, { review: { flagged: false, issues: [], confirmed: false, alternatives: [18000] } });
    expect(nextReviewAction(newReceipt({ lines: [c, d], printedTotal: 23000 }))).toEqual({ kind: 'difference', difference: -8000, suspect: { lineId: d.id, amount: 18000 } });
    expect(nextReviewAction(newReceipt({ lines: [c], printedTotal: 9000 }))).toEqual({ kind: 'difference', difference: -4000, suspect: null });
    expect(nextReviewAction(newReceipt({ lines: [c], printedTotal: 5000 }))).toEqual({ kind: 'payer' });
    expect(nextReviewAction(newReceipt({ lines: [c], printedTotal: 5000, payment: { kind: 'single', memberId: 'r' }, paymentAuto: true }))).toEqual({ kind: 'payer' });
    expect(nextReviewAction(newReceipt({ lines: [c], printedTotal: 5000, payment: { kind: 'single', memberId: 'r' } }))).toEqual({ kind: 'done' });
    expect(nextReviewAction(newReceipt({ lines: [c], reviewed: true }))).toBeNull();
  });
  test('the first line in the order shown', () => {
    const a = line(100, { review: flagged() }), b = line(200, { review: flagged() });
    expect(nextReviewAction(newReceipt({ lines: [a, b] }), [b.id, a.id])).toMatchObject({ lineId: b.id, count: 2 });
  });
});

test('a blank receipt asks for its items; with only a total typed, for the difference', () => {
  expect(nextReviewAction(newReceipt())).toEqual({ kind: 'empty' });
  expect(nextReviewAction(newReceipt({ printedTotal: 120000 }))).toEqual({ kind: 'difference', difference: -120000, suspect: null });
});

describe('initials from a name', () => {
  test('the first letter, or the last character of a Chinese name', () => {
    expect(suggestInitials(' rodger ', [])).toBe('R');
    expect(suggestInitials('陳美玲', [])).toBe('玲');
    expect(suggestInitials('  ', [])).toBe('');
  });
  test('taken (in any case): longer, then numbered; never over 4 characters', () => {
    expect(suggestInitials('Ray', ['r'])).toBe('RA');
    expect(suggestInitials('Ray Lin', ['R'])).toBe('RL');
    expect(suggestInitials('王美玲', ['玲'])).toBe('美玲');
    expect(suggestInitials('R', ['R', 'R2'])).toBe('R3');
    expect(suggestInitials('Rodger', ['R', 'RO', 'ROD', 'RODG'])).toBe('R2');
    const taken: string[] = [];
    for (let i = 0; i < 150; i++) taken.push(suggestInitials('👨‍👩‍👧 Family', taken));
    expect(new Set(taken).size).toBe(150);
    expect(taken.every((x) => x.length > 0 && x.length <= 4)).toBe(true);
  });
});

describe('shares → percent', () => {
  test('keeps the split and adds up to 100', () => {
    expect(sharesToPercent({ a: '1', b: '2' })).toEqual({ a: '33.3', b: '66.7' });
    expect(sharesToPercent({ a: '1', b: '1', c: '1' })).toEqual({ a: '33.4', b: '33.3', c: '33.3' });
    expect(sharesToPercent({ a: '', b: '0' })).toEqual({});
  });
});

describe('theme', () => {
  test('a choice wins; "system" follows the phone', () => {
    expect(resolveMode('dark', false)).toBe('dark');
    expect(resolveMode('light', true)).toBe('light');
    expect(resolveMode('system', true)).toBe('dark');
    expect(resolveMode('system', false)).toBe('light');
  });
});

describe('device preferences', () => {
  afterEach(() => vi.unstubAllGlobals());
  test('storage that throws gives the defaults instead of stopping the app', () => {
    const boom = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: boom, setItem: boom, removeItem: boom });
    expect(readPref('theme')).toBeNull();
    expect(readThemePref()).toBe('system');
    expect(() => writePref('theme', 'dark')).not.toThrow();
    expect(() => writePref('theme', null)).not.toThrow();
  });
  test('saved values are read back', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    writePref('theme', 'dark');
    expect(readThemePref()).toBe('dark');
    writePref('theme', null);
    expect(readThemePref()).toBe('system');
  });
});

describe('review actions on a receipt marked reviewed', () => {
  test('still sound: nothing to do; no longer adds up: says what to fix', () => {
    const r = newReceipt({ printedTotal: 10000, lines: [newLine({ amount: 10000 })], payment: { kind: 'single', memberId: 'R' }, reviewed: true });
    expect(nextReviewAction(r)).toBeNull();
    r.printedTotal = 12000; // e.g. an old backup
    expect(nextReviewAction(r)).toMatchObject({ kind: 'difference', difference: -2000 });
  });
});
