// Find e-invoice QR codes in a photo (jsQR, loaded only when a scan needs it). The codes' raw bytes are kept, since
// item names may be Big5, which only the invoice's own encoding flag tells apart.
import { decodeCodes, type EInvoice, type FoundCode } from '../ocr/einvoice.ts';

/** Codes are found on a copy at most this many pixels on its long side: a receipt's code stays well above jsQR's minimum. */
const MAX_SIDE = 2000;
/** An invoice has two codes; a photo may hold two invoices. */
const MAX_CODES = 4;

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
  const codes: FoundCode[] = [];
  for (let n = 0; n < MAX_CODES; n++) {
    const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (!code) break;
    // jsQR returns one code per call: note where it is (to pair left and right codes), blank it and look again.
    const l = code.location;
    const xs = [l.topLeftCorner.x, l.topRightCorner.x, l.bottomLeftCorner.x, l.bottomRightCorner.x];
    const ys = [l.topLeftCorner.y, l.topRightCorner.y, l.bottomLeftCorner.y, l.bottomRightCorner.y];
    const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
    codes.push({ bytes: Uint8Array.from(code.binaryData), x: mid(xs), y: mid(ys), size: Math.max(...xs) - Math.min(...xs) });
    const pad = (Math.max(...xs) - Math.min(...xs)) * 0.1;
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), x1 = Math.min(img.width, Math.ceil(Math.max(...xs) + pad));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad)), y1 = Math.min(img.height, Math.ceil(Math.max(...ys) + pad));
    for (let y = y0; y < y1; y++) img.data.fill(255, (y * img.width + x0) * 4, (y * img.width + x1) * 4);
  }
  return decodeCodes(codes);
}
