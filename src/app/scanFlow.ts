// Shared steps of the photo → receipts flow (home quick start and capture page).
import { create } from 'zustand';
import { suggestedSessionName } from '../core/session.ts';
import type { Receipt } from '../core/types.ts';
import { normalisePhoto } from '../ocr-browser/photos.ts';
import { db } from '../storage/db.ts';
import { addDraftPhoto, getSuggestedPayer } from '../storage/repo.ts';
import { toast } from '../components/ui.tsx';
import { translate, useLang } from './i18n.ts';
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
export async function acceptReceipts(sessionId: string, receipts: Receipt[], current = () => true): Promise<string[] | null> {
  const payer = await getSuggestedPayer(db, sessionId);
  if (!current()) return null;
  let added: string[] = [];
  const saved = await mutateSession(sessionId, (s) => {
    if (!current()) return false;
    const isMember = !!payer && s.members.some((m) => m.personId === payer);
    const present = new Set(s.receipts.map((r) => r.id));
    const invoices = new Set(s.receipts.map((r) => r.invoiceNumber).filter(Boolean));
    const accepted = structuredClone(receipts).filter((r) => {
      if (present.has(r.id) || (r.invoiceNumber && invoices.has(r.invoiceNumber))) return false;
      present.add(r.id);
      if (r.invoiceNumber) invoices.add(r.invoiceNumber);
      return true;
    });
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
  }, { retain: false });
  return saved ? added : null;
}
