// The splash's burn-through: the noise map, when each point catches, and what the mask and the char show.
import { describe, expect, test } from 'vitest';
import {
  CHAR,
  END,
  OPEN_AT,
  frameAt,
  frameOrigin,
  frameWatch,
  GLOW,
  SCORCH,
  ignitionField,
  makeGrid,
  makeGridSliced,
  makeNoise,
  maskAlpha,
  paintChar,
  progressAt,
  timeAt,
  scatterSeeds,
  sheetLayout,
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

  test('taps go through only once most of the screen has burned, well before the end', () => {
    expect(OPEN_AT).toBeGreaterThan(END / 2);
    expect(OPEN_AT).toBeLessThan(END);
  });

  test('the frame watch: a steady 30, 60 or 120 Hz screen, or lone hiccups, are not falling behind', () => {
    const steady = (dt: number) => {
      const watch = frameWatch();
      return Array.from({ length: 300 }, () => watch(dt)).some(Boolean);
    };
    expect(steady(1 / 30)).toBe(false); // iOS Low Power Mode
    expect(steady(1 / 60)).toBe(false);
    expect(steady(1 / 120)).toBe(false);
    const watch = frameWatch();
    const frames = Array.from({ length: 300 }, (_, i) => (i % 5 === 4 ? 0.04 : 1 / 60)); // a slow frame now and then
    expect(frames.map(watch).some(Boolean)).toBe(false);
  });

  test('the frame watch: 6 slow frames in a row trip it, once', () => {
    const watch = frameWatch();
    for (let i = 0; i < 30; i++) expect(watch(1 / 60)).toBe(false);
    const said = Array.from({ length: 20 }, () => watch(0.035)); // 60 Hz screen, now at under 30 fps
    expect(said.indexOf(true)).toBe(5);
    expect(said.filter(Boolean)).toHaveLength(1);
    const late = frameWatch(); // anything over 45 ms is slow, even if it is all that was ever seen
    expect(Array.from({ length: 6 }, () => late(0.05)).at(-1)).toBe(true);
    expect(frameWatch()(0)).toBe(false); // the first frame (no time passed)
  });

  test('the sheet: every frame has its own cells and gutter, inside the image, none overlapping', () => {
    for (const frames of [14, 36]) {
      const sheet = sheetLayout(150, 325, frames);
      expect(sheet.across * sheet.down).toBeGreaterThanOrEqual(frames);
      const seen = new Set<string>();
      for (let f = 0; f < frames; f++) {
        const at = frameOrigin(sheet, f);
        expect(at.x).toBeGreaterThanOrEqual(sheet.gutter);
        expect(at.y).toBeGreaterThanOrEqual(sheet.gutter);
        expect(at.x + 150 + sheet.gutter).toBeLessThanOrEqual(sheet.width);
        expect(at.y + 325 + sheet.gutter).toBeLessThanOrEqual(sheet.height);
        expect((at.x - sheet.gutter) % sheet.cellW).toBe(0);
        expect((at.y - sheet.gutter) % sheet.cellH).toBe(0);
        seen.add(`${at.x},${at.y}`);
      }
      expect(seen.size).toBe(frames);
      // Small enough for any phone's largest image (4096 px a side).
      expect(Math.max(sheet.width, sheet.height)).toBeLessThanOrEqual(4096);
    }
  });

  test('the grid made in slices is the same grid, and stops when cancelled', async () => {
    const whole = makeGrid(390, 844, 5);
    const sliced = await makeGridSliced(390, 844, 5, 0, () => false);
    expect(sliced).not.toBeNull();
    expect(sliced!.cols).toBe(whole.cols);
    expect(Array.from(sliced!.noise)).toEqual(Array.from(whole.noise));
    expect(Array.from(sliced!.flicker)).toEqual(Array.from(whole.flicker));
    expect(await makeGridSliced(390, 844, 5, 0, () => true)).toBeNull();
  });

  test('a held burn goes on from where it was: timeAt undoes progressAt', () => {
    for (const p of [0, 0.05, 0.3, 0.8, END]) expect(progressAt(timeAt(p))).toBeCloseTo(p, 9);
    expect(timeAt(-1)).toBe(0);
    expect(timeAt(END + 1)).toBe(1);
  });

  test('the mask frame is never ahead of the fire, and the char covers what it has not opened yet', () => {
    for (const frames of [14, 36]) {
      expect(frameAt(0, frames)).toBe(0);
      expect(frameAt(END, frames)).toBe(frames - 1);
      for (let p = 0; p <= END; p += 0.001) expect((frameAt(p, frames) / (frames - 1)) * END).toBeLessThanOrEqual(p + 1e-9);
    }
    const field = { cols: 1, rows: 1, ignite: Float32Array.from([0.2]), flicker: new Float32Array(1) };
    const px = new Uint8ClampedArray(4);
    paintChar(px, field, 0.2 + CHAR + 0.03, 0, 0, 0.2 + CHAR - 0.02); // burnt, the mask a frame behind
    expect(px[3]).toBe(255);
    expect(px[0]).toBeLessThan(40);
    paintChar(px, field, 0.2 + CHAR + 0.03, 0, 0, 0.2 + CHAR + 0.01); // the mask has opened it
    expect(px[3]).toBe(0);
  });
});
