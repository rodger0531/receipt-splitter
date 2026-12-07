// Home's slogan: one of the list, never the same one twice in a row.
import { beforeEach, describe, expect, test } from 'vitest';
import { nextSlogan, SLOGANS } from '../../src/app/slogans.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe('slogans', () => {
  test('27, all different, none marked with *', () => {
    expect(SLOGANS).toHaveLength(27);
    expect(new Set(SLOGANS).size).toBe(27);
    expect(SLOGANS.some((s) => s.startsWith('*'))).toBe(false);
  });
  test('never the same twice in a row, also across launches (remembered on the device)', () => {
    let last = nextSlogan(() => 0);
    for (let i = 0; i < 200; i++) {
      const next = nextSlogan(Math.random);
      expect(SLOGANS).toContain(next);
      expect(next).not.toBe(last);
      last = next;
    }
    // Even when the random draw would land on the last one.
    store.set('slogan', SLOGANS[0]);
    expect(nextSlogan(() => 0)).toBe(SLOGANS[1]);
  });
});
