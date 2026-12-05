// Money as safe integer minor units. Parsed from decimal strings; never via floats.
import type { Money } from './types.ts';

export const MINOR_PER_UNIT = 100; // TWD has 2 decimal places in ISO 4217
export const SETTLEMENT_QUANTUM: Money = 100; // settle in whole NT$
export const MAX_MONEY: Money = 1e13; // NT$100 billion: far above any receipt, far below 2^53

export function assertMoney(v: Money): Money {
  if (!Number.isSafeInteger(v) || Math.abs(v) > MAX_MONEY) throw new RangeError(`invalid money value ${v}`);
  return v;
}

/** "1,349" / "-2800" / "12.5" / "12." / ".5" (dollars) -> minor units. Full-width digits from Chinese keyboards too. Null for anything else. */
export function parseMoney(input: string): Money | null {
  const s = input
    .normalize('NFKC') // "１２３" → "123", "－" → "-"
    .replace(/[\u2212\u2012-\u2015]/g, '-')
    .trim()
    .replace(/[,\s]/g, '')
    .replace(/^NT\$|^\$|元$/g, '');
  const m = s.match(/^(-)?(\d*)(?:\.(\d{0,2}))?$/);
  if (!m || !/\d/.test(s)) return null;
  const value = Number(m[2] || 0) * MINOR_PER_UNIT + Number((m[3] ?? '').padEnd(2, '0') || 0);
  if (!Number.isSafeInteger(value) || value > MAX_MONEY) return null;
  return m[1] ? -value : value;
}

export const fromUnits = (units: number): Money => assertMoney(Math.round(units * MINOR_PER_UNIT));

/** Plain decimal string for editing: 134900 -> "1349", 12550 -> "125.5". */
export function toDecimalString(v: Money): string {
  const neg = v < 0;
  const a = Math.abs(v);
  const whole = Math.trunc(a / MINOR_PER_UNIT);
  const cents = a % MINOR_PER_UNIT;
  const frac = cents ? `.${String(cents).padStart(2, '0').replace(/0$/, '')}` : '';
  return `${neg ? '-' : ''}${whole}${frac}`;
}

/** Display: "NT$1,349", "-NT$80", "NT$2,881.67". */
export function formatMoney(v: Money, opts: { cents?: boolean; sign?: boolean } = {}): string {
  const neg = v < 0;
  const a = Math.abs(v);
  const whole = Math.trunc(a / MINOR_PER_UNIT).toLocaleString('en-US');
  const cents = a % MINOR_PER_UNIT;
  const showCents = opts.cents ?? cents !== 0;
  const frac = showCents ? `.${String(cents).padStart(2, '0')}` : '';
  const sign = neg ? '-' : opts.sign && v > 0 ? '+' : '';
  return `${sign}NT$${whole}${frac}`;
}

export const sumMoney = (values: Money[]): Money => assertMoney(values.reduce((s, v) => s + v, 0));
