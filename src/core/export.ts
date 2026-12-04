// Settlement output: share text, CSV (spreadsheet-safe) and JSON.
import { formatMoney } from './money.ts';
import { toNumber } from './rational.ts';
import { chargeables } from './session.ts';
import type { Settlement } from './settle.ts';
import type { Session } from './types.ts';

const nameOf = (s: Session, id: string) => s.members.find((m) => m.personId === id)?.name ?? id;

export function settlementText(s: Session, st: Settlement, labels: { title: string; owes: string; paid: string; pays: string; nothing: string }): string {
  const lines = [`${labels.title} ${s.name || ''} ${s.date ?? ''}`.trim(), `${formatMoney(st.total)}`];
  for (const m of s.members) {
    lines.push(`${m.name}: ${labels.owes} ${formatMoney(st.owed.get(m.personId) ?? 0)} · ${labels.paid} ${formatMoney(st.paid.get(m.personId) ?? 0)}`);
  }
  lines.push('');
  if (st.transfers.length === 0) lines.push(labels.nothing);
  for (const t of st.transfers) lines.push(`${nameOf(s, t.from)} → ${nameOf(s, t.to)} ${formatMoney(t.amount)} ${labels.pays}`.trim());
  return lines.join('\n');
}

/** Text cells starting with = + - @ tab or CR are prefixed with ' so spreadsheets do not run them; numbers stay numbers. */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per chargeable line with each member's exact share (2 decimals) and the rounded totals. */
export function settlementCsv(s: Session, st: Settlement): string {
  const head = ['receipt', 'line', 'net', ...s.members.map((m) => m.name)];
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
  const obj = (m: Map<string, number>) => Object.fromEntries(s.members.map((x) => [x.name, (m.get(x.personId) ?? 0) / 100]));
  return {
    session: s.name,
    date: s.date,
    currency: s.currency,
    total: st.total / 100,
    owed: obj(st.owed),
    paid: obj(st.paid),
    balance: obj(st.balance),
    transfers: st.transfers.map((t) => ({ from: nameOf(s, t.from), to: nameOf(s, t.to), amount: t.amount / 100 })),
  };
}
