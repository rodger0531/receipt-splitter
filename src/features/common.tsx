// Display helpers shared by feature pages.
import type { ReceiptStatus } from '../core/session.ts';
import { receiptStatus } from '../core/session.ts';
import type { Allocation, Member, Payment, Receipt, Session } from '../core/types.ts';
import { allocationMembers } from '../core/allocation.ts';
import { Badge } from '../components/ui.tsx';
import type { T } from '../app/i18n.ts';

export function StatusBadge({ status, reviewed, t }: { status: ReceiptStatus; reviewed: boolean; t: T }) {
  if (reviewed) return <Badge tone="green">{t('status.reviewed')}</Badge>;
  const tone = { matched: 'teal', mismatch: 'red', unverified: 'amber', incomplete: 'red' } as const;
  return <Badge tone={tone[status.state]}>{t(`status.${status.state}`)}</Badge>;
}

export function sessionTotal(s: Session): number | null {
  let total = 0;
  for (const r of s.receipts) {
    const t = receiptStatus(r).computedTotal;
    if (t === null) return null;
    total += t;
  }
  return total;
}

export const memberById = (s: Session, id: string | null | undefined): Member | undefined => s.members.find((m) => m.personId === id);

export const receiptTitle = (r: Receipt, index: number, t: T) => `${index + 1}. ${t(`section.${r.section}`)}${r.date ? ` · ${r.date}` : ''}`;

/** Whether a member is referenced by any assignment or payment in the session. */
export function memberInUse(s: Session, personId: string): boolean {
  const inAlloc = (a: { allocation: Allocation } | null) => !!a && allocationMembers(a.allocation).includes(personId);
  const inPayment = (p: Payment | null) => !!p && (p.kind === 'single' ? p.memberId === personId : p.parts.some((x) => x.memberId === personId));
  return s.receipts.some((r) => r.lines.some((l) => inAlloc(l.assignment)) || r.adjustments.some((a) => inAlloc(a.assignment)) || inPayment(r.payment));
}

export function download(filename: string, content: string | Blob, type = 'application/json') {
  const blob = typeof content === 'string' ? new Blob([content], { type }) : content;
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
