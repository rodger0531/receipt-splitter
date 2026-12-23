import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, test } from 'vitest';
import { AppDB } from '../../src/storage/db.ts';
import { addDraftPhoto, deleteSession, duplicateSession, purgeDraftPhotos, removePerson, RepoError, savePerson, savePreset, saveSession, saveCaptureOrder, sellerNameMap, unscannedPhotos } from '../../src/storage/repo.ts';
import { exportBackup, previewBackup, restoreBackup } from '../../src/storage/backup.ts';
import { csvCell, settlementCsv } from '../../src/core/export.ts';
import { memberFromPerson, newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { nextReviewAction, receiptStatus } from '../../src/core/session.ts';
import { settleSession } from '../../src/core/settle.ts';
import type { Person } from '../../src/core/types.ts';
import { seedDevReceipts } from '../../src/dev/receipts.ts';

let db: AppDB;
beforeEach(async () => {
  db = new AppDB(`test-${crypto.randomUUID()}`);
  await db.open();
});
const person = (initials: string, extra: Partial<Person> = {}): Person => ({ id: crypto.randomUUID(), name: initials, initials, color: '#123', archived: false, ...extra });

describe('development receipts', () => {
  test('seed once across simultaneous starts and exercise different receipt states', async () => {
    await Promise.all([seedDevReceipts(db), seedDevReceipts(db)]);
    expect(await db.sessions.count()).toBe(4);
    expect(await db.people.count()).toBe(3);
    expect(await db.draftPhotos.count()).toBe(0);

    const equal = (await db.sessions.get('dev-receipt-equal'))!;
    expect(equal.receipts[0]!.lines.map((line) => line.assignment?.allocation.kind)).toEqual(['sole', 'equal', 'equal', undefined]);
    expect(settleSession(equal).owedDetail.problems.map((problem) => problem.message)).toEqual(['unassigned']);
    expect(settleSession((await db.sessions.get('dev-receipt-custom'))!).ok).toBe(true);
    expect(settleSession((await db.sessions.get('dev-receipt-multiple'))!)).toMatchObject({ ok: true, total: 211700 });

    const receipt = (await db.sessions.get('dev-receipt-review'))!.receipts[0]!;
    expect(nextReviewAction(receipt)?.kind).toBe('unknown');
    for (const line of receipt.lines) {
      if (line.review.alternatives.length) {
        line.amount = line.review.alternatives[0]!;
        line.review.confirmed = true;
      }
    }
    expect(receiptStatus(receipt)).toMatchObject({ state: 'matched', canMarkReviewed: true });
  });

  test('keeps existing people and sessions as well as later edits and deletions', async () => {
    const existingPerson = await savePerson(db, person('J'));
    await saveSession(db, newSession({ id: 'dev-receipt-equal', name: 'Previously edited demo' }));
    await seedDevReceipts(db);
    expect(await db.people.toArray()).toEqual([existingPerson]);
    expect((await db.sessions.get('dev-receipt-equal'))?.name).toBe('Previously edited demo');
    await db.sessions.update('dev-receipt-review', { name: 'Review in progress' });
    await deleteSession(db, 'dev-receipt-custom');
    await seedDevReceipts(db);
    expect((await db.sessions.get('dev-receipt-review'))?.name).toBe('Review in progress');
    expect(await db.sessions.get('dev-receipt-custom')).toBeUndefined();
  });
});

describe('people', () => {
  test('initials are unique, case-insensitive, among active people', async () => {
    await savePerson(db, person('R'));
    await expect(savePerson(db, person('r'))).rejects.toBeInstanceOf(RepoError);
    await savePerson(db, person('J'));
    expect((await db.people.toArray()).map((p) => p.initials).sort()).toEqual(['J', 'R']);
  });
  test('a person used by a session is archived, otherwise deleted', async () => {
    const r = await savePerson(db, person('R'));
    const c = await savePerson(db, person('C'));
    await saveSession(db, newSession({ members: [memberFromPerson(r)] }));
    expect(await removePerson(db, r.id)).toBe('archived');
    expect(await removePerson(db, c.id)).toBe('deleted');
    expect((await db.people.get(r.id))?.archived).toBe(true);
    // An archived person's initials can be reused.
    await savePerson(db, person('R'));
  });
  test('deleting a person removes them from presets', async () => {
    const r = await savePerson(db, person('R'));
    const j = await savePerson(db, person('J'));
    const preset = await savePreset(db, { id: 'p', name: 'Costco', memberIds: [r.id, j.id], defaultMemberId: j.id, defaultPayerId: r.id });
    await removePerson(db, j.id);
    expect(await db.presets.get(preset.id)).toMatchObject({ memberIds: [r.id], defaultMemberId: null });
  });
});

describe('sessions', () => {
  test('duplicate remaps line ids and coupon links; delete removes photos', async () => {
    const item = newLine({ amount: 41900 });
    const coupon = newLine({ kind: 'coupon', amount: -8400, appliesTo: item.id });
    const s = await saveSession(db, newSession({ name: 'Trip', receipts: [newReceipt({ lines: [item, coupon] })] }));
    const copy = await duplicateSession(db, s.id);
    const [ci, cc] = copy.receipts[0]!.lines;
    expect(ci!.id).not.toBe(item.id);
    expect(cc!.appliesTo).toBe(ci!.id);
    await addDraftPhoto(db, s.id, new Blob(['x']), 1, 1);
    await deleteSession(db, s.id);
    expect(await db.draftPhotos.count()).toBe(0);
    expect(await db.sessions.count()).toBe(1);
  });
  test('a copy of a return is an ordinary trip, not a second return', async () => {
    const ret = newSession({ members: [], returnOf: { sessionId: 'orig', name: 'Trip' }, receipts: [newReceipt({ lines: [newLine({ amount: -100, returnOf: { receiptId: 'r', lineId: 'l' } })], printedTotal: -100 })] });
    await saveSession(db, ret);
    const copy = await duplicateSession(db, ret.id);
    expect(copy.returnOf).toBeUndefined();
    expect(copy.receipts[0]!.lines[0]!.returnOf).toBeUndefined();
    expect(await db.sessions.where('returnOf.sessionId').equals('orig').count()).toBe(1);
  });
  test('invalid sessions are rejected', async () => {
    await expect(saveSession(db, { ...newSession(), currency: 'USD' } as never)).rejects.toThrow();
  });
  test('unscanned photos come back in the order last arranged on Capture; new ones after', async () => {
    const s = await saveSession(db, newSession());
    const [a, b, c] = [await addDraftPhoto(db, s.id, new Blob(['a']), 1, 1), await addDraftPhoto(db, s.id, new Blob(['b']), 1, 1), await addDraftPhoto(db, s.id, new Blob(['c']), 1, 1)];
    expect((await unscannedPhotos(db, s.id)).map((p) => p.id)).toEqual([a.id, b.id, c.id]);
    await saveCaptureOrder(db, s.id, [c.id, a.id]);
    const d = await addDraftPhoto(db, s.id, new Blob(['d']), 1, 1);
    expect((await unscannedPhotos(db, s.id)).map((p) => p.id)).toEqual([c.id, a.id, b.id, d.id]);
  });
  test('shop names by tax ID: only names someone gave, the latest named winning (not the latest changed session)', async () => {
    const at = (updated: string, merchant: string, namedAt: string | null, sellerId = '00690819') => ({ ...newSession({ receipts: [newReceipt({ merchant, sellerId, ...(namedAt ? { merchantNamedAt: namedAt } : {}) })] }), updatedAt: updated });
    await db.sessions.bulkPut([
      at('2026-12-07T00:00:00Z', '盛禾', '2026-11-01T00:00:00Z'), // named long ago, the session changed since
      at('2026-12-01T00:00:00Z', '盛禾商行', '2026-12-01T00:00:00Z'),
      at('2026-12-05T00:00:00Z', '_馬商行', null), // as read, never named
      at('2026-12-06T00:00:00Z', '富澤', null, '69390600'),
    ]);
    expect(Object.fromEntries(sellerNameMap(await db.sessions.toArray()))).toEqual({ '00690819': '盛禾商行' });
  });
  test('cleanup reads only sessions with live photos and skips image bytes', async () => {
    const owner = await saveSession(db, newSession());
    await saveSession(db, newSession());
    const reads: string[] = [];
    db.sessions.hook('reading', (s) => { reads.push(s.id); return s; });
    db.draftPhotos.hook('reading', () => { throw new Error('loaded photo bytes'); });
    expect(await purgeDraftPhotos(db)).toBe(0);
    expect(reads).toEqual([]);
    await addDraftPhoto(db, owner.id, new Blob(['photo']), 1, 1);
    expect(await purgeDraftPhotos(db)).toBe(0);
    expect(reads).toEqual([owner.id]);
    expect(await purgeDraftPhotos(db, 7, Date.now() + 8 * 86_400_000)).toBe(1);
    expect(reads).toEqual([owner.id]);
  });
  test('draft photos are stored as bytes (Safari fails on Blobs) and read back as Blobs; older Blob rows still read', async () => {
    const s = await saveSession(db, newSession());
    const p = await addDraftPhoto(db, s.id, new Blob(['jpeg bytes'], { type: 'image/jpeg' }), 3, 4);
    const raw = await db.draftPhotos.db.table('draftPhotos').toCollection().raw().first();
    expect(raw.bytes).toBeInstanceOf(ArrayBuffer);
    expect(raw.blob).toBeUndefined();
    const read = await db.draftPhotos.get(p.id);
    expect(read?.blob.type).toBe('image/jpeg');
    expect(await read?.blob.text()).toBe('jpeg bytes');
    expect((await unscannedPhotos(db, s.id))[0]).toMatchObject({ id: p.id, width: 3, height: 4 });
    await db.draftPhotos.add({ id: 'old', sessionId: s.id, blob: new Blob(['old']), width: 1, height: 1, createdAt: new Date().toISOString() });
    expect(await (await db.draftPhotos.get('old'))?.blob.text()).toBe('old');
  });
  test('draft photos expire after 7 days; photos used by receipts go once the session is reviewed', async () => {
    const s = await saveSession(db, newSession({ receipts: [newReceipt({ reviewed: false })] }));
    await addDraftPhoto(db, s.id, new Blob(['x']), 1, 1);
    expect(await purgeDraftPhotos(db, 7)).toBe(0);
    expect(await purgeDraftPhotos(db, 7, Date.now() + 8 * 86_400_000)).toBe(1);
    const used = await addDraftPhoto(db, s.id, new Blob(['x']), 1, 1);
    const waiting = await addDraftPhoto(db, s.id, new Blob(['y']), 1, 1); // picked, not scanned yet
    await saveSession(db, { ...s, receipts: s.receipts.map((r) => ({ ...r, reviewed: true, photos: [{ photoId: used.id, region: null }] })) });
    expect(await purgeDraftPhotos(db, 7)).toBe(1);
    expect((await db.draftPhotos.toArray()).map((p) => p.id)).toEqual([waiting.id]);
    expect((await unscannedPhotos(db, s.id)).map((p) => p.id)).toEqual([waiting.id]);
    expect(await purgeDraftPhotos(db, 7, Date.now() + 8 * 86_400_000)).toBe(1); // still expires
  });
});

describe('backup', () => {
  test('round trip, merge and replace', async () => {
    const r = await savePerson(db, person('R'));
    await saveSession(db, newSession({ name: 'A', members: [memberFromPerson(r)] }));
    await db.skuNames.put({ sku: '179556', name: '牛肉捲', updatedAt: 'now' });
    const text = JSON.stringify(await exportBackup(db));
    const preview = previewBackup(text);
    expect(preview.ok && preview.counts).toEqual({ people: 1, presets: 0, sessions: 1, skuNames: 1 });

    const other = new AppDB(`test-${crypto.randomUUID()}`);
    await savePerson(other, person('X'));
    if (!preview.ok) throw new Error('preview failed');
    await restoreBackup(other, preview.backup, 'merge');
    expect(await other.people.count()).toBe(2);
    await restoreBackup(other, preview.backup, 'replace');
    expect(await other.people.count()).toBe(1);
  });
  test('scan notes survive, translated ones and the plain text of older receipts', async () => {
    const warnings = [{ key: 'photoOrder' as const, vars: { photo: 2 } }, 'Photo 2 may be out of order.'];
    await saveSession(db, newSession({ receipts: [newReceipt({ warnings })] }));
    const preview = previewBackup(JSON.stringify(await exportBackup(db)));
    expect(preview.ok && preview.backup.sessions[0]!.receipts[0]!.warnings).toEqual(warnings);
  });
  test('malformed files are rejected with readable errors and change nothing', async () => {
    await savePerson(db, person('R'));
    expect(previewBackup('{oops')).toEqual({ ok: false, errors: ['not valid JSON'] });
    const bad = previewBackup(JSON.stringify({ format: 'receipt-splitter-backup', version: 1, exportedAt: 'x', people: [{ id: 1 }], presets: [], sessions: [], skuNames: [] }));
    expect(bad.ok).toBe(false);
    expect(await db.people.count()).toBe(1);
  });
});

describe('backup: duplicates inside a session', () => {
  test('a session listing a member twice, or a receipt twice, is rejected and changes nothing', async () => {
    const r = await savePerson(db, person('R'));
    const j = await savePerson(db, person('J'));
    await saveSession(db, newSession({ name: 'A', members: [memberFromPerson(r), memberFromPerson(j)] }));
    const backup = await exportBackup(db);
    const twiceMember = structuredClone(backup);
    twiceMember.sessions[0]!.members.push(structuredClone(twiceMember.sessions[0]!.members[0]!));
    const preview = previewBackup(JSON.stringify(twiceMember));
    expect(preview.ok).toBe(false);
    expect(!preview.ok && preview.errors.join()).toMatch(/duplicate member/);
    const twiceReceipt = structuredClone(backup);
    const rec = newReceipt({ lines: [newLine({ amount: 100 })] });
    twiceReceipt.sessions[0]!.receipts.push(rec, structuredClone(rec));
    expect(previewBackup(JSON.stringify(twiceReceipt)).ok).toBe(false);
    expect((await db.sessions.toArray()).map((s) => s.members.length)).toEqual([2]);
  });
  test('a session already holding the same receipt twice cannot be settled', () => {
    const r = memberFromPerson(person('R')), j = memberFromPerson(person('J'));
    const rec = newReceipt({ lines: [newLine({ amount: 10000, assignment: { allocation: { kind: 'sole', memberId: j.personId }, origin: 'manual' } })], printedTotal: 10000, payment: { kind: 'single', memberId: r.personId } });
    const once = settleSession(newSession({ members: [r, j], receipts: [rec] }));
    expect(once.ok).toBe(true);
    const twice = settleSession(newSession({ members: [r, j], receipts: [rec, structuredClone(rec)] }));
    expect(twice.ok).toBe(false);
    expect(twice.blockers.join()).toMatch(/listed twice/);
  });
  test('a session already holding a duplicate member cannot be settled (nothing to share or export)', () => {
    const r = memberFromPerson(person('R')), j = memberFromPerson(person('J'));
    const line = newLine({ amount: 10000, assignment: { allocation: { kind: 'equal', memberIds: [r.personId, j.personId] }, origin: 'manual' } });
    const s = newSession({ members: [r, j, { ...r }], receipts: [newReceipt({ lines: [line], printedTotal: 10000, payment: { kind: 'single', memberId: r.personId } })] });
    const st = settleSession(s);
    expect(st.ok).toBe(false);
    expect(st.blockers.join()).toMatch(/listed twice/);
  });
});

describe('export', () => {
  test('CSV escapes formula-leading cells', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('-80')).toBe("'-80");
    expect(csvCell('a,b')).toBe('"a,b"');
    const s = newSession({
      members: [{ personId: 'R', name: 'R', initials: 'R', color: '' }],
      receipts: [newReceipt({ lines: [newLine({ description: '=cmd', amount: 1000, assignment: { allocation: { kind: 'sole', memberId: 'R' }, origin: 'manual' } })], payment: { kind: 'single', memberId: 'R' } })],
    });
    expect(settlementCsv(s, settleSession(s))).toContain("'=cmd");
  });
});
