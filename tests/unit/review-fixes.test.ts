// Regression tests for the issues found in the repo review.
import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { checkSettlement, settleSession } from '../../src/core/settle.ts';
import { csvCell, settlementCsv } from '../../src/core/export.ts';
import { scanPhotos, type OcrEngine } from '../../src/ocr/pipeline.ts';
import { db, AppDB } from '../../src/storage/db.ts';
import { deleteSession, addDraftPhoto, saveSession, setSetting } from '../../src/storage/repo.ts';
import { exportBackup, restoreBackup } from '../../src/storage/backup.ts';
import { mutateSession } from '../../src/app/data.ts';
import type { Member } from '../../src/core/types.ts';

const member = (id: string): Member => ({ personId: id, name: id, initials: id, color: '' });
const sole = (memberId: string) => ({ allocation: { kind: 'sole' as const, memberId }, origin: 'manual' as const });

describe('settlement edge cases', () => {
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

describe('scan cancellation', () => {
  test('cancel rejects even if the engine never answers', async () => {
    const hung: OcrEngine = { lines: () => new Promise(() => {}), text: () => new Promise(() => {}) };
    const ctrl = new AbortController();
    const photo = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
    const p = scanPhotos(hung, [photo], { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    await expect(p).rejects.toThrow(/cancelled/);
  });
});

describe('storage cleanup', () => {
  test('replace-restore drops draft photos and session-scoped settings; delete removes its setting', async () => {
    const local = new AppDB(`t-${crypto.randomUUID()}`);
    const s = await saveSession(local, newSession({ name: 'old' }));
    await addDraftPhoto(local, s.id, new Blob(['x']), 1, 1);
    await setSetting(local, `presetForSession:${s.id}`, 'p');
    await setSetting(local, 'photoRetentionDays', 3);
    const empty = await exportBackup(new AppDB(`t-${crypto.randomUUID()}`));
    await restoreBackup(local, empty, 'replace');
    expect(await local.draftPhotos.count()).toBe(0);
    expect(await local.settings.get(`presetForSession:${s.id}`)).toBeUndefined();
    expect((await local.settings.get('photoRetentionDays'))?.value).toBe(3);

    const s2 = await saveSession(local, newSession());
    await setSetting(local, `presetForSession:${s2.id}`, 'p');
    await deleteSession(local, s2.id);
    expect(await local.settings.get(`presetForSession:${s2.id}`)).toBeUndefined();
  });
});

describe('concurrent edits', () => {
  test('overlapping mutateSession calls both apply', async () => {
    const s = await saveSession(db, newSession({ name: 'race', receipts: [newReceipt({ lines: [newLine({ amount: 100 })] })] }));
    const results = await Promise.all([
      mutateSession(s.id, (x) => void (x.receipts[0]!.lines[0]!.amount = 79900)),
      mutateSession(s.id, (x) => void (x.receipts[0]!.lines[0]!.review.confirmed = true)),
      mutateSession(s.id, (x) => void (x.name = 'renamed')),
    ]);
    expect(results).toEqual([true, true, true]);
    const saved = (await db.sessions.get(s.id))!;
    expect(saved.receipts[0]!.lines[0]).toMatchObject({ amount: 79900, review: { confirmed: true } });
    expect(saved.name).toBe('renamed');
  });
  test('a failed save reports false', async () => {
    const s = await saveSession(db, newSession());
    expect(await mutateSession(s.id, (x) => void ((x as { currency: string }).currency = 'USD'))).toBe(false);
  });
});
