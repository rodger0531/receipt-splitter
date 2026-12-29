import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, test } from 'vitest';
import { memberFromPerson, newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { db } from '../../src/storage/db.ts';
import { addDraftPhoto, getSuggestedPayer, quickStart, replaceDraftPhoto, saveSession, savePerson, startQuickSession } from '../../src/storage/repo.ts';
import { mutateSession } from '../../src/app/data.ts';
import { acceptReceipts } from '../../src/app/scanFlow.ts';
import { suggestedSessionName } from '../../src/core/session.ts';
import type { Person } from '../../src/core/types.ts';

const person = (initials: string, extra: Partial<Person> = {}): Person => ({ id: `p-${initials}`, name: initials, initials, color: '#000', archived: false, ...extra });

beforeEach(async () => {
  await Promise.all([db.people.clear(), db.sessions.clear(), db.overviews.clear(), db.settings.clear(), db.draftPhotos.clear()]);
});

describe('quick start', () => {
  test('no people: nothing to start', async () => {
    expect(await startQuickSession(db)).toBeNull();
  });

  test('first time: everyone active, no default, no payer', async () => {
    for (const i of ['R', 'J', 'X']) await savePerson(db, person(i, i === 'X' ? { archived: true } : {}));
    const s = (await startQuickSession(db, '2026-12-04'))!;
    expect(s.members.map((m) => m.initials).sort()).toEqual(['J', 'R']);
    expect(s).toMatchObject({ name: '', date: '2026-12-04', defaultMemberId: null }); // named by its receipts later
    expect(await getSuggestedPayer(db, s.id)).toBeNull();
  });

  test('later: same people, default member and payer as last time, with current names', async () => {
    const [r, j, c] = await Promise.all(['R', 'J', 'C'].map((i) => savePerson(db, person(i))));
    await saveSession(db, newSession({ members: [r!, j!].map(memberFromPerson), defaultMemberId: r!.id, receipts: [newReceipt({ payment: { kind: 'single', memberId: j!.id } })] }));
    await savePerson(db, { ...j!, name: 'Jay' });
    const s = (await startQuickSession(db))!;
    expect(s.members.map((m) => m.name)).toEqual(['R', 'Jay']);
    expect(s.members.some((m) => m.personId === c!.id)).toBe(false);
    expect(s.defaultMemberId).toBe(r!.id);
    expect(await getSuggestedPayer(db, s.id)).toBe(j!.id);
  });
});

test('an older trip marked paid since does not decide who the next one starts with', async () => {
  const [r, j, c] = await Promise.all(['R', 'J', 'C'].map((i) => savePerson(db, person(i))));
  const old = await saveSession(db, newSession({ createdAt: '2026-11-01T00:00:00.000Z', members: [r!, c!].map(memberFromPerson) }));
  await saveSession(db, newSession({ createdAt: '2026-12-01T00:00:00.000Z', members: [r!, j!].map(memberFromPerson) }));
  await new Promise((res) => setTimeout(res, 5));
  await saveSession(db, { ...old, paidTransfers: [] });
  expect(await quickStart(db)).toMatchObject({ again: true, people: [{ id: 'p-R' }, { id: 'p-J' }] });
});

describe('accepting scanned receipts', () => {
  test('pre-fills the suggested payer and marks it as automatic; keeps payers already set', async () => {
    const [r, j] = await Promise.all(['R', 'J'].map((i) => savePerson(db, person(i))));
    await saveSession(db, newSession({ members: [r!, j!].map(memberFromPerson), receipts: [newReceipt({ payment: { kind: 'single', memberId: r!.id } })] }));
    const s = (await startQuickSession(db))!;
    const scanned = [newReceipt({ lines: [newLine({ amount: 100 })], date: '2026-07-08' }), newReceipt({ payment: { kind: 'single', memberId: j!.id } })];
    expect(await acceptReceipts(s.id, scanned)).toEqual(scanned.map((r) => r.id));
    const saved = (await db.sessions.get(s.id))!;
    expect(saved.receipts[0]).toMatchObject({ payment: { kind: 'single', memberId: r!.id }, paymentAuto: true });
    expect(saved.receipts[1]!.payment).toEqual({ kind: 'single', memberId: j!.id });
    expect(saved.receipts[1]!.paymentAuto).toBeUndefined();
  });
  test('a receipt whose date was not read takes the session date; a date that was read is kept', async () => {
    const [r] = await Promise.all(['R'].map((i) => savePerson(db, person(i))));
    const s = newSession({ members: [memberFromPerson(r!)], date: '2026-12-04' });
    await saveSession(db, s);
    expect(await acceptReceipts(s.id, [newReceipt({ date: '2026-07-08' }), newReceipt({ date: null })])).toHaveLength(2);
    const saved = (await db.sessions.get(s.id))!;
    expect(saved.date).toBe('2026-12-04');
    expect(saved.receipts.map((x) => x.date)).toEqual(['2026-07-08', '2026-12-04']);
  });
  test('an unnamed session is named after its receipts (shop and day); a typed name is kept', async () => {
    const [r] = await Promise.all(['R'].map((i) => savePerson(db, person(i))));
    const s = (await startQuickSession(db, '2026-12-08'))!;
    expect(await acceptReceipts(s.id, [newReceipt({ merchant: '盛禾商行', date: '2026-11-30' })])).toHaveLength(1);
    expect((await db.sessions.get(s.id))!.name).toBe('盛禾商行 11/30');
    const named = newSession({ name: '週末採買', members: [memberFromPerson(r!)], date: '2026-12-08' });
    await saveSession(db, named);
    await acceptReceipts(named.id, [newReceipt({ merchant: '盛禾商行', date: '2026-11-30' })]);
    expect((await db.sessions.get(named.id))!.name).toBe('週末採買');
  });
  test('a session named after its receipts follows them, until someone names it or clears its name', async () => {
    const s = await saveSession(db, newSession({ date: '2026-12-08' }));
    const name = async () => (await db.sessions.get(s.id))!.name;
    const typed = newReceipt({ merchant: '', date: '2026-12-08' });
    await mutateSession(s.id, (x) => void x.receipts.push(typed));
    expect(await name()).toBe(''); // no shop, no name
    await mutateSession(s.id, (x) => void (x.receipts[0]!.merchant = '巷口茶館'));
    expect(await name()).toBe('巷口茶館 12/08');
    await acceptReceipts(s.id, [newReceipt({ merchant: 'Costco', date: '2026-12-08' })]);
    expect(await name()).toBe('巷口茶館、Costco 12/08');
    await mutateSession(s.id, (x) => void (x.receipts = x.receipts.filter((r) => r.id !== typed.id)));
    expect(await name()).toBe('Costco 12/08');
    await mutateSession(s.id, (x) => void (x.name = ''));
    await mutateSession(s.id, (x) => void (x.receipts[0]!.printedTotal = 100));
    expect(await name()).toBe(''); // cleared on purpose
    await mutateSession(s.id, (x) => void (x.name = '週末採買'));
    await mutateSession(s.id, (x) => void (x.receipts = []));
    expect(await name()).toBe('週末採買');
  });
  test('rejects the whole batch when an input photo was replaced, then accepts a fresh scan', async () => {
    const trip = await saveSession(db, newSession());
    const first = await addDraftPhoto(db, trip.id, new Blob(['first']), 10, 10);
    const second = await addDraftPhoto(db, trip.id, new Blob(['second']), 10, 10);
    const scanned = [first, second].map((photo) => newReceipt({ photos: [{ photoId: photo.id, region: null }] }));
    const replacement = { blob: new Blob(['replacement']), width: 10, height: 10 };

    expect(await replaceDraftPhoto(db, second, replacement)).toBe(true);
    expect(await acceptReceipts(trip.id, scanned, [first, second])).toBe('stale');
    expect((await db.sessions.get(trip.id))?.receipts).toEqual([]);

    const updated = (await db.draftPhotos.get(second.id))!;
    expect(await acceptReceipts(trip.id, scanned, [first, updated])).toEqual(scanned.map((r) => r.id));
    expect(await replaceDraftPhoto(db, updated, replacement)).toBe(false);
  });

  test('rejects scan results when a source photo has been deleted', async () => {
    const trip = await saveSession(db, newSession());
    const photo = await addDraftPhoto(db, trip.id, new Blob(['photo']), 10, 10);
    await db.draftPhotos.delete(photo.id);
    const scanned = newReceipt({ photos: [{ photoId: photo.id, region: null }] });
    expect(await acceptReceipts(trip.id, [scanned], [photo])).toBe('stale');
    expect((await db.sessions.get(trip.id))?.receipts).toEqual([]);
  });

  test('accepting the same receipts twice (double tap) adds them once', async () => {
    const [r] = await Promise.all(['R'].map((i) => savePerson(db, person(i))));
    const s = newSession({ members: [memberFromPerson(r!)] });
    await saveSession(db, s);
    const scanned = [newReceipt({ lines: [newLine({ amount: 10000 })] })];
    const [a, b] = await Promise.all([acceptReceipts(s.id, scanned), acceptReceipts(s.id, scanned)]);
    expect([a, b]).toEqual([[scanned[0]!.id], []]);
    expect((await db.sessions.get(s.id))!.receipts.map((x) => x.id)).toEqual([scanned[0]!.id]);
  });
});

describe('invoices and returns in the session', () => {
  test('an invoice already in the session is not added again', async () => {
    const s = await saveSession(db, newSession({ receipts: [newReceipt({ invoiceNumber: 'AB12345678' })] }));
    await acceptReceipts(s.id, [newReceipt({ invoiceNumber: 'AB12345678' }), newReceipt({ invoiceNumber: 'CD12345678' })]);
    expect((await db.sessions.get(s.id))!.receipts.map((r) => r.invoiceNumber)).toEqual(['AB12345678', 'CD12345678']);
  });

  test('quick start takes people and payer from the last trip, not from a return made since', async () => {
    const [r, j] = await Promise.all(['R', 'J'].map((i) => savePerson(db, person(i))));
    const members = [r!, j!].map(memberFromPerson);
    await saveSession(db, newSession({ members, receipts: [newReceipt({ payment: { kind: 'single', memberId: r!.id } })] }));
    await new Promise((res) => setTimeout(res, 5)); // a later updatedAt
    await saveSession(db, newSession({ members, returnOf: { sessionId: 'x', name: 'x' }, receipts: [newReceipt({ lines: [newLine({ amount: -100 })], printedTotal: -100, payment: { kind: 'single', memberId: j!.id } })] }));
    const s = (await startQuickSession(db, '2026-12-07'))!;
    expect(await getSuggestedPayer(db, s.id)).toBe(r!.id);
  });
});

describe('suggested session names', () => {
  test('shop and day of the first dated receipt; two shops joined, more counted; none without a shop', () => {
    const r = (merchant: string, date: string | null = null) => newReceipt({ merchant, date });
    expect(suggestedSessionName({ receipts: [r('Costco', '2026-12-01'), r('Costco')], date: '2026-12-08' })).toBe('Costco 12/01');
    expect(suggestedSessionName({ receipts: [r('Costco', '2026-12-01'), r('盛禾商行')], date: null })).toBe('Costco、盛禾商行 12/01');
    expect(suggestedSessionName({ receipts: [r('Costco'), r('盛禾商行'), r('lululemon')], date: '2026-12-08' })).toBe('Costco +2 12/08');
    expect(suggestedSessionName({ receipts: [r(''), r('Costco', '2026-12-01')], date: '2026-12-08' })).toBe('Costco 12/01');
    for (const receipts of [[], [r('', '2026-12-01')]]) expect(suggestedSessionName({ receipts, date: '2026-12-08' })).toBeNull();
  });
});
