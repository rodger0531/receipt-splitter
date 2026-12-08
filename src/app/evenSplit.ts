// A split that comes out even to the cent, when it need not have: Assign flashes a line under it, a different one each
// time (never the same twice in a row, remembered on the device, as Home's slogan).
import { allocate, allocationMembers, allocationRatios } from '../core/allocation.ts';
import type { Allocation, Money } from '../core/types.ts';
import type { Lang } from './i18n.ts';
import { readPref, writePref } from './localPrefs.ts';

export const EVEN_SPLIT_QUIPS: readonly { zh: string; en: string }[] = [
  { zh: '數學罕見地沒有為難任何人。', en: 'For once, the maths was kind to everyone.' },
  { zh: '小數點今天放假。', en: 'The decimal point took the day off.' },
  { zh: '餘數為零，怨念為零。', en: 'Zero remainder, zero grudges.' },
  { zh: '剛好整除，友誼保住了。', en: 'Divides exactly. Friendship saved.' },
  { zh: '四捨五入：今天不用你出場。', en: 'Rounding: not needed today.' },
  { zh: '連零頭都很講義氣。', en: 'Even the small change played fair.' },
  { zh: '沒有人要多付那一塊。', en: 'Nobody pays the extra dollar.' },
  { zh: '這帳平得像湖面。', en: 'Flat as a lake, this one.' },
  { zh: '難得公平到小數點後兩位。', en: 'Fair to two decimal places. Rare.' },
  { zh: '數學今天特別溫柔。', en: 'The maths is feeling generous today.' },
  { zh: '除得一乾二淨，一分都不用吵。', en: 'Divided clean. Not a cent to argue over.' },
  { zh: '計算機都想鼓掌。', en: 'Even the calculator wants to clap.' },
  { zh: '這一刀切得剛剛好。', en: 'Cut perfectly down the middle(s).' },
];

/**
 * Whether a split comes out even to the cent when it need not have: every share is a whole number of cents, and some
 * share is a fraction (a third, a seventh) that would not be for every amount. Halves, quarters and fifths of a whole
 * NT$ amount always come out to the cent, so they do not count (a pair splitting anything would get it every time).
 */
export function evenSplit(net: Money | null, a: Allocation | null): boolean {
  if (!a || !net || allocationMembers(a).length < 2) return false;
  const ratios = allocationRatios(a, net);
  if (!ratios || ![...ratios.values()].some((r) => 100n % r.d !== 0n)) return false;
  return [...allocate(net, a).values()].every((v) => v.d === 1n);
}

const LAST = 'evenSplitQuip';

/** A quip, never the one shown last time. Only reads: safe while rendering. `random` returns [0, 1). */
export function pickQuip(lang: Lang, random: () => number = Math.random): string {
  const last = readPref(LAST);
  const choices = EVEN_SPLIT_QUIPS.filter((q) => q.zh !== last);
  const q = choices[Math.floor(random() * choices.length)] ?? EVEN_SPLIT_QUIPS[0]!;
  return lang === 'en' ? q.en : q.zh;
}

/** Remember the quip shown (in either language), so the next pick avoids it. */
export function rememberQuip(text: string) {
  const q = EVEN_SPLIT_QUIPS.find((x) => x.zh === text || x.en === text);
  if (q) writePref(LAST, q.zh);
}
