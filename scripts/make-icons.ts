// Renders PWA icons from public/icons/icon.svg (run after editing the SVG).
// First it writes the censor bar's text into the SVG as outlines (#bar-text), from the font in scripts/fonts, so the
// icon needs no font wherever it is drawn and the text can be changed here.
// The Apple and maskable icons are drawn full-bleed (the tile's corners squared): iOS and Android apply their own
// mask, and transparent corners would show as black or white wedges under it.
import { readFileSync, writeFileSync } from 'node:fs';
import opentype from 'opentype.js';
import sharp from 'sharp';

const dir = new URL('../public/icons/', import.meta.url).pathname;
const fontFile = new URL('./fonts/DejaVuSansMono-Bold.ttf', import.meta.url).pathname;

// The bar's text, in the SVG's 120-unit viewBox: centred on the bar (x 60), on its baseline, before the bar's tilt.
const BAR = { text: 'NT$', size: 15, letterSpacing: 1.5, centreX: 60, baseline: 72.6 };

function outline(): string {
  const buf = readFileSync(fontFile);
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const scale = BAR.size / font.unitsPerEm;
  const glyphs = [...BAR.text].map((c) => font.charToGlyph(c));
  const width = glyphs.reduce((w, g) => w + (g.advanceWidth ?? 0) * scale, 0) + BAR.letterSpacing * (glyphs.length - 1);
  let x = BAR.centreX - width / 2;
  const parts: string[] = [];
  for (const g of glyphs) {
    parts.push(g.getPath(x, BAR.baseline, BAR.size).toPathData(2));
    x += (g.advanceWidth ?? 0) * scale + BAR.letterSpacing;
  }
  return parts.join(' ');
}

const src = dir + 'icon.svg';
const before = readFileSync(src, 'utf8');
if (!before.includes('<path id="bar-text" d="')) throw new Error('icon.svg: no <path id="bar-text"> to write the bar text into');
const rounded = before.replace(/(<path id="bar-text" d=")[^"]*"/, `$1${outline()}"`);
if (rounded !== before) writeFileSync(src, rounded);

const square = rounded.replace(/(<rect width="120" height="120") rx="[\d.]+"/, '$1');
if (square === rounded) throw new Error('icon.svg: no rounded 120×120 tile to square for the full-bleed icons');
const icons = [
  ['icon-192.png', 192, rounded],
  ['icon-512.png', 512, rounded],
  ['icon-maskable-512.png', 512, square],
  ['apple-touch-icon.png', 180, square],
] as const;
for (const [name, size, svg] of icons) {
  await sharp(Buffer.from(svg)).resize(size, size).png().toFile(dir + name);
}
console.log('icons written');
