// Settlement output: share text, CSV (spreadsheet-safe) and JSON.
import { formatMoney } from './money.ts';
import { toNumber, type Frac } from './rational.ts';
import { chargeables } from './session.ts';
import type { Settlement } from './settle.ts';
import type { Money, Receipt, Session } from './types.ts';

/** Member name, with initials added when another member has the same name. */
export function displayName(s: Session, id: string): string {
  const m = s.members.find((x) => x.personId === id);
  if (!m) return id;
  return s.members.some((x) => x.personId !== id && x.name === m.name) ? `${m.name} (${m.initials})` : m.name;
}
const nameOf = displayName;

export type BreakdownItem = {
  receiptIndex: number;
  section: Receipt['section'];
  label: string;
  gross: Money; // item amount before linked credits
  credits: Money; // linked coupons/voids (≤ 0)
  net: Money;
  share: Frac; // this member's exact share
  split: { kind: 'equal'; n: number } | { kind: 'fraction'; num: number; den: number } | { kind: 'quantity'; units: number; total: number } | { kind: 'fixed' } | null; // null = whole line
};

/** What each member pays for, line by line (exact shares). */
export function memberBreakdown(s: Session, st: Settlement): Map<string, BreakdownItem[]> {
  const out = new Map<string, BreakdownItem[]>(s.members.map((m) => [m.personId, []]));
  s.receipts.forEach((r, receiptIndex) => {
    for (const c of chargeables(r, s.defaultMemberId)) {
      const shares = st.owedDetail.perChargeable.get(c.id);
      if (!shares || !c.allocation || c.net === null || c.net === 0) continue;
      const parts = c.lineIds.map((id) => r.lines.find((l) => l.id === id)?.amount ?? 0);
      const gross = parts[0] ?? c.net;
      for (const [memberId, share] of shares) {
        if (share.n === 0n) continue;
        const a = c.allocation;
        const units = a.kind === 'shares' ? a.shares.find((s) => s.memberId === memberId)?.weight ?? 0 : 0;
        const split: BreakdownItem['split'] =
          a.kind === 'sole' ? null
          : a.kind === 'equal' ? { kind: 'equal', n: a.memberIds.length }
          : a.kind === 'shares' && a.quantity !== undefined ? { kind: 'quantity', units, total: a.quantity }
          : a.kind === 'shares' ? fraction(units, a.shares.reduce((t, x) => t + x.weight, 0))
          : { kind: 'fixed' };
        out.get(memberId)?.push({ receiptIndex, section: r.section, label: c.label, gross: c.lineIds.length ? gross : c.net, credits: c.lineIds.length ? c.net - gross : 0, net: c.net, share, split });
      }
    }
  });
  return out;
}

function fraction(num: number, den: number): BreakdownItem['split'] {
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const d = g(num, den) || 1;
  return { kind: 'fraction', num: num / d, den: den / d };
}

export type SummaryLabel = (key: 'total' | 'receipts' | 'transfers' | 'nothing' | 'owes' | 'paid' | 'subtotal' | 'fixed' | 'quantity' | 'section' | 'refundTotal' | 'refundShare' | 'refundReceived', vars?: Record<string, string | number>) => string;

/** Plain amount for item lines: "1,349" or "99.67". */
const plain = (minor: number) => formatMoney(minor).replace('NT$', '');

/** Chat-friendly summary: transfers first, then each person's lines. */
/** The text to share. `transfers`: only who pays whom (for a group chat); `full` adds each person's lines. */
export function settlementText(s: Session, st: Settlement, label: SummaryLabel, detail: 'full' | 'transfers' = 'full'): string {
  const multi = s.receipts.length > 1;
  // A refund (a return): every amount is money coming back, so it reads as "share of the refund" and "refund received",
  // without minus signs.
  const refund = st.total < 0;
  const amt = (v: number) => (refund ? -v : v);
  const out = [`🧾 ${s.name || ''}${s.date ? `（${s.date}）` : ''}`.trim()];
  out.push(`${label(refund ? 'refundTotal' : 'total')} ${formatMoney(amt(st.total))}${multi ? ` · ${label('receipts', { n: s.receipts.length })}` : ''}`);
  out.push('', `💸 ${label('transfers')}`);
  if (st.transfers.length === 0) out.push(label('nothing'));
  for (const t of st.transfers) out.push(`${nameOf(s, t.from)} → ${nameOf(s, t.to)} ${formatMoney(t.amount)}`);
  if (detail === 'transfers') return out.join('\n');

  const breakdown = memberBreakdown(s, st);
  for (const m of s.members) {
    const items = breakdown.get(m.personId) ?? [];
    const owed = st.owed.get(m.personId) ?? 0;
    const paid = st.paid.get(m.personId) ?? 0;
    if (!items.length && !paid) continue;
    out.push('', `👤 ${nameOf(s, m.personId)}｜${label(refund ? 'refundShare' : 'owes')} ${formatMoney(amt(owed))}${paid ? `｜${label(refund ? 'refundReceived' : 'paid')} ${formatMoney(amt(paid))}` : ''}`);
    for (const it of items) {
      const share = amt(Math.round(toNumber(it.share)));
      const base = it.credits ? `${plain(it.gross)}${plain(it.credits)}` : plain(amt(it.net)); // returns have no linked credits
      const split = !it.split ? '' : it.split.kind === 'equal' ? ` ÷${it.split.n}` : it.split.kind === 'fraction' ? ` ×${it.split.num}/${it.split.den}` : it.split.kind === 'quantity' ? ` ${label('quantity', { n: it.split.units, total: it.split.total })}` : ` ${label('fixed')}`;
      const result = it.split || it.credits ? ` = ${plain(share)}` : '';
      const where = multi ? `[${label('section', { section: it.section, n: it.receiptIndex + 1 })}] ` : '';
      out.push(`・${where}${it.label || '—'} ${base}${split}${result}`);
    }
    const exact = st.owedExact.get(m.personId);
    if (exact && Math.round(toNumber(exact)) !== owed) out.push(label('subtotal', { amount: plain(amt(Math.round(toNumber(exact)))) }));
  }
  return out.join('\n');
}

/** Text cells starting with = + - @ tab or CR are prefixed with ' so spreadsheets do not run them; numbers stay numbers. */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per chargeable line with each member's exact share (2 decimals) and the rounded totals. */
export function settlementCsv(s: Session, st: Settlement): string {
  const head = ['receipt', 'line', 'net', ...s.members.map((m) => nameOf(s, m.personId))];
  const rows: (string | number)[][] = [];
  s.receipts.forEach((r, i) => {
    for (const c of chargeables(r, s.defaultMemberId)) {
      const shares = st.owedDetail.perChargeable.get(c.id);
      rows.push([`${i + 1} ${r.section}`, c.label, (c.net ?? 0) / 100, ...s.members.map((m) => (shares?.get(m.personId) ? Number((toNumber(shares.get(m.personId)!) / 100).toFixed(2)) : ''))]);
    }
  });
  rows.push(['', 'TOTAL owed', st.total / 100, ...s.members.map((m) => (st.owed.get(m.personId) ?? 0) / 100)]);
  rows.push(['', 'paid', '', ...s.members.map((m) => (st.paid.get(m.personId) ?? 0) / 100)]);
  rows.push(['', 'balance', '', ...s.members.map((m) => (st.balance.get(m.personId) ?? 0) / 100)]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

export function settlementJson(s: Session, st: Settlement) {
  // Members are a list keyed by id: names are not unique.
  return {
    session: s.name,
    date: s.date,
    currency: s.currency,
    total: st.total / 100,
    members: s.members.map((m) => ({
      id: m.personId,
      name: m.name,
      initials: m.initials,
      owed: (st.owed.get(m.personId) ?? 0) / 100,
      paid: (st.paid.get(m.personId) ?? 0) / 100,
      balance: (st.balance.get(m.personId) ?? 0) / 100,
    })),
    transfers: st.transfers.map((t) => ({ fromId: t.from, from: nameOf(s, t.from), toId: t.to, to: nameOf(s, t.to), amount: t.amount / 100 })),
  };
}
