import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { itemKey } from '../../core/items.ts';
import { sessionDay } from '../../core/factory.ts';
import { loadSplitHistory } from '../../storage/repo.ts';
import { suggestFor, suggestRule, type Suggestion } from '../../core/learn.ts';
import { itemRuleSchema } from '../../storage/schemas.ts';
import { db } from '../../storage/db.ts';
import { returnedLines } from '../../core/returns.ts';
import { useReturnsOf } from '../session/Returns.tsx';
import { allocate, allocationMembers, allocationRatios, validateAllocation } from '../../core/allocation.ts';
import { customEditorValues, describeAllocation, clearsCustomSplit, everyone, hasEveryone, percentToShares, quantityFromInput, sharesFromInput, sharesToPercent, toggleEveryone, toggleMember } from '../../core/allocationEdit.ts';
import { formatMoney } from '../../core/money.ts';
import { assignmentPreview } from '../../core/settle.ts';
import { chargeables, type Chargeable } from '../../core/session.ts';
import { toNumber } from '../../core/rational.ts';
import type { Allocation, Member, Money, Session } from '../../core/types.ts';
import { mutateSession, useSession } from '../../app/data.ts';
import { useLang, useT, type T } from '../../app/i18n.ts';
import { evenSplit, pickQuip, rememberQuip } from '../../app/evenSplit.ts';
import { bulkAssignments, setAssignment, undoAssignments, type AssignmentChange } from './bulkAssignments.ts';
import { useFixFocus } from '../../app/fixFocus.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Badge, Button, Card, confirmDialog, Icon, IconButton, Select, MemberChip, MoneyInput, type ChipShare, Sheet, toast, useHeight } from '../../components/ui.tsx';
import { receiptTitle, MissingSession, TripSteps, useSessionTrail } from '../common.tsx';
import { readPref, writePref } from '../../app/localPrefs.ts';

type AssignMode = 'line' | 'person';

type Filter = 'all' | 'unassigned' | 'auto' | `member:${string}`;

const unassigned = (c: Chargeable) => c.origin === 'unassigned' && c.net !== 0;

export function AssignPage({ id, target }: { id: string; target?: string }) {
  const t = useT();
  const session = useSession(id);
  const trail = useSessionTrail(session, t);
  const [panel, setPanel] = useState<'more' | 'totals' | 'rest' | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMembers, setBulkMembers] = useState<string[]>([]);
  const [lastBulk, setLastBulk] = useState<AssignmentChange[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const savingBulk = useRef(false);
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
  // How to split a line, until one has been split on this device (it stays until the page is left: no jump on that tap).
  const [showHint] = useState(() => readPref('assignHint') !== 'off');
  const day = session ? sessionDay(session) : '';
  const keys = new Set<string>();
  const skus = new Set<string>();
  for (const r of session?.receipts ?? []) {
    for (const line of r.lines) {
      if (line.kind !== 'item') continue;
      const sku = line.sku?.trim();
      if (sku) skus.add(sku);
      const key = itemKey(line, r.merchant);
      if (key) keys.add(key);
    }
  }
  const items = JSON.stringify([...keys].sort());
  const history = useLiveQuery(() => loadSplitHistory(db, id, day, JSON.parse(items)), [id, day, items]);
  const returns = useReturnsOf(id);
  const skuKey = JSON.stringify([...skus].sort());
  const rules = useLiveQuery(() => db.itemRules.bulkGet(JSON.parse(skuKey) as string[]), [skuKey]);
  const rulesBySku = new Map(rules?.flatMap((rule) => rule ? [[rule.sku, rule] as const] : []));
  useFixFocus(target, Boolean(session));
  if (session === null) return <MissingSession t={t} />;
  if (!session) return null;
  // Lines refunded later (a return of this session): marked, never changed here.
  const returned = returnedLines(session, returns ?? []);
  const brush = session.members.find((m) => m.personId === brushPick) ?? session.members[0];
  const order = session.members.map((m) => m.personId);
  const assign = (c: Chargeable, a: Allocation | null | ((current: Allocation | null) => Allocation | null)) => {
    if (showHint) writePref('assignHint', 'off');
    return mutateSession(id, (s) => setAssignment(s, c, a), { edit: 'assignments' });
  };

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
    if (!r || line?.kind !== 'item') return null;
    const sku = line.sku?.trim();
    return (!session.returnOf && sku ? suggestRule(rulesBySku.get(sku), order) : null) ?? (history ? suggestFor(history, line, r.merchant, order) : null);
  };
  const suggestions = new Map(all.flatMap(({ cs }) => cs.flatMap((c) => {
    const sg = suggestionOf(c);
    return sg ? [[c.id, { c, sg }] as const] : [];
  })));
  /** With `remember`, the bar at the bottom says how many lines changed and offers to undo it. */
  const applyChanges = async (edits: Parameters<typeof bulkAssignments>[1], remember = true) => {
    if (savingBulk.current) return false;
    savingBulk.current = true;
    setBulkBusy(true);
    let changes: AssignmentChange[] = [];
    try {
      const saved = await mutateSession(id, (s) => { changes = bulkAssignments(s, edits); }, { edit: 'assignments', retain: false });
      if (saved && remember && changes.length) setLastBulk(changes);
      return saved;
    } finally {
      savingBulk.current = false;
      setBulkBusy(false);
    }
  };
  const undoBulk = async () => {
    if (!lastBulk.length || savingBulk.current) return;
    savingBulk.current = true;
    setBulkBusy(true);
    let restored = 0;
    try {
      const saved = await mutateSession(id, (s) => { restored = undoAssignments(s, lastBulk); }, { edit: 'assignments', retain: false });
      if (!saved) return;
      setLastBulk([]);
      toast(t(restored === lastBulk.length ? 'assign.bulkUndone' : 'assign.bulkUndoPartial', { n: restored }));
    } finally {
      savingBulk.current = false;
      setBulkBusy(false);
    }
  };
  const acceptSuggestions = async (ids: string[], remember = false) => {
    const edits = ids.flatMap((cid) => {
      const hit = suggestions.get(cid);
      return hit ? [{ target: hit.c, allocation: hit.sg.allocation, onlyUnassigned: true }] : [];
    });
    await applyChanges(edits, remember);
  };
  const ruleCount = [...suggestions.values()].filter(({ sg }) => sg.rule).length;
  const { owed, invalid } = assignmentPreview(session);
  const needsFix = (c: Chargeable) => unassigned(c) || invalid.has(c.id);
  const warning = invalid.size > 0 && <p className="text-sm font-medium text-warn-strong">{t('assign.invalidTotals')}</p>;
  const visible = (c: Chargeable) => {
    if (filter === 'all') return true;
    if (filter === 'unassigned') return needsFix(c);
    if (filter === 'auto') return c.origin === 'default' && c.net !== 0;
    return !!c.allocation && allocationMembers(c.allocation).some((id) => filter === `member:${id}`);
  };
  const open = all.flatMap(({ cs }) => cs).filter(unassigned);
  const openTotal = open.some((c) => c.net === null) ? '?' : formatMoney(open.reduce((sum, c) => sum + (c.net ?? 0), 0));
  const toCheck = session.receipts.flatMap((r) => r.lines.filter((l) => l.review.flagged && !l.review.confirmed).map(() => r.id));
  const countable = all.flatMap(({ cs }) => cs).filter((c) => c.net !== 0);
  const automatic = countable.filter((c) => c.origin === 'default').length;
  const defaultMember = session.members.find((m) => m.personId === session.defaultMemberId);

  /**
   * By person: put the picked person on the line, or take them off. A custom split (1 : 2, fixed + rest) would lose its
   * numbers to a plain equal split, and a row is an easy thing to brush while scrolling, so that asks first.
   */
  const tapBrush = async (c: Chargeable, memberId: string) => {
    const custom = c.origin === 'manual' && (c.allocation?.kind === 'shares' || c.allocation?.kind === 'fixed');
    if (custom && !(await confirmDialog(t('assign.replaceCustom'), true))) return;
    assign(c, (current) => toggleMember(current, memberId, order));
  };

  /** Give all genuinely unassigned lines to one person, or to everyone equally. */
  const restTo = (allocation: Allocation | null) => {
    setPanel(null);
    void applyChanges(open.map((target) => ({ target, allocation, onlyUnassigned: true })));
  };

  const assigned = session.receipts.flatMap((r) => [...r.lines, ...r.adjustments]
    .filter((item) => item.assignment).map((item) => ({ id: item.id, receiptId: r.id })));
  const assignedCount = assigned.length;
  const resetAll = async () => {
    if (!(await confirmDialog(t('assign.resetConfirm', { n: assignedCount }), true))) return;
    await applyChanges(assigned.map((target) => ({ target, allocation: null })));
  };

  const applyBulk = async () => {
    const people = order.filter((m) => bulkMembers.includes(m));
    const allocation: Allocation | null = people.length === 0 ? null : people.length === 1 ? { kind: 'sole', memberId: people[0]! } : { kind: 'equal', memberIds: people };
    if (!(await applyChanges(all.flatMap(({ cs }) => cs.filter((c) => selected.has(c.id)).map((target) => ({ target, allocation })))))) return;
    setBulkMembers([]);
    setSelecting(false);
    setSelected(new Set());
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
      <TripSteps session={session} at="assign" t={t} />
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <div role="tablist" aria-label={t('assign.mode')} className="flex shrink-0 rounded-control bg-subtle p-0.5">
            {(['line', 'person'] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
                className={`min-h-11 rounded-control px-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-focus ${mode === m ? 'bg-card text-ink shadow-sm' : 'text-secondary'}`}>
                {t(`assign.mode.${m}`)}
              </button>
            ))}
          </div>
          <Select<Filter> className="min-w-0 flex-1" aria-label={t('assign.filter')} value={filter} onChange={(v) => { setFilter(v); setCollapsed(new Set()); }} options={[
            { value: 'all', label: t('assign.filter.all') },
            { value: 'unassigned', label: t('assign.filter.unassigned') },
            ...(session.defaultMemberId ? [{ value: 'auto' as const, label: t('assign.auto') }] : []),
            ...session.members.map((m) => ({ value: `member:${m.personId}` as const, label: m.name })),
          ]} />
          <IconButton icon="more" label={t('common.more')} onClick={() => setPanel('more')} />
        </div>
        {/* How far along is on the steps above; here, only what nobody picked. */}
        {automatic > 0 && defaultMember && <p className="px-1 pt-1 text-sm text-secondary">{t('assign.autoLine', { n: automatic, name: defaultMember.name })}</p>}
      </div>
      {warning}
      {panel === 'more' && (
        <Sheet open title={t('assign.title')} onClose={() => setPanel(null)}>
          <div className="flex flex-col gap-3">
            <Button onClick={() => setPanel('totals')}>{t('assign.legend')}</Button>
            {assignedCount > 0 && <Button variant="danger" onClick={() => { setPanel(null); void resetAll(); }}>{t('assign.reset')}</Button>}
          </div>
        </Sheet>
      )}
      {panel === 'totals' && (
        <Sheet open title={t('assign.legend')} onClose={() => setPanel(null)}>
          <p className="mb-2 text-sm text-secondary">{t('assign.legendHelp')}</p>
          {warning}
          <ul className="divide-y divide-line">
            {session.members.map((m) => (
              <li key={m.personId} className="flex items-center gap-2 py-2">
                <MemberChip member={m} active />
                <span className="min-w-0 flex-1 break-words">{m.name}</span>
                <strong className="tabular-nums">{formatMoney(owed.get(m.personId) ?? 0)}</strong>
              </li>
            ))}
          </ul>
          {open.length > 0 && <p className="pt-2 text-warn-strong">{t('assign.unassigned')} {openTotal}</p>}
        </Sheet>
      )}
      {panel === 'rest' && (
        <Sheet open title={t('assign.chooseRest')} onClose={() => setPanel(null)}>
          <p className="mb-3 text-sm text-secondary">{t('assign.unassigned')} · {open.length} · {openTotal}</p>
          {session.members.length > 1 && (
            <Button variant="primary" size="lg" className="mb-3 w-full" onClick={() => restTo(everyone(order))}>{t('assign.restEveryone')}</Button>
          )}
          <div className="flex flex-wrap gap-3">
            {session.members.map((m) => <MemberChip showName key={m.personId} member={m} onClick={() => restTo({ kind: 'sole', memberId: m.personId })} />)}
          </div>
        </Sheet>
      )}
      {toCheck.length > 0 && (
        <button className="flex items-center gap-2 rounded-control bg-warn-soft p-3 text-left text-sm text-warn-deep ring-1 ring-warn-line" onClick={() => navigate({ name: 'receipt', id, receiptId: toCheck[0]! })}>
          <Icon name="warning" size={16} />
          <span className="flex-1">{t('assign.toCheck', { n: toCheck.length })}</span>
          <Icon name="next" size={14} />
        </button>
      )}
      {suggestions.size > 0 && !selecting && (
        <div className="flex items-center gap-1 rounded-control bg-accent-soft px-2 text-sm text-accent-deep">
          <button type="button" className="flex min-h-11 flex-1 items-center gap-2 text-left" aria-expanded={showSuggestions} onClick={() => setShowSuggestions(!showSuggestions)}>
            <Icon name="expand" size={13} className={showSuggestions ? '' : '-rotate-90'} />
            <span>{t('assign.suggest.banner', { n: suggestions.size })}{showSuggestions && ruleCount > 0 && <span className="block">{t('assign.ruleCount', { n: ruleCount })}</span>}</span>
          </button>
          {showSuggestions && <Button variant="ghost" size="narrow" disabled={bulkBusy} onClick={() => void acceptSuggestions([...suggestions.keys()], true)}>
            {t('assign.suggest.applyAll')}
          </Button>}
        </div>
      )}
      {mode === 'line' && showHint && countable.length > 0 && !selecting && (
        <p className="rounded-control bg-accent-soft px-3 py-2 text-sm text-accent-deep">{t('assign.lineHint')}</p>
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
                  <span className="max-w-full truncate text-sm">{m.name}</span>
                  <span className="max-w-full break-all text-sm font-semibold tabular-nums text-label">{formatMoney(owed.get(m.personId) ?? 0)}</span>
                </button>
              );
            })}
          </div>
          <p className="rounded-control px-3 py-2 text-sm font-medium" style={{ backgroundColor: `color-mix(in srgb, ${brush.color} 12%, var(--color-card))` }}>
            {t('assign.brushHint', { name: brush.name })}
          </p>
        </>
      )}
      {!all.some(({ cs }) => cs.some(visible)) && (
        <Card className="flex flex-col items-center gap-2 text-center">
          <p role="status">{t(filter === 'all' ? 'assign.noLines' : filter === 'unassigned' ? 'assign.allDone' : 'assign.empty')}</p>
          {filter !== 'all' ? (
            <Button onClick={() => { setFilter('all'); setCollapsed(new Set()); }}>{t('assign.showAll')}</Button>
          ) : <Button onClick={() => navigate({ name: 'session', id })}>{t('assign.backTrip')}</Button>}
        </Card>
      )}
      {all.map(({ r, i, cs }) => {
        const rows = cs.filter(visible);
        if (!rows.length) return null;
        const isOpen = !collapsed.has(r.id);
        const todo = rows.filter(needsFix).length;
        const defaults = rows.filter((c) => c.origin === 'default' && c.net !== 0).length;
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
                {!isOpen && todo > 0 ? <Badge tone="amber">{t('assign.needsFix')} {todo}</Badge> : !isOpen && defaults ? <Badge tone="teal">{t('assign.autoCount', { n: defaults })}</Badge> : <span className="font-normal">{t('receipt.lines', { n: rows.length })}</span>}
              </button>
            </h2>
            <div id={`receipt-${r.id}`} hidden={!isOpen} className="flex flex-col gap-2">
              {mode === 'person' && brush ? (
                <ul className="flex flex-col overflow-hidden rounded-card bg-card shadow-sm ring-1 ring-line">
                  {rows.map((c) => (
                    <BrushRow key={c.id} c={c} session={session} brush={brush} t={t} suggestion={showSuggestions ? suggestions.get(c.id)?.sg : undefined} onTap={() => void tapBrush(c, brush.personId)} />
                  ))}
                </ul>
              ) : rows.map((c) => (
                <ChargeRow
                  key={c.id}
                  c={c}
                  session={session}
                  t={t}
                  suggestion={showSuggestions ? suggestions.get(c.id)?.sg : undefined}
                  returned={returned.get(c.id)}
                  onAccept={() => void acceptSuggestions([c.id])}
                  selecting={selecting}
                  selected={selected.has(c.id)}
                  onSelect={() => {
                    const next = new Set(selected);
                    if (next.has(c.id)) next.delete(c.id);
                    else next.add(c.id);
                    setSelected(next);
                  }}
                  onToggle={(m) => void assign(c, (current) => toggleMember(current, m, order))}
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
          <div className="pointer-events-auto flex flex-col gap-2 rounded-card bg-card/95 p-2 shadow-lg ring-1 ring-line backdrop-blur">
            {lastBulk.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-sm">
                <span role="status">{t('assign.bulkChanged', { n: lastBulk.length })}</span>
                <Button variant="ghost" disabled={bulkBusy} onClick={() => void undoBulk()}>{t('assign.bulkUndo')}</Button>
              </div>
            )}
            <div className="flex items-center justify-between gap-1">
              <button type="button" className="flex min-h-11 shrink-0 items-center gap-1 px-2 text-sm font-medium text-link" onClick={() => setPanel('totals')} aria-haspopup="dialog">
                {t('assign.totals')} <Icon name="expand" size={12} />
              </button>
              {open.length > 0 && (
                <button type="button" className="flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-control bg-warn-soft px-1 text-sm font-semibold text-warn-deep" aria-haspopup="dialog" onClick={() => setPanel('rest')}>
                  <span className="text-[13px]">{t('assign.restTo', { n: open.length })}</span>
                  <span className="break-all tabular-nums" aria-live="polite">{openTotal}</span>
                </button>
              )}
              {/* The main thing to do only once every line has someone. */}
              <Button variant={open.length || invalid.size ? 'secondary' : 'primary'} size="narrow" pill className="shrink-0" onClick={() => navigate({ name: 'settle', id })}>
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
            <Button variant="primary" disabled={bulkBusy} onClick={() => void applyBulk()}>
              {t('common.apply')}
            </Button>
          </div>
        </div>
      )}

      {custom && <CustomSheet c={custom} session={session} t={t}
        sku={session.returnOf ? undefined : session.receipts.find((r) => r.id === custom.receiptId)?.lines.find((line) => line.kind === 'item' && line.id === custom.id)?.sku?.trim()}
        onClose={() => setCustom(null)}
        onSave={async (a) => {
          const saved = await mutateSession(id, (s) => setAssignment(s, custom, a), { edit: 'assignments', retain: false });
          if (saved) setCustom(null);
          return saved;
        }}
      />}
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
  const ratios = allocation && validateAllocation(allocation, c.net ?? 0, ids, c.quantity ?? null).length === 0 ? allocationRatios(allocation, c.net) : null;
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
  const needsMember = c.origin === 'unassigned' && !voided;
  // A line one person takes is tinted with their colour; an unassigned one is warm, with a dashed outline.
  const owner = allocation?.kind === 'sole' ? session.members.find((m) => m.personId === allocation.memberId) : undefined;
  const tint = owner ? { backgroundColor: `color-mix(in srgb, ${owner.color} 9%, var(--color-card))` } : undefined;
  const suggestedIds = new Set(suggestion ? allocationMembers(suggestion.allocation) : []);
  const Row = selecting ? 'label' : 'div'; // selecting: the whole row ticks the box
  return (
    <Card
      compact
      tone={needsMember ? 'warn' : 'plain'}
      highlight={selected ? 'focus' : undefined}
      style={tint}
      className={`flex flex-col gap-1 ${needsMember ? 'outline-2 -outline-offset-2 outline-warn outline-dashed' : ''}`}
    >
      <Row className={`flex items-start gap-2 ${selecting ? 'min-h-11' : ''}`}>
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
          ) : <SplitText c={c} session={session} t={t} />}
          {suggestion && !selecting && <SuggestionText suggestion={suggestion} session={session} t={t} onAccept={onAccept} />}
        </div>
        <span className="text-[15px] font-medium tabular-nums">{c.net === null ? '?' : formatMoney(c.net)}</span>
      </Row>
      {!selecting && !voided && (
        <div id={`fix-assignment:${c.id}`} className="flex flex-wrap items-center gap-2">
          {session.members.map((m) => (
            <MemberChip key={m.personId} member={m} active={involved.has(m.personId)} share={shareOf(m.personId)} dashed={suggestedIds.has(m.personId)} onClick={() => onToggle(m.personId)} />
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
          <SplitText c={c} session={session} t={t} />
          {suggestion && <SuggestionText suggestion={suggestion} session={session} t={t} />}
        </span>
        <span className="text-[15px] font-medium tabular-nums">{c.net === null ? '?' : formatMoney(c.net)}</span>
      </button>
    </li>
  );
}

/** How the item was split before. With `onAccept`, a button that applies it. */
function SuggestionText({ suggestion, session, t, onAccept }: { suggestion: Suggestion; session: Session; t: T; onAccept?: () => void }) {
  const a = suggestion.allocation;
  const ini = (id: string) => session.members.find((m) => m.personId === id)?.initials ?? '?';
  const who = a.kind === 'sole' ? (session.members.find((m) => m.personId === a.memberId)?.name ?? '?') : a.kind === 'equal' ? t('assign.suggest.equal', { names: a.memberIds.map(ini).join('·') }) : describeAllocation(a, session.members);
  const text = suggestion.rule ? t('assign.ruleSuggestion', { who }) : t('assign.suggest.line', { who, when: suggestion.times > 1 ? t('assign.suggest.times', { n: suggestion.times }) : t('assign.suggest.last') });
  if (!onAccept) return <span className="block truncate text-sm font-medium text-accent-deep">{text}</span>;
  return (
    <button type="button" onClick={onAccept} className="flex min-h-11 max-w-full items-center gap-1 text-left text-sm font-medium text-accent-deep focus-visible:outline-2 focus-visible:outline-focus">
      <span className="truncate">{text}</span>
      <span className="shrink-0 underline underline-offset-2">· {t('assign.suggest.apply')}</span>
    </button>
  );
}

/** Show the whole breakdown, including the last member. */
function SplitText({ c, session, t }: { c: Chargeable; session: Session; t: T }) {
  const ids = session.members.map((m) => m.personId);
  const member = (id: string) => session.members.find((m) => m.personId === id);
  const a = c.allocation;
  const voided = c.net === 0 && c.lineIds.length > 1;
  if (a && c.net !== null && c.net !== 0 && validateAllocation(a, c.net, ids, c.quantity ?? null).length) {
    return <span className="block text-sm font-medium text-warn-deep">{t('assign.repairSplit')}</span>;
  }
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
    const parts = c.net !== null && c.net !== 0 ? [...allocate(c.net, a)].filter(([, v]) => v.n !== 0n).map(([id, v]) => `${member(id)?.initials ?? '?'} ${formatMoney(Math.round(toNumber(v)))}`) : [];
    const how = a.kind === 'shares' && a.quantity !== undefined
      ? a.shares.map(({ memberId, weight }) => t('assign.unitsFor', { name: member(memberId)?.initials ?? '?', n: weight })).join(' · ')
      : describeAllocation(a, session.members);
    text = [how, ...parts].join(' · ');
  }
  return <span className={`block break-words text-[13px] ${!a && !voided ? 'font-medium text-warn-deep' : 'text-secondary'}`}>{text}</span>;
}

type Mode = 'shares' | 'percent' | 'fixed' | 'quantity';

function CustomSheet({ c, session, t, sku, onClose, onSave }: { c: Chargeable; session: Session; t: T; sku?: string | null; onClose: () => void; onSave: (a: Allocation) => Promise<boolean> }) {
  const ids = session.members.map((m) => m.personId);
  // Reopening a custom split shows it as saved, ready to adjust.
  const [initial] = useState(() => customEditorValues(c.origin === 'manual' ? c.allocation : null));
  const credit = c.net !== null && c.net < 0; // fixed amounts cannot be used on one
  const [mode, setMode] = useState<Mode>(credit && initial.mode === 'fixed' ? 'shares' : initial.mode);
  const [weights, setWeights] = useState<Record<string, string>>(initial.weights);
  const [fixed, setFixed] = useState<Record<string, Money | null>>(initial.fixed);
  const [restIds, setRestIds] = useState<string[]>(initial.restIds);
  const [units, setUnits] = useState(initial.mode === 'quantity' ? initial.weights : {});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ruleStatus, setRuleStatus] = useState<'saved' | 'failed' | null>(null);
  const modes: Mode[] = ['shares', 'percent', ...(credit ? [] : ['fixed' as const]), ...(c.quantity || initial.mode === 'quantity' ? ['quantity' as const] : [])];

  let allocation: Allocation | null = null;
  if (mode === 'quantity') {
    allocation = quantityFromInput(ids.map((m) => ({ memberId: m, text: units[m] ?? '' })), c.quantity ?? 0);
  } else if (mode === 'shares') {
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
  const rule = sku && allocation && allocation.kind !== 'fixed' && mode !== 'quantity'
    ? itemRuleSchema.safeParse({ sku, label: c.label, allocation })
    : null;
  const rememberRule = async () => {
    if (!rule?.success || saving) return;
    setSaving(true);
    try {
      await db.itemRules.put(rule.data);
      setRuleStatus('saved');
    } catch {
      setRuleStatus('failed');
    } finally {
      setSaving(false);
    }
  };
  const errors = allocation && c.net !== null ? validateAllocation(allocation, c.net, ids, c.quantity ?? null) : [];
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
  const validUnits = Object.values(units).every((count) => /^\d*$/.test(count) && Number.isSafeInteger(Number(count)));
  const unitsLeft = (c.quantity ?? 0) - ids.reduce((total, m) => total + Number(units[m] || 0), 0);
  const percentLeft = mode === 'percent' ? 100 - ids.reduce((s, m) => s + Number(weights[m] || 0), 0) : 0;
  const fixedLeft = mode === 'fixed' && c.net !== null ? c.net - ids.reduce((s, m) => s + (fixed[m] ?? 0), 0) : 0;

  return (
    <Sheet open onClose={onClose} title={`${t('assign.custom')} · ${c.label}`}>
      <div className="mb-3 flex flex-wrap gap-2" role="tablist">
        {modes.map((m) => (
          <Button key={m} role="tab" aria-selected={mode === m} variant={mode === m ? 'primary' : 'secondary'} onClick={() => switchMode(m)}>
            {t(`assign.${m}`)}
          </Button>
        ))}
      </div>
      <p className="mb-2 text-xs text-muted">{mode === 'shares' ? t('assign.sharesHelp') : mode === 'percent' ? t('assign.percentHelp') : mode === 'quantity' ? t('assign.quantityHelp', { n: c.quantity ?? 0 }) : t('assign.fixedHelp')}</p>
      <div className="flex flex-col gap-2">
        {session.members.map((m) => (
          <div key={m.personId} className="grid grid-cols-[auto_1fr_5.5rem] items-center gap-3">
            <MemberChip member={m} active={mode === 'fixed' ? restIds.includes(m.personId) : Number((mode === 'quantity' ? units : weights)[m.personId] || 0) > 0} onClick={mode === 'fixed' ? () => setRestIds(restIds.includes(m.personId) ? restIds.filter((x) => x !== m.personId) : [...restIds, m.personId]) : undefined} />
            {mode === 'fixed' ? (
              <MoneyInput aria-label={m.name} value={fixed[m.personId] ?? null} onCommit={(v) => setFixed({ ...fixed, [m.personId]: v })} />
            ) : (
              <input
                aria-label={m.name}
                inputMode={mode === 'quantity' ? 'numeric' : 'decimal'}
                className="min-h-11 rounded-control border border-line-strong px-3 text-right"
                value={(mode === 'quantity' ? units : weights)[m.personId] ?? ''}
                onChange={(e) => {
                  const value = e.target.value.normalize('NFKC');
                  if (mode === 'quantity') setUnits({ ...units, [m.personId]: value.trim().slice(0, 16) });
                  else setWeights({ ...weights, [m.personId]: value.replace(/[^\d.]/g, '') });
                }}
                placeholder={mode === 'percent' ? '%' : '0'}
              />
            )}
            <span className={`text-right text-sm tabular-nums ${shareOf(m.personId) ? 'text-label' : 'text-dim'}`} aria-label={t('assign.shareOf', { name: m.name })}>
              {preview ? formatMoney(shareOf(m.personId), { cents: shareOf(m.personId) % 100 !== 0 }) : '—'}
            </span>
          </div>
        ))}
      </div>
      {mode === 'quantity' && !validUnits && <p className="mt-2 text-sm text-warn-strong" role="status">{t('assign.unitsInvalid')}</p>}
      {mode === 'quantity' && validUnits && unitsLeft !== 0 && <p className="mt-2 text-sm text-warn-strong" role="status">
        {t(unitsLeft < 0 ? 'assign.unitsOver' : 'assign.unitsLeft', { n: Math.abs(unitsLeft) })}
      </p>}
      {mode === 'percent' && percentLeft !== 0 && (
        <p className="mt-2 text-sm tabular-nums text-warn-strong" role="status">{t('assign.percentLeft', { n: Number(percentLeft.toFixed(1)) })}</p>
      )}
      {mode === 'fixed' && c.net !== null && (
        <p className={`mt-2 text-sm tabular-nums ${fixedLeft < 0 ? 'text-danger' : 'text-secondary'}`} role="status">
          {fixedLeft < 0 ? t('assign.fixedOver', { amount: formatMoney(-fixedLeft) }) : restIds.length ? t('assign.fixedRest', { amount: formatMoney(fixedLeft), n: restIds.length }) : fixedLeft === 0 ? t('assign.fixedCovered') : t('assign.fixedRestNone', { amount: formatMoney(fixedLeft) })}
        </p>
      )}
      {errors.length > 0 && !(mode === 'fixed' && fixedLeft < 0) && <p className="mt-2 text-sm text-danger">{t('assign.invalid')}</p>}
      {rule?.success && (
        <div className="mt-4 grid gap-2">
          <Button disabled={saving || errors.length > 0} onClick={() => void rememberRule()}>{t('assign.saveRule', { sku: rule.data.sku })}</Button>
          {ruleStatus && <p className="text-sm text-secondary" role="status">{t(ruleStatus === 'saved' ? 'assign.ruleSaved' : 'assign.ruleFailed')}</p>}
        </div>
      )}
      {failed && <p role="alert" className="mt-2 text-sm text-danger">{t('assign.splitSaveFailed')}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={saving || !allocation || errors.length > 0} onClick={async () => {
          if (!allocation || saving) return;
          setSaving(true);
          try { setFailed(!(await onSave(allocation))); } finally { setSaving(false); }
        }}>
          {t('common.save')}
        </Button>
      </div>
    </Sheet>
  );
}
