import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { splitHistory, suggestFor, type Suggestion } from '../../core/learn.ts';
import { db } from '../../storage/db.ts';
import { returnedLines } from '../../core/returns.ts';
import { useReturnsOf } from '../session/Returns.tsx';
import { allocate, allocationMembers, allocationRatios, validateAllocation } from '../../core/allocation.ts';
import { customEditorValues, describeAllocation, clearsCustomSplit, hasEveryone, percentToShares, sharesFromInput, sharesToPercent, toggleEveryone, toggleMember } from '../../core/allocationEdit.ts';
import { formatMoney } from '../../core/money.ts';
import { chargeables, computeOwed, type Chargeable } from '../../core/session.ts';
import { toNumber } from '../../core/rational.ts';
import type { Allocation, Member, Money, Session } from '../../core/types.ts';
import { mutateSession, useSession } from '../../app/data.ts';
import { useLang, useT, type T } from '../../app/i18n.ts';
import { evenSplit, pickQuip, rememberQuip } from '../../app/evenSplit.ts';
import { useFixFocus } from '../../app/fixFocus.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Badge, Button, Card, confirmDialog, Icon, MemberChip, MoneyInput, type ChipShare, Sheet, toast, useHeight } from '../../components/ui.tsx';
import { receiptTitle, MissingSession, useSessionTrail } from '../common.tsx';
import { readPref, writePref } from '../../app/localPrefs.ts';

type AssignMode = 'line' | 'person';

type Filter = 'all' | 'unassigned' | string; // or a member id

/**
 * A line nobody has picked yet that still costs something. One rule for the filter, the progress bar, the folded
 * count and "rest to": a line with an unknown amount is open too (it can be assigned before its price is read).
 */
const isUnpicked = (c: Chargeable) => c.origin !== 'manual' && c.net !== 0;

/** Set an assignment from the latest saved state (`next` receives the current manual allocation). */
function setAssignment(s: Session, c: Chargeable, next: Allocation | null | ((current: Allocation | null) => Allocation | null)) {
  const r = s.receipts.find((x) => x.id === c.receiptId);
  const target = r?.lines.find((l) => l.id === c.id) ?? r?.adjustments.find((a) => a.id === c.id);
  if (!target) return;
  const allocation = typeof next === 'function' ? next(target.assignment?.allocation ?? null) : next;
  target.assignment = allocation ? { allocation, origin: 'manual' } : null;
}

export function AssignPage({ id, target }: { id: string; target?: string }) {
  const t = useT();
  const session = useSession(id);
  const trail = useSessionTrail(session, t);
  const [filter, setFilter] = useState<Filter>('all');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMembers, setBulkMembers] = useState<string[]>([]);
  const [custom, setCustom] = useState<Chargeable | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set()); // receipt ids folded away
  const [barRef, barHeight] = useHeight<HTMLDivElement>(144);
  // By line (tap members on each line) or by person (pick someone, then tap their lines). Remembered on this device.
  const [mode, setModeState] = useState<AssignMode>(() => (!target && readPref('assignMode') === 'person' ? 'person' : 'line'));
  const setMode = (m: AssignMode) => {
    writePref('assignMode', m);
    setModeState(m);
    setSelecting(false);
    setSelected(new Set());
  };
  const [brushPick, setBrush] = useState<string | null>(null);
  // The other sessions, for splits from earlier trips (suggested, never applied on their own). Queried around this
  // session's key, so taps here (saves to this session) do not read the whole history again.
  const others = useLiveQuery(() => db.sessions.where('id').notEqual(id).toArray(), [id]);
  const history = useMemo(() => (others && session ? splitHistory(others, session) : new Map()), [others, session?.id, session?.date, session?.createdAt]); // eslint-disable-line react-hooks/exhaustive-deps -- only the day matters
  const returns = useReturnsOf(id);
  useFixFocus(target, Boolean(session));
  if (session === null) return <MissingSession t={t} />;
  if (!session) return null;
  // Lines refunded later (a return of this session): marked, never changed here.
  const returned = returnedLines(session, returns ?? []);
  const brush = session.members.find((m) => m.personId === brushPick) ?? session.members[0];
  const order = session.members.map((m) => m.personId);
  const assign = (c: Chargeable, a: Allocation | null | ((current: Allocation | null) => Allocation | null)) => void mutateSession(id, (s) => setAssignment(s, c, a));

  /** 全: everyone, or nobody when everyone is on already. Clearing a custom split loses its numbers, so that asks first. */
  const tapAll = async (c: Chargeable) => {
    if (c.origin === 'manual' && clearsCustomSplit(c.allocation, order) && !(await confirmDialog(t('assign.clearCustom'), true))) return;
    assign(c, (current) => toggleEveryone(current, order));
  };

  const all = session.receipts.map((r, i) => ({ r, i, cs: chargeables(r, session.defaultMemberId) }));
  // How each still-open item was split last time (when everyone in that split is here), and accepting them.
  const suggestionOf = (c: Chargeable): Suggestion | null => {
    if (c.origin === 'manual' || c.net === 0) return null;
    const r = session.receipts.find((x) => x.id === c.receiptId);
    const line = r?.lines.find((l) => l.id === c.id);
    return r && line?.kind === 'item' ? suggestFor(history, line, r.merchant, order) : null;
  };
  const suggestions = new Map(all.flatMap(({ cs }) => cs.flatMap((c) => {
    const sg = suggestionOf(c);
    return sg ? [[c.id, { c, sg }] as const] : [];
  })));
  const acceptSuggestions = (ids: string[]) => {
    void mutateSession(id, (s) => {
      for (const cid of ids) {
        const hit = suggestions.get(cid);
        if (hit) setAssignment(s, hit.c, hit.sg.allocation);
      }
    });
    if (ids.length > 1) toast(t('assign.suggest.applied', { n: ids.length }));
  };
  const visible = (c: Chargeable) =>
    filter === 'all' ? true : filter === 'unassigned' ? isUnpicked(c) : !!c.allocation && allocationMembers(c.allocation).includes(filter);

  // Live totals while assigning (exact shares, shown to the dollar), and what is still open.
  const owed = computeOwed(session).total;
  const open = all.flatMap(({ cs }) => cs).filter(isUnpicked);
  const openTotal = open.reduce((sum, c) => sum + (c.net ?? 0), 0);
  const toCheck = session.receipts.flatMap((r) => r.lines.filter((l) => l.review.flagged && !l.review.confirmed).map(() => r.id));
  // Progress: lines that cost something (voided ones don't), and how many someone has picked (the rest are `open`).
  const countable = all.flatMap(({ cs }) => cs).filter((c) => c.net !== 0);
  const done = countable.length - open.length;
  const progress = t('assign.progress', { done, total: countable.length });

  /**
   * By person: put the picked person on the line, or take them off. A custom split (1 : 2, fixed + rest) would lose its
   * numbers to a plain equal split, and a row is an easy thing to brush while scrolling, so that asks first.
   */
  const tapBrush = async (c: Chargeable, memberId: string) => {
    const custom = c.origin === 'manual' && (c.allocation?.kind === 'shares' || c.allocation?.kind === 'fixed');
    if (custom && !(await confirmDialog(t('assign.replaceCustom'), true))) return;
    assign(c, (current) => toggleMember(current, memberId, order));
  };

  /** Give every line nobody picked yet (including default-member lines) to one person. */
  const restTo = (memberId: string, name: string) => {
    const ids = new Set(open.map((c) => c.id));
    void mutateSession(id, (s) => {
      for (const { cs } of all) for (const c of cs) if (ids.has(c.id)) setAssignment(s, c, { kind: 'sole', memberId });
    });
    toast(t('assign.restDone', { n: ids.size, name }));
  };

  /** Start over: every line and adjustment back to unassigned (a default member's lines fall back to them again). */
  const assignedCount = all.flatMap(({ cs }) => cs).filter((c) => c.origin === 'manual').length;
  const resetAll = async () => {
    if (!(await confirmDialog(t('assign.resetConfirm', { n: assignedCount }), true))) return;
    const ok = await mutateSession(id, (s) => {
      for (const r of s.receipts) for (const x of [...r.lines, ...r.adjustments]) x.assignment = null;
    });
    if (ok) toast(t('assign.resetDone', { n: assignedCount }));
  };

  const applyBulk = () => {
    const a = bulkMembers.length === 0 ? null : bulkMembers.length === 1 ? ({ kind: 'sole', memberId: bulkMembers[0]! } as const) : ({ kind: 'equal', memberIds: order.filter((m) => bulkMembers.includes(m)) } as const);
    void mutateSession(id, (s) => {
      for (const { cs } of all) for (const c of cs) if (selected.has(c.id)) setAssignment(s, c, a);
    });
    setSelected(new Set());
    setBulkMembers([]);
    setSelecting(false);
  };

  return (
    <Page
      title={t('assign.title')}
      trail={trail}
      actions={
        mode === 'line' && (
          <Button variant={selecting ? 'primary' : 'ghost'} onClick={() => (setSelecting(!selecting), setSelected(new Set()))}>
            {t('assign.selectMode')}
          </Button>
        )
      }
    >
      <div role="tablist" aria-label={t('assign.mode')} className="grid grid-cols-2 gap-1 rounded-control bg-subtle p-1">
        {(['line', 'person'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={`min-h-10 rounded-[0.75rem] text-sm focus-visible:outline-2 focus-visible:outline-focus ${mode === m ? 'bg-card font-semibold text-ink shadow-sm' : 'font-medium text-secondary'}`}
          >
            {t(`assign.mode.${m}`)}
          </button>
        ))}
      </div>
      {countable.length > 0 && (
        <Card className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-lg font-semibold tabular-nums">{progress}</span>
            <span className="flex items-center gap-2">
              {done === countable.length && <span className="text-sm font-medium text-positive">{t('assign.allDone')}</span>}
              {assignedCount > 0 && (
                <Button variant="ghost" size="sm" onClick={() => void resetAll()}>
                  <Icon name="undo" size={14} />
                  {t('assign.reset')}
                </Button>
              )}
            </span>
          </div>
          <div role="progressbar" aria-label={progress} aria-valuemin={0} aria-valuemax={countable.length} aria-valuenow={done} className="h-2.5 overflow-hidden rounded-full bg-subtle">
            <div className={`h-full rounded-full transition-[width] duration-300 ${done === countable.length ? 'bg-positive' : 'bg-accent'}`} style={{ width: `${(done / countable.length) * 100}%` }} />
          </div>
        </Card>
      )}
      {toCheck.length > 0 && (
        <button className="flex items-center gap-2 rounded-control bg-warn-soft p-3 text-left text-sm text-warn-deep ring-1 ring-warn-line" onClick={() => navigate({ name: 'receipt', id, receiptId: toCheck[0]! })}>
          <Icon name="warning" size={16} />
          <span className="flex-1">{t('assign.toCheck', { n: toCheck.length })}</span>
          <Icon name="next" size={14} />
        </button>
      )}
      {suggestions.size > 0 && !selecting && (
        <div className="flex items-center gap-2 rounded-control bg-accent-soft p-3 text-sm text-accent-deep ring-1 ring-accent-line">
          <Icon name="history" size={16} />
          <span className="flex-1">{t('assign.suggest.banner', { n: suggestions.size })}</span>
          <Button variant="primary" size="sm" pill onClick={() => acceptSuggestions([...suggestions.keys()])}>
            {t('assign.suggest.applyAll')}
          </Button>
        </div>
      )}
      {mode === 'person' && brush && (
        <>
          {/* Pick who the taps are for; each shows what they owe so far. */}
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(session.members.length, 4)}, minmax(0, 1fr))` }} role="radiogroup" aria-label={t('assign.mode.person')}>
            {session.members.map((m) => {
              const on = m.personId === brush.personId;
              return (
                <button
                  key={m.personId}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={m.name}
                  onClick={() => setBrush(m.personId)}
                  className={`flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-card p-2 focus-visible:outline-2 focus-visible:outline-focus ${on ? 'ring-[3px]' : 'bg-card ring-1 ring-line'}`}
                  style={on ? { backgroundColor: `color-mix(in srgb, ${m.color} 14%, var(--color-card))`, ['--tw-ring-color' as string]: m.color } : undefined}
                >
                  <MemberChip member={m} active />
                  <span className="text-xs font-semibold tabular-nums text-label">{formatMoney(Math.round(toNumber(owed.get(m.personId) ?? { n: 0n, d: 1n }) / 100) * 100)}</span>
                </button>
              );
            })}
          </div>
          <p className="rounded-control px-3 py-2 text-sm font-medium" style={{ backgroundColor: `color-mix(in srgb, ${brush.color} 12%, var(--color-card))` }}>
            {t('assign.brushHint', { name: brush.name })}
          </p>
        </>
      )}
      <div className="flex gap-2 overflow-x-auto pb-1" role="tablist">
        {(['all', 'unassigned'] as const).map((f) => (
          <Button key={f} role="tab" aria-selected={filter === f} variant={filter === f ? 'primary' : 'secondary'} onClick={() => setFilter(f)}>
            {t(`assign.filter.${f}`)}
          </Button>
        ))}
        {session.members.map((m) => (
          <MemberChip key={m.personId} member={m} active={filter === m.personId} onClick={() => setFilter(filter === m.personId ? 'all' : m.personId)} />
        ))}
      </div>

      {all.map(({ r, i, cs }) => {
        const isOpen = !collapsed.has(r.id);
        const todo = cs.filter(isUnpicked).length;
        return (
          <section key={r.id} className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-muted">
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-2 rounded-control px-1 text-left focus-visible:outline-2 focus-visible:outline-focus"
                aria-expanded={isOpen}
                aria-controls={`receipt-${r.id}`}
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(r.id)) next.delete(r.id);
                    else next.add(r.id);
                    return next;
                  })
                }
              >
                <Icon name="expand" size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                <span className="flex-1">{receiptTitle(r, i, t)}</span>
                {!isOpen && todo > 0 ? <Badge tone="amber">{t('assign.unassigned')} {todo}</Badge> : <span className="text-xs font-normal">{t('receipt.lines', { n: cs.length })}</span>}
              </button>
            </h2>
            <div id={`receipt-${r.id}`} hidden={!isOpen} className="flex flex-col gap-2">
              {mode === 'person' && brush ? (
                <ul className="flex flex-col overflow-hidden rounded-card bg-card shadow-sm ring-1 ring-line">
                  {cs.filter(visible).map((c) => (
                    <BrushRow key={c.id} c={c} session={session} brush={brush} t={t} suggestion={suggestions.get(c.id)?.sg} onTap={() => void tapBrush(c, brush.personId)} />
                  ))}
                </ul>
              ) : cs.filter(visible).map((c) => (
                <ChargeRow
                  key={c.id}
                  c={c}
                  session={session}
                  t={t}
                  suggestion={suggestions.get(c.id)?.sg}
                  returned={returned.get(c.id)}
                  onAccept={() => acceptSuggestions([c.id])}
                  selecting={selecting}
                  selected={selected.has(c.id)}
                  onSelect={() => {
                    const next = new Set(selected);
                    if (next.has(c.id)) next.delete(c.id);
                    else next.add(c.id);
                    setSelected(next);
                  }}
                  onToggle={(m) => assign(c, (current) => toggleMember(current, m, order))}
                  onAll={() => void tapAll(c)}
                  onCustom={() => setCustom(c)}
                />
              ))}
            </div>
          </section>
        );
      })}

      {!selecting && (
        <>
          {/* Room for the bar, whatever its height (many members, large text), so the last line can scroll above it. */}
          <div style={{ height: barHeight }} aria-hidden />
          {/* A floating panel: the outer box only places it (and lets taps through around it). */}
          <div ref={barRef} className="pointer-events-none fixed inset-x-0 bottom-0 z-10 mx-auto max-w-lg px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="pointer-events-auto flex flex-col gap-2 rounded-card bg-card/95 p-3 shadow-lg ring-1 ring-line backdrop-blur">
            {/* One line each, scrolling sideways with many members, so the bar stays short. */}
            {mode === 'line' && <div className="-mx-3 flex items-center gap-x-3 overflow-x-auto whitespace-nowrap px-3 text-sm tabular-nums" aria-live="polite">
              {/* First, so it is never scrolled out of sight. */}
              {openTotal !== 0 && <span className="font-medium text-warn-strong">{t('assign.unassigned')} {formatMoney(openTotal)}</span>}
              {session.members.map((m) => (
                <span key={m.personId} className="inline-flex items-center gap-1">
                  <MemberChip member={m} size="sm" active /> {formatMoney(Math.round(toNumber(owed.get(m.personId) ?? { n: 0n, d: 1n }) / 100) * 100)}
                </span>
              ))}
            </div>}
            <div className="flex items-center gap-2">
              {open.length > 0 && mode === 'person' && brush ? (
                <Button variant="secondary" pill className="min-w-0 flex-1" onClick={() => restTo(brush.personId, brush.name)}>
                  {t('assign.restToName', { n: open.length, name: brush.name })}
                </Button>
              ) : open.length > 0 ? (
                <>
                  <span className="shrink-0 text-sm text-secondary">{t('assign.restTo')}</span>
                  <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto py-0.5">
                    {session.members.map((m) => (
                      <MemberChip key={m.personId} member={m} onClick={() => restTo(m.personId, m.name)} />
                    ))}
                  </div>
                </>
              ) : (
                <span className="flex-1" />
              )}
              <Button variant="primary" pill className="ml-auto shrink-0" onClick={() => navigate({ name: 'settle', id })}>
                {t('assign.toSettle')}
                <Icon name="next" size={14} />
              </Button>
            </div>
          </div>
          </div>
        </>
      )}

      {selecting && selected.size > 0 && (
        <div className="sticky bottom-0 flex flex-col gap-2 rounded-card bg-card p-3 shadow-lg ring-1 ring-line">
          <div className="text-sm">
            {t('assign.selected', { n: selected.size })} · {t('assign.applyTo')}
          </div>
          <div className="flex flex-wrap gap-2">
            {session.members.map((m) => (
              <MemberChip key={m.personId} member={m} active={bulkMembers.includes(m.personId)} onClick={() => setBulkMembers(bulkMembers.includes(m.personId) ? bulkMembers.filter((x) => x !== m.personId) : [...bulkMembers, m.personId])} />
            ))}
            <Button variant="primary" onClick={applyBulk}>
              {t('common.apply')}
            </Button>
          </div>
        </div>
      )}

      {custom && <CustomSheet c={custom} session={session} t={t} onClose={() => setCustom(null)} onSave={(a) => (assign(custom, a), setCustom(null))} />}
    </Page>
  );
}

function ChargeRow({ c, session, t, suggestion, returned, onAccept, selecting, selected, onSelect, onToggle, onAll, onCustom }: {
  c: Chargeable;
  session: Session;
  t: T;
  /** How this item was split last time: its people get dashed chips, and the line under the name offers it. */
  suggestion?: Suggestion;
  /** Refunded later by a return (amount). */
  returned?: Money;
  onAccept: () => void;
  selecting: boolean;
  selected: boolean;
  onSelect: () => void;
  onToggle: (memberId: string) => void;
  onAll: () => void;
  onCustom: () => void;
}) {
  const allocation = c.origin === 'manual' ? c.allocation : null;
  const involved = new Set(allocation ? allocationMembers(allocation) : []);
  // Split (here, not on opening the page) so that it comes out even to the cent when it need not have: a line under it
  // says so for a moment, a different one each time.
  const lang = useLang((s) => s.lang);
  const splitKey = allocation ? JSON.stringify(allocation) : '';
  const lastSplit = useRef(splitKey);
  const [quip, setQuip] = useState<string | null>(null);
  useEffect(() => {
    if (lastSplit.current === splitKey) return;
    lastSplit.current = splitKey;
    const next = evenSplit(c.net, allocation) ? pickQuip(lang) : null;
    const show = window.setTimeout(() => {
      setQuip(next);
      if (next) rememberQuip(next);
    }, 0);
    const hide = next ? window.setTimeout(() => setQuip(null), 2600) : undefined;
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the split itself changes
  }, [splitKey]);
  // Each chip reads out that member's exact part of the line: 1/n for equal splits, a percentage for custom ones.
  // Any part under the whole line is drawn as a pie on the rim; the line under the name gives the exact amounts.
  const ids = session.members.map((m) => m.personId);
  const ratios = allocation && validateAllocation(allocation, c.net ?? 0, ids).length === 0 ? allocationRatios(allocation, c.net) : null;
  const equal = allocation?.kind === 'sole' || allocation?.kind === 'equal';
  const shareOf = (memberId: string): ChipShare | undefined => {
    const r = ratios?.get(memberId);
    if (!r) return undefined;
    const ratio = toNumber(r);
    return { ratio, label: equal ? `1/${involved.size}` : `${Math.round(ratio * 1000) / 10}%` };
  };
  const allIn = hasEveryone(allocation, ids);
  const credits = c.lineIds.length - 1;
  const voided = c.net === 0 && credits > 0;
  const custom = allocation && (allocation.kind === 'fixed' || allocation.kind === 'shares') ? describeAllocation(allocation, session.members) : null;
  // Row height never changes on tap: state is shown by chip fill, the row's tint and outline, the custom button and the
  // line under the name, which is always there.
  const unassigned = c.origin === 'unassigned' && !voided;
  // A line one person takes is tinted with their colour; an unassigned one is warm, with a dashed outline.
  const owner = allocation?.kind === 'sole' ? session.members.find((m) => m.personId === allocation.memberId) : undefined;
  const tint = owner ? { backgroundColor: `color-mix(in srgb, ${owner.color} 9%, var(--color-card))` } : undefined;
  const suggestedIds = new Set(suggestion ? allocationMembers(suggestion.allocation) : []);
  return (
    <Card
      compact
      tone={unassigned ? 'warn' : 'plain'}
      highlight={selected ? 'focus' : undefined}
      style={tint}
      className={`flex flex-col gap-2 ${unassigned ? 'outline-2 -outline-offset-2 outline-warn outline-dashed' : ''}`}
    >
      <div className="flex items-start gap-2">
        {selecting && <input type="checkbox" className="h-6 w-6" checked={selected} onChange={onSelect} aria-label={c.label} />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-medium">{c.label || '—'}</span>
            {returned !== undefined && <Badge tone="green">{t('return.returned', { amount: formatMoney(returned) })}</Badge>}
          </div>
          {quip ? (
            <span role="status" data-testid="even-split" className="block truncate text-xs font-semibold text-accent animate-rise motion-reduce:animate-none">
              {quip}
            </span>
          ) : suggestion && !selecting ? (
            <SuggestionText suggestion={suggestion} session={session} t={t} onAccept={onAccept} />
          ) : (
            <SplitText c={c} session={session} t={t} />
          )}
        </div>
        <span className="text-[15px] font-medium tabular-nums">{c.net === null ? '?' : formatMoney(c.net)}</span>
      </div>
      {!selecting && !voided && (
        <div id={`fix-assignment:${c.id}`} className="flex flex-wrap items-center gap-2">
          {session.members.map((m) => (
            <MemberChip key={m.personId} member={m} active={involved.has(m.personId)} share={shareOf(m.personId)} dashed={suggestion ? suggestedIds.has(m.personId) : c.origin === 'default' && session.defaultMemberId === m.personId} onClick={() => onToggle(m.personId)} />
          ))}
          {/* A toggle: pressed while everyone is on the line, and tapping it then clears the line. */}
          <button type="button" onClick={onAll} aria-pressed={allIn} aria-label={t('assign.everyone')} title={t('assign.everyone')} className={`h-11 min-w-11 rounded-full border-2 px-2 text-sm font-semibold ${allIn ? 'border-pressed bg-pressed text-on-fill' : 'border-line-strong bg-card text-secondary'}`}>
            {t('assign.everyoneShort')}
          </button>
          <button id={`fix-allocation:${c.id}`} type="button" onClick={onCustom} disabled={c.net === null} aria-label={t('assign.custom')} title={t('assign.custom')} className={`h-11 min-w-11 rounded-full border-2 px-2 text-sm font-semibold ${custom ? 'border-accent bg-accent text-on-fill' : 'border-line-strong bg-card text-secondary'} disabled:opacity-40`}>
            <Icon name="more" size={22} />
          </button>
        </div>
      )}
    </Card>
  );
}

/** A line in by-person mode: one tap puts the picked person on it, or takes them off. */
function BrushRow({ c, session, brush, t, suggestion, onTap }: { c: Chargeable; session: Session; brush: Member; t: T; suggestion?: Suggestion; onTap: () => void }) {
  const picked = c.origin === 'manual' && c.allocation ? allocationMembers(c.allocation) : [];
  const mine = picked.includes(brush.personId);
  const voided = c.net === 0 && c.lineIds.length > 1;
  const open = c.origin !== 'manual' && !voided;
  const tint = mine ? `color-mix(in srgb, ${brush.color} 12%, var(--color-card))` : open ? 'var(--color-warn-soft)' : undefined;
  return (
    <li className="border-b border-line-soft last:border-b-0">
      <button
        type="button"
        onClick={onTap}
        disabled={voided}
        aria-pressed={mine}
        className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:opacity-60"
        style={{ backgroundColor: tint }}
      >
        <span className="flex w-[4.75rem] shrink-0">
          {picked.length ? (
            picked.slice(0, 3).map((id) => {
              const m = session.members.find((x) => x.personId === id);
              return m ? (
                <span key={id} className="-mr-1.5 rounded-full ring-2 ring-card">
                  <MemberChip member={m} size="sm" active />
                </span>
              ) : null;
            })
          ) : (
            <span className="h-7 w-7 rounded-full border-2 border-dashed border-warn" aria-hidden />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-medium">{c.label || '—'}</span>
          {suggestion ? <SuggestionText suggestion={suggestion} session={session} t={t} /> : <SplitText c={c} session={session} t={t} />}
        </span>
        <span className="text-[15px] font-medium tabular-nums">{c.net === null ? '?' : formatMoney(c.net)}</span>
      </button>
    </li>
  );
}

/** How the item was split before, in place of the split line (same height). With `onAccept`, a button that applies it. */
function SuggestionText({ suggestion, session, t, onAccept }: { suggestion: Suggestion; session: Session; t: T; onAccept?: () => void }) {
  const a = suggestion.allocation;
  const ini = (id: string) => session.members.find((m) => m.personId === id)?.initials ?? '?';
  const who = a.kind === 'sole' ? (session.members.find((m) => m.personId === a.memberId)?.name ?? '?') : a.kind === 'equal' ? t('assign.suggest.equal', { names: a.memberIds.map(ini).join('·') }) : describeAllocation(a, session.members);
  const text = t('assign.suggest.line', { who, when: suggestion.times > 1 ? t('assign.suggest.times', { n: suggestion.times }) : t('assign.suggest.last') });
  if (!onAccept) return <span className="block truncate text-xs font-medium text-accent-deep">{text}</span>;
  return (
    <button type="button" onClick={onAccept} className="flex max-w-full items-center gap-1 text-left text-xs font-medium text-accent-deep focus-visible:outline-2 focus-visible:outline-focus">
      <span className="truncate">{text}</span>
      <span className="shrink-0 underline underline-offset-2">· {t('assign.suggest.apply')}</span>
    </button>
  );
}

/** Who pays what, under the line's name: always one line (so a tap never changes the row's height). */
function SplitText({ c, session, t }: { c: Chargeable; session: Session; t: T }) {
  const ids = session.members.map((m) => m.personId);
  const member = (id: string) => session.members.find((m) => m.personId === id);
  const a = c.allocation;
  const voided = c.net === 0 && c.lineIds.length > 1;
  let text: string;
  if (voided) text = t('assign.voided');
  else if (!a) text = t('assign.unassigned');
  else if (c.origin === 'default' && a.kind === 'sole') text = t('assign.meta.default', { name: member(a.memberId)?.name ?? '?' });
  else if (a.kind === 'sole') text = t('assign.meta.sole', { name: member(a.memberId)?.name ?? '?' });
  else if (a.kind === 'equal') {
    const each = c.net === null ? '?' : formatMoney(Math.round(c.net / a.memberIds.length));
    text = hasEveryone(a, ids) ? t('assign.meta.everyone', { amount: each }) : t('assign.meta.equal', { names: a.memberIds.map((id) => member(id)?.initials ?? '?').join('·'), amount: each });
  } else {
    // A custom split: its rule, then each person's amount (exact to the cent; rounding happens once, on Settle).
    const parts = c.net !== null && validateAllocation(a, c.net, ids).length === 0 ? [...allocate(c.net, a)].filter(([, v]) => v.n !== 0n).map(([id, v]) => `${member(id)?.initials ?? '?'} ${formatMoney(Math.round(toNumber(v)))}`) : [];
    text = [describeAllocation(a, session.members), ...parts].join(' · ');
  }
  return <span className={`block truncate text-xs ${!a && !voided ? 'font-medium text-warn-deep' : 'text-secondary'}`}>{text}</span>;
}

type Mode = 'shares' | 'percent' | 'fixed';

function CustomSheet({ c, session, t, onClose, onSave }: { c: Chargeable; session: Session; t: T; onClose: () => void; onSave: (a: Allocation) => void }) {
  const ids = session.members.map((m) => m.personId);
  // Reopening a custom split shows it as saved, ready to adjust.
  const [initial] = useState(() => customEditorValues(c.origin === 'manual' ? c.allocation : null));
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [weights, setWeights] = useState<Record<string, string>>(initial.weights);
  const [fixed, setFixed] = useState<Record<string, Money | null>>(initial.fixed);
  const [restIds, setRestIds] = useState<string[]>(initial.restIds);

  let allocation: Allocation | null = null;
  if (mode === 'shares') {
    allocation = sharesFromInput(ids.map((m) => ({ memberId: m, text: weights[m] ?? '' })));
  } else if (mode === 'percent') {
    allocation = percentToShares(ids.map((m) => ({ memberId: m, percent: Number(weights[m] || 0) })));
  } else {
    const f = ids.filter((m) => (fixed[m] ?? 0) > 0).map((m) => ({ memberId: m, amount: fixed[m]! }));
    // With nobody picked for the rest, fixed amounts that cover the line exactly need no one: the NT$0 rest goes to
    // those with amounts.
    const covered = c.net !== null && f.length > 0 && f.reduce((s, x) => s + x.amount, 0) === c.net;
    const rest = restIds.length ? ids.filter((m) => restIds.includes(m)) : covered ? f.map((x) => x.memberId) : [];
    if (rest.length) allocation = { kind: 'fixed', fixed: f, remainder: rest.length === 1 ? { kind: 'sole', memberId: rest[0]! } : { kind: 'equal', memberIds: rest } };
  }
  const errors = allocation && c.net !== null ? validateAllocation(allocation, c.net, ids) : [];
  // Live preview: each person's share in NT$ as typed, and what is still open.
  const preview = allocation && c.net !== null && errors.length === 0 ? allocate(c.net, allocation) : null;
  const shareOf = (m: string) => {
    const v = preview?.get(m);
    return v ? Math.round(toNumber(v)) : 0;
  };
  // Shares → percent keeps the split: 1 : 2 becomes 33.3 % / 66.7 %.
  const switchMode = (next: Mode) => {
    if (mode === 'shares' && next === 'percent') setWeights(sharesToPercent(weights));
    setMode(next);
  };
  const percentLeft = mode === 'percent' ? 100 - ids.reduce((s, m) => s + Number(weights[m] || 0), 0) : 0;
  const fixedLeft = mode === 'fixed' && c.net !== null ? c.net - ids.reduce((s, m) => s + (fixed[m] ?? 0), 0) : 0;

  return (
    <Sheet open onClose={onClose} title={`${t('assign.custom')} · ${c.label}`}>
      <div className="mb-3 flex gap-2" role="tablist">
        {(['shares', 'percent', 'fixed'] as const).map((m) => (
          <Button key={m} role="tab" aria-selected={mode === m} variant={mode === m ? 'primary' : 'secondary'} onClick={() => switchMode(m)}>
            {t(`assign.${m}`)}
          </Button>
        ))}
      </div>
      <p className="mb-2 text-xs text-muted">{mode === 'shares' ? t('assign.sharesHelp') : mode === 'percent' ? t('assign.percentHelp') : t('assign.fixedHelp')}</p>
      <div className="flex flex-col gap-2">
        {session.members.map((m) => (
          <div key={m.personId} className="grid grid-cols-[auto_1fr_5.5rem] items-center gap-3">
            <MemberChip member={m} active={mode === 'fixed' ? restIds.includes(m.personId) : Number(weights[m.personId] || 0) > 0} onClick={mode === 'fixed' ? () => setRestIds(restIds.includes(m.personId) ? restIds.filter((x) => x !== m.personId) : [...restIds, m.personId]) : undefined} />
            {mode === 'fixed' ? (
              <MoneyInput aria-label={m.name} value={fixed[m.personId] ?? null} onCommit={(v) => setFixed({ ...fixed, [m.personId]: v })} />
            ) : (
              <input
                aria-label={m.name}
                inputMode="decimal"
                className="min-h-11 rounded-control border border-line-strong px-3 text-right"
                value={weights[m.personId] ?? ''}
                onChange={(e) => setWeights({ ...weights, [m.personId]: e.target.value.normalize('NFKC').replace(/[^\d.]/g, '') })}
                placeholder={mode === 'percent' ? '%' : '0'}
              />
            )}
            <span className={`text-right text-sm tabular-nums ${shareOf(m.personId) ? 'text-label' : 'text-dim'}`} aria-label={t('assign.shareOf', { name: m.name })}>
              {preview ? formatMoney(shareOf(m.personId), { cents: shareOf(m.personId) % 100 !== 0 }) : '—'}
            </span>
          </div>
        ))}
      </div>
      {mode === 'percent' && percentLeft !== 0 && (
        <p className="mt-2 text-sm tabular-nums text-warn-strong" role="status">{t('assign.percentLeft', { n: Number(percentLeft.toFixed(1)) })}</p>
      )}
      {mode === 'fixed' && c.net !== null && (
        <p className={`mt-2 text-sm tabular-nums ${fixedLeft < 0 ? 'text-danger' : 'text-secondary'}`} role="status">
          {fixedLeft < 0 ? t('assign.fixedOver', { amount: formatMoney(-fixedLeft) }) : restIds.length ? t('assign.fixedRest', { amount: formatMoney(fixedLeft), n: restIds.length }) : fixedLeft === 0 ? t('assign.fixedCovered') : t('assign.fixedRestNone', { amount: formatMoney(fixedLeft) })}
        </p>
      )}
      {errors.length > 0 && !(mode === 'fixed' && fixedLeft < 0) && <p className="mt-2 text-sm text-danger">{t('assign.invalid', { message: errors.join('; ') })}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!allocation || errors.length > 0} onClick={() => allocation && onSave(allocation)}>
          {t('common.save')}
        </Button>
      </div>
    </Sheet>
  );
}
