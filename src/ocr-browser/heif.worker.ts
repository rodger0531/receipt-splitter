// Decodes a HEIC/HEIF photo (the iPhone's format) to RGBA where the browser cannot (every browser but Safari), with
// libheif: its own unmodified WASM (LGPL-3.0, licence beside it), served from public/ocr and cached on first use.
// A worker, so a 12 MP photo (about a second) does not freeze the page; ended after each photo to free its memory.
import factory from 'libheif-js/libheif-wasm/libheif.js';
import { version } from 'libheif-js/package.json';
import { ocrAsset } from './warmup.ts';

export type HeifRequest = { bytes: ArrayBuffer };
export type HeifResponse = { ok: true; width: number; height: number; data: Uint8ClampedArray } | { ok: false; error: string };

/** The part of libheif-js used here (its typings cover only the raw C API). */
type HeifImage = { get_width(): number; get_height(): number; display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (out: unknown) => void): void; free(): void };
type Libheif = { HeifDecoder: new () => { decode(bytes: ArrayBuffer | Uint8Array): HeifImage[] } };

const scope = self as unknown as { onmessage: ((e: MessageEvent<HeifRequest>) => void) | null; postMessage(m: HeifResponse, transfer?: Transferable[]): void };

scope.onmessage = async ({ data: { bytes } }) => {
  try {
    const lib = (await (factory as unknown as (o: object) => Promise<Libheif>)({
      locateFile: (path: string) => (path.endsWith('.wasm') ? ocrAsset(`heif-${version}/libheif.wasm`) : path),
    })) as Libheif;
    // The primary image, turned as the photo says (libheif applies its rotation and mirroring).
    const [image] = new lib.HeifDecoder().decode(new Uint8Array(bytes));
    if (!image) throw new Error('no image in the HEIF file');
    const width = image.get_width(), height = image.get_height();
    const data = new Uint8ClampedArray(width * height * 4);
    await new Promise<void>((resolve, reject) => image.display({ data, width, height }, (out) => (out ? resolve() : reject(new Error('HEIF decoding failed')))));
    image.free();
    scope.postMessage({ ok: true, width, height, data }, [data.buffer]);
  } catch (e) {
    scope.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
