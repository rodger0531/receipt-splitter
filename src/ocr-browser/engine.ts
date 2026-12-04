// OcrEngine backed by tesseract.js web workers. Engine, worker script and
// language data are served from the app's own origin (precached for offline).
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import { simd } from 'wasm-feature-detect';
import type { Gray } from '../ocr/image.ts';
import type { EngineLine, OcrEngine } from '../ocr/pipeline.ts';

const asset = (p: string) => new URL(`${import.meta.env.BASE_URL}ocr/${p}`, location.href).href;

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
  const opts = { workerPath: asset('worker.min.js'), corePath, langPath: asset('tessdata'), gzip: true, cacheMethod: 'none', workerBlobURL: false };
  let text: Worker | null = null;
  let digits: Worker | null = null;
  return {
    async lines(img, mode) {
      text ??= await createWorker('chi_tra+eng', OEM.LSTM_ONLY, opts);
      await text.setParameters({ tessedit_pageseg_mode: mode === 'auto' ? PSM.AUTO : PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
      const { data } = await text.recognize(grayCanvas(img) as OffscreenCanvas, {}, { blocks: true });
      const out: EngineLine[] = [];
      for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) out.push({ text: l.text, confidence: l.confidence, bbox: l.bbox });
      return out;
    },
    async text(img, whitelist) {
      digits ??= await createWorker('eng', OEM.LSTM_ONLY, opts);
      await digits.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: whitelist });
      return (await digits.recognize(grayCanvas(img) as OffscreenCanvas)).data.text;
    },
    async terminate() {
      await Promise.all([text?.terminate(), digits?.terminate()]);
      text = digits = null;
    },
  };
}
