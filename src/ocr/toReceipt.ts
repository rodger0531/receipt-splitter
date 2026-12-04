// OCR extraction (whole TWD dollars) → domain Receipt (minor units).
import { newId, newLine, newReceipt } from '../core/factory.ts';
import { MINOR_PER_UNIT } from '../core/money.ts';
import type { Receipt, ReceiptLine, TotalSource } from '../core/types.ts';
import type { ReceiptExtraction } from './types.ts';

const m = (v: number | null) => (v === null ? null : v * MINOR_PER_UNIT);

export function extractionToReceipt(x: ReceiptExtraction, photoIds: string[], skuNames: ReadonlyMap<string, string> = new Map()): Receipt {
  const ids = new Map(x.entries.map((e) => [e.id, newId()]));
  // receipt.photos lists the photos this receipt appears on; line sources index into it.
  const photoIndexes = [...new Set([...x.photoIndexes, ...x.entries.map((e) => e.sourceImageIndex)])];
  const lines: ReceiptLine[] = x.entries.map((e) => {
    const remembered = e.sku ? skuNames.get(e.sku) : undefined;
    return newLine({
      id: ids.get(e.id)!,
      kind: e.kind,
      description: (remembered ?? e.description).slice(0, 200), // schema limits; OCR noise can be long
      sku: e.sku?.slice(0, 20) ?? null,
      quantity: e.quantity,
      unitPrice: m(e.unitPrice),
      amount: m(e.amount),
      appliesTo: e.relatedEntryId ? (ids.get(e.relatedEntryId) ?? null) : null,
      review: {
        flagged: e.needsReview,
        issues: remembered ? [...e.issues, 'name_from_memory'] : e.issues,
        confirmed: false,
        alternatives: e.altAmounts.map((a) => a * MINOR_PER_UNIT),
      },
      source: { photoIndex: photoIndexes.indexOf(e.sourceImageIndex), bbox: e.bbox },
    });
  });
  const rec = x.reconciliation;
  const evidence = rec.printedTotal === null ? [] : rec.agreeing.map((source) => ({ source: source as TotalSource, value: rec.printedTotal! * MINOR_PER_UNIT }));
  const photos = photoIndexes.map((i) => ({ photoId: photoIds[i] ?? '', region: null }));
  return newReceipt({
    section: x.section,
    date: x.date,
    lines,
    printedTotal: m(rec.printedTotal),
    totalEvidence: evidence,
    checks: x.checks.map(({ name, printed, found }) => ({ name, printed, found })),
    warnings: x.warnings,
    photos,
  });
}
