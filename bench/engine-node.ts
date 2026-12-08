// OcrEngine for Node/Bun (benchmark and CLI), the same split as the app: PaddleOCR
// (ONNX Runtime WASM) reads the receipt text, tesseract.js does layout and digit lines.
// Results are cached on disk by image content so parser changes re-score fast.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as ort from 'onnxruntime-web';
import { PaddleOcrService, parseRecognitionDictionary } from 'paddleocr';
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import type { Gray, Rgba } from '../src/ocr/image.ts';
import { DETECTION_SHORT_SIDE, paddleDetection, paddleLines, readBoxesAtOwnWidth, type PaddleBox } from '../src/ocr/paddle.ts';
import type { EngineLine, OcrEngine } from '../src/ocr/pipeline.ts';
import { ensurePaddleModels } from '../scripts/paddle-models.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const langPath = join(root, 'node_modules/@tesseract.js-data');

export async function loadPhoto(path: string): Promise<Rgba> {
  const { data, info } = await sharp(path).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}

const png = (img: Gray) => sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.length), { raw: { width: img.width, height: img.height, channels: 1 } }).png().toBuffer();

async function worker(langs: string): Promise<Worker> {
  // tesseract.js expects <langPath>/<lang>.traineddata.gz; the npm data packages nest them.
  const w = await createWorker(langs, OEM.LSTM_ONLY, { langPath: join(root, 'bench/.tessdata', VARIANT), cacheMethod: 'none', gzip: true });
  return w;
}

// TESS_VARIANT=4.0.0 compares the larger standard models against the shipped best_int ones.
const VARIANT = process.env.TESS_VARIANT ?? '4.0.0_best_int';

function ensureTessdata() {
  const dir = join(root, 'bench/.tessdata', VARIANT);
  mkdirSync(dir, { recursive: true });
  for (const l of ['chi_tra', 'eng']) {
    const to = join(dir, `${l}.traineddata.gz`);
    if (!existsSync(to)) writeFileSync(to, readFileSync(join(langPath, l, VARIANT, `${l}.traineddata.gz`)));
  }
}

export type NodeEngine = OcrEngine & { terminate(): Promise<void>; /** Paddle inference time, uncached reads only. */ paddleMs: number };

const arrayBuffer = (p: string) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

async function paddleService() {
  const m = await ensurePaddleModels();
  ort.env.wasm.wasmPaths = join(root, 'node_modules/onnxruntime-web/dist/');
  ort.env.wasm.numThreads = Number(process.env.ORT_THREADS ?? 4);
  const service = await PaddleOcrService.createInstance({
    ort: ort as never,
    modelPreset: 'PP-OCRv6_small',
    detection: { modelBuffer: arrayBuffer(m.det) },
    recognition: { modelBuffer: arrayBuffer(m.rec), charactersDictionary: parseRecognitionDictionary(readFileSync(m.dict, 'utf8')) },
  });
  // PADDLE_PADDED=1 compares against the library's padding of every box to the widest.
  if (!process.env.PADDLE_PADDED && !readBoxesAtOwnWidth(service)) console.warn('PaddleOCR: could not read text boxes at their own width (library changed?)');
  return service;
}

/** `engine: 'tesseract'` reads everything with Tesseract (two reads around pen marks), as before PaddleOCR. */
export async function createNodeEngine(opts: { cacheDir?: string | null; engine?: 'paddle' | 'tesseract' } = {}): Promise<NodeEngine> {
  ensureTessdata();
  const usePaddle = (opts.engine ?? 'paddle') === 'paddle';
  let text: Worker | null = null;
  let digits: Worker | null = null;
  let paddle: Awaited<ReturnType<typeof paddleService>> | null = null;
  const cached = async <T>(key: string, compute: () => Promise<T>): Promise<T> => {
    if (!opts.cacheDir) return compute();
    const file = join(opts.cacheDir, `${key}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T;
    const v = await compute();
    mkdirSync(opts.cacheDir, { recursive: true });
    writeFileSync(file, JSON.stringify(v));
    return v;
  };
  const keyOf = (img: Gray, extra: string) => createHash('sha1').update(img.data).update(`${img.width}x${img.height}|${extra}|v1${VARIANT === '4.0.0_best_int' ? '' : `|${VARIANT}`}`).digest('hex').slice(0, 20);
  const engine: NodeEngine = {
    paddleMs: 0,
    readsThroughMarks: usePaddle,
    async lines(img, mode, read) {
      if (usePaddle && mode === 'block') {
        // DET_SHORT=<px> tries another detection resolution (0 = full size everywhere, as before).
        const short = Number(process.env.DET_SHORT ?? DETECTION_SHORT_SIDE);
        const detection = paddleDetection(img.width, img.height, { fine: read?.fine || !short, short: short || undefined });
        const boxes = await cached(keyOf(img, `paddle:PP-OCRv6_small:${JSON.stringify(detection)}:${process.env.PADDLE_PADDED ? 'padded' : 'own'}`), async (): Promise<PaddleBox[]> => {
          paddle ??= await paddleService();
          const t0 = performance.now();
          const res = await paddle.recognize({ width: img.width, height: img.height, data: new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.length) }, { detection });
          engine.paddleMs += performance.now() - t0;
          return res.map((r) => ({ text: r.text, confidence: r.confidence, x0: r.box.x, y0: r.box.y, x1: r.box.x + r.box.width, y1: r.box.y + r.box.height }));
        });
        // BOXES=<regex>: print the raw boxes whose text matches (row grouping problems).
        if (process.env.BOXES) for (const b of boxes) if (new RegExp(process.env.BOXES).test(b.text)) console.log(`box ${Math.round(b.x0)}-${Math.round(b.x1)} ${Math.round(b.y0)}-${Math.round(b.y1)}  ${b.text}`);
        return paddleLines(boxes);
      }
      return cached(keyOf(img, mode), async () => {
        text ??= await worker('chi_tra+eng');
        await text.setParameters({ tessedit_pageseg_mode: mode === 'auto' ? PSM.AUTO : PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
        const { data } = await text.recognize(await png(img), {}, { blocks: true });
        const out: EngineLine[] = [];
        for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) out.push({ text: l.text, confidence: l.confidence, bbox: l.bbox });
        return out;
      });
    },
    async text(img, whitelist) {
      return cached(keyOf(img, `text:${whitelist}`), async () => {
        digits ??= await worker('eng');
        await digits.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: whitelist });
        return (await digits.recognize(await png(img))).data.text;
      });
    },
    async terminate() {
      await text?.terminate();
      await digits?.terminate();
      await paddle?.destroy();
    },
  };
  return engine;
}
