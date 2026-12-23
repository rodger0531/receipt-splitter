// Evens out and sharpens a photo for reading (the heaviest pixel work of a scan) off the page, which would freeze for
// a second or more on a phone.
import { prepareBoth } from '../ocr/image.ts';

export type PrepareRequest = Parameters<typeof prepareBoth>;
export type PrepareResponse = ReturnType<typeof prepareBoth>;

const scope = self as unknown as { onmessage: ((e: MessageEvent<PrepareRequest>) => void) | null; postMessage(m: PrepareResponse, transfer: Transferable[]): void };

scope.onmessage = ({ data }) => {
  const out = prepareBoth(...data);
  // `plain` can be the same image as `img`: a buffer is listed once.
  scope.postMessage(out, [...new Set([out.img.data.buffer, ...(out.plain ? [out.plain.data.buffer] : [])])]);
};
