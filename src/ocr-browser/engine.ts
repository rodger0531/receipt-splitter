// OcrEngine for the app. PaddleOCR (its own worker) reads the receipt text; tesseract.js
// workers do the layout pass and digit lines, and everything when PaddleOCR cannot load
// (models not cached yet while offline, not enough memory). All assets are served from
// the app's own origin.
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import { simd } from 'wasm-feature-detect';
import type { Gray } from '../ocr/image.ts';
import { paddleLines } from '../ocr/paddle.ts';
import { ocrAsset, saveData } from './warmup.ts';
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

export type BrowserEngine = OcrEngine & { terminate(): Promise<void> };

export async function createBrowserEngine(onLoading?: () => void): Promise<BrowserEngine> {
  onLoading?.();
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
  let text: Worker | null = null;
  let digits: Worker | null = null;
  // Load PaddleOCR alongside the Tesseract layout pass; if it cannot load, read with Tesseract.
  const paddle: PaddleClient = startPaddle({ download: !saveData() });
  const paddleLoaded = paddle.ready.then(
    () => true,
    (e: unknown) => {
      console.warn('PaddleOCR unavailable, reading with Tesseract', e);
      return false;
    },
  );
  let paddleOk = true;
  const tesseractLines = async (img: Gray, mode: 'auto' | 'block') => {
    text ??= await guard(createWorker('chi_tra+eng', OEM.LSTM_ONLY, opts));
    await guard(text.setParameters({ tessedit_pageseg_mode: mode === 'auto' ? PSM.AUTO : PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' }));
    const { data } = await guard(text.recognize(grayCanvas(img) as OffscreenCanvas, {}, { blocks: true }));
    const out: EngineLine[] = [];
    for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) out.push({ text: l.text, confidence: l.confidence, bbox: l.bbox });
    return out;
  };
  return {
    get readsThroughMarks() {
      return paddleOk;
    },
    async lines(img, mode) {
      if (mode === 'block' && paddleOk) {
        if (await paddleLoaded) {
          try {
            return paddleLines(await paddle.boxes(img));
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
      digits ??= await guard(createWorker('eng', OEM.LSTM_ONLY, opts));
      await guard(digits.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: whitelist }));
      return (await guard(digits.recognize(grayCanvas(img) as OffscreenCanvas))).data.text;
    },
    async terminate() {
      paddleOk = false;
      paddle.terminate();
      await Promise.all([text?.terminate(), digits?.terminate()]);
      text = digits = null;
    },
  };
}
