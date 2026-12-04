// Browsers without WASM SIMD need the fallback OCR core, which is not precached
// (it would add ~4 MB for everyone). Fetch it into the service worker's runtime
// cache while online, so the first scan also works offline. Uses the Cache API
// directly, so it works before the service worker controls the page.
import { simd } from 'wasm-feature-detect';

export const FALLBACK_CORE_CACHE = 'ocr-core-fallback'; // must match vite.config.ts runtimeCaching
export const ocrAsset = (p: string) => new URL(`${import.meta.env.BASE_URL}ocr/${p}`, location.href).href;

export async function cacheFallbackCoreIfNeeded(): Promise<void> {
  if (!('caches' in window) || !navigator.onLine || (await simd())) return;
  const url = ocrAsset('core/tesseract-core-lstm.wasm.js');
  const cache = await caches.open(FALLBACK_CORE_CACHE);
  if (!(await cache.match(url))) await cache.add(url);
}
