/// <reference lib="webworker" />
// Service worker: serves the precached app shell and OCR assets offline, and marks
// every response cross-origin isolated (COOP/COEP), which GitHub Pages cannot set as
// headers. Isolation lets ONNX Runtime run PaddleOCR on several threads. It takes
// effect from the second load (the first page load is not served by this worker).
// The app loads nothing from other origins, so require-corp blocks nothing.
import { cleanupOutdatedCaches, matchPrecache, precache } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope;

const FALLBACK_CORE_CACHE = 'ocr-core-fallback'; // see warmup.ts
const PADDLE_CACHE = 'ocr-paddle'; // see warmup.ts
const HEIF_CACHE = 'ocr-heif'; // libheif, for HEIC photos outside Safari: cached on first use

precache(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// The update banner asks the waiting worker to take over (never automatic: drafts are safe).
self.addEventListener('message', (e) => {
  if ((e.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});

function isolate(res: Response): Response {
  if (res.type === 'opaque' || res.type === 'opaqueredirect' || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** Files cached at runtime (not precached): first use, or warmup.ts while online. */
function runtimeCacheOf(url: URL): string | null {
  const ocr = `${self.registration.scope.replace(location.origin, '')}ocr/`;
  if (!url.pathname.startsWith(ocr)) return null;
  const rest = url.pathname.slice(ocr.length);
  if (rest === 'core/tesseract-core-lstm.wasm.js') return FALLBACK_CORE_CACHE;
  if (rest.startsWith('paddle/') || rest.startsWith('ort-')) return PADDLE_CACHE;
  if (rest.startsWith('heif-')) return HEIF_CACHE;
  return null;
}

async function respond(req: Request): Promise<Response> {
  // Single-page app: every navigation gets the precached shell.
  if (req.mode === 'navigate') return (await matchPrecache('index.html')) ?? fetch(req);
  const precached = await matchPrecache(req.url);
  if (precached) return precached;
  const name = runtimeCacheOf(new URL(req.url));
  if (!name) return fetch(req);
  const cache = await caches.open(name);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await cache.put(req.url, res.clone()).catch(() => undefined);
  return res;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(respond(e.request).then(isolate));
});
