// Scan photos with the Node engine and print the receipts: bun bench/scan.ts photo.jpg [...]
import { scanPhotos } from '../src/ocr/pipeline.ts';
import { createNodeEngine, loadPhoto } from './engine-node.ts';

const files = process.argv.slice(2);
if (!files.length) throw new Error('usage: bun bench/scan.ts <photo...>');
const engine = await createNodeEngine();
const res = await scanPhotos(engine, await Promise.all(files.map(loadPhoto)));
for (const [i, r] of res.receipts.entries()) {
  console.log(`\n# ${i + 1} ${r.section} ${r.date ?? ''} total=${r.reconciliation.printedTotal} computed=${r.reconciliation.computedTotal} ${r.reconciliation.status}`);
  for (const e of r.entries) console.log(`${e.needsReview ? '⚠' : ' '} ${e.kind.padEnd(6)} ${(e.sku ?? '').padEnd(8)} ${String(e.amount).padStart(6)}  ${e.description}  ${e.issues.join(',')}`);
  for (const w of r.warnings) console.log(`• ${JSON.stringify(w)}`);
}
await engine.terminate();
