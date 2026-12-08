// The hidden extras: the splash's rotating stamps and late-night version, the slogan collection, lucky totals, the
// who-pays roulette's spin, and a doused fire's char.
import { beforeEach, describe, expect, test } from 'vitest';
import { lateNight } from '../../src/app/lateNight.ts';
import { firstCelebration, luckyTotal } from '../../src/app/lucky.ts';
import { EVEN_SPLIT_QUIPS, evenSplit, pickQuip, rememberQuip } from '../../src/app/evenSplit.ts';
import { allSlogansSeen, rememberSlogan, seenSlogans, SLOGANS } from '../../src/app/slogans.ts';
import { pickStamp, rememberStamp, SETTLED, STAMPS } from '../../src/app/stamps.ts';
import { GLOW, paintChar } from '../../src/app/splashBurn.ts';
import { spinSteps } from '../../src/features/session/spin.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe('splash stamps', () => {
  test('nine, all different; 已結清 PAID is kept for Settle, never on the splash', () => {
    expect(STAMPS).toHaveLength(9);
    expect(new Set(STAMPS.map((s) => s.zh)).size).toBe(9);
    expect(SETTLED).toEqual({ zh: '已結清', en: 'PAID' });
    expect(STAMPS.some((s) => s.zh === SETTLED.zh)).toBe(false);
  });
  test('a different one each visit: never the one shown last, across visits too', () => {
    let last = pickStamp(() => 0);
    rememberStamp(last);
    const seen = new Set([last.zh]);
    for (let i = 0; i < 300; i++) {
      const next = pickStamp(Math.random);
      expect(next.zh).not.toBe(last.zh);
      rememberStamp(next);
      seen.add(next.zh);
      last = next;
    }
    expect(seen.size).toBe(STAMPS.length); // every one comes round
  });
});

test('late at night is 2:00 to 4:59, local time', () => {
  const at = (h: number, m = 0) => lateNight(new Date(2026, 0, 1, h, m));
  expect([at(1, 59), at(2), at(3, 30), at(4, 59), at(5), at(14)]).toEqual([false, true, true, true, false, false]);
});

describe('slogan collection', () => {
  test('each slogan shown is collected once; all of them, and the name is gold', () => {
    expect(seenSlogans().size).toBe(0);
    rememberSlogan(SLOGANS[0]);
    rememberSlogan(SLOGANS[0]);
    rememberSlogan(SLOGANS[3]);
    expect(seenSlogans().size).toBe(2);
    expect(allSlogansSeen()).toBe(false);
    for (const s of SLOGANS) rememberSlogan(s);
    expect(allSlogansSeen()).toBe(true);
  });
  test('before the collection began, the last slogan shown counts', () => {
    store.set('slogan', SLOGANS[5]);
    expect([...seenSlogans()]).toEqual([SLOGANS[5]]);
    rememberSlogan(SLOGANS[6]);
    expect(seenSlogans().size).toBe(2);
  });
  test('a broken or foreign saved list counts nothing it should not', () => {
    store.set('slogansSeen', '{oops');
    expect(seenSlogans().size).toBe(0);
    store.set('slogansSeen', JSON.stringify([SLOGANS[1], 'not a slogan', 42]));
    expect([...seenSlogans()]).toEqual([SLOGANS[1]]);
  });
});

test('lucky totals: exactly NT$520, 1314, 888 or 666, not a cent off', () => {
  expect(luckyTotal(52000)).toEqual({ amount: 520, sparks: 'pink' });
  expect(luckyTotal(131400)?.sparks).toBe('pink');
  expect(luckyTotal(88800)?.sparks).toBe('gold');
  expect(luckyTotal(66600)).toEqual({ amount: 666, sparks: null });
  expect(luckyTotal(52050)).toBeNull();
  expect(luckyTotal(52100)).toBeNull();
  expect(luckyTotal(0)).toBeNull();
});

test('who pays: the spin goes round in order, slows down, and stops on the winner', () => {
  for (const [members, winner] of [
    [2, 0],
    [2, 1],
    [5, 3],
    [12, 11],
  ] as const) {
    const steps = spinSteps(members, winner);
    expect(steps.at(-1)!.index).toBe(winner);
    expect(steps.length).toBeGreaterThanOrEqual(18);
    steps.forEach((s, i) => expect(s.index).toBe(i % members));
    for (let i = 1; i < steps.length; i++) expect(steps[i]!.ms).toBeGreaterThanOrEqual(steps[i - 1]!.ms);
    const total = steps.reduce((sum, s) => sum + s.ms, 0);
    expect(total).toBeGreaterThan(1500);
    expect(total).toBeLessThan(4000);
  }
});

test('a doused fire: its glow cools to char', () => {
  const field = { cols: 1, rows: 1, ignite: Float32Array.from([0.5]), flicker: new Float32Array(1) };
  const px = new Uint8ClampedArray(4);
  paintChar(px, field, 0.5 + GLOW / 4, 0);
  expect(px[0]).toBeGreaterThan(200); // burning: bright
  paintChar(px, field, 0.5 + GLOW / 4, 0, 1);
  expect(px[0]).toBeLessThan(80); // out: dark
  expect(px[3]).toBe(255);
});

test('lucky totals are celebrated once per session and number on this device', () => {
  const l = luckyTotal(52000)!;
  expect(firstCelebration('s1', l)).toBe(true);
  expect(firstCelebration('s1', l)).toBe(false); // back on Settle after fixing a receipt
  expect(firstCelebration('s2', l)).toBe(true);
  expect(firstCelebration('s1', luckyTotal(88800)!)).toBe(true); // the total changed into another
});

describe('even splits', () => {
  const eq = (...memberIds: string[]) => ({ kind: 'equal' as const, memberIds });
  test('even to the cent when it need not have been: thirds, sevenths, 1:2 shares', () => {
    expect(evenSplit(30000, eq('a', 'b', 'c'))).toBe(true); // NT$300 / 3
    expect(evenSplit(38900, eq('a', 'b', 'c'))).toBe(false); // NT$389 / 3 = 129.666…
    expect(evenSplit(70000, eq('a', 'b', 'c', 'd', 'e', 'f', 'g'))).toBe(true);
    expect(evenSplit(30000, { kind: 'shares', shares: [{ memberId: 'a', weight: 1 }, { memberId: 'b', weight: 2 }] })).toBe(true);
    expect(evenSplit(30100, { kind: 'shares', shares: [{ memberId: 'a', weight: 1 }, { memberId: 'b', weight: 2 }] })).toBe(false);
  });
  test('not for splits that always come out even: halves, quarters, fifths, one person, nothing', () => {
    expect(evenSplit(38900, eq('a', 'b'))).toBe(false); // 194.50: always to the cent
    expect(evenSplit(40000, eq('a', 'b', 'c', 'd'))).toBe(false);
    expect(evenSplit(50000, eq('a', 'b', 'c', 'd', 'e'))).toBe(false);
    expect(evenSplit(30000, { kind: 'sole', memberId: 'a' })).toBe(false);
    expect(evenSplit(30000, null)).toBe(false);
    expect(evenSplit(null, eq('a', 'b', 'c'))).toBe(false);
    expect(evenSplit(0, eq('a', 'b', 'c'))).toBe(false);
  });
  test('thirteen quips, all different, in both languages, never the same twice in a row', () => {
    expect(EVEN_SPLIT_QUIPS.length).toBeGreaterThanOrEqual(11);
    expect(EVEN_SPLIT_QUIPS[0]!.zh).toBe('數學罕見地沒有為難任何人。');
    expect(new Set(EVEN_SPLIT_QUIPS.map((q) => q.zh)).size).toBe(EVEN_SPLIT_QUIPS.length);
    expect(EVEN_SPLIT_QUIPS.every((q) => q.zh && q.en)).toBe(true);
    let last = pickQuip('zh-TW', () => 0);
    rememberQuip(last);
    const seen = new Set([last]);
    for (let i = 0; i < 400; i++) {
      const next = pickQuip(i % 2 ? 'en' : 'zh-TW');
      const lastZh = EVEN_SPLIT_QUIPS.find((q) => q.zh === last || q.en === last)!.zh;
      expect(EVEN_SPLIT_QUIPS.find((q) => q.zh === next || q.en === next)!.zh).not.toBe(lastZh);
      rememberQuip(next);
      seen.add(EVEN_SPLIT_QUIPS.find((q) => q.zh === next || q.en === next)!.zh);
      last = next;
    }
    expect(seen.size).toBe(EVEN_SPLIT_QUIPS.length);
  });
});
