// Storage: cleanup, concurrent edits, duplicates, kept photos, price history in backups and upgrades, people, links.
import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { db, AppDB } from '../../src/storage/db.ts';
import { deleteSession, addDraftPhoto, saveSession, setSetting, duplicateSession, purgeDraftPhotos, clearPriceHistory, savePerson } from '../../src/storage/repo.ts';
import { exportBackup, restoreBackup, previewBackup } from '../../src/storage/backup.ts';
import { dismissFailedEdit, mutateSession, useFailedEdits } from '../../src/app/data.ts';
import type { Session, Person } from '../../src/core/types.ts';
import Dexie from 'dexie';
import { sharesFromInput } from '../../src/core/allocationEdit.ts';
import { parseRoute } from '../../src/app/router.ts';
import { memberInUse } from '../../src/features/common.tsx';

const fresh = () => new AppDB(`test-${crypto.randomUUID()}`);
const trip = (date: string, price: number, opts: { reviewed?: boolean; merchant?: string; name?: string } = {}): Session =>
  newSession({ date, receipts: [newReceipt({ date, merchant: opts.merchant ?? 'Costco', section: 'manual', lines: [newLine({ description: opts.name ?? '鮮奶', amount: price })], printedTotal: price, reviewed: opts.reviewed ?? true })] });
const roundTrip = async (from: AppDB, to: AppDB, mode: 'merge' | 'replace') => {
  const preview = previewBackup(JSON.stringify(await exportBackup(from)));
  if (!preview.ok) throw new Error(preview.errors.join('; '));
  await restoreBackup(to, preview.backup, mode);
};

test('a reviewed copy keeps its own prices through assignment edits and restore', async () => {
  const local = fresh(), restored = fresh();
  const original = trip('2026-12-01', 9000);
  original.members = [{ personId: 'R', name: 'R', initials: 'R', color: '#123456' }];
  await saveSession(local, original);
  const copy = await duplicateSession(local, original.id);
  const receipt = copy.receipts[0]!;
  receipt.lines[0]!.assignment = { origin: 'manual', allocation: { kind: 'sole', memberId: 'R' } };
  await saveSession(local, copy, 'assignments');
  await roundTrip(local, restored, 'replace');
  const prices = restored.prices.where('sessionId').equals(copy.id);
  expect(await prices.toArray()).toMatchObject([{ receiptId: receipt.id, unitPrice: 9000 }]);
  receipt.date = '2026-12-02';
  await saveSession(restored, copy);
  expect(await prices.toArray()).toMatchObject([{ date: receipt.date }]);
});

describe('storage cleanup', () => {
  test('replace-restore drops draft photos and session-scoped settings; delete removes its setting', async () => {
    const local = new AppDB(`t-${crypto.randomUUID()}`);
    const s = await saveSession(local, newSession({ name: 'old' }));
    await addDraftPhoto(local, s.id, new Blob(['x']), 1, 1);
    await setSetting(local, `payerForSession:${s.id}`, 'p');
    await setSetting(local, 'photoRetentionDays', 3);
    const empty = await exportBackup(new AppDB(`t-${crypto.randomUUID()}`));
    await restoreBackup(local, empty, 'replace');
    expect(await local.draftPhotos.count()).toBe(0);
    expect(await local.settings.get(`payerForSession:${s.id}`)).toBeUndefined();
    expect((await local.settings.get('photoRetentionDays'))?.value).toBe(3);

    const s2 = await saveSession(local, newSession());
    await setSetting(local, `payerForSession:${s2.id}`, 'p');
    await deleteSession(local, s2.id);
    expect(await local.settings.get(`payerForSession:${s2.id}`)).toBeUndefined();
  });
});

describe('concurrent edits', () => {
  test('assignment edits update the overview without reading prices', async () => {
    const s = await saveSession(db, trip('2026-12-01', 9000));
    const prices = await db.prices.where('sessionId').equals(s.id).toArray();
    expect(prices).toHaveLength(1);
    const fail = () => { throw new Error('unexpected price read'); };
    db.prices.hook('reading', fail);
    try {
      expect(await mutateSession(s.id, (next) => {
        next.receipts[0]!.lines[0]!.assignment = { origin: 'manual', allocation: { kind: 'sole', memberId: 'R' } };
      }, { edit: 'assignments' })).toBe(true);
    } finally {
      db.prices.hook('reading').unsubscribe(fail);
    }
    const saved = (await db.sessions.get(s.id))!;
    expect(saved.receipts[0]!.lines[0]!.assignment?.allocation.kind).toBe('sole');
    expect((await db.overviews.get(s.id))?.updatedAt).toBe(saved.updatedAt);
    expect(await db.prices.where('sessionId').equals(s.id).toArray()).toEqual(prices);
  });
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
    const failed = useFailedEdits.getState()[s.id]?.[0];
    expect(failed?.issue).toBe('invalid');
    dismissFailedEdit(s.id, failed!.key);
  });
  test('a quota error keeps the mutation available, and retry persists it once', async () => {
    const session = await saveSession(db, newSession());
    const fail = () => { throw new DOMException('out of space', 'QuotaExceededError'); };
    db.sessions.hook('updating', fail);
    try {
      expect(await mutateSession(session.id, (s) => void (s.name = 'Draft'))).toBe(false);
      expect((await db.sessions.get(session.id))?.name).toBe('');
    } finally {
      db.sessions.hook('updating').unsubscribe(fail);
    }
    const pending = useFailedEdits.getState()[session.id]?.[0];
    expect(pending?.issue).toBe('quota');
    expect(await pending?.retry()).toBe(true);
    expect((await db.sessions.get(session.id))?.name).toBe('Draft');
    expect(useFailedEdits.getState()[session.id]).toEqual([]);
  });
  test('an invalidated scan aborts before its session write commits', async () => {
    const session = await saveSession(db, newSession());
    let current = true;
    const invalidate = () => { current = false; };
    db.sessions.hook('updating', invalidate);
    try {
      expect(await mutateSession(session.id, (s) => void (s.name = 'Aborted scan'), { retain: false, current: () => current })).toBe(false);
    } finally {
      db.sessions.hook('updating').unsubscribe(invalidate);
    }
    expect((await db.sessions.get(session.id))?.name).toBe('');
  });
  test('a removed trip does not get recreated by a pending edit', async () => {
    const session = await saveSession(db, newSession());
    await deleteSession(db, session.id);
    expect(await mutateSession(session.id, (s) => void (s.name = 'Draft'))).toBe(false);
    const pending = useFailedEdits.getState()[session.id]?.[0];
    expect(pending?.issue).toBe('missing');
    expect(await pending?.retry()).toBe(false);
    expect(await db.sessions.get(session.id)).toBeUndefined();
    dismissFailedEdit(session.id, pending!.key);
  });

});

describe('storage', () => {
  test('duplicating a session with an 80-character name stays valid', async () => {
    const db = new AppDB(`t-${crypto.randomUUID()}`);
    const s = await saveSession(db, newSession({ name: 'x'.repeat(80) }));
    const copy = await duplicateSession(db, s.id);
    expect(copy.name).toHaveLength(80);
    expect(copy.name.endsWith(' (copy)')).toBe(true);
  });
  test('photos of a "reviewed" receipt that no longer reconciles are kept', async () => {
    const db = new AppDB(`t-${crypto.randomUUID()}`);
    const s0 = await saveSession(db, newSession());
    const photo = await addDraftPhoto(db, s0.id, new Blob(['x']), 1, 1);
    const r = newReceipt({ reviewed: true, printedTotal: 10000, lines: [newLine({ amount: 9000 })], photos: [{ photoId: photo.id, region: null }] });
    const s = await saveSession(db, { ...s0, receipts: [r] });
    expect(await purgeDraftPhotos(db, 7)).toBe(0);
    await saveSession(db, { ...s, receipts: [{ ...r, printedTotal: 9000 }] });
    expect(await purgeDraftPhotos(db, 7)).toBe(1);
  });
});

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

  test('merge: a trip or item name changed here after the backup is kept, with its prices', async () => {
    const here = fresh();
    const s = await saveSession(here, trip('2026-11-01', 9900));
    await here.skuNames.put({ sku: '1', name: 'old', updatedAt: '2026-11-01' });
    const older = fresh();
    await roundTrip(here, older, 'replace');
    await here.sessions.update(s.id, { updatedAt: '2026-11-01T00:00:00.000Z' });
    await older.sessions.update(s.id, { updatedAt: '2026-10-01T00:00:00.000Z' });
    await saveSession(here, { ...trip('2026-11-01', 8800), id: s.id, name: 'edited since' });
    await here.skuNames.put({ sku: '1', name: 'corrected', updatedAt: '2026-11-02' });
    await roundTrip(older, here, 'merge');
    expect((await here.sessions.get(s.id))?.name).toBe('edited since');
    expect((await here.overviews.get(s.id))?.name).toBe('edited since');
    expect((await here.prices.toArray()).map((p) => p.unitPrice)).toEqual([8800]);
    expect((await here.skuNames.get('1'))?.name).toBe('corrected');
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

  test('a merge adds missing people, presets and rules, and never undoes a change to the ones here', async () => {
    const here = fresh(), backup = fresh();
    const person = (id: string, name: string, initials: string): Person => ({ id, name, initials, color: '#123', archived: false });
    const preset = (id: string, name: string) => ({ id, name, memberIds: ['a'], defaultMemberId: null, defaultPayerId: null });
    const rule = (sku: string, memberId: string) => ({ sku, label: sku, allocation: { kind: 'sole' as const, memberId } });
    await backup.people.bulkPut([person('a', 'Jay', 'J'), person('b', 'Kim', 'K')]);
    await backup.presets.bulkPut([preset('p', 'Old'), preset('q', 'New')]);
    await backup.itemRules.bulkPut([rule('1', 'a'), rule('2', 'a')]);
    await here.people.put(person('a', 'Kay', 'K')); // renamed since, to initials the backup gives someone else
    await here.presets.put(preset('p', 'Renamed'));
    await here.itemRules.put(rule('1', 'b'));
    await roundTrip(backup, here, 'merge');
    expect((await here.people.orderBy('id').toArray()).map((p) => [p.name, p.initials])).toEqual([['Kay', 'K'], ['Kim', 'K2']]);
    expect((await here.presets.orderBy('id').toArray()).map((p) => p.name)).toEqual(['Renamed', 'New']);
    expect((await here.itemRules.orderBy('sku').toArray()).map((r) => r.allocation)).toEqual([rule('1', 'b').allocation, rule('2', 'a').allocation]);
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
