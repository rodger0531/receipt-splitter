// Telling HEIC/HEIF photos apart by their first bytes (their name and type may say nothing).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { isHeif } from '../../src/ocr-browser/heif.ts';

const head = (path: string) => new Uint8Array(readFileSync(new URL(path, import.meta.url)).subarray(0, 64));
const ftyp = (major: string, ...compatible: string[]) => {
  const brands = [major, '\0\0\0\0', ...compatible].join('');
  const size = 8 + brands.length;
  return Uint8Array.from([0, 0, 0, size, ...'ftyp'.split('').map((c) => c.charCodeAt(0)), ...brands.split('').map((c) => c.charCodeAt(0)), ...new Array(32).fill(0)]);
};

test('HEIC files are recognised; JPEG and AVIF (the same container) are not', () => {
  expect(isHeif(head('../../e2e/fixtures/synthetic-receipt.heic'))).toBe(true);
  expect(isHeif(head('../../e2e/fixtures/synthetic-receipt.jpg'))).toBe(false);
  expect(isHeif(ftyp('heic', 'mif1', 'heic'))).toBe(true);
  expect(isHeif(ftyp('mif1', 'heic'))).toBe(true); // an iPhone's brands
  expect(isHeif(ftyp('avif', 'mif1', 'miaf'))).toBe(false);
  expect(isHeif(new Uint8Array(8))).toBe(false);
});
