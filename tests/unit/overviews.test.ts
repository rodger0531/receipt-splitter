// Session overviews: what Home and Insights read instead of every session, kept in step with the sessions on every write.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, test } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { OVERVIEW_VERSION, sessionOverview } from '../../src/core/overview.ts';
import { monthlySpending } from '../../src/core/insights.ts';
import { sessionProgress } from '../../src/core/progress.ts';
import type { Member, Session } from '../../src/core/types.ts';
import { mutateSession } from '../../src/app/data.ts';
import { exportBackup, previewBackup, restoreBackup } from '../../src/storage/backup.ts';
import { AppDB, db as appDb } from '../../src/storage/db.ts';
import { deleteSession, duplicateSession, getSetting, saveSession, setSetting, startQuickSession, savePerson, syncOverviews } from '../../src/storage/repo.ts';

const fresh = () => new AppDB(`test-${crypto.randomUUID()}`);
const member = (id: string): Member => ({ personId: id, name: id, initials: id, color: '' });
const sole = (memberId: string) => ({ allocation: { kind: 'sole' as const, memberId }, origin: 'manual' as const });
const trip = (date: string, opts: { assigned?: boolean } = {}): Session =>
  newSession({
    date,
    members: [member('R'), member('J')],
    receipts: [
      newReceipt({
        date,
        lines: [newLine({ description: '鮮奶', amount: 30000, assignment: opts.assigned ? sole('J') : null })],
        printedTotal: 30000,
        reviewed: true,
        payment: { kind: 'single', memberId: 'R' },
      }),
    ],
  });

/** The overviews stored, against those the sessions stored give. */
async function inStep(db: AppDB) {
  const sessions = await db.sessions.toArray();
  const overviews = await db.overviews.toArray();
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  expect(overviews.sort(byId)).toEqual(sessions.map(sessionOverview).sort(byId));
}

describe('overview', () => {
  test('says what Home shows: progress, total, month, members', () => {
    const s = trip('2026-11-30', { assigned: true });
    const o = sessionOverview(s);
    const { toCheck: _, ...progress } = sessionProgress(s);
    expect(o).toMatchObject({ id: s.id, month: '2026-11', receipts: 1, total: 30000, isReturn: false, members: s.members, progress: { ...progress, toCheck: null } });
    expect(o.progress.settled).toBe(true);
    expect(o.progress.transfers).toEqual([{ from: 'J', to: 'R', amount: 30000 }]);
  });
  test('names the receipt to check by id and section only', () => {
    const s = trip('2026-12-01');
    s.receipts[0]!.lines[0]!.amount = null;
    expect(sessionOverview(s).progress.toCheck).toEqual({ id: s.receipts[0]!.id, section: s.receipts[0]!.section });
  });
});

describe('overview table', () => {
  test('follows saves, edits, duplicates, deletes and restores', async () => {
    const db = fresh();
    const a = await saveSession(db, trip('2026-12-01'));
    const b = await saveSession(db, trip('2026-12-02'));
    await inStep(db);
    a.receipts[0]!.lines[0]!.assignment = sole('J');
    await saveSession(db, a);
    expect((await db.overviews.get(a.id))?.progress.settled).toBe(true);
    await duplicateSession(db, a.id);
    await deleteSession(db, b.id);
    await inStep(db);
    expect(await db.overviews.get(b.id)).toBeUndefined();

    const other = fresh();
    await saveSession(other, trip('2026-10-01'));
    const preview = previewBackup(JSON.stringify(await exportBackup(db)));
    if (!preview.ok) throw new Error(preview.errors.join());
    await restoreBackup(other, preview.backup, 'merge');
    await inStep(other);
    expect(await other.overviews.count()).toBe(3);
    await restoreBackup(other, preview.backup, 'replace');
    await inStep(other);
    expect(await other.overviews.count()).toBe(2);
  });

  test('an autosave edit (mutateSession) updates it', async () => {
    const s = await saveSession(appDb, trip('2026-12-03'));
    await mutateSession(s.id, (x) => void (x.receipts[0]!.lines[0]!.assignment = sole('J')));
    expect((await appDb.overviews.get(s.id))?.progress.settled).toBe(true);
    await deleteSession(appDb, s.id);
  });

  test('a quick start takes its people from the last trip that is not a return', async () => {
    const db = fresh();
    const r = await savePerson(db, { id: 'R', name: 'R', initials: 'R', color: '', archived: false });
    await savePerson(db, { id: 'J', name: 'J', initials: 'J', color: '', archived: false });
    await savePerson(db, { id: 'K', name: 'K', initials: 'K', color: '', archived: false });
    const last = trip('2026-12-01');
    last.members = [member(r.id), member('K')];
    last.receipts = [];
    await saveSession(db, last);
    const ret = newSession({ name: 'return', members: [member('J')], returnOf: { sessionId: last.id, name: '' } });
    await db.sessions.put(ret); // a return saved later (its refund check is beside the point here)
    await db.overviews.put(sessionOverview({ ...ret, updatedAt: '2999-01-01T00:00:00.000Z' }));
    expect((await startQuickSession(db))?.members.map((m) => m.personId)).toEqual(['R', 'K']);
  });

  test('upgrading a version 4 database fills it from the sessions', async () => {
    const name = `test-${crypto.randomUUID()}`;
    const v4 = new Dexie(name);
    v4.version(1).stores({ people: 'id, name', presets: 'id, name', sessions: 'id, updatedAt', skuNames: 'sku', draftPhotos: 'id, sessionId, createdAt', settings: 'key' });
    v4.version(2).stores({ prices: 'id, key, date, sessionId' });
    v4.version(3).stores({ sessions: 'id, updatedAt, returnOf.sessionId' });
    v4.version(4).stores({});
    await v4.table('sessions').bulkPut([trip('2026-11-02'), trip('2026-12-07', { assigned: true })]);
    v4.close();
    const db = new AppDB(name);
    await inStep(db);
    expect(await db.overviews.count()).toBe(2);
  });

  test('a check at start fixes overviews that are missing, out of date or left over', async () => {
    const db = fresh();
    const a = await saveSession(db, trip('2026-12-01'));
    const b = await saveSession(db, trip('2026-12-02'));
    expect(await syncOverviews(db)).toBe(2); // the first check builds them all again (no version stored yet)
    expect(await syncOverviews(db)).toBe(0);
    await db.overviews.delete(a.id); // missing
    await db.sessions.put({ ...b, name: 'renamed', updatedAt: '2999-01-01T00:00:00.000Z' }); // written around saveSession
    await db.overviews.put({ ...sessionOverview(a), id: 'gone' }); // its session is gone
    expect(await syncOverviews(db)).toBe(3);
    await inStep(db);
    expect((await db.overviews.get(b.id))?.name).toBe('renamed');
  });

  test('a new way of working overviews out rebuilds them all at the next check', async () => {
    const db = fresh();
    const a = await saveSession(db, trip('2026-12-01'));
    await syncOverviews(db);
    expect(await getSetting(db, 'overviewVersion', null)).toBe(OVERVIEW_VERSION);
    await db.overviews.put({ ...sessionOverview(a), total: 1 }); // as an older version worked it out, same updatedAt
    expect(await syncOverviews(db)).toBe(0); // same version: trusted
    await setSetting(db, 'overviewVersion', OVERVIEW_VERSION - 1);
    expect(await syncOverviews(db)).toBe(1);
    expect((await db.overviews.get(a.id))?.total).toBe(30000);
  });

  test('a session that cannot be summed up does not stop the upgrade, nor the check, nor the others', async () => {
    const name = `test-${crypto.randomUUID()}`;
    const v4 = new Dexie(name);
    v4.version(1).stores({ people: 'id, name', presets: 'id, name', sessions: 'id, updatedAt', skuNames: 'sku', draftPhotos: 'id, sessionId, createdAt', settings: 'key' });
    v4.version(2).stores({ prices: 'id, key, date, sessionId' });
    v4.version(3).stores({ sessions: 'id, updatedAt, returnOf.sessionId' });
    v4.version(4).stores({});
    const good = trip('2026-12-01');
    const bad = trip('2026-12-02') as unknown as { receipts: { lines?: unknown }[] };
    delete bad.receipts[0]!.lines; // stored by some older build: no lines at all
    await v4.table('sessions').bulkPut([good, bad]);
    v4.close();
    const db = new AppDB(name);
    expect((await db.overviews.toArray()).map((o) => o.id)).toEqual([good.id]);
    expect(await db.sessions.count()).toBe(2); // the database opened, with everything in it
    await syncOverviews(db);
    expect(await db.overviews.count()).toBe(1);
  });
});

describe('months in Insights', () => {
  test('a trip counts in the month its overview gives, whatever the time zone says now', () => {
    const s = newSession({ date: null, createdAt: '2026-11-30T17:00:00.000Z', members: [member('R'), member('J')] });
    s.receipts = trip('2026-12-01', { assigned: true }).receipts;
    const stored = (x: Session) => (x.id === s.id ? '2026-12' : '');
    expect(monthlySpending([s], '2026-12', stored).sessions).toBe(1);
    expect(monthlySpending([s], '2026-11', stored).sessions).toBe(0);
  });
});
