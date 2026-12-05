// OCR assets that are not precached (they would make installing the app slow or
// fail on a poor connection) are fetched into Cache Storage while online, so the
// first scan also works offline. Uses the Cache API directly, so it works before
// the service worker controls the page and inside workers.
// - Browsers without WASM SIMD need the fallback Tesseract core (~4 MB).
// - PaddleOCR models and ONNX Runtime (~44 MB); until they are cached, or when
//   loading them fails, scans use Tesseract alone.
import { simd } from 'wasm-feature-detect';
import type { PaddleManifest } from '../ocr/paddle.ts';

export const FALLBACK_CORE_CACHE = 'ocr-core-fallback'; // must match sw.ts
export const PADDLE_CACHE = 'ocr-paddle'; // must match sw.ts
export const ocrAsset = (p: string) => new URL(`${import.meta.env.BASE_URL}ocr/${p}`, location.href).href;

export async function cacheFallbackCoreIfNeeded(): Promise<void> {
  if (!('caches' in window) || !navigator.onLine || (await simd())) return;
  const url = ocrAsset('core/tesseract-core-lstm.wasm.js');
  const cache = await caches.open(FALLBACK_CORE_CACHE);
  if (!(await cache.match(url))) await cache.add(url);
}

/** Fetch the PaddleOCR files not cached yet and drop those of older versions. Skipped with Data Saver on. */
export async function cachePaddleAssets(): Promise<void> {
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  if (!('caches' in window) || !navigator.onLine || saveData) return;
  const res = await fetch(ocrAsset('paddle.json'), { cache: 'no-cache' });
  if (!res.ok) return;
  const manifest = (await res.clone().json()) as PaddleManifest;
  const cache = await caches.open(PADDLE_CACHE);
  const keep = new Set(['paddle.json', ...manifest.files].map(ocrAsset));
  for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
  await cache.put(ocrAsset('paddle.json'), res);
  for (const f of manifest.files) if (!(await cache.match(ocrAsset(f)))) await cache.add(ocrAsset(f));
}

/** A PaddleOCR file from the cache, else from the network (and cached). The manifest prefers the network. */
export async function cachedAsset(p: string): Promise<Response> {
  const url = ocrAsset(p);
  const cache = typeof caches === 'undefined' ? null : await caches.open(PADDLE_CACHE);
  const fresh = p === 'paddle.json';
  if (!fresh) {
    const hit = await cache?.match(url);
    if (hit) return hit;
  }
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
    await cache?.put(url, res.clone()).catch(() => undefined); // full storage: still usable this time
    return res;
  } catch (e) {
    const hit = fresh ? await cache?.match(url) : undefined;
    if (hit) return hit;
    throw e;
  }
}
