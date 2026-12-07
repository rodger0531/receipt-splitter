// Third review: price history in backups and upgrades, decimal shares, member removal, links.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, test } from 'vitest';
import { sharesFromInput } from '../../src/core/allocationEdit.ts';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import type { Person, Session } from '../../src/core/types.ts';
import { parseRoute } from '../../src/app/router.ts';
import { memberInUse } from '../../src/features/common.tsx';
import { exportBackup, previewBackup, restoreBackup } from '../../src/storage/backup.ts';
import { AppDB } from '../../src/storage/db.ts';
import { clearPriceHistory, savePerson, saveSession } from '../../src/storage/repo.ts';

const fresh = () => new AppDB(`test-${crypto.randomUUID()}`);
const trip = (date: string, price: number, opts: { reviewed?: boolean; merchant?: string; name?: string } = {}): Session =>
  newSession({ date, receipts: [newReceipt({ date, merchant: opts.merchant ?? 'Costco', section: 'manual', lines: [newLine({ description: opts.name ?? '鮮奶', amount: price })], printedTotal: price, reviewed: opts.reviewed ?? true })] });
const roundTrip = async (from: AppDB, to: AppDB, mode: 'merge' | 'replace') => {
  const preview = previewBackup(JSON.stringify(await exportBackup(from)));
  if (!preview.ok) throw new Error(preview.errors.join('; '));
  await restoreBackup(to, preview.backup, mode);
};

describe('price history', () => {
  test('a long shop and item name still makes a backup that restores', async () => {
    const db = fresh();
    await saveSession(db, trip('2026-12-01', 9900, { merchant: '店'.repeat(60), name: '品'.repeat(200) }));
    expect((await db.prices.toArray())[0]!.key.length).toBeGreaterThan(210);
    await roundTrip(db, fresh(), 'replace');
  });

  test('clearing leaves trips not checked yet free to be recorded later', async () => {
    const db = fresh();
    const open = await saveSession(db, trip('2026-12-01', 9900, { reviewed: false }));
    await clearPriceHistory(db);
    await saveSession(db, { ...open, receipts: open.receipts.map((r) => ({ ...r, reviewed: true })) });
    expect(await db.prices.count()).toBe(1);
  });

  test('replace brings back a backup\'s prices for good, whatever was cleared here', async () => {
    const before = fresh();
    const s = await saveSession(before, trip('2026-11-01', 9900));
    const backup = fresh();
    await roundTrip(before, backup, 'replace'); // a backup taken before clearing
    await clearPriceHistory(before);
    await roundTrip(backup, before, 'replace');
    await saveSession(before, (await before.sessions.get(s.id))!);
    expect(await before.prices.count()).toBe(1);
  });

  test('merge: a session from the backup brings its own prices, not the ones here', async () => {
    const here = fresh();
    const s = await saveSession(here, trip('2026-11-01', 9900));
    const other = fresh();
    await saveSession(other, { ...s, receipts: s.receipts.map((r) => ({ ...r, reviewed: false })) }); // reopened there
    await roundTrip(other, here, 'merge');
    expect(await here.prices.count()).toBe(0);
  });

  test('upgrading keeps prices of deleted trips, rekeyed by shop', async () => {
    const name = `test-${crypto.randomUUID()}`;
    const v3 = new Dexie(name);
    v3.version(1).stores({ people: 'id, name', presets: 'id, name', sessions: 'id, updatedAt', skuNames: 'sku', draftPhotos: 'id, sessionId, createdAt', settings: 'key' });
    v3.version(2).stores({ prices: 'id, key, date, sessionId' });
    v3.version(3).stores({ sessions: 'id, updatedAt, returnOf.sessionId' });
    await v3.table('prices').put({ id: 'r:l', key: 'n:鮮奶', sku: null, description: '鮮奶', date: '2026-10-01', unitPrice: 8900, quantity: 1, net: 8900, sessionId: 'gone', receiptId: 'r' });
    v3.close();
    const db = new AppDB(name);
    expect(await db.prices.toArray()).toMatchObject([{ id: 'r:l', key: 'n:costco:鮮奶', unitPrice: 8900 }]);
  });
});

describe('people, splits, links', () => {
  test('merging another phone\'s people never leaves two active people with the same initials', async () => {
    const here = fresh();
    const other = fresh();
    const p = (id: string): Person => ({ id, name: 'Jay', initials: 'J', color: '#123', archived: false });
    await savePerson(here, p('a'));
    await savePerson(other, p('b'));
    await roundTrip(other, here, 'merge');
    expect((await here.people.toArray()).map((x) => x.initials).sort()).toEqual(['J', 'J2']);
  });

  test('decimal shares are scaled, never dropped', () => {
    expect(sharesFromInput([{ memberId: 'R', text: '1.5' }, { memberId: 'J', text: '1' }])).toEqual({ kind: 'shares', shares: [{ memberId: 'R', weight: 3 }, { memberId: 'J', weight: 2 }] });
    expect(sharesFromInput([{ memberId: 'R', text: '2' }, { memberId: 'J', text: '' }])).toEqual({ kind: 'sole', memberId: 'R' });
    expect(sharesFromInput([{ memberId: 'R', text: '1.2.3' }])).toBeNull();
  });

  test('a NT$0 part of a split payment does not keep someone in the session', () => {
    const s = newSession({ receipts: [newReceipt({ payment: { kind: 'split', parts: [{ memberId: 'R', amount: 100 }, { memberId: 'J', amount: 0 }] } })] });
    expect(memberInUse(s, 'J')).toBe(false);
    expect(memberInUse(s, 'R')).toBe(true);
  });

  test('a cut-off link with a broken % escape is read as text, not thrown', () => {
    expect(parseRoute('#/s/%E0/assign')).toEqual({ name: 'assign', id: '%E0' });
  });
});
