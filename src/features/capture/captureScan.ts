import { translate, useLang } from '../../app/i18n.ts';
import { acceptReceipts } from '../../app/scanFlow.ts';
import { toast } from '../../components/ui.tsx';
import { likelyReceiptDuplicate } from '../../core/receiptDuplicates.ts';
import type { EInvoice } from '../../ocr/einvoice.ts';
import { applyInvoices, skipTextRead } from '../../ocr/einvoiceReceipt.ts';
import { memoEngine, scanPhotos, type OcrMemo } from '../../ocr/pipeline.ts';
import { extractionToReceipt } from '../../ocr/toReceipt.ts';
import { createBrowserEngine } from '../../ocr-browser/engine.ts';
import { blobToRgba, prepareInWorker } from '../../ocr-browser/photos.ts';
import { findInvoices } from '../../ocr-browser/qr.ts';
import { db, type DraftPhoto } from '../../storage/db.ts';
import { sellerNameMap, setSetting, skuNameMap } from '../../storage/repo.ts';
import { createScanController } from './scanController.ts';

export function captureScanner(id: string) {
  const memo: OcrMemo = new Map();
  const qr = new Map<string, { revision?: string; result: Promise<EInvoice[]> }>();
  function invoicesIn(photo: DraftPhoto) {
    const cached = qr.get(photo.id);
    if (cached && cached.revision === photo.revision) return cached.result;
    const result = findInvoices(photo.blob).catch(() => []);
    qr.set(photo.id, { revision: photo.revision, result });
    return result;
  }

  return createScanController({
    createEngine: createBrowserEngine,
    report: (event) => toast(translate(useLang.getState().lang, `capture.${event}`)),
    save: (receipts, photos, current) => acceptReceipts(id, receipts, photos, current),
    async read(engine, photos, signal, update) {
      // Decode one photo at a time to bound peak bitmap memory.
      const found: EInvoice[][] = [];
      for (const photo of photos) {
        if (signal.aborted) throw signal.reason;
        found.push(await invoicesIn(photo));
      }
      if (signal.aborted) throw signal.reason;
      const extraction = await scanPhotos(memoEngine(engine, memo, signal), photos.map((p) => () => blobToRgba(p.blob)), {
        signal,
        prepare: prepareInWorker,
        onProgress: (progress) => update(progress, engine.reader),
        skipRead: (photo, regions, size) => skipTextRead(photos.length, found[photo] ?? [], regions, size),
      });
      if (signal.aborted) throw signal.reason;
      const [names, sessions] = await Promise.all([skuNameMap(db), db.sessions.toArray()]);
      if (signal.aborted) throw signal.reason;
      const t = (key: 'einvoice.merchant' | 'einvoice.unlisted' | 'einvoice.discount', vars?: { id: string }) => translate(useLang.getState().lang, key, vars);
      const ids = photos.map((p) => p.id);
      const read = extraction.receipts.map((receipt) => extractionToReceipt(receipt, ids, names));
      const invoices = found.flatMap((inPhoto, photo) => inPhoto.map((invoice) => ({ photo, invoice })));
      const sellers = invoices.length ? sellerNameMap(sessions) : undefined;
      const receipts = applyInvoices(extraction, read, invoices, ids, {
        merchant: (sellerId) => t('einvoice.merchant', { id: sellerId }),
        unlisted: t('einvoice.unlisted'),
        discount: t('einvoice.discount'),
        knownName: (sellerId) => sellers?.get(sellerId),
      });
      const trip = sessions.find((s) => s.id === id);
      const duplicates = new Map(receipts.flatMap((receipt, i) => {
        // Also against the receipts before it in this scan: the same one photographed twice.
        const match = likelyReceiptDuplicate(receipt, trip ? [...sessions, { ...trip, receipts: receipts.slice(0, i) }] : sessions, id);
        return match ? [[receipt.id, match] as const] : [];
      }));
      void setSetting(db, 'captureHelpSeen', true).catch(() => undefined);
      return { receipts, uncovered: extraction.uncoveredColumns, duplicates };
    },
  });
}
