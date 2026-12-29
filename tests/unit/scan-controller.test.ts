import type { ScanAcceptance } from '../../src/app/scanFlow.ts';
import type { DraftPhoto, PhotoRevision } from '../../src/storage/db.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { likelyReceiptDuplicate } from '../../src/core/receiptDuplicates.ts';
import { createScanController, type ScanResult } from '../../src/features/capture/scanController.ts';

const receipt = newReceipt({ merchant: 'Costco', date: '2026-12-10', lines: [newLine({ sku: '123', amount: 1200 })], printedTotal: 1200 });
const clean: ScanResult = { receipts: [receipt], uncovered: 0, duplicates: new Map() };
const photo = (id: string) => ({ id, sessionId: 'trip', width: 1, height: 1, createdAt: '', blob: new Blob() });

function setup() {
  const first = Promise.withResolvers<ScanResult>();
  const terminate = vi.fn(async () => {});
  const createEngine = vi.fn(async () => ({ warm: async () => {}, terminate }));
  const read = vi.fn(async (_engine: Awaited<ReturnType<typeof createEngine>>, _photos: DraftPhoto[]) => clean).mockImplementationOnce(() => first.promise);
  const save = vi.fn(async (_receipts: unknown, _photos: readonly PhotoRevision[]): Promise<ScanAcceptance> => [receipt.id]);
  const report = vi.fn();
  const controller = createScanController({ createEngine, read, save, report });
  controller.activate();
  return { controller, first, createEngine, terminate, read, save, report };
}

describe('capture scan lifecycle', () => {
  let flow: ReturnType<typeof setup>;
  afterEach(() => flow.controller.dispose());

  test('cancel closes the worker and ignores a late result; retry uses a new worker', async () => {
    flow = setup();
    const started = flow.controller.scan([photo('one')]);
    await vi.waitFor(() => expect(flow.read).toHaveBeenCalledOnce());
    flow.controller.cancel();
    await flow.controller.scan([photo('one')]);
    flow.first.resolve(clean);
    await started;
    expect(flow.terminate).toHaveBeenCalledOnce();
    expect(flow.createEngine).toHaveBeenCalledTimes(2);
    expect(flow.save).toHaveBeenCalledOnce();
    expect(flow.report).toHaveBeenCalledWith('cancelled');
  });

  test('a failed scan closes its worker and can be retried with the same photos', async () => {
    flow = setup();
    const started = flow.controller.scan([photo('one')]);
    await vi.waitFor(() => expect(flow.read).toHaveBeenCalledOnce());
    flow.first.reject(new Error('worker failed'));
    await started;
    await flow.controller.scan([photo('one')]);
    expect(flow.terminate).toHaveBeenCalledOnce();
    expect(flow.report).toHaveBeenCalledWith('failed');
    expect(flow.save).toHaveBeenCalledOnce();
  });

  test('adding photos mid-scan supersedes the result and reads the latest full list', async () => {
    flow = setup();
    const started = flow.controller.scan([photo('one')]);
    await vi.waitFor(() => expect(flow.read).toHaveBeenCalledOnce());
    await flow.controller.scan([photo('one'), photo('two')]);
    await flow.controller.scan([photo('one'), photo('two'), photo('three')]);
    flow.first.resolve(clean);
    await started;
    await vi.waitFor(() => expect(flow.save).toHaveBeenCalledOnce());
    expect(flow.read).toHaveBeenCalledTimes(2);
    expect(flow.read.mock.calls[1]?.[1]).toMatchObject([{ id: 'one' }, { id: 'two' }, { id: 'three' }]);
    expect(flow.createEngine).toHaveBeenCalledOnce();
  });

  test('a stale scan cannot be accepted again until the photo is rescanned', async () => {
    flow = setup();
    flow.save.mockResolvedValueOnce('stale');
    const started = flow.controller.scan([{ ...photo('one'), revision: 'original' }]);
    flow.first.resolve({ ...clean, uncovered: 1 });
    await started;
    await flow.controller.acceptSelected(new Set([receipt.id]));
    expect(flow.save.mock.calls[0]?.[1]).toEqual([{ id: 'one', revision: 'original' }]);
    expect(flow.report).toHaveBeenCalledWith('stale');
    expect(flow.controller.snapshot().result).toBeNull();
    expect(flow.controller.snapshot().added).toEqual([]);

    await flow.controller.scan([{ ...photo('one'), revision: 'replacement' }]);
    expect(flow.save.mock.calls[1]?.[1]).toEqual([{ id: 'one', revision: 'replacement' }]);
    expect(flow.controller.snapshot().added).toEqual([receipt.id]);
  });

  test('possible duplicates are kept for review until explicitly selected', async () => {
    flow = setup();
    const started = flow.controller.scan([photo('one')]);
    flow.first.resolve({ ...clean, duplicates: new Map([[receipt.id, { tripId: 'old', receiptId: 'old', name: 'Old trip', date: '2026-12-10' }]]) });
    await started;
    expect(flow.save).not.toHaveBeenCalled();
    await flow.controller.acceptSelected(new Set([receipt.id]));
    expect(flow.save).toHaveBeenCalledOnce();
  });
});

test('duplicate matching checks every trip for invoice number or matching date, shop, total and items', () => {
  const prior = newSession({ name: 'Earlier', receipts: [receipt] });
  const fresh = { ...receipt, id: 'new', merchant: ' Cost-Co ', lines: [{ ...receipt.lines[0]!, description: 'Corrected name' }] };
  expect(likelyReceiptDuplicate(fresh, [prior], 'current')?.tripId).toBe(prior.id);
  expect(likelyReceiptDuplicate(fresh, [prior], prior.id)?.receiptId).toBe(receipt.id); // scanned again into the same trip
  expect(likelyReceiptDuplicate({ ...fresh, date: '2026-12-11' }, [prior], 'current')).toBeUndefined();
  expect(likelyReceiptDuplicate({ ...fresh, lines: [newLine({ sku: '456', amount: 1200 })] }, [prior], 'current')).toBeUndefined();
  // Typed by hand without its shop, then scanned: the day, total and items are enough; another shop's name rules it out.
  const typed = (merchant: string) => [newSession({ receipts: [{ ...receipt, merchant, printedTotal: null }] })];
  expect(likelyReceiptDuplicate(fresh, typed(''), 'current')).toBeDefined();
  expect(likelyReceiptDuplicate(fresh, typed('全聯'), 'current')).toBeUndefined();
  const invoice = { ...receipt, invoiceNumber: 'AB12345678' };
  expect(likelyReceiptDuplicate({ ...fresh, date: null, invoiceNumber: invoice.invoiceNumber }, [{ ...prior, receipts: [invoice] }], 'current')?.tripId).toBe(prior.id);
  // The same invoice in the same trip is refused when saving, not asked about.
  expect(likelyReceiptDuplicate({ ...fresh, invoiceNumber: invoice.invoiceNumber }, [{ ...prior, receipts: [invoice] }], prior.id)).toBeUndefined();
});
