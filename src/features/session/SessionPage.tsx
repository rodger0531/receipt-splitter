import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { memberFromPerson, newReceipt } from '../../core/factory.ts';
import { formatMoney } from '../../core/money.ts';
import { receiptStatus } from '../../core/session.ts';
import type { Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { deleteSession, duplicateSession, getSetting } from '../../storage/repo.ts';
import { mutateSession, usePeople, useSession } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Button, Card, CommitInput, confirmDialog, Field, inputClass, MemberChip, Select, Sheet, toast } from '../../components/ui.tsx';
import { memberInUse, receiptTitle, sessionTotal, StatusBadge } from '../common.tsx';

export function SessionPage({ id }: { id: string }) {
  const t = useT();
  const session = useSession(id);
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState(false);
  const suggestedPayer = useLiveQuery(async () => {
    const presetId = await getSetting<string | null>(db, `presetForSession:${id}`, null);
    return presetId ? ((await db.presets.get(presetId))?.defaultPayerId ?? null) : null;
  }, [id]);
  if (session === undefined) return null;
  if (session === null) return <Page title="—" back={{ name: 'home' }}>{null}</Page>;
  const total = sessionTotal(session);

  const removeMember = (personId: string, name: string) => {
    if (memberInUse(session, personId)) return toast(t('session.memberInUse', { name }));
    void mutateSession(id, (s) => {
      s.members = s.members.filter((m) => m.personId !== personId);
      if (s.defaultMemberId === personId) s.defaultMemberId = null;
    });
  };
  const addManual = async () => {
    const r = newReceipt({ section: 'manual', date: session.date });
    await mutateSession(id, (s) => void s.receipts.push(r));
    navigate({ name: 'receipt', id, receiptId: r.id });
  };
  const suggested = session.members.find((m) => m.personId === suggestedPayer);

  return (
    <Page
      title={session.name || t('session.new')}
      back={{ name: 'home' }}
      actions={
        <Button variant="ghost" onClick={() => setMenu(true)} aria-label={t('common.more')}>
          ⋯
        </Button>
      }
    >
      <Card className="flex flex-col gap-3">
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Field label={t('session.name')}>{(fid) => <CommitInput id={fid} value={session.name} maxLength={80} onCommit={(v) => void mutateSession(id, (s) => void (s.name = v.trim()))} />}</Field>
          <Field label={t('common.date')}>
            {(fid) => <input id={fid} type="date" className={inputClass} value={session.date ?? ''} onChange={(e) => void mutateSession(id, (s) => void (s.date = e.target.value || null))} />}
          </Field>
        </div>
        <div>
          <div className="mb-1 text-sm font-medium text-slate-700">{t('session.members')}</div>
          <div className="flex flex-wrap items-center gap-2">
            {session.members.map((m) => (
              <span key={m.personId} className="inline-flex items-center">
                <MemberChip member={m} active />
                <button className="-ml-2 h-6 w-6 rounded-full bg-slate-200 text-xs" aria-label={`${t('common.delete')} ${m.name}`} onClick={() => removeMember(m.personId, m.name)}>
                  ✕
                </button>
              </span>
            ))}
            <Button variant="ghost" onClick={() => setAdding(true)}>
              ＋ {t('session.addMember')}
            </Button>
          </div>
        </div>
        <Field label={t('session.defaultMember')} hint={t('session.defaultMemberHelp')}>
          {(fid) => (
            <Select
              id={fid}
              value={session.defaultMemberId ?? ''}
              onChange={(v) => void mutateSession(id, (s) => void (s.defaultMemberId = v || null))}
              options={[{ value: '', label: t('common.none') }, ...session.members.map((m) => ({ value: m.personId, label: m.name }))]}
            />
          )}
        </Field>
      </Card>

      <div className="flex items-baseline justify-between px-1 pt-1">
        <h2 className="text-sm font-semibold text-slate-500">{t('session.receipts')}</h2>
        <span className="tabular-nums text-sm">{total === null ? '' : `${t('common.total')} ${formatMoney(total)}`}</span>
      </div>
      {session.receipts.length === 0 && <p className="px-1 text-sm text-slate-500">{t('session.noReceipts')}</p>}
      {session.receipts.map((r, i) => {
        const st = receiptStatus(r);
        const payer = r.payment?.kind === 'single' ? r.payment.memberId : '';
        return (
          <Card key={r.id} className="flex flex-col gap-2">
            <button className="flex items-center justify-between gap-2 text-left" onClick={() => navigate({ name: 'receipt', id, receiptId: r.id })}>
              <div>
                <div className="font-medium">{receiptTitle(r, i, t)}</div>
                <div className="text-xs text-slate-500">{t('receipt.lines', { n: r.lines.length })}</div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="tabular-nums">{st.computedTotal === null ? '—' : formatMoney(st.computedTotal)}</span>
                <StatusBadge status={st} reviewed={r.reviewed} t={t} />
              </div>
            </button>
            {r.payment?.kind === 'split' && (
              <div className="text-sm text-slate-600">
                {t('session.payer')}: {r.payment.parts.filter((p) => p.amount !== 0).map((p) => `${session.members.find((m) => m.personId === p.memberId)?.initials ?? '?'} ${formatMoney(p.amount)}`).join(' + ')}
              </div>
            )}
            {r.payment?.kind !== 'split' && (
              <div className="flex items-center gap-2">
                <label className="text-sm text-slate-600" htmlFor={`payer-${r.id}`}>
                  {t('session.payer')}
                </label>
                <Select
                  id={`payer-${r.id}`}
                  className={payer ? '' : 'border-amber-400'}
                  value={payer}
                  onChange={(v) => void mutateSession(id, (s) => void (s.receipts[i]!.payment = v ? { kind: 'single', memberId: v } : null))}
                  options={[{ value: '', label: t('session.payerMissing') }, ...session.members.map((m) => ({ value: m.personId, label: m.name }))]}
                />
                {!payer && suggested && (
                  <Button onClick={() => void mutateSession(id, (s) => void (s.receipts[i]!.payment = { kind: 'single', memberId: suggested.personId }))}>{suggested.initials}?</Button>
                )}
              </div>
            )}
          </Card>
        );
      })}
      <div className="grid grid-cols-2 gap-2">
        <Button variant="primary" onClick={() => navigate({ name: 'capture', id })}>
          📷 {t('session.scan')}
        </Button>
        <Button onClick={() => void addManual()}>{t('session.addManual')}</Button>
      </div>
      {session.receipts.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={() => navigate({ name: 'assign', id })}>{t('session.assign')}</Button>
          <Button variant="primary" onClick={() => navigate({ name: 'settle', id })}>
            {t('session.settle')}
          </Button>
        </div>
      )}

      {adding && <AddMemberSheet session={session} onClose={() => setAdding(false)} />}
      <Sheet open={menu} onClose={() => setMenu(false)} title={session.name}>
        <div className="flex flex-col gap-2">
          <Button
            onClick={async () => {
              const copy = await duplicateSession(db, id);
              setMenu(false);
              navigate({ name: 'session', id: copy.id });
            }}
          >
            {t('common.duplicate')}
          </Button>
          <Button
            variant="danger"
            onClick={async () => {
              if (!(await confirmDialog(t('session.deleteConfirm'), true))) return;
              await deleteSession(db, id);
              navigate({ name: 'home' }, { replace: true });
            }}
          >
            {t('common.delete')}
          </Button>
        </div>
      </Sheet>
    </Page>
  );
}

function AddMemberSheet({ session, onClose }: { session: Session; onClose: () => void }) {
  const t = useT();
  const people = usePeople()?.filter((p) => !p.archived && !session.members.some((m) => m.personId === p.id));
  return (
    <Sheet open onClose={onClose} title={t('session.addMember')}>
      <div className="flex flex-wrap gap-2">
        {people?.map((p) => (
          <MemberChip
            key={p.id}
            member={p}
            onClick={() => {
              void mutateSession(session.id, (s) => void s.members.push(memberFromPerson(p)));
              onClose();
            }}
          />
        ))}
        {people?.length === 0 && (
          <Button onClick={() => navigate({ name: 'people' })} className="w-full">
            {t('people.add')}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
