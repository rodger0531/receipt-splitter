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

/** Data Saver (or a metered-connection hint): no large downloads unasked. Works in workers too. */
export const saveData = () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);

/**
 * A phone with 1 GB of memory or less (Chrome's rounded `deviceMemory`; Safari does not tell): PaddleOCR next to
 * Tesseract may not fit, so it is not downloaded unasked, and scans use Tesseract alone unless it was.
 */
export const lowMemory = () => {
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return gb !== undefined && gb < 2;
};

/** Whether PaddleOCR may be downloaded without the user asking: not with Data Saver on, nor on a low-memory phone. */
export const autoDownloadPaddle = () => !saveData() && !lowMemory();

/**
 * The page (warming the cache) and the PaddleOCR worker (loading the models) take turns
 * through this lock, so a scan started during the download waits for it instead of
 * downloading the same 44 MB a second time.
 */
export function withPaddleLock<T>(f: () => Promise<T>): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('ocr-paddle-download', f) : f();
}

/**
 * Drop the PaddleOCR files of older versions and fetch those not cached yet. With Data Saver on the files are fetched
 * only if `force` (the user asked); with little memory, also to update a model the user already has (asked for it
 * before). Older versions are dropped either way, as they would never be used.
 */
export async function cachePaddleAssets(opts: { force?: boolean } = {}): Promise<void> {
  if (!('caches' in window) || !navigator.onLine) return;
  await withPaddleLock(async () => {
    const res = await fetch(ocrAsset('paddle.json'), { cache: 'no-cache' });
    if (!res.ok) return;
    const manifest = (await res.clone().json()) as PaddleManifest;
    const cache = await caches.open(PADDLE_CACHE);
    const cached = await cache.keys();
    const hadModel = cached.some((req) => req.url !== ocrAsset('paddle.json'));
    const keep = new Set(['paddle.json', ...manifest.files].map(ocrAsset));
    for (const req of cached) if (!keep.has(req.url)) await cache.delete(req);
    await cache.put(ocrAsset('paddle.json'), res);
    // Data Saver: nothing large unasked, an update included. Little memory: an update of a model the user asked for.
    if (!opts.force && (saveData() || (lowMemory() && !hadModel))) return;
    for (const f of manifest.files) if (!(await cache.match(ocrAsset(f)))) await cache.add(ocrAsset(f));
  });
}

/**
 * A PaddleOCR file from the cache, else from the network (and cached), unless `download` is
 * false. The manifest prefers the network (a new version), falling back to the cache offline.
 */
export async function cachedAsset(p: string, opts: { download?: boolean } = {}): Promise<Response> {
  const url = ocrAsset(p);
  const cache = typeof caches === 'undefined' ? null : await caches.open(PADDLE_CACHE);
  const fresh = p === 'paddle.json';
  if (!fresh) {
    const hit = await cache?.match(url);
    if (hit) return hit;
    if (opts.download === false && cache) throw new Error(`${p}: not cached, and not to be downloaded unasked (Data Saver, or little memory)`);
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

/** Whether every PaddleOCR file is cached (scans can use it offline), and its download size. */
export async function paddleStatus(): Promise<{ cached: boolean; bytes: number | null }> {
  if (typeof caches === 'undefined') return { cached: false, bytes: null };
  const cache = await caches.open(PADDLE_CACHE);
  const res = (await cache.match(ocrAsset('paddle.json'))) ?? (await fetch(ocrAsset('paddle.json')).catch(() => undefined));
  if (!res?.ok) return { cached: false, bytes: null };
  const manifest = (await res.json()) as PaddleManifest;
  const hits = await Promise.all(manifest.files.map((f) => cache.match(ocrAsset(f))));
  return { cached: hits.every(Boolean), bytes: manifest.bytes };
}
