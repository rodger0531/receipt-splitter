import 'fake-indexeddb/auto';
import Dexie, { liveQuery } from 'dexie';
import { expect, test, vi } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { exportBackup, restoreBackup } from '../../src/storage/backup.ts';
import { AppDB } from '../../src/storage/db.ts';
import { deleteSession, duplicateSession, loadSplitHistory, saveSession } from '../../src/storage/repo.ts';

const trip = (id: string, ...skus: string[]) => newSession({
  id, date: '2026-10-01',
  receipts: [newReceipt({ lines: skus.map((sku) => newLine({
    sku, amount: 100, assignment: { origin: 'manual', allocation: { kind: 'sole', memberId: id } },
  })) })],
});
const history = (db: AppDB) => loadSplitHistory(db, 'm', '2026-10-02', ['123', '456']);
const fresh = () => new AppDB(crypto.randomUUID());

test('reads matching trips once, on either side of the current id, without loading sessions', async () => {
  const db = fresh();
  for (const s of [trip('a', '123', '456', '789'), trip('m', '123'), trip('z', '456'), trip('b', '789')]) {
    await saveSession(db, s);
  }
  const reads: string[] = [];
  db.sessions.hook('reading', () => { throw new Error('read full trip'); });
  db.splits.hook('reading', (row) => { reads.push(row.id); return row; });
  const result = await history(db);
  expect(reads).toEqual(['a', 'z']);
  expect(result.get('123')).toEqual([{ kind: 'sole', memberId: 'a' }]);
  expect(result.get('456')).toHaveLength(2);
  expect(result.has('789')).toBe(false);
});

test('history tracks edits, copies, deletions and both restore modes', async () => {
  const db = fresh();
  const s = await saveSession(db, trip('a', '123'));
  const backup = await exportBackup(db);
  const copy = await duplicateSession(db, s.id);
  expect((await history(db)).get('123')).toHaveLength(2);
  await deleteSession(db, copy.id);
  s.receipts[0]!.lines[0]!.assignment = null;
  await saveSession(db, s, 'assignments');
  expect((await history(db)).size).toBe(0);
  await deleteSession(db, s.id); // a merge keeps the newer copy, so only a deleted trip comes back
  await restoreBackup(db, backup, 'merge');
  expect((await history(db)).get('123')).toHaveLength(1);
  await saveSession(db, trip('z', '456'));
  await restoreBackup(db, backup, 'replace');
  expect([...(await history(db)).keys()]).toEqual(['123']);
});

test('version 6 sessions populate the split index on upgrade', async () => {
  const name = crypto.randomUUID();
  const old = new Dexie(name);
  old.version(6).stores({ sessions: 'id, updatedAt, returnOf.sessionId' });
  await old.table('sessions').add(trip('a', '123'));
  old.close();
  expect((await history(new AppDB(name))).get('123')).toHaveLength(1);
});

test('a live suggestion query ignores current-trip assignments but picks up other trips', async () => {
  const db = fresh();
  await saveSession(db, trip('m', '123'));
  const results: number[] = [];
  const sub = liveQuery(() => history(db)).subscribe((h) => results.push(h.size));
  try {
    await vi.waitFor(() => expect(results).toEqual([0]));
    const current = (await db.sessions.get('m'))!;
    current.receipts[0]!.lines[0]!.assignment = null;
    await saveSession(db, current, 'assignments');
    await saveSession(db, trip('ma', '123'));
    await vi.waitFor(() => expect(results.at(-1)).toBe(1));
    expect(results).toEqual([0, 1]);
  } finally {
    sub.unsubscribe();
  }
});
