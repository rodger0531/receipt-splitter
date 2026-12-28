// Data access. Functions take the db so tests can use an isolated instance.
import { localDate, memberFromPerson, newId, newSession, nowIso } from '../core/factory.ts';
import type { Person, Preset, Session } from '../core/types.ts';
import { OVERVIEW_VERSION, sessionOverview } from '../core/overview.ts';
import { splitHistory, splitSummary } from '../core/learn.ts';
import { priceRecords } from '../core/prices.ts';
import { invalidPicks, returnedLines, type ReturnPick } from '../core/returns.ts';
import { receiptStatus } from '../core/session.ts';
import { safeOverview, type AppDB, type DraftPhoto, type StoredPhoto } from './db.ts';
import { personSchema, presetSchema, sessionSchema } from './schemas.ts';

export class RepoError extends Error {}
/** A return would give back more than a line has left (after the other returns of it). */
export class RefundTooLargeError extends RepoError {}

const normInitials = (s: string) => s.trim().toUpperCase();

// ---- people ---------------------------------------------------------------

export async function savePerson(db: AppDB, p: Person): Promise<Person> {
  const person = personSchema.parse({ ...p, name: p.name.trim(), initials: normInitials(p.initials) }) as Person;
  const clash = (await db.people.toArray()).find((o) => o.id !== person.id && !o.archived && !person.archived && normInitials(o.initials) === person.initials);
  if (clash) throw new RepoError(`initials ${person.initials} already used by ${clash.name}`);
  await db.people.put(person);
  return person;
}

/** Sessions keep a member snapshot, so a referenced person is archived rather than deleted. */
export async function removePerson(db: AppDB, id: string): Promise<'deleted' | 'archived'> {
  return db.transaction('rw', db.people, db.sessions, db.presets, async () => {
    const used = (await db.sessions.toArray()).some((s) => s.members.some((m) => m.personId === id));
    if (used) {
      await db.people.update(id, { archived: true });
      return 'archived';
    }
    await db.people.delete(id);
    for (const preset of await db.presets.toArray()) {
      if (preset.memberIds.includes(id)) {
        await db.presets.put({
          ...preset,
          memberIds: preset.memberIds.filter((m) => m !== id),
          defaultMemberId: preset.defaultMemberId === id ? null : preset.defaultMemberId,
          defaultPayerId: preset.defaultPayerId === id ? null : preset.defaultPayerId,
        });
      }
    }
    return 'deleted';
  });
}

// ---- presets --------------------------------------------------------------

export async function savePreset(db: AppDB, p: Preset): Promise<Preset> {
  const preset = presetSchema.parse({ ...p, name: p.name.trim() }) as Preset;
  if (preset.defaultMemberId && !preset.memberIds.includes(preset.defaultMemberId)) throw new RepoError('default member must be in the preset');
  if (preset.defaultPayerId && !preset.memberIds.includes(preset.defaultPayerId)) throw new RepoError('default payer must be in the preset');
  await db.presets.put(preset);
  return preset;
}

// ---- sessions -------------------------------------------------------------

export async function loadSplitHistory(db: AppDB, id: string, day: string, keys: string[]) {
  // Dexie observes range endpoints too. Keep [key, id, 0] strictly between the ranges.
  const matches = await Promise.all(keys.flatMap((key) => [
    db.splits.where('items').between([key], [key, id]).primaryKeys(),
    db.splits.where('items').between([key, id, 1], [key, []]).primaryKeys(),
  ]));
  const ids = [...new Set(matches.flat())].sort();
  const rows = await db.splits.bulkGet(ids);
  return splitHistory(rows.filter((row) => row !== undefined), id, day, keys);
}

export type SessionEdit = 'full' | 'assignments';
export const sessionTables = (db: AppDB, edit: SessionEdit) =>
  edit === 'assignments' ? [db.sessions, db.splits, db.overviews] : [db.sessions, db.splits, db.overviews, db.prices, db.settings];

export async function saveSession(db: AppDB, s: Session, edit: SessionEdit = 'full'): Promise<Session> {
  const session = { ...s, updatedAt: nowIso() };
  sessionSchema.parse(session);
  await db.transaction('rw', sessionTables(db, edit), async () => {
    // Checked here, in the same transaction as the write: two returns saved at once (two taps, two tabs) are checked
    // one after the other, and so is an edit to a refund on its receipt.
    if (session.returnOf) await checkRefunds(db, session);
    await db.sessions.put(session);
    await db.splits.put(splitSummary(session));
    await db.overviews.put(sessionOverview(session));
    if (edit === 'full') await syncPrices(db, session);
  });
  return session;
}

/**
 * A return's refunds, per original line, must fit what each line has left after the other returns of it. Refunds as
 * already saved are not checked again: the trip may have been corrected since, and the return must stay editable.
 */
async function checkRefunds(db: AppDB, ret: Session): Promise<void> {
  const original = await db.sessions.get(ret.returnOf!.sessionId);
  if (!original) return; // the trip was deleted: nothing left to check against
  const others = (await db.sessions.where('returnOf.sessionId').equals(original.id).toArray()).filter((s) => s.id !== ret.id);
  const picks = new Map<string, ReturnPick>();
  for (const r of ret.receipts) {
    for (const l of r.lines) {
      if (!l.returnOf) continue;
      const p = picks.get(l.returnOf.lineId) ?? { receiptId: l.returnOf.receiptId, lineId: l.returnOf.lineId, amount: 0 };
      p.amount -= l.amount ?? 0;
      picks.set(l.returnOf.lineId, p);
    }
  }
  const saved = await db.sessions.get(ret.id);
  const before = returnedLines(original, saved ? [saved] : []);
  const changed = [...picks.values()].filter((p) => p.amount !== before.get(p.lineId));
  if (invalidPicks(original, others, changed).length) throw new RefundTooLargeError('refund exceeds what the item has left');
}

/** Receipts whose prices were cleared from the history: never recorded again, even when their session is saved. */
export const PRICES_CLEARED = 'pricesCleared';

/**
 * Keep the price history in step with a saved session: its reviewed receipts' items, and nothing from receipts
 * reopened or removed (or cleared). Deleting a session keeps its prices (history outlives trips). Callers in a
 * transaction must include sessions, prices and settings.
 */
export async function syncPrices(db: AppDB, s: Session): Promise<void> {
  const cleared = new Set(await getSetting<string[]>(db, PRICES_CLEARED, []));
  const next = priceRecords(s).filter((p) => !cleared.has(p.receiptId));
  // Write only changed prices.
  const before = new Map((await db.prices.where('sessionId').equals(s.id).toArray()).map((p) => [p.id, JSON.stringify(p)]));
  const keep = new Set(next.map((p) => p.id));
  const gone = [...before.keys()].filter((id) => !keep.has(id));
  const changed = next.filter((p) => before.get(p.id) !== JSON.stringify(p));
  if (gone.length) await db.prices.bulkDelete(gone);
  if (changed.length) await db.prices.bulkPut(changed);
}

/**
 * Clear the price history for good: the receipts recorded so far stay out of it, whatever is saved later. A receipt
 * not reviewed yet (so not recorded) is recorded once it is.
 */
export async function clearPriceHistory(db: AppDB): Promise<void> {
  await db.transaction('rw', db.sessions, db.prices, db.settings, async () => {
    await forgetPrices(db, [...new Set((await db.prices.toArray()).map((p) => p.receiptId))]);
    await db.prices.clear();
  });
}

/** Add receipts to those kept out of the price history. */
export async function forgetPrices(db: AppDB, receiptIds: string[]): Promise<void> {
  if (!receiptIds.length) return;
  const cleared = await getSetting<string[]>(db, PRICES_CLEARED, []);
  await setSetting(db, PRICES_CLEARED, [...new Set([...cleared, ...receiptIds])]);
}

/** Every session at a glance, newest first (see core/overview.ts). */
export const listOverviews = (db: AppDB) => db.overviews.orderBy('updatedAt').reverse().toArray();

const OVERVIEW_VERSION_KEY = 'overviewVersion';

/**
 * Make the overviews match the sessions: one per session, as of its last save, made by this version of the code
 * (OVERVIEW_VERSION; all are rebuilt when it changes). Every write keeps them in step, so this normally finds nothing
 * to do: it compares keys only, and reads just the sessions that need a new overview. A session that cannot be summed
 * up is left without one (and tried again next time). Returns how many overviews it wrote or removed.
 */
export async function syncOverviews(db: AppDB): Promise<number> {
  return db.transaction('rw', db.sessions, db.overviews, db.settings, async () => {
    const rebuild = (await getSetting<number | null>(db, OVERVIEW_VERSION_KEY, null)) !== OVERVIEW_VERSION;
    const saved = new Map<string, string>();
    await db.sessions.orderBy('updatedAt').eachKey((at, cursor) => void saved.set(String(cursor.primaryKey), String(at)));
    const shown = new Map<string, string>();
    await db.overviews.orderBy('updatedAt').eachKey((at, cursor) => void shown.set(String(cursor.primaryKey), String(at)));
    const stale = [...saved].filter(([id, at]) => rebuild || shown.get(id) !== at).map(([id]) => id);
    const gone = [...shown.keys()].filter((id) => !saved.has(id));
    const fresh = (await db.sessions.bulkGet(stale)).flatMap((s) => (s && safeOverview(s)) || []);
    await db.overviews.bulkPut(fresh);
    await db.overviews.bulkDelete(gone);
    if (rebuild) await setSetting(db, OVERVIEW_VERSION_KEY, OVERVIEW_VERSION);
    return fresh.length + gone.length;
  });
}

export async function duplicateSession(db: AppDB, id: string): Promise<Session> {
  const s = await db.sessions.get(id);
  if (!s) throw new RepoError('session not found');
  const now = nowIso();
  // New ids throughout, remapping credit links; photos are not copied.
  const copy: Session = structuredClone(s);
  copy.id = newId();
  copy.name = `${s.name.slice(0, 80 - ' (copy)'.length)} (copy)`; // stay within the 80-character limit
  copy.createdAt = copy.updatedAt = now;
  delete copy.paidTransfers; // a copy is a new trip: nothing paid yet
  delete copy.returnOf; // and not a return: a copied return would count its refunds twice
  for (const r of copy.receipts) {
    r.id = newId();
    r.photos = [];
    const map = new Map(r.lines.map((l) => [l.id, newId()]));
    for (const l of r.lines) {
      delete l.returnOf;
      l.id = map.get(l.id)!;
      l.appliesTo = l.appliesTo ? (map.get(l.appliesTo) ?? null) : null;
    }
    for (const a of r.adjustments) a.id = newId();
  }
  sessionSchema.parse(copy);
  await db.transaction('rw', sessionTables(db, 'full'), async () => {
    await db.sessions.add(copy);
    await db.splits.put(splitSummary(copy));
    await db.overviews.put(sessionOverview(copy));
    await syncPrices(db, copy);
  });
  return copy;
}

export async function deleteSession(db: AppDB, id: string): Promise<void> {
  await db.transaction('rw', [db.sessions, db.splits, db.overviews, db.draftPhotos, db.settings], async () => {
    await db.sessions.delete(id);
    await db.splits.delete(id);
    await db.overviews.delete(id);
    await db.draftPhotos.where('sessionId').equals(id).delete();
    await db.settings.delete(`payerForSession:${id}`);
    await db.settings.delete(captureOrderKey(id));
  });
}

// ---- SKU name memory ------------------------------------------------------

export async function rememberSkuName(db: AppDB, sku: string, name: string): Promise<void> {
  const n = name.trim();
  if (!sku || !n) return;
  await db.skuNames.put({ sku, name: n, updatedAt: nowIso() });
}

export async function skuNameMap(db: AppDB): Promise<Map<string, string>> {
  return new Map((await db.skuNames.toArray()).map((s) => [s.sku, s.name]));
}

// ---- shop names by tax ID -------------------------------------------------

/**
 * Shop names someone gave another shop's invoice receipts, by the seller's tax ID (統編): the latest named wins. Kept in
 * the sessions themselves (so backups carry them), read when a scan finds an invoice.
 */
export function sellerNameMap(sessions: readonly Session[]): Map<string, string> {
  const named = sessions
    .flatMap((s) => s.receipts)
    .filter((r) => r.sellerId && r.merchantNamedAt && r.merchant.trim())
    .sort((a, b) => a.merchantNamedAt!.localeCompare(b.merchantNamedAt!));
  return new Map(named.map((r) => [r.sellerId!, r.merchant.trim()]));
}

// ---- draft photos ---------------------------------------------------------

// Photos picked together can share a millisecond; their order (top to bottom of a long receipt) must not
// fall back to random ids, so every photo gets a later time than the one before.
let lastPhotoTime = 0;
export async function addDraftPhoto(db: AppDB, sessionId: string, blob: Blob, width: number, height: number): Promise<DraftPhoto> {
  lastPhotoTime = Math.max(Date.now(), lastPhotoTime + 1);
  const fields = { id: newId(), sessionId, width, height, createdAt: new Date(lastPhotoTime).toISOString() };
  // Stored as bytes (see StoredPhoto); the table's reads give the Blob back.
  const stored: StoredPhoto = { ...fields, bytes: await blob.arrayBuffer(), type: blob.type };
  await db.draftPhotos.add(stored as unknown as DraftPhoto);
  return { ...fields, blob };
}

export async function replaceDraftPhoto(db: AppDB, original: DraftPhoto, image: Pick<DraftPhoto, 'blob' | 'width' | 'height'>): Promise<boolean> {
  const bytes = await image.blob.arrayBuffer();
  return db.transaction('rw', [db.sessions, db.draftPhotos], async () => {
    const [session, current] = await Promise.all([db.sessions.get(original.sessionId), db.draftPhotos.get(original.id)]);
    if (!session || !current || current.revision !== original.revision ||
      session.receipts.some((r) => r.photos.some((p) => p.photoId === original.id))) return false;
    const stored: StoredPhoto = {
      id: current.id, sessionId: current.sessionId, createdAt: current.createdAt, revision: newId(),
      width: image.width, height: image.height, bytes, type: image.blob.type,
    };
    await db.draftPhotos.put(stored as unknown as DraftPhoto);
    return true;
  });
}

/** Photos of a session not turned into a receipt yet (waiting to be scanned), in the order last arranged on Capture, then oldest first. */
export async function unscannedPhotos(db: AppDB, sessionId: string): Promise<DraftPhoto[]> {
  const s = await db.sessions.get(sessionId);
  const used = new Set(s?.receipts.flatMap((r) => r.photos.map((p) => p.photoId)));
  const photos = (await db.draftPhotos.where('sessionId').equals(sessionId).sortBy('createdAt')).filter((p) => !used.has(p.id));
  const rank = new Map((await getSetting<string[]>(db, captureOrderKey(sessionId), [])).map((pid, i) => [pid, i]));
  return photos.map((p, i) => ({ p, k: rank.get(p.id) ?? rank.size + i })).sort((a, b) => a.k - b.k).map((x) => x.p);
}

const captureOrderKey = (sessionId: string) => `captureOrder:${sessionId}`;
/** Remember the photo order arranged on Capture (a long receipt is read top to bottom), for resuming later. */
export const saveCaptureOrder = (db: AppDB, sessionId: string, photoIds: string[]) => setSetting(db, captureOrderKey(sessionId), photoIds);

/**
 * Delete draft photos older than `days` (default 7), and photos already turned into receipts once
 * every receipt of their session is reviewed. Photos not scanned yet stay until they expire.
 */
export async function purgeDraftPhotos(db: AppDB, days = 7, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - days * 86_400_000).toISOString();
  // Trust "reviewed" only while the receipt still reconciles; its photo may be needed to fix it.
  const done = (r: Session['receipts'][number]) => r.reviewed && receiptStatus(r).canMarkReviewed;
  return db.transaction('rw', db.draftPhotos, db.sessions, async () => {
    if (!(await db.draftPhotos.count())) return 0;
    const stale = new Set(await db.draftPhotos.where('createdAt').below(cutoff).primaryKeys());
    const owners = new Map<string, string>();
    // Index cursors avoid loading the image bytes.
    await db.draftPhotos.orderBy('sessionId').eachKey((sessionId, cursor) => {
      const id = String(cursor.primaryKey);
      if (!stale.has(id)) owners.set(id, String(sessionId));
    });
    const sessions = await db.sessions.bulkGet([...new Set(owners.values())]);
    for (const s of sessions) {
      if (!s?.receipts.every(done)) continue;
      for (const r of s.receipts) {
        for (const { photoId } of r.photos) if (owners.get(photoId) === s.id) stale.add(photoId);
      }
    }
    if (stale.size) await db.draftPhotos.bulkDelete([...stale]);
    return stale.size;
  });
}

// ---- quick start ------------------------------------------------------------

/** Payer to pre-fill for a session's receipts (from its preset or from last time). */
export const getSuggestedPayer = (db: AppDB, sessionId: string) => getSetting<string | null>(db, `payerForSession:${sessionId}`, null);
export const setSuggestedPayer = (db: AppDB, sessionId: string, personId: string | null) =>
  personId ? setSetting(db, `payerForSession:${sessionId}`, personId) : db.settings.delete(`payerForSession:${sessionId}`);

/**
 * Who a new trip starts with: the people, default member and payer of the most recent
 * session (current names/colours, archived people dropped); everyone active
 * when there is no earlier session. Null when no people exist yet.
 */
export async function quickStart(db: AppDB): Promise<{ people: Person[]; again: boolean; defaultMemberId: string | null; payerId: string | null } | null> {
  const people = (await db.people.toArray()).filter((p) => !p.archived);
  if (!people.length) return null;
  // The last trip made, not a return since (its payer is whoever got the refund), nor an older trip marked paid since.
  // (An overview from before `createdAt` has none, until the check at start.)
  const lastId = (await listOverviews(db)).filter((o) => !o.isReturn).sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0]?.id;
  const last = lastId ? await db.sessions.get(lastId) : undefined;
  const byId = new Map(people.map((p) => [p.id, p]));
  const fromLast = last?.members.map((m) => byId.get(m.personId)).filter((p): p is Person => !!p) ?? [];
  const sorted = [...people].sort((a, b) => a.initials.localeCompare(b.initials));
  const chosen = fromLast.length ? fromLast : sorted;
  const ids = new Set(chosen.map((p) => p.id));
  const defaultMemberId = last?.defaultMemberId && ids.has(last.defaultMemberId) ? last.defaultMemberId : null;
  const lastPayment = last?.receipts.map((r) => r.payment).find((p) => p?.kind === 'single');
  return {
    people: chosen,
    again: fromLast.length > 0,
    defaultMemberId,
    payerId: lastPayment?.kind === 'single' && ids.has(lastPayment.memberId) ? lastPayment.memberId : null,
  };
}

/** One-tap session, as `quickStart` says. */
export async function startQuickSession(db: AppDB, today = localDate()): Promise<Session | null> {
  const start = await quickStart(db);
  if (!start) return null;
  // Unnamed: the receipts name it once they are added (their shop and day; see acceptReceipts).
  const session = await saveSession(db, newSession({ name: '', date: today, members: start.people.map(memberFromPerson), defaultMemberId: start.defaultMemberId }));
  await setSuggestedPayer(db, session.id, start.payerId);
  return session;
}

// ---- settings -------------------------------------------------------------

export async function getSetting<T>(db: AppDB, key: string, fallback: T): Promise<T> {
  const row = await db.settings.get(key);
  return row ? (row.value as T) : fallback;
}
export const setSetting = (db: AppDB, key: string, value: unknown) => db.settings.put({ key, value });
