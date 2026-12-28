// Who paid a receipt: one member, or several with amounts that add up to the receipt total.
import { formatMoney } from '../../core/money.ts';
import { receiptStatus } from '../../core/session.ts';
import type { Payment, Receipt, Session } from '../../core/types.ts';
import { useT } from '../../app/i18n.ts';
import { Badge, Button, Card, Icon, MemberChip, MoneyInput } from '../../components/ui.tsx';
import { PayerChips } from '../session/PayerChips.tsx';

/**
 * `confirmed`: the user chose this payment (picked a payer, typed an amount, tapped confirm). Switching
 * between one payer and a split only rearranges what is there: a suggested payer stays a suggestion.
 * `onChange` may get a function of the saved payment, applied to the latest data: each split amount changes only its
 * own payer's part, so amounts typed in quick succession never overwrite each other.
 */
export function PaymentEditor({ session, receipt, onChange }: { session: Session; receipt: Receipt; onChange: (p: Payment | null | ((saved: Payment | null) => Payment | null), confirmed: boolean, onRetrySaved?: () => void) => Promise<boolean> }) {
  const t = useT();
  const total = receiptStatus(receipt).computedTotal ?? 0;
  const p = receipt.payment;
  // Tapping the mode that is already selected must not reset saved amounts or the payer.
  const toSplit = () =>
    p?.kind !== 'split' && onChange({ kind: 'split', parts: session.members.map((m) => ({ memberId: m.personId, amount: p?.kind === 'single' && p.memberId === m.personId ? total : 0 })) }, false);
  const toSingle = () => {
    if (p?.kind !== 'split') return;
    const paying = p.parts.filter((x) => x.amount > 0);
    const top = [...paying].sort((a, b) => b.amount - a.amount)[0];
    // One person paying everything in a confirmed split is the same fact as one payer; otherwise it is a guess.
    onChange(top ? { kind: 'single', memberId: top.memberId } : null, paying.length === 1 && !receipt.paymentAuto);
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
          {receipt.paymentAuto && (
            <p className="flex items-center gap-2 text-sm text-warn-deep">
              <Badge tone="amber">{t('payment.suggested')}</Badge> {t('payment.suggestedSplit')}
            </p>
          )}
          {session.members.map((m) => (
            <div key={m.personId} className="grid grid-cols-[auto_1fr] items-center gap-3">
              <MemberChip member={m} active={(parts.find((x) => x.memberId === m.personId)?.amount ?? 0) > 0} />
              <MoneyInput
                aria-label={m.name}
                data-fix-control={remaining !== 0 ? true : undefined}
                allowNull={false}
                value={parts.find((x) => x.memberId === m.personId)?.amount ?? 0}
                onCommit={(v, onRetrySaved) =>
                  onChange((saved) => {
                    const current = saved?.kind === 'split' ? saved.parts : parts;
                    const rest = current.filter((x) => x.memberId !== m.personId);
                    return { kind: 'split', parts: [...rest, { memberId: m.personId, amount: v ?? 0 }].sort((a, b) => session.members.findIndex((x) => x.personId === a.memberId) - session.members.findIndex((x) => x.personId === b.memberId)) };
                  }, true, onRetrySaved)
                }
              />
            </div>
          ))}
          <p className={`text-sm ${remaining === 0 ? 'text-positive' : 'text-danger'}`} role="status">
            {remaining === 0 ? (
              <>
                <Icon name="check" size={14} /> {t('payment.matches')}
              </>
            ) : t('payment.remaining', { amount: formatMoney(remaining, { sign: true }) })}
          </p>
          {/* A split pre-filled from the suggested payer is only a suggestion until confirmed or edited. */}
          {receipt.paymentAuto && (
            <Button data-fix-control variant="primary" disabled={remaining !== 0} onClick={() => onChange(p, true)}>
              {t('payment.confirmSplit')}
            </Button>
          )}
        </>
      ) : (
        <PayerChips session={session} receipts={[receipt]} onPick={(memberId) => onChange({ kind: 'single', memberId }, true)} />
      )}
    </Card>
  );
}
