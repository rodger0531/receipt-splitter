// PaddleOCR (PP-OCRv6 small, ONNX Runtime WASM) in a module worker, so detection
// and recognition never block the page. Models come from the 'ocr-paddle' cache
// (filled ahead of time by warmup.ts) or the app's own origin.
// ONNX Runtime runs several threads when the page is cross-origin isolated (see sw.ts).
import * as ort from 'onnxruntime-web/wasm';
import { PaddleOcrService, parseRecognitionDictionary } from 'paddleocr';
import { paddleDetection, readBoxesAtOwnWidth, type PaddleBox, type PaddleManifest } from '../ocr/paddle.ts';
import { cachedAsset, ocrAsset, withPaddleLock } from './warmup.ts';

export type PaddleRequest = { id: number; type: 'init'; download: boolean } | { id: number; type: 'recognize'; width: number; height: number; data: Uint8ClampedArray; fine: boolean };
export type PaddleResponse = { id: number; ok: true; boxes?: PaddleBox[]; threads?: number } | { id: number; ok: false; error: string };

const scope = self as unknown as { onmessage: ((e: MessageEvent<PaddleRequest>) => void) | null; postMessage(m: PaddleResponse): void };

let service: Promise<PaddleOcrService> | null = null;

async function files(download: boolean): Promise<{ manifest: PaddleManifest; buffers: ArrayBuffer[] }> {
  const manifest = (await (await cachedAsset('paddle.json')).json()) as PaddleManifest;
  // Without `download` (Data Saver on), only files already cached are used (else this scan reads with Tesseract).
  const bytes = async (p: string) => (await cachedAsset(p, { download })).arrayBuffer();
  // Fetch in parallel; wait for all, so a failed one leaves no unhandled rejection behind.
  const loads = [bytes(manifest.det), bytes(manifest.rec), bytes(manifest.dict), bytes(`${manifest.ort}ort-wasm-simd-threaded.wasm`)];
  const failed = (await Promise.allSettled(loads)).find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  return { manifest, buffers: await Promise.all(loads) };
}

async function load(download: boolean): Promise<PaddleOcrService> {
  const { manifest, buffers } = await withPaddleLock(() => files(download));
  const [det, rec, dictBytes, wasm] = buffers as [ArrayBuffer, ArrayBuffer, ArrayBuffer, ArrayBuffer];
  const dict = new TextDecoder().decode(dictBytes);
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = { mjs: ocrAsset(`${manifest.ort}ort-wasm-simd-threaded.mjs`) };
  const service = await PaddleOcrService.createInstance({
    ort: ort as never,
    modelPreset: manifest.preset,
    detection: { modelBuffer: det },
    recognition: { modelBuffer: rec, charactersDictionary: parseRecognitionDictionary(dict) },
  });
  if (!readBoxesAtOwnWidth(service)) console.warn('PaddleOCR: could not read text boxes at their own width (library changed?); scans are slower');
  return service;
}

scope.onmessage = async ({ data: req }) => {
  try {
    service ??= load(req.type === 'init' ? req.download : true);
    const ocr = await service;
    if (req.type === 'init') return scope.postMessage({ id: req.id, ok: true, threads: ort.env.wasm.numThreads });
    const res = await ocr.recognize({ width: req.width, height: req.height, data: new Uint8Array(req.data.buffer, req.data.byteOffset, req.data.length) }, { detection: paddleDetection(req.width, req.height, { fine: req.fine }) });
    const boxes = res.map((r) => ({ text: r.text, confidence: r.confidence, x0: r.box.x, y0: r.box.y, x1: r.box.x + r.box.width, y1: r.box.y + r.box.height }));
    scope.postMessage({ id: req.id, ok: true, boxes });
  } catch (e) {
    if (req.type === 'init') service = null; // let a later scan try again
    scope.postMessage({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
