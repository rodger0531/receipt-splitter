// Suggested splits from earlier sessions.
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession, sessionDay } from '../../src/core/factory.ts';
import { splitHistory as collect, splitSummary, suggestFor } from '../../src/core/learn.ts';
import type { Allocation, Session } from '../../src/core/types.ts';

const milk = (allocation: Allocation | null, sku: string | null = '123', description = '鮮奶') =>
  newLine({ description, sku, amount: 9900, assignment: allocation ? { allocation, origin: 'manual' } : null });
const trip = (date: string, ...lines: ReturnType<typeof milk>[]): Session => newSession({ date, receipts: [newReceipt({ date, lines })] });
const sole = (memberId: string): Allocation => ({ kind: 'sole', memberId });
const now = { id: 'current', date: '2026-12-07', createdAt: '2026-12-07T02:00:00.000Z' };
const numbered = { sku: '123', description: '' };

function splitHistory(sessions: Session[], current: Pick<Session, 'id' | 'date' | 'createdAt'>) {
  const summaries = sessions.map(splitSummary);
  return collect(summaries, current.id, sessionDay(current), summaries.flatMap((s) => [...s.splits.keys()]));
}

describe('suggested splits', () => {
  test('the newest split, and how many of the last trips agree', () => {
    const sessions = [trip('2026-09-01', milk(sole('R'))), trip('2026-10-01', milk(sole('J'))), trip('2026-11-01', milk(sole('J')))];
    expect(suggestFor(splitHistory(sessions, now), numbered, 'Costco', ['R', 'J'])).toEqual({ allocation: sole('J'), times: 2 });
  });
  test('equal splits match whatever the member order', () => {
    const sessions = [trip('2026-10-01', milk({ kind: 'equal', memberIds: ['J', 'R'] })), trip('2026-11-01', milk({ kind: 'equal', memberIds: ['R', 'J'] }))];
    expect(suggestFor(splitHistory(sessions, now), numbered, 'Costco', ['R', 'J'])?.times).toBe(2);
  });
  test('no suggestion when someone in it left, for fixed amounts, unassigned lines, this session or returns', () => {
    const fixed: Allocation = { kind: 'fixed', fixed: [{ memberId: 'R', amount: 100 }], remainder: { kind: 'sole', memberId: 'J' } };
    expect(suggestFor(splitHistory([trip('2026-11-01', milk(sole('C')))], now), numbered, 'Costco', ['R', 'J'])).toBeNull();
    expect(suggestFor(splitHistory([trip('2026-11-01', milk(fixed))], now), numbered, 'Costco', ['R', 'J'])).toBeNull();
    expect(suggestFor(splitHistory([trip('2026-11-01', milk(null))], now), numbered, 'Costco', ['R', 'J'])).toBeNull();
    const current = trip('2026-12-01', milk(sole('R')));
    expect(suggestFor(splitHistory([current], current), numbered, 'Costco', ['R', 'J'])).toBeNull();
    const ret = { ...trip('2026-12-01', milk(sole('R'))), returnOf: { sessionId: 'a', name: 'a' } };
    expect(suggestFor(splitHistory([ret], now), numbered, 'Costco', ['R', 'J'])).toBeNull();
  });
  test('a trip entered late learns only from trips up to its own day', () => {
    const sessions = [trip('2026-10-01', milk(sole('R'))), trip('2026-12-01', milk(sole('J')))];
    const backdated = { id: 'late', date: '2026-11-01', createdAt: '2026-12-07T02:00:00.000Z' };
    expect(suggestFor(splitHistory(sessions, backdated), numbered, 'Costco', ['R', 'J'])?.allocation).toEqual(sole('R'));
  });
  test('lines without a product number match by name, at the same shop only', () => {
    const history = splitHistory([trip('2026-11-01', milk(sole('R'), null, ' Hot  Dog'))], now);
    expect(suggestFor(history, { sku: null, description: 'hot dog' }, 'Costco', ['R'])?.allocation).toEqual(sole('R'));
    expect(suggestFor(history, { sku: null, description: 'hot dog' }, '全聯', ['R'])).toBeNull();
  });
});
