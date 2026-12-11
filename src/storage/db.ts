// IndexedDB via Dexie. Everything stays in this browser on this device.
import Dexie, { type EntityTable } from 'dexie';
import { splitSummary, type SplitSummary } from '../core/learn.ts';
import { itemKey } from '../core/items.ts';
import { sessionOverview, type SessionOverview } from '../core/overview.ts';
import { priceRecords, type PriceRecord } from '../core/prices.ts';
import type { ItemRule, Person, Preset, Session } from '../core/types.ts';
import type { SkuName } from './schemas.ts';

export type PhotoRevision = Pick<DraftPhoto, 'id' | 'revision'>;
export type DraftPhoto = { id: string; sessionId: string; blob: Blob; width: number; height: number; createdAt: string; revision?: string };
/**
 * A draft photo as stored: its bytes, not a Blob. Safari (iOS included) can fail to store a Blob in IndexedDB ("Error
 * preparing Blob/File data to be stored in object store") or to read one back, while bytes always work. Reads turn
 * them back into `blob` (see the reading hook); photos stored as Blobs by earlier versions are read as they are.
 */
export type StoredPhoto = Omit<DraftPhoto, 'blob'> & { bytes: ArrayBuffer; type: string };
export type Setting = { key: string; value: unknown };

export class AppDB extends Dexie {
  people!: EntityTable<Person, 'id'>;
  presets!: EntityTable<Preset, 'id'>;
  sessions!: EntityTable<Session, 'id'>;
  skuNames!: EntityTable<SkuName, 'sku'>;
  itemRules!: EntityTable<ItemRule, 'sku'>;
  draftPhotos!: EntityTable<DraftPhoto, 'id'>;
  settings!: EntityTable<Setting, 'key'>;
  prices!: EntityTable<PriceRecord, 'id'>;
  splits!: EntityTable<SplitSummary, 'id'>;
  overviews!: EntityTable<SessionOverview, 'id'>;

  constructor(name = 'receipt-splitter') {
    super(name);
    // Add new versions below; never edit a released one.
    this.version(1).stores({
      people: 'id, name',
      presets: 'id, name',
      sessions: 'id, updatedAt',
      skuNames: 'sku',
      draftPhotos: 'id, sessionId, createdAt',
      settings: 'key',
    });
    // Price history, kept apart from sessions so it outlives them; filled from the sessions already saved.
    this.version(2)
      .stores({ prices: 'id, key, date, sessionId' })
      .upgrade(async (tx) => {
        const sessions = (await tx.table('sessions').toArray()) as Session[];
        await tx.table('prices').bulkPut(sessions.flatMap(priceRecords));
      });
    // A session's returns, found by index.
    this.version(3).stores({ sessions: 'id, updatedAt, returnOf.sessionId' });
    // Items without a product number are keyed by shop and name ("n:鮮奶" → "n:costco:鮮奶"). Records are rekeyed in
    // place, so prices from deleted trips stay; their shop is taken from the receipt when it still exists, else Costco
    // (the only shop with unnumbered lines before invoice QR codes).
    this.version(4)
      .stores({})
      .upgrade(async (tx) => {
        const sessions = (await tx.table('sessions').toArray()) as Session[];
        const shop = new Map(sessions.flatMap((s) => s.receipts.map((r) => [r.id, r.merchant] as const)));
        await tx.table('prices').toCollection().modify((p: PriceRecord) => {
          if (p.sku || !p.key.startsWith('n:')) return;
          p.key = itemKey({ sku: null, description: p.key.slice(2) }, shop.get(p.receiptId) ?? 'Costco') ?? p.key;
        });
      });
    // Each session at a glance (see core/overview.ts), kept beside it on every write; filled from the sessions saved.
    // A session that cannot be summed up is skipped, not fatal: a failed upgrade would leave the database closed (no
    // page, no backup). The check at start (syncOverviews) tries it again.
    this.version(5)
      .stores({ overviews: 'id, updatedAt, month' })
      .upgrade(async (tx) => {
        const sessions = (await tx.table('sessions').toArray()) as Session[];
        await tx.table('overviews').bulkPut(sessions.flatMap((s) => safeOverview(s) ?? []));
      });
    this.version(6).stores({ itemRules: 'sku' });
    this.version(7).stores({ splits: 'id, *items' }).upgrade(async (tx) => {
      const rows: SplitSummary[] = [];
      await tx.table<Session>('sessions').each((s) => {
        try {
          rows.push(splitSummary(s));
        } catch {
          console.warn('Skipping unreadable split history', s.id);
        }
      });
      await tx.table('splits').bulkPut(rows);
    });
    this.draftPhotos.hook('reading', (p: DraftPhoto | StoredPhoto | undefined): DraftPhoto | undefined => {
      if (!p || !('bytes' in p)) return p;
      const { bytes, type, ...photo } = p;
      return { ...photo, blob: new Blob([bytes], { type }) };
    });
  }
}

export const db = new AppDB();

/** The session's overview, or null (and a warning) when it cannot be worked out: one bad session must not stop the rest. */
export function safeOverview(s: Session): SessionOverview | null {
  try {
    return sessionOverview(s);
  } catch (e) {
    console.warn(`no overview for session ${s.id}`, e);
    return null;
  }
}

/** Ask the browser not to evict our data (best effort; Safari may still evict). */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
