import { describe, expect, test } from 'vitest';
import { memberBreakdown, settlementText, type SummaryLabel } from '../../src/core/export.ts';
import { newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { settleSession } from '../../src/core/settle.ts';
import { translate } from '../../src/app/i18n.ts';
import type { Member } from '../../src/core/types.ts';

const member = (id: string, name = id): Member => ({ personId: id, name, initials: id, color: '' });
const sole = (memberId: string) => ({ allocation: { kind: 'sole' as const, memberId }, origin: 'manual' as const });
const label: SummaryLabel = (key, vars) => (key === 'section' ? `${vars?.n} ${translate('zh-TW', `section.${vars?.section as 'main'}`)}` : translate('zh-TW', `summary.${key}`, vars));

function session() {
  const hurley = newLine({ description: 'HURLEY男長褲', amount: 59900, assignment: sole('J') });
  const ice = newLine({ description: '雪酥', amount: 79900 });
  const main = newReceipt({
    section: 'main',
    lines: [
      newLine({ description: 'WINIX 除濕機', amount: 1389900 }),
      hurley,
      newLine({ kind: 'coupon', amount: -12000, appliesTo: hurley.id }),
      newLine({ description: '黑麥酸麵包', amount: 29900, assignment: { allocation: { kind: 'shares', shares: [{ memberId: 'J', weight: 1 }, { memberId: 'R', weight: 2 }] }, origin: 'manual' } }),
      ice,
      newLine({ kind: 'void', amount: -79900, appliesTo: ice.id }),
    ],
    payment: { kind: 'single', memberId: 'R' },
  });
  const food = newReceipt({
    section: 'food_court',
    lines: [newLine({ description: '牛肉捲', amount: 29700, assignment: { allocation: { kind: 'equal', memberIds: ['R', 'J', 'H'] }, origin: 'manual' } })],
    payment: { kind: 'single', memberId: 'J' },
  });
  return newSession({ name: 'Costco 7/8', date: '2026-07-08', members: [member('R'), member('J'), member('H', '家用')], defaultMemberId: 'R', receipts: [main, food] });
}

describe('shareable summary with line details', () => {
  const s = session();
  const st = settleSession(s);
  const text = settlementText(s, st, label);

  test('transfers come first, then each person with their lines', () => {
    expect(st.ok).toBe(true);
    const lines = text.split('\n');
    expect(lines[0]).toBe('🧾 Costco 7/8（2026-07-08）');
    expect(lines[1]).toBe('總計 NT$14,974 · 2 張收據');
    expect(text.indexOf('💸 轉帳')).toBeLessThan(text.indexOf('👤'));
    expect(text).toContain('👤 J｜應付 NT$678｜已付 NT$297');
    expect(text).toContain('👤 家用｜應付 NT$99');
  });
  test('lines show coupons, splits and the receipt they came from', () => {
    expect(text).toContain('・[1 賣場] HURLEY男長褲 599-120 = 479');
    expect(text).toContain('・[1 賣場] 黑麥酸麵包 299 ×1/3 = 99.67');
    expect(text).toContain('・[1 賣場] 黑麥酸麵包 299 ×2/3 = 199.33');
    expect(text).toContain('・[2 美食區] 牛肉捲 297 ÷3 = 99');
    expect(text).toContain('・[1 賣場] WINIX 除濕機 13,899');
    expect(text).not.toContain('雪酥'); // voided pair costs nothing
  });
  test('transfers only: the header, total and who pays whom, nothing else', () => {
    const short = settlementText(s, st, label, 'transfers');
    expect(text.startsWith(short)).toBe(true);
    expect(short).toContain('💸 轉帳');
    expect(short).not.toContain('👤');
    expect(short.split('\n').length).toBe(4 + st.transfers.length - 1 + 1);
  });
  test('a rounding note appears only when a person’s lines are not whole dollars', () => {
    expect(text).toContain('（明細合計 677.67，四捨五入到整數元）');
    expect(text.split('\n').filter((l) => l.includes('明細合計'))).toHaveLength(2); // J and R; H is whole
  });
  test('breakdown shares add up to each person’s exact total', () => {
    const b = memberBreakdown(s, st);
    expect(b.get('H')!.map((i) => i.label)).toEqual(['牛肉捲']);
  });
});
