// Who paid a receipt: one member, or several with amounts that add up to the receipt total.
import { formatMoney } from '../../core/money.ts';
import { receiptStatus } from '../../core/session.ts';
import type { Payment, Receipt, Session } from '../../core/types.ts';
import { useT } from '../../app/i18n.ts';
import { Button, Card, MemberChip, MoneyInput, Select } from '../../components/ui.tsx';

export function PaymentEditor({ session, receipt, onChange }: { session: Session; receipt: Receipt; onChange: (p: Payment | null) => void }) {
  const t = useT();
  const total = receiptStatus(receipt).computedTotal ?? 0;
  const p = receipt.payment;
  const toSplit = () => onChange({ kind: 'split', parts: session.members.map((m) => ({ memberId: m.personId, amount: p?.kind === 'single' && p.memberId === m.personId ? total : 0 })) });
  const toSingle = () => {
    const top = p?.kind === 'split' ? [...p.parts].sort((a, b) => b.amount - a.amount)[0]?.memberId : undefined;
    onChange(top ? { kind: 'single', memberId: top } : null);
  };
  const parts = p?.kind === 'split' ? p.parts : [];
  const remaining = total - parts.reduce((s, x) => s + x.amount, 0);

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t('session.payer')}</h2>
        <div className="flex gap-1" role="tablist">
          <Button role="tab" aria-selected={p?.kind !== 'split'} variant={p?.kind !== 'split' ? 'primary' : 'secondary'} onClick={toSingle}>
            {t('payment.single')}
          </Button>
          <Button role="tab" aria-selected={p?.kind === 'split'} variant={p?.kind === 'split' ? 'primary' : 'secondary'} onClick={toSplit}>
            {t('payment.split')}
          </Button>
        </div>
      </div>
      {p?.kind === 'split' ? (
        <>
          {session.members.map((m) => (
            <div key={m.personId} className="grid grid-cols-[auto_1fr] items-center gap-3">
              <MemberChip member={m} active={(parts.find((x) => x.memberId === m.personId)?.amount ?? 0) > 0} />
              <MoneyInput
                aria-label={m.name}
                allowNull={false}
                value={parts.find((x) => x.memberId === m.personId)?.amount ?? 0}
                onCommit={(v) => onChange({ kind: 'split', parts: session.members.map((x) => ({ memberId: x.personId, amount: x.personId === m.personId ? (v ?? 0) : (parts.find((y) => y.memberId === x.personId)?.amount ?? 0) })) })}
              />
            </div>
          ))}
          <p className={`text-sm ${remaining === 0 ? 'text-teal-700' : 'text-red-700'}`} role="status">
            {remaining === 0 ? `✓ ${t('payment.matches')}` : t('payment.remaining', { amount: formatMoney(remaining, { sign: true }) })}
          </p>
        </>
      ) : (
        <Select
          aria-label={t('session.payer')}
          value={p?.kind === 'single' ? p.memberId : ''}
          onChange={(v) => onChange(v ? { kind: 'single', memberId: v } : null)}
          options={[{ value: '', label: t('session.payerMissing') }, ...session.members.map((m) => ({ value: m.personId, label: m.name }))]}
        />
      )}
    </Card>
  );
}
