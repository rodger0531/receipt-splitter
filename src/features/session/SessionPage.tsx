import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { memberFromPerson, newReceipt } from '../../core/factory.ts';
import { formatMoney } from '../../core/money.ts';
import { needsCheck, sessionProgress } from '../../core/progress.ts';
import { nextReviewAction, receiptStatus } from '../../core/session.ts';
import type { Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { deleteSession, duplicateSession, unscannedPhotos } from '../../storage/repo.ts';
import { mutateSession, usePeople, useSession } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { addPhotos, useAutoScan } from '../../app/scanFlow.ts';
import { Page } from '../../app/Shell.tsx';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { Button, Card, CommitInput, confirmDialog, dateInputClass, Field, Icon, IconButton, MemberChip, Select, Sheet, toast } from '../../components/ui.tsx';
import { memberInUse, MissingSession, nextLabel, useSessionTrail, receiptTitle, sessionTotal, StatusBadge, Steps } from '../common.tsx';
import { WhoPays } from './WhoPays.tsx';
import { PayerChips } from './PayerChips.tsx';
import { ReturnSheet, ReturnsCard } from './Returns.tsx';
import { returnableLines } from '../../core/returns.ts';

export function SessionPage({ id }: { id: string }) {
  const t = useT();
  const session = useSession(id);
  const trail = useSessionTrail(session, t, false);
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState(false);
  const [returning, setReturning] = useState(false);
  const adding = useRef(false);
  // A long press on the total: who pays today (a roulette, for fun).
  const [whoPays, setWhoPays] = useState(false);
  const press = useRef<number | undefined>(undefined);
  const pressStart = (e: React.PointerEvent) => {
    if (e.button !== 0) return; // a finger, a pen, or the main mouse button: not a right-click held
    window.clearTimeout(press.current);
    press.current = window.setTimeout(() => setWhoPays(true), 600);
  };
  const pressEnd = () => window.clearTimeout(press.current);
  // Photos picked earlier but not scanned (the scan was left or the app closed): offer to finish.
  const unscanned = useLiveQuery(() => unscannedPhotos(db, id).then((p) => p.length), [id]);
  if (session === undefined) return null;
  if (session === null) return <MissingSession t={t} />;
  const total = sessionTotal(session);
  const progress = sessionProgress(session);

  const scanPhotos = async (files: File[]) => {
    for (const name of await addPhotos(id, files)) toast(t('capture.decodeFailed', { name }));
    useAutoScan.getState().set(id);
    navigate({ name: 'capture', id });
  };
  const addManual = async () => {
    // One receipt per tap: a second tap while the first is saved does nothing.
    if (adding.current) return;
    adding.current = true;
    try {
      await addManualReceipt();
    } finally {
      adding.current = false;
    }
  };
  const addManualReceipt = async () => {
    const r = newReceipt({ section: 'manual', date: session.date });
    await mutateSession(id, (s) => void s.receipts.push(r));
    navigate({ name: 'receipt', id, receiptId: r.id });
  };
  // One obvious next step, named on the main button: scan → check a receipt → assign → settle.
  const next = progress.next;
  const goNext = () =>
    next === 'review' && progress.toCheck ? navigate({ name: 'receipt', id, receiptId: progress.toCheck.id }) : navigate({ name: next === 'assign' ? 'assign' : 'settle', id });

  return (
    <Page
      title={session.name || t('session.new')}
      back={{ name: 'home' }}
      trail={trail}
      actions={
        <IconButton icon="more" label={t('common.more')} onClick={() => setMenu(true)} />
      }
    >
      <button className="flex w-full items-center gap-2 rounded-card bg-card p-3 text-left ring-1 ring-line" onClick={() => setDetails(true)} aria-label={t('session.details')}>
        <span className="text-sm text-secondary">{session.date}</span>
        <span className="flex flex-1 flex-wrap gap-1">
          {session.members.map((m) => (
            <MemberChip key={m.personId} member={m} size="sm" active dashed={false} />
          ))}
        </span>
        <span className="text-sm text-link">{t('common.edit')}</span>
      </button>

      {session.receipts.length > 0 && <Steps progress={progress} t={t} />}

      <div className="flex items-baseline justify-between px-1 pt-1">
        <h2 className="text-sm font-semibold text-muted">{t('session.receipts')}</h2>
        <span
          data-testid="session-total"
          className="touch-manipulation select-none tabular-nums text-sm [-webkit-touch-callout:none]"
          onPointerDown={session.members.length > 1 ? pressStart : undefined}
          onPointerUp={pressEnd}
          onPointerLeave={pressEnd}
          onPointerCancel={pressEnd}
          onContextMenu={(e) => e.preventDefault()}
        >
          {total === null || !session.receipts.length ? '' : `${t('common.total')} ${formatMoney(total)}`}
        </span>
      </div>
      {session.receipts.length === 0 && <p className="px-1 text-sm text-muted">{t('session.noReceipts')}</p>}
      {session.receipts.map((r, i) => {
        const st = receiptStatus(r);
        const check = needsCheck(r) ? nextReviewAction(r) : null;
        return (
          <Card key={r.id} tone={check ? 'warn' : 'plain'} className="flex flex-col gap-2">
            <button className="flex items-center justify-between gap-2 text-left" onClick={() => navigate({ name: 'receipt', id, receiptId: r.id })}>
              <div>
                <div className="font-medium">{receiptTitle(r, i, t)}</div>
                <div className="text-xs text-muted">{t('receipt.lines', { n: r.lines.length })}</div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="tabular-nums">{st.computedTotal === null ? '—' : formatMoney(st.computedTotal)}</span>
                <StatusBadge status={st} reviewed={r.reviewed} t={t} />
              </div>
            </button>
            {/* What holds this receipt up, with the way to it: the same words as on the receipt page. */}
            {check && check.kind !== 'payer' && check.kind !== 'done' && (
              <button
                className="flex min-h-11 items-center justify-between gap-2 rounded-control bg-card px-3 text-left text-sm font-semibold text-warn-deep ring-1 ring-warn-line"
                onClick={() => navigate({ name: 'receipt', id, receiptId: r.id })}
              >
                <span>
                  {check.kind === 'unknown'
                    ? t('receipt.next.unknown', { n: check.count })
                    : check.kind === 'check'
                      ? t('receipt.next.check', { n: check.count })
                      : t('receipt.next.difference', { amount: formatMoney(check.difference, { sign: true }) })}
                </span>
                <Icon name="next" size={14} />
              </button>
            )}
            {r.payment?.kind === 'split' ? (
              <div className="text-sm text-secondary">
                {t('session.payer')}: {r.payment.parts.filter((p) => p.amount !== 0).map((p) => `${session.members.find((m) => m.personId === p.memberId)?.initials ?? '?'} ${formatMoney(p.amount)}`).join(' + ')}
              </div>
            ) : (
              <PayerChips
                session={session}
                receipt={r}
                onPick={(memberId) =>
                  void mutateSession(id, (s) => {
                    const target = s.receipts.find((x) => x.id === r.id)!;
                    target.payment = { kind: 'single', memberId };
                    target.paymentAuto = false;
                  })
                }
              />
            )}
          </Card>
        );
      })}

      <ReturnsCard session={session} t={t} />

      {!!unscanned && (
        <Card tone="warn" className="flex items-center justify-between gap-2">
          <span className="text-sm text-warn-deep">{t('session.unscanned', { n: unscanned })}</span>
          <Button
            variant="primary"
            className="shrink-0"
            onClick={() => {
              useAutoScan.getState().set(id);
              navigate({ name: 'capture', id });
            }}
          >
            {t('session.resumeScan')}
          </Button>
        </Card>
      )}

      <div className="flex flex-wrap justify-center gap-1">
        {next !== 'scan' && (
          <PhotoPicker className="min-h-11 px-3 text-sm text-link" onFiles={(f) => void scanPhotos(f)}>
            <Icon name="camera" size={16} />
            {t('session.addReceipt')}
          </PhotoPicker>
        )}
        <Button variant="ghost" onClick={() => void addManual()}>
          {t('session.addManual')}
        </Button>
      </div>

      {/* The next step stays in reach at the bottom, however long the receipt list. */}
      <div className="sticky bottom-0 z-10 -mx-3 mt-auto flex flex-col gap-2 bg-page/95 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 backdrop-blur">
        {next === 'scan' ? (
          <PhotoPicker className="min-h-14 w-full bg-accent text-lg text-on-fill" onFiles={(f) => void scanPhotos(f)}>
            <Icon name="camera" size={20} />
            {t('session.scan')}
          </PhotoPicker>
        ) : (
          <>
            {/* Lines can be assigned before every receipt is checked, and changed once ready to settle. */}
            {next !== 'assign' && (
              <Button variant="secondary" size="lg" className="w-full" onClick={() => navigate({ name: 'assign', id })}>
                {t('session.assign')}
              </Button>
            )}
            <Button variant="primary" size="xl" className="w-full" onClick={goNext}>
              {nextLabel(progress, t)}
              <Icon name="next" size={16} />
            </Button>
          </>
        )}
      </div>

      {details && <DetailsSheet session={session} onClose={() => setDetails(false)} />}
      {returning && <ReturnSheet session={session} t={t} onClose={() => setReturning(false)} />}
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
          {!session.returnOf && returnableLines(session).length > 0 && (
            <Button
              onClick={() => {
                setMenu(false);
                setReturning(true);
              }}
            >
              <Icon name="undo" size={16} />
              {t('return.start')}
            </Button>
          )}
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
      <WhoPays open={whoPays} onClose={() => setWhoPays(false)} members={session.members} />
    </Page>
  );
}

/** Name, date, members and default member: rarely changed, so kept out of the main view. */
function DetailsSheet({ session, onClose }: { session: Session; onClose: () => void }) {
  const t = useT();
  const id = session.id;
  const others = usePeople()?.filter((p) => !p.archived && !session.members.some((m) => m.personId === p.id));
  const removeMember = (personId: string, name: string) => {
    // Listed twice (an old backup): drop the extra copy only, even when the member is in use.
    if (session.members.filter((m) => m.personId === personId).length > 1) {
      return void mutateSession(id, (s) => void (s.members = s.members.filter((m, i) => m.personId !== personId || s.members.findIndex((x) => x.personId === personId) === i)));
    }
    if (memberInUse(session, personId)) return toast(t('session.memberInUse', { name }));
    void mutateSession(id, (s) => {
      s.members = s.members.filter((m) => m.personId !== personId);
      if (s.defaultMemberId === personId) s.defaultMemberId = null;
      // Their NT$0 parts of split payments go with them (a payer outside the session blocks settling).
      for (const r of s.receipts) if (r.payment?.kind === 'split') r.payment.parts = r.payment.parts.filter((x) => x.memberId !== personId);
    });
  };
  return (
    <Sheet open onClose={onClose} title={t('session.details')}>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Field label={t('session.name')}>{(fid) => <CommitInput id={fid} value={session.name} maxLength={80} onCommit={(v) => void mutateSession(id, (s) => void (s.name = v.trim()))} />}</Field>
          <Field label={t('common.date')}>
            {(fid) => (
              <input
                id={fid}
                type="date"
                className={dateInputClass}
                value={session.date ?? ''}
                onChange={(e) => {
                  // Read now: by the time the save runs, React has put the old value back into the input.
                  const date = e.target.value || null;
                  void mutateSession(id, (s) => void (s.date = date));
                }}
              />
            )}
          </Field>
        </div>
        <div>
          <div className="mb-1 text-sm font-medium text-label">{t('session.members')}</div>
          <div className="flex flex-wrap items-center gap-2">
            {session.members.map((m) => (
              <span key={m.personId} className="inline-flex items-center">
                <MemberChip member={m} active />
                <button className="-ml-1 inline-flex h-9 w-9 items-center justify-center rounded-full bg-subtle-strong text-label" aria-label={`${t('common.delete')} ${m.name}`} onClick={() => removeMember(m.personId, m.name)}>
                  <Icon name="close" size={18} />
                </button>
              </span>
            ))}
            {others?.map((p) => (
              <MemberChip key={p.id} member={p} dashed onClick={() => void mutateSession(id, (s) => void s.members.push(memberFromPerson(p)))} />
            ))}
          </div>
          <p className="mt-1 text-xs text-muted">{t('session.addMember')}: {t('session.tapToAdd')}</p>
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
        <Button variant="primary" onClick={onClose}>
          {t('common.done')}
        </Button>
      </div>
    </Sheet>
  );
}
