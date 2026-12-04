// One-tap payer choice. A payer pre-filled from last time is marked until tapped.
import type { Receipt, Session } from '../../core/types.ts';
import { useT } from '../../app/i18n.ts';
import { MemberChip } from '../../components/ui.tsx';

export function PayerChips({ session, receipt, onPick }: { session: Session; receipt: Receipt; onPick: (memberId: string) => void }) {
  const t = useT();
  const payer = receipt.payment?.kind === 'single' ? receipt.payment.memberId : null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t('session.payer')}>
      <span className={`text-sm ${payer ? 'text-slate-600' : 'font-medium text-amber-800'}`}>{payer ? t('session.payer') : t('session.payerMissing')}</span>
      {session.members.map((m) => (
        <span key={m.personId} role="radio" aria-checked={payer === m.personId}>
          <MemberChip member={m} active={payer === m.personId} onClick={() => onPick(m.personId)} />
        </span>
      ))}
      {payer && receipt.paymentAuto && <span className="text-xs text-slate-500">({t('payment.auto')})</span>}
    </div>
  );
}
