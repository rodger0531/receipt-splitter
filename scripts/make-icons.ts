// Renders PWA icons from public/icons/icon.svg (run after editing the SVG).
import sharp from 'sharp';
const src = new URL('../public/icons/icon.svg', import.meta.url).pathname;
const dir = new URL('../public/icons/', import.meta.url).pathname;
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]] as const) {
  await sharp(src).resize(size, size).png().toFile(dir + name);
}
console.log('icons written');
