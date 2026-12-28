// Shared steps of the photo → receipts flow (home quick start and capture page).
import { create } from 'zustand';
import { suggestedSessionName } from '../core/session.ts';
import type { Receipt, Session } from '../core/types.ts';
import { newReceipt } from '../core/factory.ts';
import { normalisePhoto } from '../ocr-browser/photos.ts';
import { db, type PhotoRevision } from '../storage/db.ts';
import { addDraftPhoto, getSuggestedPayer } from '../storage/repo.ts';
import { toast } from '../components/ui.tsx';
import { translate, useLang } from './i18n.ts';
import { mutateSession } from './data.ts';
import { navigate } from './router.ts';

/** Session whose capture page should start scanning as soon as it opens. */
export const useAutoScan = create<{ sessionId: string | null; set: (id: string | null) => void }>((set) => ({ sessionId: null, set: (sessionId) => set({ sessionId }) }));

/** A picked photo that was not added: it could not be decoded, or not saved on this device. */
export type PhotoFailure = { name: string; key: 'capture.decodeFailed' | 'capture.saveFailed' };

/** Store picked photos (re-encoded, metadata dropped). Returns the ones that could not be added, and why. */
export async function addPhotos(sessionId: string, files: FileList | File[]): Promise<PhotoFailure[]> {
  const failed: PhotoFailure[] = [];
  for (const f of Array.from(files)) {
    let n;
    try {
      n = await normalisePhoto(f);
    } catch {
      failed.push({ name: f.name, key: 'capture.decodeFailed' });
      continue;
    }
    try {
      await addDraftPhoto(db, sessionId, n.blob, n.width, n.height);
    } catch {
      failed.push({ name: f.name, key: 'capture.saveFailed' });
    }
  }
  return failed;
}

/** Photos picked for a trip: store them, and scan them on its capture page. */
export async function scanInto(sessionId: string, files: File[], opts?: { replace?: boolean }): Promise<void> {
  for (const f of await addPhotos(sessionId, files)) toast(translate(useLang.getState().lang, f.key, { name: f.name }));
  useAutoScan.getState().set(sessionId);
  navigate({ name: 'capture', id: sessionId }, opts);
}

let addingManual = false;
/** A receipt entered by hand, opened to fill in. One per tap: a second tap while the first is saved does nothing. */
export async function addManualReceipt({ id, date }: Pick<Session, 'id' | 'date'>): Promise<void> {
  if (addingManual) return;
  addingManual = true;
  try {
    const r = newReceipt({ section: 'manual', date });
    if (await mutateSession(id, (s) => void s.receipts.push(r))) navigate({ name: 'receipt', id, receiptId: r.id });
  } finally {
    addingManual = false;
  }
}

export type ScanAcceptance = string[] | 'stale' | null;

/**
 * Add scanned receipts to the session, pre-filling the suggested payer (marked as automatic).
 * Idempotent: a receipt already in the session (a second tap while the first save runs) is not added again.
 */
export async function acceptReceipts(sessionId: string, receipts: Receipt[], photos: readonly PhotoRevision[] = [], current = () => true): Promise<ScanAcceptance> {
  const payer = await getSuggestedPayer(db, sessionId);
  if (!current()) return null;
  let added: string[] = [];
  let stale = false;
  const saved = await mutateSession(sessionId, async (s) => {
    const isMember = !!payer && s.members.some((m) => m.personId === payer);
    const present = new Set(s.receipts.map((r) => r.id));
    const invoices = new Set(s.receipts.map((r) => r.invoiceNumber).filter(Boolean));
    const accepted = structuredClone(receipts).filter((r) => {
      if (present.has(r.id) || (r.invoiceNumber && invoices.has(r.invoiceNumber))) return false;
      present.add(r.id);
      if (r.invoiceNumber) invoices.add(r.invoiceNumber);
      return true;
    });
    const sources = [...new Set(accepted.flatMap((r) => r.photos.map((photo) => photo.photoId)))];
    if (sources.length) {
      const revisions = new Map(photos.map(({ id, revision }) => [id, revision]));
      const stored = await db.draftPhotos.bulkGet([...revisions.keys()]);
      stale = sources.some((id) => !revisions.has(id)) ||
        stored.some((photo) => !photo || photo.sessionId !== sessionId || revisions.get(photo.id) !== photo.revision);
      if (stale) return false;
    }
    if (accepted.length < receipts.length) toast(translate(useLang.getState().lang, 'capture.duplicateInvoice'));
    for (const r of accepted) {
      if (!r.payment && isMember) {
        r.payment = { kind: 'single', memberId: payer };
        r.paymentAuto = true;
      }
    }
    if (!s.date) s.date = accepted.find((r) => r.date)?.date ?? s.date;
    for (const r of accepted) r.date ??= s.date;
    s.receipts.push(...accepted);
    if (!s.name.trim()) s.name = suggestedSessionName(s) ?? '';
    added = accepted.map((r) => r.id);
  }, { retain: false, current, tables: [db.draftPhotos] });
  return saved ? added : stale ? 'stale' : null;
}
