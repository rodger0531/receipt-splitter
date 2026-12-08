// The receipt regions the layout pass finds in a photo, its invoice QR codes, and whether its text read would be
// skipped (a photo that is only a complete invoice): bun bench/regions.ts photo.jpg
import { invoicesInImage } from '../src/ocr/einvoice.ts';
import { onlyAnInvoice } from '../src/ocr/einvoiceReceipt.ts';
import { scanPhotos } from '../src/ocr/pipeline.ts';
import { createNodeEngine, loadPhoto } from './engine-node.ts';
import { readQr } from './qr-node.ts';

const photo = await loadPhoto(process.argv[2]!);
const invoices = await invoicesInImage(readQr, { ...photo, data: new Uint8ClampedArray(photo.data) });
for (const inv of invoices) console.log(`invoice ${inv.number}: ${inv.items.length} items, total ${inv.total}, complete ${inv.complete}, codes at ${JSON.stringify(inv.where)}`);
const engine = await createNodeEngine();
await scanPhotos(engine, [photo], {
  skipRead: (_photo, regions, size) => {
    for (const r of regions) console.log(`${r.anchored ? 'anchored' : 'column  '} ${r.x0},${r.y0} to ${r.x1},${r.y1}  header: ${r.headerText.join(' | ').slice(0, 80)}`);
    console.log(`text read skipped: ${onlyAnInvoice(invoices, regions, size)}`);
    return true;
  },
});
await engine.terminate();
