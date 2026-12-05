// Save the preprocessed image (what the recogniser sees): bun bench/dump.ts photo.jpg out.png [x0 y0 x1 y1]
// MARKS=1 also removes pen marks, as the second read does.
import sharp from 'sharp';
import { crop, prepare, removeMarks } from '../src/ocr/image.ts';
import { loadPhoto } from './engine-node.ts';
const [f, out, ...box] = process.argv.slice(2);
let img = prepare(await loadPhoto(f!), 'sat');
if (box.length === 4) img = crop(img, { x0: +box[0]!, y0: +box[1]!, x1: +box[2]!, y1: +box[3]! });
if (process.env.MARKS) img = removeMarks(img);
await sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 1 } }).png().toFile(out!);
