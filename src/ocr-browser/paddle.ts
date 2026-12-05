// Page side of the PaddleOCR worker: start it, read one image, stop it.
import type { Gray } from '../ocr/image.ts';
import type { PaddleBox } from '../ocr/paddle.ts';
import type { PaddleRequest, PaddleResponse } from './paddle.worker.ts';

export type PaddleClient = { boxes(img: Gray): Promise<PaddleBox[]>; terminate(): void };

type Body<T> = T extends unknown ? Omit<T, 'id'> : never;
type Pending = { resolve: (r: PaddleResponse & { ok: true }) => void; reject: (e: Error) => void };

/** Resolves once the models are loaded; rejects if they cannot be (offline before caching, no WASM, memory). */
export async function startPaddle(): Promise<PaddleClient> {
  const worker = new Worker(new URL('./paddle.worker.ts', import.meta.url), { type: 'module', name: 'paddleocr' });
  const pending = new Map<number, Pending>();
  let next = 0;
  const fail = (error: Error) => {
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };
  worker.onmessage = ({ data }: MessageEvent<PaddleResponse>) => {
    const p = pending.get(data.id);
    pending.delete(data.id);
    if (data.ok) p?.resolve(data);
    else p?.reject(new Error(data.error));
  };
  worker.onerror = (e) => fail(new Error(e.message || 'PaddleOCR worker failed'));
  const call = (req: Body<PaddleRequest>, transfer: Transferable[] = []) =>
    new Promise<PaddleResponse & { ok: true }>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id }, transfer);
    });
  const terminate = () => {
    worker.terminate();
    fail(new Error('PaddleOCR stopped'));
  };
  try {
    const { threads } = await call({ type: 'init' });
    console.info(`PaddleOCR ready (${threads ?? 1} threads)`);
  } catch (e) {
    terminate();
    throw e;
  }
  return {
    async boxes(img) {
      const data = img.data.slice(); // the pipeline keeps using its copy
      return (await call({ type: 'recognize', width: img.width, height: img.height, data }, [data.buffer])).boxes ?? [];
    },
    terminate,
  };
}
