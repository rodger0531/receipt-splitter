// zxing-wasm's QR reader under Node/Bun (the WASM from node_modules), for the bench and the unit tests.
import { readFileSync } from 'node:fs';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import type { QrReader } from '../src/ocr/einvoice.ts';

const wasm = readFileSync(new URL('../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm', import.meta.url));
prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer } });

/** The app's reader options (src/ocr-browser/qr.ts). */
export const readQr: QrReader = (img) => readBarcodes({ ...img, colorSpace: 'srgb' } as ImageData, { formats: ['QRCode'], maxNumberOfSymbols: 8, tryHarder: true });
