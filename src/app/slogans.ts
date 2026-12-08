// The line under the app's name on Home: a different one each time Home shows.
import { readPref, writePref } from './localPrefs.ts';

export const SLOGANS = [
  '感情可以散，帳不能不算',
  '欠錢不還，就欠揍',
  '你的欠款，超乎想像',
  '談錢不傷感情，不還才傷',
  '一毛都不能少',
  'AI 不會忘記你欠的錢',
  '用數字捍衛友情',
  '分的是帳，不是感情',
  '朋友歸朋友，錢歸錢',
  '友情不死，債務不滅',
  '出來混，總是要還的',
  'Shit happens. Split happens',
  '嘴上說會還，系統幫你記',
  '只談錢，不談感情',
  '交朋友的隱藏成本',
  '一起吃喝，一起破產',
  '聚餐一時爽，分帳火葬場',
  '吃飯靠感情，還錢靠科技',
  '你可以裝傻，AI 不會算錯帳',
  '人情留一線，欠款別過夜',
  '朋友可以少，錢不能少',
  '友誼的小船，不能因為欠款翻船',
  '兄弟情深，請先轉帳',
  '不是我愛計較，是數學不允許',
  '你的已讀不回，是我的應收帳款',
  '酒可以續杯，欠款不能續期',
  '友情長存，欠款不留',
] as const;

const LAST = 'slogan';

/**
 * A random slogan, never the one shown last time (remembered on this device, so also across app launches). Only
 * reads: safe to call while rendering. `random` returns [0, 1), as Math.random.
 */
export function pickSlogan(random: () => number = Math.random): string {
  const last = readPref(LAST);
  const choices = SLOGANS.filter((s) => s !== last);
  return choices[Math.floor(random() * choices.length)] ?? SLOGANS[0];
}

const SEEN = 'slogansSeen';

/** The slogans this device has shown (a hidden collection: tap the name on Home seven times to see the count). */
export function seenSlogans(): Set<string> {
  // Before the collection began, only the last slogan shown was remembered: it counts.
  const saved = readPref(SEEN) ?? JSON.stringify([readPref(LAST)]);
  try {
    const list: unknown = JSON.parse(saved);
    return new Set(Array.isArray(list) ? list.filter((s): s is string => (SLOGANS as readonly string[]).includes(s)) : []);
  } catch {
    return new Set();
  }
}

/** Every slogan seen: the name turns gold. */
export const allSlogansSeen = () => seenSlogans().size === SLOGANS.length;

/** Remember the slogan shown, once it is on screen (so the next pick avoids it, and it counts as collected). */
export function rememberSlogan(slogan: string) {
  const seen = seenSlogans(); // first: before the collection began, it counts the previous last one
  writePref(LAST, slogan);
  seen.add(slogan);
  writePref(SEEN, JSON.stringify([...seen]));
}
