// Find e-invoice QR codes in a photo (zxing-cpp's reader as WASM, loaded only when a scan needs it, from the app's own
// origin). zxing-cpp reads both codes of an invoice side by side, where jsQR often read neither. The codes' raw bytes
// are kept, since item names may be Big5, which only the invoice's own encoding flag tells apart.
import { invoicesInImage, type EInvoice, type QrReader } from '../ocr/einvoice.ts';
import { ocrAsset } from './warmup.ts';

/** Codes are found on a copy at most this many pixels on its long side: plenty for a receipt's codes, and quick. */
const MAX_SIDE = 2000;

let reader: Promise<QrReader> | null = null;
const qrReader = (): Promise<QrReader> =>
  (reader ??= import('zxing-wasm/reader').then(({ prepareZXingModule, readBarcodes }) => {
    // The WASM from public/ocr (copied by copy-ocr-assets.ts), never the library's CDN default.
    prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? ocrAsset('zxing_reader.wasm') : prefix + path) } });
    return (img) => readBarcodes(img as ImageData, { formats: ['QRCode'], maxNumberOfSymbols: 8, tryHarder: true });
  })).catch((e: unknown) => {
    reader = null; // let a later scan try again
    throw e;
  });

export async function findInvoices(blob: Blob): Promise<EInvoice[]> {
  const read = await qrReader();
  const bmp = await createImageBitmap(blob);
  let img: ImageData;
  try {
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    ctx.drawImage(bmp, 0, 0, w, h);
    img = ctx.getImageData(0, 0, w, h);
  } finally {
    bmp.close();
  }
  return invoicesInImage(read, img);
}
