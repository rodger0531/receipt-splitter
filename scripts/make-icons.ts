// Renders PWA icons from public/icons/icon.svg (run after editing the SVG).
// The Apple and maskable icons are drawn full-bleed (the tile's corners squared): iOS and Android apply their own
// mask, and transparent corners would show as black or white wedges under it.
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
const dir = new URL('../public/icons/', import.meta.url).pathname;
const rounded = readFileSync(dir + 'icon.svg', 'utf8');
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
