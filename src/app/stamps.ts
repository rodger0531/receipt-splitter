// What the splash's rubber stamp says: a different one each visit, as Home's slogan, never the same twice in a row.
// 已結清 PAID is not among them: it is the real thing, kept for Settle once everyone has paid.
import { readPref, writePref } from './localPrefs.ts';

/** The big line, and the small English line under it. */
export type StampWords = { zh: string; en: string };

/** Settle's stamp, once every transfer is paid. */
export const SETTLED: StampWords = { zh: '已結清', en: 'PAID' };

export const STAMPS: readonly StampWords[] = [
  { zh: '友情價', en: "MATE'S RATE" },
  { zh: 'AA制', en: 'GOING DUTCH' },
  { zh: '先欠著', en: 'IOU' },
  { zh: '老闆請客', en: 'ON THE HOUSE' },
  { zh: '免找了', en: 'KEEP THE CHANGE' },
  { zh: '算我的', en: 'MY TREAT' },
  { zh: '已轉帳', en: 'SENT' },
  { zh: '一毛不差', en: 'TO THE CENT' },
  { zh: '下次換你', en: 'YOUR TURN NEXT' },
];

const LAST = 'stamp';

/**
 * A random stamp, never the one shown last time (remembered on this device, so also across visits). Only reads: safe
 * to call while rendering. `random` returns [0, 1), as Math.random.
 */
export function pickStamp(random: () => number = Math.random): StampWords {
  const last = readPref(LAST);
  const choices = STAMPS.filter((s) => s.zh !== last);
  return choices[Math.floor(random() * choices.length)] ?? STAMPS[0]!;
}

/** Remember the stamp shown, once it has landed (so the next visit's pick avoids it). */
export const rememberStamp = (stamp: StampWords) => writePref(LAST, stamp.zh);
