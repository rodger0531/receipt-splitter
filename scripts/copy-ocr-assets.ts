// Copies the OCR engine and language data from node_modules into public/ocr so
// the app serves them from its own origin (no CDN, works offline once cached).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p: string) => join(root, 'node_modules', p);
const out = (p: string) => join(root, 'public/ocr', p);

const files: [string, string][] = [
  [nm('tesseract.js/dist/worker.min.js'), out('worker.min.js')],
  [nm('tesseract.js-core/tesseract-core-simd-lstm.wasm.js'), out('core/tesseract-core-simd-lstm.wasm.js')],
  [nm('tesseract.js-core/tesseract-core-lstm.wasm.js'), out('core/tesseract-core-lstm.wasm.js')],
  [nm('@tesseract.js-data/chi_tra/4.0.0_best_int/chi_tra.traineddata.gz'), out('tessdata/chi_tra.traineddata.gz')],
  [nm('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'), out('tessdata/eng.traineddata.gz')],
];
for (const [from, to] of files) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}
console.log(`copied ${files.length} OCR assets to public/ocr`);
