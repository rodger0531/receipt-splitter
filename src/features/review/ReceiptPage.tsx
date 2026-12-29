import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { isRest, itemKey, unitPriceOf } from '../../core/items.ts';
import { previousPrice, type PriceRecord } from '../../core/prices.ts';
import { newId, newLine } from '../../core/factory.ts';
import { formatMoney, parseMoney } from '../../core/money.ts';
import { needsCheck as receiptNeedsCheck, sessionProgress } from '../../core/progress.ts';
import { isBlank, nextReviewAction, receiptStatus } from '../../core/session.ts';
import type { LineKind, Receipt, ReceiptLine } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { rememberSkuName } from '../../storage/repo.ts';
import { useFixFocus } from '../../app/fixFocus.ts';
import { mutateSession, useSession } from '../../app/data.ts';
import { useT, type T } from '../../app/i18n.ts';
import { navigate, tripStepRoute } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Badge, Button, Card, CommitInput, confirmDialog, dateInputClass, Field, Icon, IconButton, inputClass, MoneyInput, Select } from '../../components/ui.tsx';
import { nextLabel, receiptTitle, StatusBadge, MissingSession, TripSteps, useSessionTrail } from '../common.tsx';
import { LineCrop } from './LineCrop.tsx';
import { PaymentEditor } from './PaymentEditor.tsx';

export function ReceiptPage({ id, receiptId, target }: { id: string; receiptId: string; target?: string }) {
  const t = useT();
  const session = useSession(id);
  const trail = useSessionTrail(session, t);
  const [flaggedFirst, setFlaggedFirst] = useState(true);
  const [open, setOpen] = useState<string | null>(() => target?.includes(':') ? target.slice(target.indexOf(':') + 1) : null);
  const addTypedRef = useRef<() => Promise<boolean>>(async () => true); // see AddLine
  // Earlier prices of this receipt's items only (by key), not the whole history.
  const shown = session?.receipts.find((r) => r.id === receiptId);
  const keys = [...new Set(shown?.lines.flatMap((l) => (l.kind === 'item' ? [itemKey(l, shown.merchant)] : [])).filter((k): k is string => !!k) ?? [])].sort();
  const prices = useLiveQuery(() => db.prices.where('key').anyOf(keys).toArray(), [keys.join('\n')]);
  useFixFocus(target, Boolean(shown));
  if (session === null) return <MissingSession t={t} />;
  if (!session) return null;
  const index = session.receipts.findIndex((r) => r.id === receiptId);
  const receipt = session.receipts[index];
  if (!receipt) return (
    <Page title="—" trail={trail}>
      <p className="px-1 text-sm text-secondary">{t('receipt.missing')}</p>
      <Button variant="primary" onClick={() => navigate({ name: 'session', id })}>{t('assign.backTrip')}</Button>
    </Page>
  );
  const st = receiptStatus(receipt);
  const edit = (recipe: (r: Receipt) => void, onRetrySaved?: () => void) =>
    mutateSession(id, (s) => {
      const r = s.receipts.find((x) => x.id === receiptId);
      if (!r) return false; // deleted meanwhile
      recipe(r);
      // An edit that breaks reconciliation (or adds an unconfirmed flag) reopens the receipt.
      if (r.reviewed && !receiptStatus(r).canMarkReviewed) r.reviewed = false;
    }, { onRetrySaved });
  const editLine = (lineId: string, recipe: (l: ReceiptLine) => void, onRetrySaved?: () => void) =>
    edit((r) => recipe(r.lines.find((l) => l.id === lineId)!), onRetrySaved);
  /**
   * The shop's name. On another shop's invoice it is remembered for its tax ID (used on later scans of that seller);
   * cleared, it goes back to the tax ID.
   */
  const renameShop = (value: string, onRetrySaved: () => void) =>
    edit((r) => {
      // Invoice receipts saved before the tax ID was kept: it is in their default name ("統編 00690819").
      const seller = r.sellerId ?? (r.invoiceNumber ? /^\D*(\d{8})$/.exec(r.merchant)?.[1] : undefined);
      const fallback = seller ? t('einvoice.merchant', { id: seller }) : r.section === 'manual' ? '' : 'Costco';
      const name = value.trim();
      r.merchant = name || fallback;
      if (seller) {
        r.sellerId = seller;
        if (name && name !== fallback) r.merchantNamedAt = new Date().toISOString();
        else delete r.merchantNamedAt;
      }
    }, onRetrySaved);

  // Sorting matters (and is offered) only while a line is flagged.
  const anyFlagged = st.unconfirmedLines.length > 0;
  const lines = flaggedFirst ? [...receipt.lines].sort((a, b) => Number(b.review.flagged && !b.review.confirmed) - Number(a.review.flagged && !a.review.confirmed)) : receipt.lines;
  const items = receipt.lines.filter((l) => l.kind === 'item');
  // An item's price against the last trip it was bought on (a day before this receipt).
  const day = receipt.date ?? session.date;
  const priceChange = (l: ReceiptLine): PriceChangeInfo | undefined => {
    const key = l.kind === 'item' ? itemKey(l, receipt.merchant) : null;
    const now = unitPriceOf(l);
    const previous = key && day && now !== null && prices ? previousPrice(prices, key, day) : null;
    return previous && now !== null && now !== previous.unitPrice ? { previous, change: now - previous.unitPrice } : undefined;
  };

  const addLine = (line: ReceiptLine) => edit((r) => void r.lines.push(line));
  /** One line for what the receipt's total has over its lines: some that were missed, or a bill known by its total alone. */
  const addDifference = async (offered: number) => {
    if (!(await addTypedRef.current())) return; // a line typed but not entered may be the one that was missing
    await edit((r) => {
      // As saved by now: a second tap finds none, and a line typed wrong must not be evened out the other way.
      const { difference } = receiptStatus(r);
      if (!difference || Math.sign(difference) !== Math.sign(offered)) return;
      const description = t(difference > 0 ? 'line.kind.discount' : isBlank(r) ? 'line.wholeBill' : 'line.otherItems');
      r.lines.push(newLine({ kind: difference < 0 ? 'item' : 'discount', description, amount: -difference, review: { flagged: false, issues: ['rest'], confirmed: false, alternatives: [] } }));
    });
  };
  const removeReceipt = async () => {
    if (!(await confirmDialog(t('receipt.deleteConfirm'), true))) return;
    if (!(await mutateSession(id, (s) => void (s.receipts = s.receipts.filter((r) => r.id !== receiptId))))) return; // not deleted: keep its photos
    await db.draftPhotos.bulkDelete(receipt.photos.map((p) => p.photoId).filter((pid) => !session.receipts.some((r) => r.id !== receiptId && r.photos.some((p) => p.photoId === pid))));
    navigate({ name: 'session', id }, { replace: true });
  };

  // Confirming a receipt goes on to the trip's next step: the next receipt with something to check, assigning, settling.
  const canConfirm = st.canMarkReviewed && !isBlank(receipt);
  const progress = sessionProgress(session);
  const confirmAndGo = async () => {
    // What is being typed is saved first (a tap on a button need not leave the input).
    (document.activeElement as HTMLElement | null)?.blur();
    if (!(await addTypedRef.current())) return;
    // Read in turn after those saves ('rw'): what was typed may have left something to check here after all.
    const saved = await db.transaction('rw', db.sessions, () => db.sessions.get(id));
    const now = saved?.receipts.find((r) => r.id === receiptId);
    if (!saved || !now) return;
    if (!now.reviewed && receiptStatus(now).canMarkReviewed && !(await edit((r) => void (r.reviewed = true)))) return; // not saved: stay
    navigate(tripStepRoute(id, sessionProgress(saved)));
  };
  // Named even while this receipt cannot be confirmed yet: what comes after it.
  const goLabel = progress.next !== 'review' ? nextLabel(progress, t) : t(session.receipts.some((r) => r.id !== receiptId && receiptNeedsCheck(r)) ? 'receipt.nextReceipt' : 'session.assign');

  const scrollTo = (elementId: string, focus = false) =>
    setTimeout(() => {
      const el = document.getElementById(elementId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (focus) el?.querySelector('input')?.focus({ preventScroll: true });
    }, 50);
  const goToLine = (lineId: string) => {
    setOpen(lineId);
    scrollTo(`line-${lineId}`);
  };
  const action = nextReviewAction(receipt, lines.map((l) => l.id));
  // A line to settle in place: a flagged reading, or an unread amount that has a reading to offer.
  const focusLine = action && (action.kind === 'check' || action.kind === 'unknown') ? receipt.lines.find((l) => l.id === action.lineId) : undefined;
  const focus = focusLine && (action!.kind === 'check' || focusLine.review.alternatives.length > 0) ? focusLine : undefined;

  return (
    <Page title={receiptTitle(receipt, index, t)} trail={trail}>
      <TripSteps session={session} at="review" t={t} />
      {/* A flagged reading is settled right here, one line at a time: its slice of the photo and the readings side by side. */}
      {focus && (action?.kind === 'check' || action?.kind === 'unknown') && (
        <FocusCheck
          line={focus}
          receipt={receipt}
          title={action.kind === 'check' ? t('receipt.checkProgress', { n: action.count }) : t('receipt.next.unknown', { n: action.count })}
          suspect={action.kind === 'check' && action.suspect?.lineId === action.lineId ? action.suspect.amount : null}
          onPick={(amount) =>
            void editLine(action.lineId, (l) => takeReading(l, amount))
          }
          onEdit={() => goToLine(action.lineId)}
          t={t}
        />
      )}
      {/* Otherwise one next step, with a jump to it: what holds this receipt up. */}
      {action && !focus && (
        <Card tone={action.kind === 'done' ? 'done' : 'warn'} className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2" role="status">
            <span className={`text-sm font-medium ${action.kind === 'done' ? 'text-accent-deep' : 'text-warn-deep'}`}>
              {action.kind === 'empty'
                ? t('receipt.next.emptyHelp')
                : action.kind === 'unknown'
                  ? t('receipt.next.unknown', { n: action.count })
                  : action.kind === 'difference'
                    ? t('receipt.next.difference', { amount: formatMoney(action.difference, { sign: true }) })
                    : action.kind === 'payer'
                      ? t('receipt.next.payer')
                      : t(st.state === 'matched' ? 'receipt.next.done' : 'receipt.next.unverified')}
            </span>
            {action.kind === 'done' ? (
              <Button variant="primary" className="shrink-0" onClick={() => void confirmAndGo()}>
                <Icon name="check" size={16} />
                {goLabel}
              </Button>
            ) : (
              <Button
                className="shrink-0"
                onClick={() =>
                  action.kind === 'empty'
                    ? scrollTo('add-line', true)
                    : action.kind === 'unknown'
                      ? goToLine(action.lineId)
                      : action.kind === 'difference'
                        ? action.suspect
                          ? goToLine(action.suspect.lineId)
                          : scrollTo('fix-total', true)
                        : scrollTo('fix-payer')
                }
              >
                {action.kind === 'empty' ? t('receipt.addLine') : t('settle.goFix')}
              </Button>
            )}
          </div>
          {action.kind === 'difference' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-warn-deep">
              {action.suspect ? (
                <>
                  <span className="grow basis-40">
                    {t('receipt.next.suspect', {
                      name: receipt.lines.find((l) => l.id === action.suspect!.lineId)?.description || '—',
                      amount: formatMoney(action.suspect.amount),
                    })}
                  </span>
                  <Button
                    className="shrink-0"
                    onClick={() =>
                      void editLine(action.suspect!.lineId, (l) => takeReading(l, action.suspect!.amount))
                    }
                  >
                    {t('receipt.next.apply')}
                  </Button>
                </>
              ) : (
                <>
                  <span className="grow basis-40">{t('receipt.next.checkTotal')}</span>
                  <Button className="shrink-0" onClick={() => void addDifference(action.difference)}>
                    {t(action.difference < 0 ? 'receipt.next.addRest' : 'receipt.next.addDiscount', { amount: formatMoney(Math.abs(action.difference)) })}
                  </Button>
                </>
              )}
            </div>
          )}
        </Card>
      )}
      <Card className="flex flex-col gap-3">
        <details className="group border-b border-line pb-1">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-link">
            <Icon name="edit" size={15} />
            <span className="min-w-0 flex-1 break-words">{t('receipt.details')} · {receipt.merchant || t(`section.${receipt.section}`)}</span>
            <Icon name="expand" size={14} className="group-open:rotate-180" />
          </summary>
          <div className="flex flex-col gap-3 pb-3">
            <div className="grid grid-cols-1 gap-2 min-[370px]:grid-cols-2">
              <Field label={t('receipt.section')}>
                {(fid) => <Select id={fid} value={receipt.section} onChange={(v) => void edit((r) => {
                  r.section = v;
                  if (v !== 'manual') r.merchant ||= 'Costco'; // its shop is not asked for any more
                })} options={(['main', 'food_court', 'pharmacy', 'manual'] as const).map((v) => ({ value: v, label: t(`section.${v}`) }))} />}
              </Field>
              <Field label={t('common.date')}>
                {(fid) => (
                  <input
                    id={fid}
                    type="date"
                    className={dateInputClass}
                    value={receipt.date ?? ''}
                    onChange={(e) => {
                      // Read now: by the time the save runs, React has put the old value back into the input.
                      const date = e.target.value || null;
                      void edit((r) => void (r.date = date));
                    }}
                  />
                )}
              </Field>
            </div>
            {receipt.section === 'manual' && (
              <Field label={t('receipt.merchant')}>{(fid) => <CommitInput id={fid} value={receipt.merchant} maxLength={60} onCommit={renameShop} />}</Field>
            )}
          </div>
        </details>
        <div id="fix-total">
        <Field label={t('receipt.printedTotal')}>
          {(fid) => (
            <MoneyInput
              id={fid}
              value={receipt.printedTotal}
              onCommit={(v, onRetrySaved) =>
                edit((r) => {
                  r.printedTotal = v;
                  r.totalEvidence = v === null ? [] : [{ source: 'manual', value: v }];
                }, onRetrySaved)
              }
            />
          )}
        </Field>
        </div>
        <ReconcileBanner receipt={receipt} t={t} />
      </Card>

      {anyFlagged && (
        <label className="flex items-center gap-2 px-1 text-sm">
          <input type="checkbox" className="h-5 w-5" checked={flaggedFirst} onChange={(e) => setFlaggedFirst(e.target.checked)} />
          {t('receipt.flaggedFirst')}
        </label>
      )}

      <ul className="flex flex-col gap-2">
        {lines.map((l) => (
          <li key={l.id} id={`line-${l.id}`} className="scroll-mt-20">
            <LineRow
              line={l}
              receipt={receipt}
              items={items}
              price={priceChange(l)}
              open={open === l.id}
              onToggle={() => setOpen(open === l.id ? null : l.id)}
              editLine={(recipe, onRetrySaved) => editLine(l.id, recipe, onRetrySaved)}
              canMove={!flaggedFirst || !anyFlagged}
              onMove={(dir) =>
                void edit((r) => {
                  const i = r.lines.findIndex((x) => x.id === l.id);
                  const j = i + dir;
                  if (j < 0 || j >= r.lines.length) return;
                  [r.lines[i], r.lines[j]] = [r.lines[j]!, r.lines[i]!];
                })
              }
              onDelete={async () => {
                if (!(await confirmDialog(t('line.deleteConfirm'), true))) return;
                void edit((r) => {
                  r.lines = r.lines.filter((x) => x.id !== l.id);
                  for (const x of r.lines) if (x.appliesTo === l.id) x.appliesTo = null;
                });
              }}
              t={t}
            />
          </li>
        ))}
      </ul>
      <AddLine receiptId={receiptId} count={receipt.lines.length} onAdd={addLine} addTypedRef={addTypedRef} t={t} />

      {receipt.adjustments.length > 0 && <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('receipt.adjustments')}</h2>
        {receipt.adjustments.map((a) => (
          <div key={a.id} className="grid grid-cols-[1fr_7rem_auto] items-end gap-2">
            <CommitInput aria-label={t('receipt.adjustmentLabel')} value={a.label} maxLength={60} onCommit={(v, onRetrySaved) => edit((r) => void (r.adjustments.find((x) => x.id === a.id)!.label = v.trim() || a.label), onRetrySaved)} />
            <MoneyInput aria-label={t('line.amount')} value={a.amount} allowNull={false} onCommit={(v, onRetrySaved) => edit((r) => void (r.adjustments.find((x) => x.id === a.id)!.amount = v ?? 0), onRetrySaved)} />
            <IconButton icon="close" label={t('common.delete')} onClick={() => void edit((r) => void (r.adjustments = r.adjustments.filter((x) => x.id !== a.id)))} />
          </div>
        ))}
      </Card>}
      <Button variant="ghost" className="self-center" onClick={() => void edit((r) => void r.adjustments.push({ id: newId(), label: t('receipt.adjustments'), amount: 0, assignment: null }))}>
        <Icon name="plus" size={16} />
        {t('receipt.addAdjustment')}
      </Button>

      <div id="fix-payer" className="scroll-mt-20">
      <PaymentEditor
        session={session}
        receipt={receipt}
        onChange={(p, confirmed, onRetrySaved) =>
          edit((r) => {
            // A payment the user did not choose (a mode switch over a suggested or derived payer) stays to be confirmed.
            const wasConfirmed = !!r.payment && !r.paymentAuto;
            const next = typeof p === 'function' ? p(r.payment) : p;
            r.payment = next;
            r.paymentAuto = next !== null && !confirmed && !(wasConfirmed && next.kind === 'split');
          }, onRetrySaved)
        }
      />
      </div>

      {/* Confirms the receipt (when it can be) and goes on to the trip's next step. */}
      <Button variant="primary" size="lg" disabled={!canConfirm} onClick={() => void confirmAndGo()}>
        <Icon name="check" size={16} />
        {goLabel}
      </Button>
      {!canConfirm && !isBlank(receipt) && <p className="px-1 text-[13px] text-secondary">{t('receipt.reviewBlocked')}</p>}
      {receipt.reviewed && <Button onClick={() => void edit((r) => void (r.reviewed = false))}>{t('receipt.reopen')}</Button>}
      <Button variant="danger" onClick={() => void removeReceipt()}>
        {t('common.delete')}
      </Button>
    </Page>
  );
}

/** Names typed on a receipt's page and left without an amount, there again on coming back. */
const unfinished = new Map<string, string>();

/**
 * A line typed in one go: name, Enter, amount, Enter, and the next. A name alone never makes a line: it leads to the
 * amount (the name may be missing, to be filled in on the line).
 * `addTypedRef`: adds an amount typed but not entered, before the page goes on; false when it was not saved, or when there
 * is only a name or an amount that cannot be read (asked for then). Leaving the page adds an amount too. (Not leaving the
 * inputs, as elsewhere: the new row would move the button being pressed from under the pointer.)
 */
function AddLine({ receiptId, count, onAdd, addTypedRef, t }: { receiptId: string; count: number; onAdd: (line: ReceiptLine) => Promise<boolean>; addTypedRef: RefObject<() => Promise<boolean>>; t: T }) {
  const [name, setName] = useState(() => unfinished.get(receiptId) ?? '');
  const [text, setText] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);
  const amount = parseMoney(text);
  const bad = text.trim() !== '' && amount === null;
  // Each line added pushes this form down: while it is being typed in, keep it above the keyboard (which only the
  // visual viewport knows about on an iPhone).
  useEffect(() => {
    const el = form.current;
    if (!el?.contains(document.activeElement)) return;
    const view = window.visualViewport;
    const hidden = el.getBoundingClientRect().bottom + 16 - (view ? view.offsetTop + view.height : window.innerHeight);
    if (hidden > 0) window.scrollBy(0, hidden);
  }, [count]);
  const add = () => {
    setName('');
    setText('');
    return onAdd(newLine({ kind: amount !== null && amount < 0 ? 'discount' : 'item', description: name.trim(), amount }));
  };
  useEffect(() => {
    addTypedRef.current = async () => {
      if (amount !== null) return add();
      if (!name.trim() && !bad) return true;
      second.current?.focus();
      return false;
    };
    unfinished.set(receiptId, amount === null ? name : '');
  });
  useEffect(() => () => void addTypedRef.current(), [addTypedRef]);
  return (
    <form
      ref={form}
      id="add-line"
      aria-label={t('receipt.addLine')}
      className="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-end gap-2 rounded-card bg-card p-3 ring-1 ring-line"
      onSubmit={(e) => {
        e.preventDefault();
        if (amount === null) return second.current?.focus(); // missing, or not a number
        first.current?.focus(); // phones keep the keyboard up for the next line
        void add();
      }}
    >
      <Field label={t('line.description')}>{(id) => <input ref={first} id={id} className={inputClass} value={name} maxLength={200} autoComplete="off" autoCorrect="off" enterKeyHint="next" onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label={t('line.amount')}>
        {(id) => <input ref={second} id={id} className={`${inputClass} text-right tabular-nums ${bad ? 'border-danger-edge bg-danger-soft' : ''}`} inputMode="decimal" enterKeyHint="done" aria-invalid={bad} value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} />}
      </Field>
      <IconButton type="submit" icon="plus" variant="secondary" small label={t('receipt.addLine')} disabled={!name.trim() && !text.trim()} />
    </form>
  );
}

/** Settle a line on one of its readings; the one it replaces stays on offer. */
function takeReading(l: ReceiptLine, amount: number) {
  if (amount !== l.amount) {
    l.review.alternatives = [l.amount, ...l.review.alternatives.filter((a) => a !== amount)].filter((a): a is number => a !== null);
    l.amount = amount;
  }
  l.review.confirmed = true;
}

function ReconcileBanner({ receipt, t }: { receipt: Receipt; t: T }) {
  const st = receiptStatus(receipt);
  const tone = st.state === 'matched' ? 'bg-accent-soft ring-accent-line' : st.state === 'unverified' ? 'bg-warn-soft ring-warn-line' : 'bg-danger-soft ring-danger-line';
  return (
    <div className={`flex flex-col gap-1 rounded-control p-3 text-sm ring-1 ${tone}`} role="status">
      <div className="flex items-center justify-between">
        <StatusBadge status={st} reviewed={receipt.reviewed} t={t} />
        <span className="tabular-nums">
          {t('receipt.computed')} {st.computedTotal === null ? '?' : formatMoney(st.computedTotal)}
        </span>
      </div>
      {/* A receipt that comes to nothing at all: the splash's tagline, let down. */}
      {st.computedTotal === 0 && receipt.lines.length > 0 && <div className="text-xs italic text-secondary">{t('receipt.zeroJoke')}</div>}
      {/* Exactly NT$69.00: a tiny footnote, nothing more. */}
      {st.computedTotal === 6900 && <div className="text-right text-[11px] text-muted">{t('receipt.nice')}</div>}
      {st.difference !== null && st.difference !== 0 && (
        <div className="text-right font-semibold tabular-nums text-danger-strong">
          {t('receipt.difference')} {formatMoney(st.difference, { sign: true })}
        </div>
      )}
      {/* Each independent reading of the total, with its value: agreeing ones in green. */}
      {receipt.totalEvidence.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {receipt.totalEvidence.map((e, i) => (
            <Badge key={`${e.source}-${i}`} tone={e.value === receipt.printedTotal ? 'green' : 'amber'}>
              {t(`receipt.evidence.${e.source}`)} {formatMoney(e.value)}
            </Badge>
          ))}
        </div>
      )}
      {receipt.checks.map((c) => (
        <div key={c.name} className={`text-xs ${c.printed === c.found ? 'text-secondary' : 'text-danger-strong'}`}>
          <Icon name={c.printed === c.found ? 'check' : 'close'} size={12} />{' '}
          {t(`receipt.check.${c.name}`, { printed: c.printed, found: c.found })}
        </div>
      ))}
      {receipt.warnings.length > 0 && (
        <details className="text-xs text-secondary">
          <summary>{t('receipt.warnings')}</summary>
          <ul className="list-disc pl-4">
            {receipt.warnings.map((w, i) => (
              <li key={i}>{typeof w === 'string' ? w : t(`scan.${w.key}`, w.vars)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

type PriceChangeInfo = { previous: PriceRecord; change: number };

function LineRow({ line, receipt, items, price, open, onToggle, editLine, canMove, onMove, onDelete, t }: {
  line: ReceiptLine;
  receipt: Receipt;
  items: ReceiptLine[];
  /** The unit price differs from the last trip's. */
  price?: PriceChangeInfo;
  open: boolean;
  onToggle: () => void;
  editLine: (recipe: (l: ReceiptLine) => void, onRetrySaved?: () => void) => Promise<boolean>;
  canMove: boolean; // reordering only makes sense in receipt order, not the flagged-first view
  onMove: (dir: -1 | 1) => void;
  onDelete: () => void;
  t: T;
}) {
  const needsCheck = line.review.flagged && !line.review.confirmed;
  const linked = line.appliesTo ? items.find((i) => i.id === line.appliesTo) : null;
  const photoId = line.source ? receipt.photos[line.source.photoIndex]?.photoId : undefined;
  return (
    <Card tone={line.kind !== 'item' ? 'inset' : 'plain'} highlight={needsCheck ? 'warn' : undefined} compact>
      <div className="flex items-center gap-2">
      <button className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left" onClick={onToggle} aria-expanded={open}>
        <div className="min-w-0 flex-1">
          <div className="truncate">
            {line.kind !== 'item' && <span className="mr-1 text-muted">↳</span>}
            {line.description || '—'}
          </div>
          <div className="flex flex-wrap items-center gap-1 text-[13px] text-secondary">
            {line.kind !== 'item' && <Badge>{t(`line.kind.${line.kind}`)}</Badge>}
            {line.sku && <span>#{line.sku}</span>}
            {line.quantity !== null && line.quantity !== 1 && line.unitPrice !== null && (
              <span>
                {line.quantity} × {formatMoney(line.unitPrice)}
              </span>
            )}
            {linked && <span>→ {linked.description}</span>}
            {needsCheck && <Badge tone="amber">{t('line.flagged')}</Badge>}
            {line.review.issues.includes('name_from_memory') && <Badge tone="teal">{t('line.fromMemory')}</Badge>}
            {price && (
              <Badge tone={price.change > 0 ? 'amber' : 'green'}>
                {t(price.change > 0 ? 'line.priceUp' : 'line.priceDown', { amount: formatMoney(Math.abs(price.change)), date: price.previous.date.slice(5).replace('-', '/'), price: formatMoney(price.previous.unitPrice) })}
              </Badge>
            )}
          </div>
        </div>
        <span className={`tabular-nums ${line.amount === null ? 'text-danger' : line.amount < 0 ? 'text-positive' : ''}`}>{line.amount === null ? t('line.unknownAmount') : formatMoney(line.amount)}</span>
      </button>
      {/* Confirm without expanding when the reading looks right. */}
      {needsCheck && !open && line.amount !== null && (
        <Button variant="secondary" size="narrow" className="shrink-0" aria-label={`${t('line.confirm')}: ${line.description}`} onClick={() => editLine((l) => void (l.review.confirmed = true))}>
          <Icon name="check" size={16} />
        </Button>
      )}
      </div>

      {open && (
        <div className="mt-3 flex flex-col gap-3 border-t border-line-soft pt-3">
          {photoId && line.source?.bbox && <LineCrop photoId={photoId} bbox={line.source.bbox} />}
          {needsCheck && line.review.alternatives.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>{t('line.alternatives')}</span>
              {line.review.alternatives.map((alt) => (
                <Button
                  key={alt}
                  onClick={() =>
                    editLine((l) => takeReading(l, alt))
                  }
                >
                  {formatMoney(alt)}
                </Button>
              ))}
            </div>
          )}
          {/* The amount (most often what needs fixing) right under the printed line. */}
          <div className="grid grid-cols-3 gap-2">
            <div id={`fix-amount:${line.id}`}>
            <Field label={t('line.amount')}>
              {(fid) => (
                <MoneyInput
                  id={fid}
                  value={line.amount}
                  onCommit={(v, onRetrySaved) =>
                    editLine((l) => {
                      l.amount = v === null ? null : l.kind === 'item' ? v : -Math.abs(v);
                      if (l.review.flagged) l.review.confirmed = true;
                    }, onRetrySaved)
                  }
                />
              )}
            </Field>
            </div>
            <Field label={t('line.qty')}>
              {(fid) => <CommitInput id={fid} value={line.quantity?.toString() ?? ''} inputMode="numeric" onCommit={(v, onRetrySaved) => {
                const text = v.normalize('NFKC').trim(); // "２" from a Chinese keyboard
                if (/^\d*$/.test(text)) return editLine((l) => void (l.quantity = text ? Number(text) : null), onRetrySaved);
              }} />}
            </Field>
            <Field label={t('line.unit')}>{(fid) => <MoneyInput id={fid} value={line.unitPrice} onCommit={(v, onRetrySaved) => editLine((l) => void (l.unitPrice = v), onRetrySaved)} />}</Field>
          </div>
          <Field label={t('line.description')}>
            {(fid) => (
              <CommitInput
                id={fid}
                value={line.description}
                maxLength={200}
                onCommit={(v, onRetrySaved) => {
                  if (line.sku && line.kind === 'item') void rememberSkuName(db, line.sku, v);
                  return editLine((l) => {
                    l.description = v.trim();
                    l.review.issues = l.review.issues.filter((i) => i !== 'name_from_memory' && !isRest(i)); // now an item of its own
                  }, onRetrySaved);
                }}
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('line.sku')}>{(fid) => <CommitInput id={fid} value={line.sku ?? ''} inputMode="numeric" maxLength={20} onCommit={(v, onRetrySaved) => editLine((l) => void (l.sku = v.trim() || null), onRetrySaved)} />}</Field>
            <Field label={t('line.kind')}>
              {(fid) => (
                <Select
                  id={fid}
                  value={line.kind}
                  onChange={(k: LineKind) =>
                    editLine((l) => {
                      l.kind = k;
                      // Credits are negative, items positive.
                      if (l.amount !== null) l.amount = k === 'item' ? Math.abs(l.amount) : -Math.abs(l.amount);
                      if (k === 'item') l.appliesTo = null;
                    })
                  }
                  options={(['item', 'coupon', 'void', 'discount'] as const).map((k) => ({ value: k, label: t(`line.kind.${k}`) }))}
                />
              )}
            </Field>
          </div>
          {line.kind !== 'item' && (
            <Field label={t('line.appliesTo')}>
              {(fid) => (
                <Select
                  id={fid}
                  value={line.appliesTo ?? ''}
                  onChange={(v) => editLine((l) => void (l.appliesTo = v || null))}
                  options={[{ value: '', label: t('line.unlinked') }, ...items.map((i) => ({ value: i.id, label: `${i.description || '—'} ${i.amount === null ? '' : formatMoney(i.amount)}` }))]}
                />
              )}
            </Field>
          )}
          <div className="flex flex-wrap gap-2">
            {needsCheck && (
              <Button id={`fix-flag:${line.id}`} variant="primary" onClick={() => editLine((l) => void (l.review.confirmed = true))} disabled={line.amount === null}>
                <Icon name="check" size={16} />
                {t('line.confirm')}
              </Button>
            )}
            {canMove && (
              <>
                <IconButton icon="up" variant="secondary" label={t('capture.moveUp')} onClick={() => onMove(-1)} />
                <IconButton icon="down" variant="secondary" label={t('capture.moveDown')} onClick={() => onMove(1)} />
              </>
            )}
            <Button variant="danger" onClick={onDelete}>
              {t('common.delete')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** The flagged line to check now: the photo slice, then each reading as a big button (tap = that amount, confirmed). */
function FocusCheck({ line, receipt, title, suspect, onPick, onEdit, t }: {
  line: ReceiptLine;
  receipt: Receipt;
  title: string;
  /** A reading that closes the difference to the printed total exactly. */
  suspect: number | null;
  onPick: (amount: number) => void;
  onEdit: () => void;
  t: T;
}) {
  const photoId = line.source ? receipt.photos[line.source.photoIndex]?.photoId : undefined;
  const readings = [line.amount, ...line.review.alternatives].filter((a, i, all): a is number => a !== null && all.indexOf(a) === i);
  return (
    <Card highlight="warn" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2" role="status">
        <span className="text-sm font-semibold text-warn-deep">{title}</span>
        <Button variant="ghost" size="sm" onClick={onEdit}>
          {t('common.edit')}
        </Button>
      </div>
      <div className="min-w-0">
        <div className="truncate font-semibold">{line.description || '—'}</div>
        {line.sku && <div className="text-[13px] text-secondary">#{line.sku}</div>}
      </div>
      {photoId && line.source?.bbox && <LineCrop photoId={photoId} bbox={line.source.bbox} />}
      {(readings.length > 1 || line.amount === null) && <p className="text-sm text-secondary">{t('receipt.alternativesHelp')}</p>}
      <div className={`grid gap-2 ${readings.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {readings.map((amount) => {
          const closes = amount === suspect;
          return (
            <button
              key={amount}
              type="button"
              onClick={() => onPick(amount)}
              className={`flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-control px-2 ring-2 focus-visible:outline-2 focus-visible:outline-focus ${closes ? 'bg-accent-soft text-accent-deep ring-accent' : 'bg-card ring-line-strong'}`}
            >
              <span className="text-xl font-bold tabular-nums">{formatMoney(amount)}</span>
              <span className="text-xs font-medium">{closes ? t('receipt.closesGap') : amount === line.amount ? (readings.length > 1 ? t('receipt.asRead') : t('line.confirm')) : t('line.alternatives').replace(/[：:]$/, '')}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
