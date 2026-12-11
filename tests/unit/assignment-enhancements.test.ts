import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { quantityFromInput } from '../../src/core/allocationEdit.ts';
import { memberBreakdown } from '../../src/core/export.ts';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { suggestRule } from '../../src/core/learn.ts';
import { settleSession } from '../../src/core/settle.ts';
import type { ItemRule, Member } from '../../src/core/types.ts';
import { bulkAssignments, setAssignment, undoAssignments } from '../../src/features/assign/bulkAssignments.ts';
import { exportBackup, previewBackup, restoreBackup } from '../../src/storage/backup.ts';
import { AppDB } from '../../src/storage/db.ts';
import { saveSession } from '../../src/storage/repo.ts';

const members: Member[] = ['R', 'J'].map((id) => ({ personId: id, initials: id, name: id, color: '#000000' }));

test('quantity splits preserve counts, apply discounts proportionally and require the current quantity', async () => {
  const allocation = quantityFromInput([{ memberId: 'R', text: '2' }, { memberId: 'J', text: '4' }], 6);
  expect(quantityFromInput([{ memberId: 'R', text: '2.5' }], 6)).toBeNull();
  expect(quantityFromInput([{ memberId: 'R', text: '4' }], 6)).toBeNull();
  expect(allocation).toMatchObject({ kind: 'shares', quantity: 6 });
  const item = newLine({ quantity: 6, amount: 6600, assignment: { origin: 'manual', allocation: allocation! } });
  const credit = newLine({ kind: 'coupon', amount: -600, appliesTo: item.id });
  const receipt = newReceipt({ lines: [item, credit], printedTotal: 6000, payment: { kind: 'single', memberId: 'R' } });
  const session = newSession({ members, receipts: [receipt] });
  const db = new AppDB(`quantity-${crypto.randomUUID()}`);
  try {
    await saveSession(db, session);
    const saved = (await db.sessions.get(session.id))!;
    const result = settleSession(saved);
    expect(result.owed.get('J')).toBe(4000);
    expect(memberBreakdown(saved, result).get('R')?.[0]?.split).toEqual({ kind: 'quantity', units: 2, total: 6 });
    saved.receipts[0]!.lines[0]!.quantity = 5;
    expect(settleSession(saved).owedDetail.problems[0]?.message).toContain('unit counts');
  } finally {
    await db.delete();
  }
});

test('a bulk undo restores prior custom assignments and leaves subsequent edits intact', () => {
  const first = newLine({ assignment: { origin: 'manual', allocation: { kind: 'shares', shares: [{ memberId: 'R', weight: 1 }, { memberId: 'J', weight: 2 }] } } });
  const second = newLine();
  const receipt = newReceipt({ lines: [first, second] });
  const session = newSession({ members, receipts: [receipt] });
  const target = (id: string) => ({ id, receiptId: receipt.id });
  const changes = bulkAssignments(session, [first, second].map((line) => ({ target: target(line.id), allocation: { kind: 'sole', memberId: 'R' } })));
  expect(changes).toHaveLength(2);
  setAssignment(session, target(second.id), { kind: 'sole', memberId: 'J' });
  expect(undoAssignments(session, changes)).toBe(1);
  expect(first.assignment?.allocation.kind).toBe('shares');
  expect(second.assignment?.allocation).toEqual({ kind: 'sole', memberId: 'J' });
});

test('saved rules round-trip in backups and suggest only to compatible groups', async () => {
  const db = new AppDB(`rules-${crypto.randomUUID()}`);
  const restored = new AppDB(`rules-${crypto.randomUUID()}`);
  try {
    const rule: ItemRule = { sku: '1234', label: 'Bottles', allocation: { kind: 'equal', memberIds: ['R', 'J'] } };
    await db.itemRules.put(rule);
    const preview = previewBackup(JSON.stringify(await exportBackup(db)));
    if (!preview.ok) throw new Error(preview.errors.join(', '));
    await restoreBackup(restored, preview.backup, 'replace');
    const saved = await restored.itemRules.get(rule.sku);
    expect(saved).toEqual(rule);
    expect(suggestRule(saved, ['R'])).toBeNull();
    expect(suggestRule(saved, ['R', 'J', 'C'])).toMatchObject({ rule: true, allocation: rule.allocation });
  } finally {
    await Promise.all([db.delete(), restored.delete()]);
  }
});
