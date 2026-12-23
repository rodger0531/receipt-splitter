// Versioned JSON backup. No photos, no identifiers beyond what the user typed.
import { nowIso } from '../core/factory.ts';
import type { Person, Session } from '../core/types.ts';
import { safeOverview, type AppDB } from './db.ts';
import { splitSummary } from '../core/learn.ts';
import { priceRecords } from '../core/prices.ts';
import { forgetPrices, PRICES_CLEARED, syncPrices } from './repo.ts';

/**
 * People new to this device whose initials are already taken here get a free
 * variant (J → J2), so two active people never share initials.
 */
async function withUniqueInitials(db: AppDB, incoming: Person[]): Promise<Person[]> {
  const taken = new Set((await db.people.toArray()).filter((p) => !p.archived).map((p) => p.initials.toUpperCase()));
  return incoming.map((p) => {
    if (p.archived) return p;
    let initials = p.initials;
    for (let n = 2; taken.has(initials.toUpperCase()); n++) initials = `${p.initials.slice(0, 4 - String(n).length)}${n}`;
    taken.add(initials.toUpperCase());
    return initials === p.initials ? p : { ...p, initials };
  });
}
import { BACKUP_FORMAT, backupSchema, type Backup } from './schemas.ts';

export async function exportBackup(db: AppDB): Promise<Backup> {
  return {
    format: BACKUP_FORMAT,
    version: 1,
    exportedAt: nowIso(),
    people: await db.people.toArray(),
    presets: await db.presets.toArray(),
    sessions: await db.sessions.toArray(),
    skuNames: await db.skuNames.toArray(),
    itemRules: await db.itemRules.toArray(),
    prices: await db.prices.toArray(),
  };
}

export type BackupPreview =
  | { ok: true; backup: Backup; counts: Record<'people' | 'presets' | 'sessions' | 'skuNames', number> }
  | { ok: false; errors: string[] };

/** Parse and validate without touching the database. Never executes anything from the file. */
export function previewBackup(text: string): BackupPreview {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['not valid JSON'] };
  }
  const r = backupSchema.safeParse(json);
  if (!r.success) return { ok: false, errors: r.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
  const b = r.data;
  for (const [name, rows, key] of [['people', b.people, 'id'], ['presets', b.presets, 'id'], ['sessions', b.sessions, 'id'], ['skuNames', b.skuNames, 'sku'], ['itemRules', b.itemRules ?? [], 'sku'], ['prices', b.prices ?? [], 'id']] as const) {
    const keys = (rows as Record<string, string>[]).map((x) => x[key]);
    if (new Set(keys).size !== keys.length) return { ok: false, errors: [`${name}: duplicate ${key}`] };
  }
  return { ok: true, backup: b as Backup, counts: { people: b.people.length, presets: b.presets.length, sessions: b.sessions.length, skuNames: b.skuNames.length } };
}

/** Apply a validated backup in one transaction. 'merge' takes the newer copy of trips and item names, and only adds the people, presets and rules missing here; 'replace' clears first (app settings such as retention are kept). */
export async function restoreBackup(db: AppDB, backup: Backup, mode: 'merge' | 'replace'): Promise<void> {
  await db.transaction('rw', [db.people, db.presets, db.sessions, db.splits, db.overviews, db.skuNames, db.draftPhotos, db.settings, db.prices, db.itemRules], async () => {
    if (mode === 'replace') {
      // Draft photos, session-scoped settings and the price history belong to the data being replaced (prices
      // cleared here say nothing about the backup's).
      await Promise.all([db.people.clear(), db.presets.clear(), db.sessions.clear(), db.splits.clear(), db.overviews.clear(), db.skuNames.clear(), db.itemRules.clear(), db.draftPhotos.clear(), db.prices.clear()]);
      await db.settings.where('key').startsWith('payerForSession:').delete();
      await db.settings.delete(PRICES_CLEARED);
    }
    // A trip (with its prices) or an item name changed here after the backup stays as it is. After a 'replace' nothing is here.
    const tripsHere = await db.sessions.bulkGet(backup.sessions.map((s) => s.id));
    const sessions = (backup.sessions as Session[]).filter((s, i) => !(tripsHere[i] && tripsHere[i].updatedAt > s.updatedAt));
    const newerHere = new Set(backup.sessions.map((s) => s.id));
    for (const s of sessions) newerHere.delete(s.id);
    const namesHere = await db.skuNames.bulkGet(backup.skuNames.map((n) => n.sku));
    // People, presets and rules do not say when they changed: the ones here stay, so a merge never undoes a rename.
    const missing = async <T>(table: { bulkGet(keys: string[]): PromiseLike<unknown[]> }, rows: T[], key: (row: T) => string) => {
      const here = await table.bulkGet(rows.map(key));
      return rows.filter((_, i) => !here[i]);
    };
    const people = await missing(db.people, backup.people, (p) => p.id);
    await db.people.bulkPut(mode === 'merge' ? await withUniqueInitials(db, people) : people);
    await db.presets.bulkPut(await missing(db.presets, backup.presets, (p) => p.id));
    await db.sessions.bulkPut(sessions);
    await db.splits.bulkPut(sessions.map(splitSummary));
    await db.overviews.bulkPut(sessions.flatMap((s) => safeOverview(s) ?? []));
    await db.skuNames.bulkPut(backup.skuNames.filter((n, i) => !(namesHere[i] && namesHere[i].updatedAt > n.updatedAt)));
    await db.itemRules.bulkPut(await missing(db.itemRules, backup.itemRules ?? [], (r) => r.sku));
    // A session from the backup replaces the one here, and so do its prices.
    for (const s of sessions) await db.prices.where('sessionId').equals(s.id).delete();
    if (backup.prices) {
      // The backup's own price history, as it was: it may hold trips deleted since, and leave out what was cleared.
      // A reviewed receipt with no prices in it was cleared, and stays out when its session is saved again.
      await db.prices.bulkPut(backup.prices.filter((p) => !newerHere.has(p.sessionId)));
      const recorded = new Set(backup.prices.map((p) => p.receiptId));
      await forgetPrices(db, sessions.flatMap(priceRecords).map((p) => p.receiptId).filter((id) => !recorded.has(id)));
    } else {
      // An older backup, from before price history: build it from its sessions.
      for (const s of sessions) await syncPrices(db, s);
    }
  });
}
