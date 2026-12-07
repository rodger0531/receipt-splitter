// Versioned JSON backup. No photos, no identifiers beyond what the user typed.
import { nowIso } from '../core/factory.ts';
import type { Session } from '../core/types.ts';
import type { AppDB } from './db.ts';
import { priceRecords } from '../core/prices.ts';
import { forgetPrices, syncPrices } from './repo.ts';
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
  for (const [name, rows, key] of [['people', b.people, 'id'], ['presets', b.presets, 'id'], ['sessions', b.sessions, 'id'], ['skuNames', b.skuNames, 'sku'], ['prices', b.prices ?? [], 'id']] as const) {
    const keys = (rows as Record<string, string>[]).map((x) => x[key]);
    if (new Set(keys).size !== keys.length) return { ok: false, errors: [`${name}: duplicate ${key}`] };
  }
  return { ok: true, backup: b as Backup, counts: { people: b.people.length, presets: b.presets.length, sessions: b.sessions.length, skuNames: b.skuNames.length } };
}

/** Apply a validated backup in one transaction. 'merge' overwrites rows with the same id; 'replace' clears first (app settings such as retention are kept). */
export async function restoreBackup(db: AppDB, backup: Backup, mode: 'merge' | 'replace'): Promise<void> {
  await db.transaction('rw', [db.people, db.presets, db.sessions, db.skuNames, db.draftPhotos, db.settings, db.prices], async () => {
    if (mode === 'replace') {
      // Draft photos and session-scoped settings belong to the sessions being replaced.
      await Promise.all([db.people.clear(), db.presets.clear(), db.sessions.clear(), db.skuNames.clear(), db.draftPhotos.clear(), db.prices.clear()]);
      await db.settings.where('key').startsWith('payerForSession:').delete();
    }
    await db.people.bulkPut(backup.people);
    await db.presets.bulkPut(backup.presets);
    await db.sessions.bulkPut(backup.sessions as never);
    await db.skuNames.bulkPut(backup.skuNames);
    if (backup.prices) {
      // The backup's own price history, as it was: it may hold trips deleted since, and leave out what was cleared.
      // A reviewed receipt with no prices in it was cleared, and stays out when its session is saved again.
      await db.prices.bulkPut(backup.prices);
      const recorded = new Set(backup.prices.map((p) => p.receiptId));
      await forgetPrices(db, (backup.sessions as Session[]).flatMap(priceRecords).map((p) => p.receiptId).filter((id) => !recorded.has(id)));
    } else {
      // An older backup, from before price history: build it from its sessions.
      for (const s of backup.sessions as Session[]) await syncPrices(db, s);
    }
  });
}
