// HEIC/HEIF photos where the browser cannot decode them (all but Safari): see heif.worker.ts.
import type { HeifRequest, HeifResponse } from './heif.worker.ts';

/** HEIF brands (ISO/IEC 23008-12): HEIC and its sequences, and the generic image brands iPhones also list. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'mif2', 'msf1']);

/** Whether a file's first bytes are a HEIF "ftyp" box with a HEIF brand (its file name and type may say nothing). */
export function isHeif(head: Uint8Array): boolean {
  const text = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head.length < 16 || text(4, 8) !== 'ftyp') return false;
  const size = Math.min(head.length, (head[0]! << 24) | (head[1]! << 16) | (head[2]! << 8) | head[3]!);
  // The major brand, then the compatible brands (skipping the minor version).
  const brands = [text(8, 12), ...Array.from({ length: Math.max(0, Math.floor((size - 16) / 4)) }, (_, i) => text(16 + i * 4, 20 + i * 4))];
  return brands.some((b) => HEIF_BRANDS.has(b)) && !brands.includes('avif'); // AVIF shares the container
}

/** Decode a HEIF photo to RGBA (turned as the photo says). Rejects if it cannot be (the WASM not loadable offline). */
export async function decodeHeif(blob: Blob): Promise<ImageData> {
  const bytes = await blob.arrayBuffer();
  const worker = new Worker(new URL('./heif.worker.ts', import.meta.url), { type: 'module', name: 'heif' });
  try {
    const res = await new Promise<HeifResponse>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<HeifResponse>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message || 'HEIF decoder failed'));
      worker.postMessage({ bytes } satisfies HeifRequest, [bytes]);
    });
    if (!res.ok) throw new Error(res.error);
    return new ImageData(res.data as Uint8ClampedArray<ArrayBuffer>, res.width, res.height);
  } finally {
    worker.terminate();
  }
}
