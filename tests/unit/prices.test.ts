// Price history: records from reviewed receipts, the previous trip's price, changes, and the table kept beside sessions.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, test, vi } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { itemKey, unitPriceOf } from '../../src/core/items.ts';
import { previousPrice, priceInsights, priceRecords } from '../../src/core/prices.ts';
import type { Session } from '../../src/core/types.ts';
import { exportBackup, previewBackup, restoreBackup } from '../../src/storage/backup.ts';
import { AppDB } from '../../src/storage/db.ts';
import { deleteSession, saveSession } from '../../src/storage/repo.ts';

const trip = (date: string, price: number, opts: { reviewed?: boolean; coupon?: number } = {}): Session => {
  const milk = newLine({ description: '鮮奶', sku: '123', quantity: 2, unitPrice: price, amount: price * 2 });
  const lines = [milk];
  if (opts.coupon) lines.push(newLine({ kind: 'coupon', description: 'COUPON', amount: -opts.coupon, appliesTo: milk.id }));
  const total = lines.reduce((s, l) => s + l.amount!, 0);
  return newSession({ date, receipts: [newReceipt({ date, lines, printedTotal: total, reviewed: opts.reviewed ?? true })] });
};

describe('items', () => {
  test('the key is the product number, else the shop and the normalised name', () => {
    expect(itemKey({ sku: ' 123 ', description: 'x' }, '全聯')).toBe('123');
    expect(itemKey({ sku: null, description: '  Hot  Dog ' }, 'Costco')).toBe('n:costco:hot dog');
    expect(itemKey({ sku: null, description: '鮮奶' }, '全聯')).not.toBe(itemKey({ sku: null, description: '鮮奶' }, 'Costco'));
    expect(itemKey({ sku: null, description: ' ' }, 'Costco')).toBeNull();
    // A line for the rest of a receipt, or for a whole bill, is no item: no price, no suggested split.
    expect(itemKey(newLine({ description: '整張收據', review: { flagged: false, issues: ['rest'], confirmed: false, alternatives: [] } }), 'Costco')).toBeNull();
  });
  test('unit price: printed, else amount ÷ quantity, else amount', () => {
    expect(unitPriceOf({ unitPrice: 5000, amount: 10000, quantity: 2 })).toBe(5000);
    expect(unitPriceOf({ unitPrice: null, amount: 10000, quantity: 2 })).toBe(5000);
    expect(unitPriceOf({ unitPrice: null, amount: 10000, quantity: null })).toBe(10000);
    expect(unitPriceOf({ unitPrice: null, amount: null, quantity: 1 })).toBeNull();
  });
});

describe('price records', () => {
  test('only reviewed receipts that add up; net after linked coupons; returns give none', () => {
    const [rec] = priceRecords(trip('2026-11-02', 36900, { coupon: 5000 }));
    expect(rec).toMatchObject({ key: '123', date: '2026-11-02', unitPrice: 36900, quantity: 2, net: 68800 });
    expect(priceRecords(trip('2026-11-02', 36900, { reviewed: false }))).toEqual([]);
    const broken = trip('2026-11-02', 36900);
    broken.receipts[0]!.printedTotal = 1;
    expect(priceRecords(broken)).toEqual([]);
    expect(priceRecords({ ...trip('2026-11-02', 36900), returnOf: { sessionId: 'x', name: 'x' } })).toEqual([]);
    // Paid for as it is: as good as reviewed, while it adds up.
    const paid = { ...trip('2026-11-02', 36900, { reviewed: false }), paidTransfers: [{ from: 'J', to: 'R', amount: 100 }] };
    expect(priceRecords(paid)).toHaveLength(1);
    expect(priceRecords({ ...broken, paidTransfers: paid.paidTransfers })).toEqual([]);
  });
  test('previous price, changes and history', () => {
    const records = [trip('2026-09-01', 34900), trip('2026-11-02', 36900), trip('2026-12-07', 39900)].flatMap(priceRecords);
    expect(previousPrice(records, '123', '2026-12-07')?.unitPrice).toBe(36900);
    expect(previousPrice(records, '123', '2026-09-01')).toBeNull();
    const { histories, changes } = priceInsights(records);
    expect(changes).toMatchObject([{ change: 3000, latest: { date: '2026-12-07' }, previous: { date: '2026-11-02' } }]);
    expect(histories.get('123')?.map((r) => r.unitPrice)).toEqual([39900, 36900, 34900]);
    const sameDay = records[2]!;
    const duplicate = { ...sameDay, id: sameDay.id + 'z', unitPrice: 40000 };
    const grouped = priceInsights([...records, duplicate]);
    expect(grouped.histories.get('123')).toHaveLength(3);
    expect(grouped.changes[0]).toMatchObject({ latest: duplicate, change: 3100 });
    // Same price as last time: no change listed.
    expect(priceInsights([trip('2026-11-02', 36900), trip('2026-12-07', 36900)].flatMap(priceRecords)).changes).toEqual([]);
  });
});

describe('price table', () => {
  test('follows saved sessions, outlives deleted ones, and is backed up', async () => {
    const db = new AppDB(`test-${crypto.randomUUID()}`);
    const s = await saveSession(db, trip('2026-11-02', 36900));
    expect(await db.prices.count()).toBe(1);
    // Reopened receipt: its prices go until it is reviewed again.
    await saveSession(db, { ...s, receipts: s.receipts.map((r) => ({ ...r, reviewed: false })) });
    expect(await db.prices.count()).toBe(0);
    await saveSession(db, s);
    await deleteSession(db, s.id);
    expect(await db.prices.count()).toBe(1);

    const backup = await exportBackup(db);
    expect(backup.prices).toHaveLength(1);
    const other = new AppDB(`test-${crypto.randomUUID()}`);
    const preview = previewBackup(JSON.stringify(backup));
    if (!preview.ok) throw new Error(preview.errors.join());
    await restoreBackup(other, preview.backup, 'replace');
    expect(await other.prices.count()).toBe(1);
    // An older backup without prices: rebuilt from its sessions.
    const old = { ...backup, sessions: [trip('2026-12-07', 39900)], prices: undefined };
    const p2 = previewBackup(JSON.stringify(old));
    if (!p2.ok) throw new Error(p2.errors.join());
    await restoreBackup(other, p2.backup, 'replace');
    expect((await other.prices.toArray()).map((r) => r.unitPrice)).toEqual([39900]);
  });

  test('a save that changes no price writes none; a changed or dropped line is written', async () => {
    const db = new AppDB(`test-${crypto.randomUUID()}`);
    const s = await saveSession(db, trip('2026-12-01', 100));
    const put = vi.spyOn(db.prices, 'bulkPut');
    const del = vi.spyOn(db.prices, 'bulkDelete');
    const line = s.receipts[0]!.lines[0]!;
    line.assignment = { allocation: { kind: 'sole', memberId: 'x' }, origin: 'manual' };
    await saveSession(db, s);
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    line.description = '鮮奶 2L';
    await saveSession(db, s);
    expect(put).toHaveBeenCalledTimes(1);
    expect((await db.prices.toArray()).map((p) => p.description)).toEqual(['鮮奶 2L']);
    s.receipts[0]!.reviewed = false;
    await saveSession(db, s);
    expect(del).toHaveBeenCalledTimes(1);
    expect(await db.prices.count()).toBe(0);
  });
  test('upgrading a version 1 database fills the table from its sessions', async () => {
    const name = `test-${crypto.randomUUID()}`;
    const v1 = new Dexie(name);
    v1.version(1).stores({ people: 'id, name', presets: 'id, name', sessions: 'id, updatedAt', skuNames: 'sku', draftPhotos: 'id, sessionId, createdAt', settings: 'key' });
    await v1.table('sessions').bulkPut([trip('2026-11-02', 36900), trip('2026-12-07', 39900, { reviewed: false })]);
    v1.close();
    const db = new AppDB(name);
    expect((await db.prices.toArray()).map((r) => r.unitPrice)).toEqual([36900]);
  });
});

describe('clearing the price history', () => {
  test('cleared prices stay out when their sessions are saved again, and a restore keeps a cleared history cleared', async () => {
    const { clearPriceHistory } = await import('../../src/storage/repo.ts');
    const db = new AppDB(`test-${crypto.randomUUID()}`);
    const s = await saveSession(db, trip('2026-11-02', 36900));
    await clearPriceHistory(db);
    expect(await db.prices.count()).toBe(0);
    // Renaming the trip (or marking a transfer paid) saves it again: its old prices do not come back.
    await saveSession(db, { ...s, name: 'renamed' });
    expect(await db.prices.count()).toBe(0);
    // A trip reviewed after clearing is recorded.
    await saveSession(db, trip('2026-12-07', 39900));
    expect(await db.prices.count()).toBe(1);

    // A new-format backup whose history was cleared restores without those prices, and they stay out.
    const backup = await exportBackup(db);
    const other = new AppDB(`test-${crypto.randomUUID()}`);
    const preview = previewBackup(JSON.stringify(backup));
    if (!preview.ok) throw new Error(preview.errors.join());
    await restoreBackup(other, preview.backup, 'replace');
    expect((await other.prices.toArray()).map((r) => r.unitPrice)).toEqual([39900]);
    await saveSession(other, (await other.sessions.get(s.id))!);
    expect((await other.prices.toArray()).map((r) => r.unitPrice)).toEqual([39900]);
  });
});
