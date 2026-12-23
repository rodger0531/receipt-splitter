// Photo decoding in the browser. Photos are re-encoded (drops EXIF/GPS) and
// capped in size before storage; the stored image is also the OCR input.
import type { Rgba } from '../ocr/image.ts';
import { decodeHeif, isHeif } from './heif.ts';
import type { PrepareRequest, PrepareResponse } from './prepare.worker.ts';

export const MAX_SIDE = 3000;

export function canvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
}

const toBlob = (c: OffscreenCanvas | HTMLCanvasElement, quality: number): Promise<Blob> =>
  c instanceof HTMLCanvasElement
    ? new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/jpeg', quality))
    : c.convertToBlob({ type: 'image/jpeg', quality });

/**
 * Decode a photo as the browser can (JPEG, PNG, WebP, GIF, BMP, AVIF; HEIC and TIFF in Safari), turned as its EXIF
 * says; a HEIC/HEIF photo another browser cannot decode goes through libheif (heif.ts).
 */
async function decodePhoto(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    if (!isHeif(new Uint8Array(await file.slice(0, 64).arrayBuffer()))) throw e;
    return createImageBitmap(await decodeHeif(file)); // the decoder itself loads only now (a worker)
  }
}

/** Decode a camera/gallery file (EXIF-rotated), cap its size, re-encode as JPEG. Throws if undecodable. */
export async function normalisePhoto(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await decodePhoto(file);
  try {
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = canvas(w, h);
    const ctx = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    return { blob: await toBlob(c, 0.92), width: w, height: h };
  } finally {
    bmp.close();
  }
}

export async function blobToRgba(blob: Blob): Promise<Rgba> {
  const bmp = await createImageBitmap(blob);
  try {
    const c = canvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { width: d.width, height: d.height, data: d.data };
  } finally {
    bmp.close();
  }
}

/** `prepareBoth` in a worker (ended after each photo, to free its memory). Takes over the photo's pixels. */
export async function prepareInWorker(...request: PrepareRequest): Promise<PrepareResponse> {
  const worker = new Worker(new URL('./prepare.worker.ts', import.meta.url), { type: 'module', name: 'prepare' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<PrepareResponse>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message || 'photo preparation failed'));
      worker.postMessage(request, [request[0].data.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

export type CropEdges = { top: number; right: number; bottom: number; left: number };

export async function editPhoto(blob: Blob, turns: number, crop: CropEdges): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await createImageBitmap(blob);
  try {
    const width = turns % 2 ? bmp.height : bmp.width;
    const height = turns % 2 ? bmp.width : bmp.height;
    const left = Math.floor(width * crop.left / 100);
    const top = Math.floor(height * crop.top / 100);
    const w = Math.max(1, width - left - Math.floor(width * crop.right / 100));
    const h = Math.max(1, height - top - Math.floor(height * crop.bottom / 100));
    const surface = canvas(w, h);
    const ctx = surface.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    ctx.translate(width / 2 - left, height / 2 - top);
    ctx.rotate(turns * Math.PI / 2);
    ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    return { blob: await toBlob(surface, 0.92), width: w, height: h };
  } finally {
    bmp.close();
  }
}
