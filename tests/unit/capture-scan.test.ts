import { expect, test, vi } from 'vitest';
import { captureScanner } from '../../src/features/capture/captureScan.ts';
import { findInvoices } from '../../src/ocr-browser/qr.ts';

vi.mock('../../src/ocr-browser/engine.ts', () => ({
  createBrowserEngine: async () => ({ terminate: async () => {} }),
}));
vi.mock('../../src/ocr-browser/qr.ts', () => ({ findInvoices: vi.fn() }));
vi.mock('../../src/components/ui.tsx', () => ({ toast: vi.fn() }));

test('QR scans decode one photo at a time and stop scheduling on cancellation', async () => {
  const photos = ['a', 'b', 'c'].map((id) => ({
    id, sessionId: 'trip', width: 1, height: 1, createdAt: '', blob: new Blob([id]),
  }));
  const first = Promise.withResolvers<[]>();
  const second = Promise.withResolvers<[]>();
  const read = vi.mocked(findInvoices).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const scanner = captureScanner('trip');
  scanner.activate();
  try {
    const scan = scanner.scan(photos);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    first.resolve([]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    scanner.cancel();
    second.resolve([]);
    await scan;
    expect(read.mock.calls).toEqual([[photos[0]!.blob], [photos[1]!.blob]]);
  } finally {
    scanner.dispose();
  }
});
