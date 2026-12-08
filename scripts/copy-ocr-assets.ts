// Copies the OCR engines and their data into public/ocr so the app serves them
// from its own origin (no CDN, works offline once cached):
// - tesseract.js worker, core and language data, from node_modules;
// - ONNX Runtime Web WASM files, from node_modules;
// - PaddleOCR models, downloaded once (pinned, hash-checked) by paddle-models.ts;
// - the zxing-cpp QR reader WASM (e-invoice codes), from node_modules;
// - libheif's WASM (HEIC photos outside Safari), unmodified, with its LGPL-3.0 licence, from node_modules.
// Paddle file names carry a content hash or version, so cached copies are never stale.
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PaddleManifest } from '../src/ocr/paddle.ts';
import { ensurePaddleModels, sha256 } from './paddle-models.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p: string) => join(root, 'node_modules', p);
const out = (p: string) => join(root, 'public/ocr', p);

const files: [string, string][] = [
  [nm('tesseract.js/dist/worker.min.js'), 'worker.min.js'],
  [nm('tesseract.js-core/tesseract-core-simd-lstm.wasm.js'), 'core/tesseract-core-simd-lstm.wasm.js'],
  [nm('tesseract.js-core/tesseract-core-lstm.wasm.js'), 'core/tesseract-core-lstm.wasm.js'],
  [nm('@tesseract.js-data/chi_tra/4.0.0_best_int/chi_tra.traineddata.gz'), 'tessdata/chi_tra.traineddata.gz'],
  [nm('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'), 'tessdata/eng.traineddata.gz'],
  [nm('zxing-wasm/dist/reader/zxing_reader.wasm'), 'zxing_reader.wasm'],
];

const heifVersion = (JSON.parse(readFileSync(nm('libheif-js/package.json'), 'utf8')) as { version: string }).version;
files.push([nm('libheif-js/libheif-wasm/libheif.wasm'), `heif-${heifVersion}/libheif.wasm`], [nm('libheif-js/LICENSE'), `heif-${heifVersion}/LICENSE.txt`]);

const ortVersion = (JSON.parse(readFileSync(nm('onnxruntime-web/package.json'), 'utf8')) as { version: string }).version;
const ort = `ort-${ortVersion}/`;
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) files.push([nm(`onnxruntime-web/dist/${f}`), ort + f]);

const models = await ensurePaddleModels();
const hashed = (path: string, name: string, ext: string) => {
  const to = `paddle/${name}-${sha256(readFileSync(path)).slice(0, 12)}.${ext}`;
  files.push([path, to]);
  return to;
};
const det = hashed(models.det, 'det', 'onnx');
const rec = hashed(models.rec, 'rec', 'onnx');
const dict = hashed(models.dict, 'dict', 'txt');

rmSync(out(''), { recursive: true, force: true }); // drop older model and runtime versions
for (const [from, to] of files) {
  mkdirSync(dirname(out(to)), { recursive: true });
  copyFileSync(from, out(to));
}
const paddleFiles = [det, rec, dict, `${ort}ort-wasm-simd-threaded.mjs`, `${ort}ort-wasm-simd-threaded.wasm`];
const manifest: PaddleManifest = { preset: 'PP-OCRv6_small', det, rec, dict, ort, files: paddleFiles, bytes: paddleFiles.reduce((s, f) => s + statSync(out(f)).size, 0) };
writeFileSync(out('paddle.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`copied ${files.length} OCR assets to public/ocr (PaddleOCR ${(manifest.bytes / 2 ** 20).toFixed(0)} MB)`);
