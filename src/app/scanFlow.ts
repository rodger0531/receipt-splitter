// Shared steps of the photo → receipts flow (home quick start and capture page).
import { create } from 'zustand';
import { suggestedSessionName } from '../core/session.ts';
import type { Receipt } from '../core/types.ts';
import { normalisePhoto } from '../ocr-browser/photos.ts';
import { db } from '../storage/db.ts';
import { addDraftPhoto, getSuggestedPayer } from '../storage/repo.ts';
import { mutateSession } from './data.ts';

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

/**
 * Add scanned receipts to the session, pre-filling the suggested payer (marked as automatic).
 * Idempotent: a receipt already in the session (a second tap while the first save runs) is not added again.
 */
export async function acceptReceipts(sessionId: string, receipts: Receipt[]): Promise<boolean> {
  const payer = await getSuggestedPayer(db, sessionId);
  return mutateSession(sessionId, (s) => {
    const isMember = !!payer && s.members.some((m) => m.personId === payer);
    const present = new Set(s.receipts.map((r) => r.id));
    // An invoice already in the session (its QR code scanned before) is the same purchase: not added again.
    const invoices = new Set(s.receipts.map((r) => r.invoiceNumber).filter(Boolean));
    receipts = structuredClone(receipts).filter((r) => !present.has(r.id) && !(r.invoiceNumber && invoices.has(r.invoiceNumber)));
    for (const r of receipts) {
      if (!r.payment && isMember) {
        r.payment = { kind: 'single', memberId: payer };
        r.paymentAuto = true;
      }
    }
    if (!s.date) s.date = receipts.find((r) => r.date)?.date ?? s.date;
    // A date the scan could not read (it is printed inverted, or cropped out of the photo) defaults to the session's day.
    for (const r of receipts) r.date ??= s.date;
    s.receipts.push(...receipts);
    // A session nobody named is named after its receipts (shop and day); a name someone typed is kept.
    if (!s.name.trim()) s.name = suggestedSessionName(s) ?? '';
  });
}
