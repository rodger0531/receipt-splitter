// The splash's burn-through: the noise map, when each point catches, and what the mask and the char show.
import { describe, expect, test } from 'vitest';
import {
  CHAR,
  END,
  GLOW,
  SCORCH,
  ignitionField,
  makeGrid,
  makeNoise,
  maskAlpha,
  paintChar,
  progressAt,
  scatterSeeds,
} from '../../src/app/splashBurn.ts';

describe('splash burn', () => {
  test('noise stays in 0..1 and is the same for the same seed', () => {
    const a = makeNoise(42);
    const b = makeNoise(42);
    for (let i = 0; i < 2000; i++) {
      const x = i * 0.37;
      const y = i * 0.11;
      expect(a(x, y)).toBeGreaterThanOrEqual(0);
      expect(a(x, y)).toBeLessThanOrEqual(1);
      expect(a(x, y)).toBe(b(x, y));
    }
  });

  test('the map runs 0..1, catches first near the first seed, and stays small on a big screen', () => {
    const seeds = scatterSeeds({ x: 195, y: 420 }, 390, 844, 3, () => 0.5);
    expect(seeds[0]!.delay).toBe(0);
    expect(seeds.slice(1).every((s) => s.delay > 0)).toBe(true);
    const f = ignitionField(makeGrid(390, 844, 7), [seeds[0]!]);
    expect(Math.min(...f.ignite)).toBeCloseTo(0, 6);
    expect(Math.max(...f.ignite)).toBeCloseTo(1, 6);
    const at = (x: number, y: number) => f.ignite[Math.floor((y / 844) * f.rows) * f.cols + Math.floor((x / 390) * f.cols)]!;
    expect(at(195, 420)).toBeLessThan(at(5, 5));
    expect(at(195, 420)).toBeLessThan(at(385, 840));
    const big = makeGrid(2560, 1440, 1);
    expect(big.cols * big.rows).toBeLessThanOrEqual(61_000);
  });

  test('the mask is whole until into the char, then crumbles to nothing', () => {
    expect(maskAlpha(-1)).toBe(255);
    expect(maskAlpha(0)).toBe(255);
    expect(maskAlpha(GLOW)).toBe(255);
    expect(maskAlpha(CHAR)).toBe(0);
    let prev = 255;
    for (let d = 0; d <= CHAR; d += CHAR / 50) {
      expect(maskAlpha(d)).toBeLessThanOrEqual(prev);
      prev = maskAlpha(d);
    }
  });

  test('the burn starts at nothing and ends with every point gone', () => {
    expect(progressAt(0)).toBe(0);
    expect(progressAt(-1)).toBe(0);
    expect(progressAt(1)).toBe(END);
    expect(progressAt(2)).toBe(END);
    expect(maskAlpha(END - 1)).toBe(0); // the last point to catch is gone by the end
  });

  test('the char layer: clear ahead, browned, then glowing, charred, and clear once gone', () => {
    const field = { cols: 5, rows: 1, ignite: Float32Array.from([0.5, 0.5, 0.5, 0.5, 0.5]), flicker: new Float32Array(5) };
    const px = new Uint8ClampedArray(20);
    const alphaAt = (d: number) => {
      paintChar(px, field, 0.5 + d, 0);
      return px[3];
    };
    expect(alphaAt(-SCORCH - 0.01)).toBe(0);
    expect(alphaAt(-SCORCH / 2)).toBeGreaterThan(0);
    expect(alphaAt(-SCORCH / 2)).toBeLessThan(255);
    expect(alphaAt(GLOW / 2)).toBe(255);
    paintChar(px, field, 0.5 + GLOW / 4, 0);
    expect(px[0]).toBeGreaterThan(200); // hot: bright
    expect(alphaAt((GLOW + CHAR) / 2)).toBe(255);
    expect(px[0]).toBeLessThan(80); // charred: dark
    expect(alphaAt(CHAR + 0.001)).toBe(0);
  });
});
