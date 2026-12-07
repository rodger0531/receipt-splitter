// Suggested splits from earlier sessions.
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { splitHistory, suggestFor } from '../../src/core/learn.ts';
import type { Allocation, Session } from '../../src/core/types.ts';

const milk = (allocation: Allocation | null, sku: string | null = '123', description = '鮮奶') =>
  newLine({ description, sku, amount: 9900, assignment: allocation ? { allocation, origin: 'manual' } : null });
const trip = (date: string, ...lines: ReturnType<typeof milk>[]): Session => newSession({ date, receipts: [newReceipt({ date, lines })] });
const sole = (memberId: string): Allocation => ({ kind: 'sole', memberId });

describe('suggested splits', () => {
  test('the newest split, and how many of the last trips agree', () => {
    const sessions = [trip('2026-09-01', milk(sole('R'))), trip('2026-10-01', milk(sole('J'))), trip('2026-11-01', milk(sole('J')))];
    const history = splitHistory(sessions, 'current');
    expect(suggestFor(history, { sku: '123', description: '' }, ['R', 'J'])).toEqual({ allocation: sole('J'), times: 2 });
  });
  test('equal splits match whatever the member order', () => {
    const sessions = [trip('2026-10-01', milk({ kind: 'equal', memberIds: ['J', 'R'] })), trip('2026-11-01', milk({ kind: 'equal', memberIds: ['R', 'J'] }))];
    expect(suggestFor(splitHistory(sessions, 'x'), { sku: '123', description: '' }, ['R', 'J'])?.times).toBe(2);
  });
  test('no suggestion when someone in it left, for fixed amounts, unassigned lines, this session or returns', () => {
    const fixed: Allocation = { kind: 'fixed', fixed: [{ memberId: 'R', amount: 100 }], remainder: { kind: 'sole', memberId: 'J' } };
    expect(suggestFor(splitHistory([trip('2026-11-01', milk(sole('C')))], 'x'), { sku: '123', description: '' }, ['R', 'J'])).toBeNull();
    expect(suggestFor(splitHistory([trip('2026-11-01', milk(fixed))], 'x'), { sku: '123', description: '' }, ['R', 'J'])).toBeNull();
    expect(suggestFor(splitHistory([trip('2026-11-01', milk(null))], 'x'), { sku: '123', description: '' }, ['R', 'J'])).toBeNull();
    const current = trip('2026-12-01', milk(sole('R')));
    expect(suggestFor(splitHistory([current], current.id), { sku: '123', description: '' }, ['R', 'J'])).toBeNull();
    const ret = { ...trip('2026-12-01', milk(sole('R'))), returnOf: { sessionId: 'a', name: 'a' } };
    expect(suggestFor(splitHistory([ret], 'x'), { sku: '123', description: '' }, ['R', 'J'])).toBeNull();
  });
  test('lines without a product number match by name', () => {
    const history = splitHistory([trip('2026-11-01', milk(sole('R'), null, ' Hot  Dog'))], 'x');
    expect(suggestFor(history, { sku: null, description: 'hot dog' }, ['R'])?.allocation).toEqual(sole('R'));
  });
});
