// Print the OCR lines read from a photo (one scan), optionally only those matching a pattern:
//   bun bench/lines.ts photo.jpg [regex]
import { scanPhotos, type OcrEngine } from '../src/ocr/pipeline.ts';
import { createNodeEngine, loadPhoto } from './engine-node.ts';
const [file, pattern] = process.argv.slice(2);
const re = pattern ? new RegExp(pattern) : null;
const base = await createNodeEngine();
const engine: OcrEngine = {
  readsThroughMarks: base.readsThroughMarks,
  async lines(img, mode, read) {
    const out = await base.lines(img, mode, read);
    if (mode === 'block') for (const l of out) if (!re || re.test(l.text)) console.log(`${l.confidence.toFixed(0).padStart(3)}  ${l.text}`);
    return out;
  },
  text: (img, wl) => base.text(img, wl),
};
await scanPhotos(engine, [await loadPhoto(file!)]);
await base.terminate();
