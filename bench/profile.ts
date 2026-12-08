// Time each part of a scan: engine calls by kind, and the image work between them.
import sharp from 'sharp';
import { scanPhotos, type OcrEngine } from '../src/ocr/pipeline.ts';
import { createNodeEngine } from './engine-node.ts';
import type { Rgba } from '../src/ocr/image.ts';
import { readQr } from './qr-node.ts';

const [file, scaleArg] = process.argv.slice(2);
const scale = Number(scaleArg ?? 1);
async function load(): Promise<Rgba> {
  let img = sharp(file!).rotate();
  if (scale !== 1) { const m = await sharp(file!).metadata(); img = img.resize(Math.round(m.width! * scale)); }
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}
const photo = await load();
console.log(`photo ${photo.width}x${photo.height}`);
const base = await createNodeEngine({ cacheDir: null });
// Warm the engines (model load is not per-scan in the app... but first scan pays it).
const warm0 = performance.now();
await base.lines({ width: 64, height: 32, data: new Uint8ClampedArray(64 * 32).fill(255) }, 'block');
await base.lines({ width: 64, height: 32, data: new Uint8ClampedArray(64 * 32).fill(255) }, 'auto');
await base.text({ width: 64, height: 32, data: new Uint8ClampedArray(64 * 32).fill(255) }, '0123456789');
console.log(`warm-up (model loads) ${(performance.now() - warm0).toFixed(0)} ms`);
const stats = new Map<string, { n: number; ms: number; px: number }>();
const rec = (k: string, ms: number, px: number) => { const s = stats.get(k) ?? { n: 0, ms: 0, px: 0 }; s.n++; s.ms += ms; s.px += px; stats.set(k, s); };
const engine: OcrEngine = {
  readsThroughMarks: base.readsThroughMarks,
  async lines(img, mode, read) { const t = performance.now(); const r = await base.lines(img, mode, read); rec(`lines:${mode}${read?.fine ? ':fine' : ''}`, performance.now() - t, img.width * img.height); return r; },
  async text(img, wl) { const t = performance.now(); const r = await base.text(img, wl); rec(`text:${wl}`, performance.now() - t, img.width * img.height); return r; },
};
const stages: [string, number][] = [];
const t0 = performance.now();
const res = await scanPhotos(engine, [photo], { onProgress: (p) => stages.push([p.stage, performance.now() - t0]) });
const total = performance.now() - t0;
const engineMs = [...stats.values()].reduce((s, x) => s + x.ms, 0);
console.log(`scan total ${total.toFixed(0)} ms; engine ${engineMs.toFixed(0)} ms; other (image work) ${(total - engineMs).toFixed(0)} ms`);
for (const [k, s] of [...stats].sort((a, b) => b[1].ms - a[1].ms)) console.log(`  ${k.padEnd(24)} n=${s.n} ${s.ms.toFixed(0).padStart(6)} ms  avg ${(s.ms / s.n).toFixed(0)} ms  ${(s.px / s.n / 1e6).toFixed(2)} MP avg`);
const seen = stages.map(([st, t]) => `${st}@${t.toFixed(0)}`);
console.log('stages:', seen.join(' '));
console.log(`receipts ${res.receipts.length}, entries ${res.receipts.map((r) => r.entries.length).join(',')}, status ${res.receipts.map((r) => r.reconciliation.status).join(',')}`);
// QR search as the app does it (2000 px max side, one pass; none found here).
const k = Math.min(1, 2000 / Math.max(photo.width, photo.height));
const qr = await sharp(file!).resize(Math.round(photo.width * k)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const q0 = performance.now();
await readQr({ data: new Uint8ClampedArray(qr.data.buffer, qr.data.byteOffset, qr.data.length), width: qr.info.width, height: qr.info.height });
console.log(`QR ${qr.info.width}x${qr.info.height}: ${(performance.now() - q0).toFixed(0)} ms`);
await base.terminate();
