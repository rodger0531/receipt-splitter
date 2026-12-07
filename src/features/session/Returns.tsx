// Returns: pick lines of a session to refund (a small session of its own), and the links between the two.
import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { localDate } from '../../core/factory.ts';
import { formatMoney } from '../../core/money.ts';
import { buildReturnSession, returnableLines, returnedLines } from '../../core/returns.ts';
import { receiptTotal } from '../../core/session.ts';
import type { Money, Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { RefundTooLargeError, saveSession } from '../../storage/repo.ts';
import type { T } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Button, Card, Icon, MemberChip, MoneyInput, Sheet, toast } from '../../components/ui.tsx';

/** Returns made from this session (newest first). */
export const useReturnsOf = (sessionId: string) =>
  useLiveQuery(async () => (await db.sessions.where('returnOf.sessionId').equals(sessionId).toArray()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [sessionId]);

/** Pick the returned lines (each refund editable, for a partial return) and who got the money back. */
export function ReturnSheet({ session, onClose, t }: { session: Session; onClose: () => void; t: T }) {
  const returns = useReturnsOf(session.id);
  const already = returnedLines(session, returns ?? []);
  const lines = returnableLines(session);
  const [picked, setPicked] = useState<Map<string, Money | null>>(new Map());
  const firstPayer = session.receipts.map((r) => r.payment).find((p) => p?.kind === 'single');
  const [receiver, setReceiver] = useState(firstPayer?.kind === 'single' ? firstPayer.memberId : (session.members[0]?.personId ?? ''));
  const total = [...picked.values()].reduce<number>((s, v) => s + (v ?? 0), 0);
  // What each line can still give back: its net after coupons, less earlier returns.
  const leftOf = (lineId: string) => (lines.find((l) => l.line.id === lineId)?.net ?? 0) - (already.get(lineId) ?? 0);
  const tooMuch = (lineId: string) => {
    const v = picked.get(lineId);
    return v === null || v === undefined || v <= 0 || v > leftOf(lineId);
  };
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const valid = picked.size > 0 && [...picked.keys()].every((id) => !tooMuch(id)) && !!receiver && !!returns && !saving;

  const create = async () => {
    // One save at a time (a double tap would record the refund twice).
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const picks = lines.filter((l) => picked.has(l.line.id)).map((l) => ({ receiptId: l.receiptId, lineId: l.line.id, amount: picked.get(l.line.id)! }));
      const ret = buildReturnSession(session, picks, receiver, { name: t('return.name', { name: session.name || t('session.new') }), date: localDate(), earlier: returns ?? [] });
      // The amounts are checked again as the return is saved (in the same transaction), against the returns saved by then.
      try {
        await saveSession(db, ret);
      } catch (e) {
        return toast(e instanceof RefundTooLargeError ? t('return.tooMuch') : t('common.error', { message: e instanceof Error ? e.message : String(e) }));
      }
      onClose();
      navigate({ name: 'settle', id: ret.id });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title={t('return.title')}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-secondary">{t('return.help')}</p>
        <ul className="flex max-h-[45vh] flex-col gap-1 overflow-y-auto">
          {lines.map(({ line, net }) => {
            const left = net - (already.get(line.id) ?? 0);
            const on = picked.has(line.id);
            return (
              <li key={line.id} className="flex min-h-12 items-center gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2">
                  <input
                    type="checkbox"
                    className="h-6 w-6 shrink-0"
                    checked={on}
                    disabled={left <= 0}
                    onChange={() =>
                      setPicked((prev) => {
                        const next = new Map(prev);
                        if (next.has(line.id)) next.delete(line.id);
                        else next.set(line.id, left);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{line.description || '—'}</span>
                    {already.has(line.id) && <span className="block text-xs text-muted">{t('return.already', { amount: formatMoney(already.get(line.id)!) })}</span>}
                  </span>
                </label>
                {on ? (
                  <span className="flex flex-col items-end">
                    <MoneyInput className="w-28 text-right" aria-label={t('return.amount', { name: line.description })} aria-invalid={tooMuch(line.id)} value={picked.get(line.id) ?? null} onCommit={(v) => setPicked((prev) => new Map(prev).set(line.id, v))} />
                    {tooMuch(line.id) && <span className="text-xs text-danger">{t('return.max', { amount: formatMoney(left) })}</span>}
                  </span>
                ) : (
                  <span className="tabular-nums text-secondary">{formatMoney(net)}</span>
                )}
              </li>
            );
          })}
        </ul>
        <div>
          <div className="mb-1 text-sm font-medium text-label">{t('return.receiver')}</div>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('return.receiver')}>
            {session.members.map((m) => (
              <span key={m.personId} role="radio" aria-checked={receiver === m.personId} aria-label={m.name}>
                <MemberChip member={m} active={receiver === m.personId} onClick={() => setReceiver(m.personId)} />
              </span>
            ))}
          </div>
        </div>
        <Button variant="primary" size="lg" disabled={!valid} onClick={() => void create()}>
          {t('return.create', { amount: formatMoney(total) })}
        </Button>
      </div>
    </Sheet>
  );
}

/** On the original session: its returns, each opening its settlement. */
export function ReturnsCard({ session, t }: { session: Session; t: T }) {
  const returns = useReturnsOf(session.id);
  if (!returns?.length) return null;
  return (
    <Card className="flex flex-col gap-1" compact>
      <h2 className="text-sm font-semibold text-muted">{t('return.list')}</h2>
      {returns.map((r) => {
        const lines = r.receipts.reduce((n, x) => n + x.lines.length, 0);
        const total = r.receipts.reduce((s, x) => s + (receiptTotal(x) ?? 0), 0);
        return (
          <button key={r.id} className="flex min-h-11 items-center gap-2 text-left text-sm" onClick={() => navigate({ name: 'settle', id: r.id })}>
            <Icon name="undo" size={14} />
            <span className="flex-1">{t('return.summary', { date: r.date ?? '', n: lines })}</span>
            <span className="tabular-nums text-positive">{formatMoney(total)}</span>
            <Icon name="next" size={14} />
          </button>
        );
      })}
    </Card>
  );
}

/** On a return: where it came from. */
export function ReturnOfBanner({ session, t }: { session: Session; t: T }) {
  const from = session.returnOf;
  const exists = useLiveQuery(async () => (from ? !!(await db.sessions.get(from.sessionId)) : false), [from?.sessionId]);
  if (!from) return null;
  const text = (
    <>
      <Icon name="undo" size={14} />
      <span className="flex-1">{t('return.of', { name: from.name })}</span>
    </>
  );
  return exists ? (
    <button className="flex min-h-11 items-center gap-2 rounded-control bg-accent-soft px-3 text-left text-sm font-medium text-accent-deep ring-1 ring-accent-line" onClick={() => navigate({ name: 'session', id: from.sessionId })}>
      {text}
      <Icon name="next" size={14} />
    </button>
  ) : (
    <div className="flex min-h-11 items-center gap-2 rounded-control bg-subtle px-3 text-sm text-secondary">{text}</div>
  );
}
