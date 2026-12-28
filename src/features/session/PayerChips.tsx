// One-tap payer choice. A payer pre-filled from last time is a suggestion: labelled as such,
// with a Confirm button, until confirmed or another payer is tapped.
import { useState } from 'react';
import type { Receipt, Session } from '../../core/types.ts';
import { mutateSession } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Badge, Button, MemberChip } from '../../components/ui.tsx';
import { receiptTitle } from '../common.tsx';

const payerOf = (r: Receipt) => (r.payment?.kind === 'single' ? r.payment.memberId : null);

/** One person paid for these receipts. */
export const setPayer = (sessionId: string, receiptIds: readonly string[], memberId: string) =>
  mutateSession(sessionId, (s) => {
    for (const r of s.receipts) {
      if (!receiptIds.includes(r.id)) continue;
      r.payment = { kind: 'single', memberId };
      r.paymentAuto = false;
    }
  });

/** `receipts`: one, or several that have the same payer (or none yet). */
export function PayerChips({ session, receipts, onPick }: { session: Session; receipts: readonly Receipt[]; onPick: (memberId: string) => void }) {
  const t = useT();
  const payer = receipts[0] ? payerOf(receipts[0]) : null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t('session.payer')}>
      <span className={`text-sm ${payer ? 'text-secondary' : 'font-medium text-warn-strong'}`}>{payer ? t('session.payer') : t('session.payerMissing')}</span>
      {session.members.map((m) => (
        <span key={m.personId} role="radio" aria-checked={payer === m.personId}>
          <MemberChip member={m} active={payer === m.personId} onClick={() => onPick(m.personId)} />
        </span>
      ))}
      {payer && receipts.some((r) => r.paymentAuto) && (
        <span className="flex items-center gap-2">
          <Badge tone="amber">{t('payment.suggested')}</Badge>
          <Button data-fix-control variant="primary" size="sm" onClick={() => onPick(payer)}>
            {t('payment.confirm')}
          </Button>
        </span>
      )}
    </div>
  );
}

/**
 * Who paid for these receipts of a trip (none of them a split payment): asked once while they can share the answer, else
 * for each. Several payers on one receipt are entered on its page.
 */
export function WhoPaid({ session, receipts }: { session: Session; receipts: readonly Receipt[] }) {
  const t = useT();
  const [apart, setApart] = useState(false);
  const together = !apart && new Set(receipts.map(payerOf)).size === 1;
  const groups = together ? [receipts] : receipts.map((r) => [r]);
  return (
    <div className="flex flex-col gap-2">
      {groups.map((group) => (
        <div key={group[0]!.id} className="flex flex-col gap-1">
          {session.receipts.length > 1 && <span className="text-sm">{group.length > 1 ? t('payment.together', { n: receipts.length }) : receiptTitle(group[0]!, session.receipts.findIndex((r) => r.id === group[0]!.id), t)}</span>}
          <PayerChips session={session} receipts={group} onPick={(m) => void setPayer(session.id, group.map((r) => r.id), m)} />
        </div>
      ))}
      {receipts.length > 1
        ? together && <Button variant="ghost" size="narrow" className="self-start" onClick={() => setApart(true)}>{t('payment.apart')}</Button>
        : receipts[0] && <Button variant="ghost" size="narrow" className="self-start" onClick={() => navigate({ name: 'receipt', id: session.id, receiptId: receipts[0]!.id, focus: 'payer' })}>{t('payment.splitThis')}</Button>}
    </div>
  );
}
