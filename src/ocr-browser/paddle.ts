// Page side of the PaddleOCR worker: start it, read one image, stop it.
import type { Gray } from '../ocr/image.ts';
import type { PaddleBox } from '../ocr/paddle.ts';
import type { PaddleRequest, PaddleResponse } from './paddle.worker.ts';

export type PaddleClient = {
  /** Resolves with the thread count once the models are loaded; rejects if they cannot be (not cached while offline or with Data Saver, no WASM, memory, stopped). */
  ready: Promise<number>;
  /** `fine`: detect text at full resolution (see ReadOptions). */
  boxes(img: Gray, fine?: boolean): Promise<PaddleBox[]>;
  /** Stops the worker at once, also while it is still loading. */
  terminate(): void;
};

type Body<T> = T extends unknown ? Omit<T, 'id'> : never;
type Pending = { resolve: (r: PaddleResponse & { ok: true }) => void; reject: (e: Error) => void };

/** `download`: may fetch model files that are not cached yet (false with Data Saver on). */
export function startPaddle(opts: { download: boolean }): PaddleClient {
  const worker = new Worker(new URL('./paddle.worker.ts', import.meta.url), { type: 'module', name: 'paddleocr' });
  const pending = new Map<number, Pending>();
  let next = 0;
  let stopped: Error | null = null;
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
  // A crashed worker (out of memory) answers nothing more.
  worker.onerror = (e) => {
    stopped = new Error(e.message || 'PaddleOCR worker failed');
    worker.terminate();
    fail(stopped);
  };
  const call = (req: Body<PaddleRequest>, transfer: Transferable[] = []) =>
    new Promise<PaddleResponse & { ok: true }>((resolve, reject) => {
      if (stopped) return reject(stopped);
      const id = next++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id }, transfer);
    });
  const ready = call({ type: 'init', download: opts.download }).then(({ threads }) => {
    console.info(`PaddleOCR ready (${threads ?? 1} threads)`);
    return threads ?? 1;
  });
  ready.catch(() => undefined); // the caller decides; never an unhandled rejection
  return {
    ready,
    async boxes(img, fine = false) {
      const data = img.data.slice(); // the pipeline keeps using its copy
      return (await call({ type: 'recognize', width: img.width, height: img.height, data, fine }, [data.buffer])).boxes ?? [];
    },
    terminate() {
      stopped ??= new Error('PaddleOCR stopped');
      worker.terminate();
      fail(stopped);
    },
  };
}
