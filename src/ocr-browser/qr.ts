// Find e-invoice QR codes in a photo (jsQR, loaded only when a scan needs it). The codes' raw bytes are kept, since
// item names may be Big5, which only the invoice's own encoding flag tells apart.
import { invoicesInImage, type EInvoice } from '../ocr/einvoice.ts';

/** Codes are found on a copy at most this many pixels on its long side: a receipt's code stays well above jsQR's minimum. */
const MAX_SIDE = 2000;

export async function findInvoices(blob: Blob): Promise<EInvoice[]> {
  const { default: jsQR } = await import('jsqr');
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
  return invoicesInImage(jsQR, img);
}
