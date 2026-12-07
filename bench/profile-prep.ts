// Time each step of photo preparation: bun bench/profile-prep.ts photo.jpg [scale]
import sharp from 'sharp';
import { flatten, inkFilter, normalise, resize, sharpen, toGray, TARGET_WIDTH, type Rgba } from '../src/ocr/image.ts';
const [file, scaleArg] = process.argv.slice(2);
const m = await sharp(file!).metadata();
const { data, info } = await sharp(file!).rotate().resize(Math.round(m.width! * Number(scaleArg ?? 1))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const rgba: Rgba = { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
const t = (label: string, f: () => unknown) => { const s = performance.now(); const r = f(); console.log(`${label.padEnd(10)} ${(performance.now() - s).toFixed(0)} ms`); return r; };
for (let run = 0; run < 2; run++) {
  console.log(`run ${run + 1} (${info.width}x${info.height})`);
  const copy: Rgba = { ...rgba, data: new Uint8ClampedArray(rgba.data) };
  t('ink', () => inkFilter(copy, 'sat'));
  const g = t('gray', () => toGray(copy)) as ReturnType<typeof toGray>;
  const s = t('resize', () => resize(g, Math.min(TARGET_WIDTH, g.width * 4))) as ReturnType<typeof toGray>;
  const f = t('flatten', () => flatten(s)) as ReturnType<typeof toGray>;
  const n = t('normalise', () => normalise(f)) as ReturnType<typeof toGray>;
  t('sharpen', () => sharpen(n));
  const n2 = t('normalise2', () => normalise(s)) as ReturnType<typeof toGray>;
  t('sharpen2', () => sharpen(n2));
}
