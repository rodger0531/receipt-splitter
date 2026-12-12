import { displayName, settlementCsv, settlementJson, settlementText, type SummaryLabel } from '../../core/export.ts';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import { db } from '../../storage/db.ts';
import { getSetting, setSetting } from '../../storage/repo.ts';
import type { Receipt } from '../../core/types.ts';
import { toNumber } from '../../core/rational.ts';
import { receiptStatus } from '../../core/session.ts';
import { checkSettlement, settleSession } from '../../core/settle.ts';
import { mutateSession, useSession } from '../../app/data.ts';
import { PayerChips } from '../session/PayerChips.tsx';
import { useT } from '../../app/i18n.ts';
import { navigate, type Route } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Button, Card, Icon, MemberChip, Sheet, toast, useHeight } from '../../components/ui.tsx';
import { download, memberById, paymentStatus, receiptTitle, MissingSession, useSessionTrail } from '../common.tsx';
import { isTransferPaid, setTransferPaid, unpaidFirst } from '../../core/progress.ts';
import { useEffect, useRef, useState } from 'react';
import { PaidStamp } from '../../components/PaidStamp.tsx';
import { firstCelebration, luckyTotal, sparks } from '../../app/lucky.ts';
import { SETTLED } from '../../app/stamps.ts';

type Problem = { chargeableId: string; message: string };
type ReceiptOf = (chargeableId: string) => Receipt | undefined;
/** Problems per receipt and kind, in receipt order, with the count and the first line's description. */
function groupProblems(problems: Problem[], receiptOf: ReceiptOf) {
  const groups = new Map<string, { r: Receipt | undefined; message: string; n: number; description: string; lineId: string }>();
  for (const p of problems) {
    const r = receiptOf(p.chargeableId);
    const key = `${r?.id}|${p.message}`;
    const g = groups.get(key);
    if (g) g.n++;
    else groups.set(key, { r, message: p.message, n: 1, lineId: p.chargeableId, description: r?.lines.find((l) => l.id === p.chargeableId)?.description ?? '' });
  }
  return [...groups.values()];
}

export function SettlePage({ id }: { id: string }) {
  const t = useT();
  const session = useSession(id);
  const trail = useSessionTrail(session, t);
  // Detailed or transfers-only summary; the last choice is kept for next time.
  const detail = useLiveQuery(() => getSetting<'full' | 'transfers'>(db, 'summaryDetail', 'full'), []) ?? 'full';
  const [fallback, setFallback] = useState<'copy' | 'share' | null>(null);
  const manual = useRef<HTMLTextAreaElement>(null);
  const [barRef, barHeight] = useHeight<HTMLDivElement>(112);
  const settled = session ? settleSession(session) : null;
  const invariantErrors = settled ? checkSettlement(settled) : [];
  // A lucky total (NT$520, 1314, 888, 666) gets its line, and some a shower of sparks: once for each session and
  // lucky number on this device (not again on coming back from fixing a receipt).
  const lucky = settled?.ok && invariantErrors.length === 0 ? luckyTotal(settled.total) : null;
  useEffect(() => {
    if (!lucky || !firstCelebration(id, lucky)) return;
    toast(t(`lucky.${lucky.amount}`));
    if (lucky.sparks) sparks(lucky.sparks);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per lucky number, not per render
  }, [lucky?.amount]);
  // The last transfer ticked off here: the 已結清 stamp slams onto the list (opened already paid, it is just there).
  const [justSettled, setJustSettled] = useState(false);
  if (session === null) return <MissingSession t={t} />;
  if (!session || !settled) return null;
  const st = settled;
  // Only a settlement that passed its own balance check may be shared or exported.
  const ok = st.ok && invariantErrors.length === 0;
  const name = (pid: string) => displayName(session, pid);
  const receiptOf = (chargeableId: string) => session.receipts.find((r) => r.lines.some((l) => l.id === chargeableId) || r.adjustments.some((a) => a.id === chargeableId));
  const fixLine = (r: Receipt | undefined, lineId: string, message: string): Route => {
    if (r && message === 'unknown amount') {
      const source = r.lines.find((line) => line.id === lineId && line.amount === null)
        ?? r.lines.find((line) => line.appliesTo === lineId && line.amount === null);
      return { name: 'receipt', id, receiptId: r.id, focus: source ? `amount:${source.id}` : 'total' };
    }
    return { name: 'assign', id, focus: `${message === 'unassigned' ? 'assignment' : 'allocation'}:${lineId}` };
  };
  const label: SummaryLabel = (key, vars) =>
    key === 'section' ? `${vars?.n} ${t(`section.${vars?.section as 'main'}`)}` : t(`summary.${key}`, vars);
  const summary = ok ? settlementText(session, st, label, detail) : '';
  const paidCount = st.transfers.filter((tr) => isTransferPaid(session, tr)).length;
  const allPaid = st.transfers.length > 0 && paidCount === st.transfers.length;
  const file = `${session.name || 'session'}-${session.date ?? ''}`.replace(/[^\p{L}\p{N}-]+/gu, '_');

  const canShare = typeof navigator.share === 'function';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summary);
      toast(t('common.copied'));
    } catch {
      setFallback('copy');
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: session.name, text: summary });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setFallback('share');
    }
  };

  return (
    <Page title={t('settle.title')} trail={trail}>
      {!st.ok && (
        <Card tone="warn">
          <h2 className="mb-2 font-semibold">{t('settle.blocked')}</h2>
          <ul className="flex flex-col gap-2 text-sm">
            {/* One row per receipt and problem ("3 items unassigned"), not one per line. */}
            {groupProblems(st.owedDetail.problems, receiptOf).map(({ r, message, n, description, lineId }) => (
              <li key={`${r?.id}-${message}`} className="flex items-center justify-between gap-2">
                <span>
                  {r ? receiptTitle(r, session.receipts.indexOf(r), t) : ''}:{' '}
                  {message === 'unassigned' ? t('settle.unassignedCount', { n }) : message === 'unknown amount' ? (n === 1 ? `${description} — ${t('line.unknownAmount')}` : t('settle.unknownCount', { n })) : `${description} — ${message}`}
                </span>
                <Button className="shrink-0 whitespace-nowrap" onClick={() => navigate(fixLine(r, lineId, message))}>
                  {t('settle.goFix')}
                </Button>
              </li>
            ))}
            {st.receiptIssues
              .filter((x) => x.kind !== 'no_payer' && x.kind !== 'payer_unconfirmed' && x.kind !== 'unknown_amounts')
              .map((x) => {
                const i = session.receipts.findIndex((r) => r.id === x.receiptId);
                const r = session.receipts[i]!;
                const flagged = x.kind === 'unconfirmed_lines' ? receiptStatus(r).unconfirmedLines[0] : undefined;
                const focus = flagged ? `flag:${flagged}` : x.kind === 'split_mismatch' ? 'payer' : 'total';
                return (
                  <li key={`${x.receiptId}-${x.kind}`} className="flex items-center justify-between gap-2">
                    <span>
                      {receiptTitle(session.receipts[i]!, i, t)}: {t(`settle.issue.${x.kind as 'total_mismatch'}`, { n: x.count ?? 0 })}
                    </span>
                    <Button className="shrink-0 whitespace-nowrap" onClick={() => navigate({ name: 'receipt', id, receiptId: x.receiptId, focus })}>
                      {t('settle.goFix')}
                    </Button>
                  </li>
                );
              })}
            {st.receiptIssues
              .filter((x) => x.kind === 'no_payer' || x.kind === 'payer_unconfirmed')
              .map((x) => {
                const i = session.receipts.findIndex((r) => r.id === x.receiptId);
                const r = session.receipts[i]!;
                return (
                  <li key={`${r.id}-payer`} className="flex flex-col gap-1">
                    {/* The chips say "choose the payer" themselves; only an unconfirmed pre-filled payer needs words. */}
                    <span>
                      {receiptTitle(r, i, t)}
                      {x.kind === 'payer_unconfirmed' ? `: ${r.payment?.kind === 'split' ? t('settle.issue.split_unconfirmed') : t('settle.issue.payer_unconfirmed')}` : ''}
                    </span>
                    {/* Pick or confirm the payer right here; tapping the pre-filled chip confirms it. A split is confirmed on its receipt. */}
                    {r.payment?.kind === 'split' ? (
                      <Button className="self-start" onClick={() => navigate({ name: 'receipt', id, receiptId: r.id, focus: 'payer' })}>
                        {t('settle.goFix')}
                      </Button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                      <PayerChips
                        session={session}
                        receipt={r}
                        onPick={(memberId) =>
                          void mutateSession(id, (s) => {
                            const target = s.receipts.find((y) => y.id === r.id)!;
                            target.payment = { kind: 'single', memberId };
                            target.paymentAuto = false;
                          })
                        }
                      />
                      <Button onClick={() => navigate({ name: 'receipt', id, receiptId: r.id, focus: 'payer' })}>{t('settle.goFix')}</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            {st.blockers
              .filter((b) => b.includes('not a member') || b.includes('does not add up'))
              .map((b) => (
                <li key={b}>{b}</li>
              ))}
            {session.members
              .filter((m, i) => session.members.findIndex((x) => x.personId === m.personId) !== i)
              .map((m, i) => (
                <li key={`dup-${m.personId}-${i}`}>{t('settle.duplicateMember', { name: m.name })}</li>
              ))}
            {session.receipts
              .filter((r, i) => session.receipts.findIndex((x) => x.id === r.id) !== i)
              .filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i)
              .map((r) => (
                <li key={`dup-receipt-${r.id}`} className="flex items-center justify-between gap-2">
                  <span>{t('settle.duplicateReceipt', { title: receiptTitle(r, session.receipts.findIndex((x) => x.id === r.id), t) })}</span>
                  <Button className="shrink-0 whitespace-nowrap" onClick={() => void mutateSession(id, (s) => void (s.receipts = s.receipts.filter((x, i) => s.receipts.findIndex((y) => y.id === x.id) === i)))}>
                    {t('settle.keepOneCopy')}
                  </Button>
                </li>
              ))}
          </ul>
        </Card>
      )}

      {st.ok && !ok && (
        <Card tone="danger">
          <div role="alert">
            <h2 className="mb-1 font-semibold text-danger-deep">{t('settle.checkFailed')}</h2>
            <p className="text-sm text-danger-strong">{invariantErrors.join('; ')}</p>
          </div>
        </Card>
      )}

      {ok && (
        <>
          {/* The result first: who sends whom how much, each ticked off once paid. */}
          <section className="flex flex-col gap-2" aria-labelledby="transfers-heading">
            <div className="flex items-baseline justify-between gap-2 px-1">
              <h2 id="transfers-heading" className="text-xl font-bold">
                {paymentStatus(t, st.transfers.length, paidCount)}
              </h2>
              {st.transfers.length > 0 && <span className="text-sm text-secondary tabular-nums">{t('settle.paidCount', { paid: paidCount, n: st.transfers.length })}</span>}
            </div>
            {st.transfers.length === 0 && <p className="px-1 text-sm text-secondary">{t('settle.nothing')}</p>}
            <div className="relative">
              <ul className={`flex flex-col gap-2 ${allPaid && justSettled ? 'animate-jolt motion-reduce:animate-none' : ''}`}>
                {unpaidFirst(session, st.transfers).map((tr) => {
                  const paid = isTransferPaid(session, tr);
                  const from = memberById(session, tr.from);
                  const to = memberById(session, tr.to);
                  return (
                    <li key={`${tr.from}-${tr.to}`} className={`flex items-center gap-2 rounded-card p-3 pl-4 ring-1 ring-line ${paid ? 'bg-inset' : 'bg-card shadow-sm'}`}>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1">
                            {from && <MemberChip member={from} size="sm" active />}
                            <Icon name="next" size={14} className="text-muted" />
                            {to && <MemberChip member={to} size="sm" active />}
                          </div>
                          <p className="mt-1 break-words text-sm text-secondary">{name(tr.from)} → {name(tr.to)}</p>
                        </div>
                        <div className="ml-auto text-right">
                          <div className={`break-all text-xl font-bold tabular-nums ${paid ? 'text-muted line-through' : ''}`}>{formatMoney(tr.amount)}</div>
                          <span className={paid ? 'text-sm text-positive' : 'text-sm text-secondary'}>{t(paid ? 'settle.sent' : 'settle.pending')}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-pressed={paid}
                        aria-label={t('settle.markPaid', { from: name(tr.from), to: name(tr.to) })}
                        title={t('settle.markPaid', { from: name(tr.from), to: name(tr.to) })}
                        onClick={() => {
                          if (!paid && paidCount === st.transfers.length - 1) setJustSettled(true);
                          void mutateSession(id, (s) => setTransferPaid(s, st.transfers, tr, !paid));
                        }}
                        className={`inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-focus ${paid ? 'bg-accent text-on-fill' : 'bg-card text-faint ring-2 ring-line-strong'}`}
                      >
                        <Icon name="check" size={18} />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {/* Everyone has paid: stamped settled, over the list (the ticks still work through it). */}
              {allPaid && (
                <PaidStamp
                  words={SETTLED}
                  landing={justSettled}
                  testId="settle-stamp"
                  className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-card/60"
                />
              )}
            </div>
          </section>
          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">{t('summary.preview')}</h2>
              <div className="flex gap-1" role="tablist" aria-label={t('summary.preview')}>
                {(['transfers', 'full'] as const).map((d) => (
                  <Button key={d} role="tab" aria-selected={detail === d} variant={detail === d ? 'primary' : 'secondary'} size="narrow" onClick={() => void setSetting(db, 'summaryDetail', d)}>
                    {t(`summary.detail.${d}`)}
                  </Button>
                ))}
              </div>
            </div>
            <pre className="whitespace-pre-wrap break-words select-text rounded-control bg-inset p-3 font-sans text-sm leading-relaxed">{summary}</pre>
          </Card>
          <Card>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="font-semibold">{t('settle.perPerson')}</h2>
              <span className="text-lg font-semibold tabular-nums">{formatMoney(st.total)}</span>
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="py-1 font-normal" />
                  <th className="py-1 text-right font-normal">{t('settle.owes')}</th>
                  <th className="py-1 text-right font-normal">{t('settle.paid')}</th>
                  <th className="py-1 text-right font-normal">{t('settle.balance')}</th>
                </tr>
              </thead>
              <tbody>
                {session.members.map((m) => {
                  const bal = st.balance.get(m.personId) ?? 0;
                  return (
                    <tr key={m.personId} className="border-t border-line-soft">
                      <td className="py-2">
                        <span className="flex items-center gap-2">
                          <MemberChip member={m} size="sm" active /> {m.name}
                        </span>
                      </td>
                      <td className="py-2 text-right tabular-nums">{formatMoney(st.owed.get(m.personId) ?? 0)}</td>
                      <td className="py-2 text-right tabular-nums">{formatMoney(st.paid.get(m.personId) ?? 0)}</td>
                      <td className={`py-2 text-right tabular-nums ${bal < 0 ? 'text-negative' : bal > 0 ? 'text-positive' : ''}`}>{formatMoney(bal, { sign: true })}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">{st.quantum === 100 ? t('settle.rounding') : t('settle.roundingCents')}</p>
          </Card>

          <details className="rounded-card bg-card p-4 ring-1 ring-line">
            <summary className="font-semibold">{t('settle.moreExports')}</summary>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button onClick={() => download(`${file}.csv`, settlementCsv(session, st), 'text/csv;charset=utf-8')}>{t('settle.csv')}</Button>
              <Button onClick={() => download(`${file}.json`, JSON.stringify(settlementJson(session, st), null, 2))}>{t('settle.json')}</Button>
            </div>
          </details>
          <details className="rounded-card bg-card p-4 ring-1 ring-line">
            <summary className="font-semibold">{t('settle.perReceipt')}</summary>
            {session.receipts.map((r, i) => (
              <div key={r.id} className="mt-3">
                <div className="text-sm font-medium">{receiptTitle(r, i, t)}</div>
                <ul className="text-sm">
                  {session.members.map((m) => {
                    const v = st.owedDetail.perReceipt.get(r.id)?.get(m.personId);
                    return v && v.n !== 0n ? (
                      <li key={m.personId} className="flex justify-between text-secondary">
                        <span>{m.name}</span>
                        <span className="tabular-nums">{formatMoney(Math.round(toNumber(v)), { cents: true })}</span>
                      </li>
                    ) : null;
                  })}
                </ul>
              </div>
            ))}
            <p className="mt-3 text-xs text-muted">{t('settle.exact')}</p>
          </details>
          {fallback && (
            <Sheet open title={t('summary.preview')} onClose={() => setFallback(null)}>
              <p role="alert" className="mb-3 text-sm text-warn-deep">{t(fallback === 'copy' ? 'settle.copyFailed' : 'settle.shareFailed')}</p>
              <textarea ref={manual} readOnly aria-label={t('summary.preview')} value={summary} className="h-52 w-full resize-none rounded-control bg-inset p-3 select-text" />
              <Button variant="primary" className="mt-2 w-full" onClick={() => { manual.current?.focus(); manual.current?.select(); }}>{t('settle.selectAll')}</Button>
            </Sheet>
          )}
          {/* The one action that matters at the end: share the summary to the group chat. */}
          {/* Room for the bar as tall as it really is (safe area, large text), so nothing ends up underneath it. */}
          <div style={{ height: barHeight }} aria-hidden />
          <div ref={barRef} className="pointer-events-none fixed inset-x-0 bottom-0 z-10 mx-auto max-w-lg px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="pointer-events-auto grid grid-cols-2 gap-2 rounded-card bg-card/95 p-2 shadow-lg ring-1 ring-line backdrop-blur">
              {canShare ? (
                <Button variant="primary" pill size="lg" onClick={() => void share()}>
                  {t('common.share')}
                </Button>
              ) : null}
              <Button variant={canShare ? 'secondary' : 'primary'} pill size="lg" className={canShare ? '' : 'col-span-2'} onClick={() => void copy()}>
                {t('settle.copyText')}
              </Button>
            </div>
          </div>
        </>
      )}
    </Page>
  );
}
