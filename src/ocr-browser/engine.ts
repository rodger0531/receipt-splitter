// OcrEngine for the app. PaddleOCR (its own worker) reads the receipt text; tesseract.js
// workers do the layout pass and digit lines, and everything when PaddleOCR cannot load
// (models not cached yet while offline, not enough memory). All assets are served from
// the app's own origin.
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import { simd } from 'wasm-feature-detect';
import type { Gray } from '../ocr/image.ts';
import { paddleLines } from '../ocr/paddle.ts';
import { autoDownloadPaddle, ocrAsset } from './warmup.ts';
import { startPaddle, type PaddleClient } from './paddle.ts';
import type { EngineLine, OcrEngine } from '../ocr/pipeline.ts';

const asset = ocrAsset;

function grayCanvas(img: Gray): OffscreenCanvas | HTMLCanvasElement {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(img.width, img.height) : Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
  const ctx = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  const rgba = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0, p = 0; i < img.data.length; i++, p += 4) {
    const v = img.data[i]!;
    rgba[p] = rgba[p + 1] = rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  ctx.putImageData(new ImageData(rgba, img.width, img.height), 0, 0);
  return c;
}

/** Which engine reads the receipt text: PaddleOCR, or Tesseract when PaddleOCR cannot load or fails. */
export type Reader = 'paddle' | 'tesseract';

/**
 * `warm`: load everything a scan needs now (models, workers), so the first read does not wait for it.
 * `reader`: the engine reading the text, null while PaddleOCR is still loading.
 */
export type BrowserEngine = OcrEngine & { readonly reader: Reader | null; warm(): Promise<void>; terminate(): Promise<void> };

export async function createBrowserEngine(): Promise<BrowserEngine> {
  const corePath = asset((await simd()) ? 'core/tesseract-core-simd-lstm.wasm.js' : 'core/tesseract-core-lstm.wasm.js');
  // A worker that fails to start (a language file that does not load) reports it only to `errorHandler`: tesseract.js
  // then never settles createWorker. Every Tesseract call races this, so the scan fails with the error instead of
  // waiting forever.
  let fail: (e: Error) => void = () => undefined;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => undefined); // only awaited through `guard`
  const guard = <T>(p: Promise<T>): Promise<T> => Promise.race([p, failed]);
  const errorHandler = (e: unknown) => fail(e instanceof Error ? e : new Error(`OCR engine: ${String(e)}`));
  const opts = { workerPath: asset('worker.min.js'), corePath, langPath: asset('tessdata'), gzip: true, cacheMethod: 'none', workerBlobURL: false, errorHandler };
  // Started once each (a warm-up and a scan asking at the same moment share the same worker).
  let text: Promise<Worker> | null = null;
  let digits: Promise<Worker> | null = null;
  const textWorker = () => (text ??= guard(createWorker('chi_tra+eng', OEM.LSTM_ONLY, opts)));
  const digitWorker = () => (digits ??= guard(createWorker('eng', OEM.LSTM_ONLY, opts)));
  // Load PaddleOCR alongside the Tesseract layout pass; if it cannot load, read with Tesseract. With Data Saver or
  // little memory it is used only if already cached (the user downloaded it from Settings).
  const paddle: PaddleClient = startPaddle({ download: autoDownloadPaddle() });
  let paddleOk = true;
  let paddleReady = false;
  const paddleLoaded = paddle.ready.then(
    () => (paddleReady = true),
    (e: unknown) => {
      console.warn('PaddleOCR unavailable, reading with Tesseract', e);
      paddleOk = false;
      return false;
    },
  );
  const tesseractLines = async (img: Gray, mode: 'auto' | 'block') => {
    const w = await textWorker();
    await guard(w.setParameters({ tessedit_pageseg_mode: mode === 'auto' ? PSM.AUTO : PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' }));
    const { data } = await guard(w.recognize(grayCanvas(img) as OffscreenCanvas, {}, { blocks: true }));
    const out: EngineLine[] = [];
    for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) out.push({ text: l.text, confidence: l.confidence, bbox: l.bbox });
    return out;
  };
  return {
    get readsThroughMarks() {
      return paddleOk;
    },
    get reader(): Reader | null {
      return !paddleOk ? 'tesseract' : paddleReady ? 'paddle' : null;
    },
    async lines(img, mode, opts) {
      if (mode === 'block' && paddleOk) {
        if (await paddleLoaded) {
          try {
            return paddleLines(await paddle.boxes(img, opts?.fine));
          } catch (e) {
            if (!paddleOk) throw e; // stopped (terminate) while reading
            console.warn('PaddleOCR failed, reading with Tesseract', e);
            paddle.terminate();
          }
        }
        paddleOk = false;
      }
      return tesseractLines(img, mode);
    },
    async text(img, whitelist) {
      const w = await digitWorker();
      await guard(w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: whitelist }));
      return (await guard(w.recognize(grayCanvas(img) as OffscreenCanvas))).data.text;
    },
    async warm() {
      // Tesseract does the layout pass of every scan, whichever engine reads the text.
      await Promise.all([textWorker(), digitWorker(), paddleLoaded]);
    },
    async terminate() {
      paddleOk = false;
      paddle.terminate();
      const workers = [text, digits];
      text = digits = null;
      await Promise.all(workers.map((w) => w?.then((x) => x.terminate()).catch(() => undefined)));
    },
  };
}
