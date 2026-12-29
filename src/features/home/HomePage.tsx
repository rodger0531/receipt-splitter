import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import type { SessionOverview } from '../../core/overview.ts';
import type { Person, Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { getSetting, listOverviews, quickStart, startQuickSession } from '../../storage/repo.ts';
import { toastSaveError } from '../../app/data.ts';
import { scanInto } from '../../app/scanFlow.ts';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { useLongPress } from '../../components/longPress.ts';
import { AddPerson, PersonSheet, type AddTyped } from '../people/PersonSheet.tsx';
import { QuickExpense } from '../session/QuickExpense.tsx';
import { SessionMenu } from '../session/SessionMenu.tsx';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useT, type T } from '../../app/i18n.ts';
import { navigate, tripStepRoute } from '../../app/router.ts';
import { Page, Wordmark } from '../../app/Shell.tsx';
import { Badge, Button, Card, Icon, IconButton, MemberChip, toast } from '../../components/ui.tsx';
import { allSlogansSeen, pickSlogan, rememberSlogan, seenSlogans, SLOGANS } from '../../app/slogans.ts';
import { nextLabel, paymentStatus, Steps, tripName } from '../common.tsx';

/** Finished trips listed before the rest is folded away. */
const RECENT = 10;

export function HomePage() {
  const t = useT();
  // A different slogan each time Home shows: picked once per visit, and remembered once shown (not while rendering,
  // which React may repeat).
  const [slogan] = useState(() => pickSlogan());
  useEffect(() => rememberSlogan(slogan), [slogan]);
  // Seven quick taps on the name: how many slogans this device has collected (all of them: the name is gold).
  const taps = useRef({ n: 0, at: 0 });
  const tapName = () => {
    const now = Date.now();
    taps.current = { n: now - taps.current.at < 600 ? taps.current.n + 1 : 1, at: now };
    if (taps.current.n < 7) return;
    taps.current.n = 0;
    toast(allSlogansSeen() ? t('slogans.all', { total: SLOGANS.length }) : t('slogans.collected', { n: seenSlogans().size, total: SLOGANS.length }));
  };
  // Overviews, not sessions: Home lists every trip, and an overview is all it shows (see core/overview.ts).
  const sessions = useLiveQuery(() => listOverviews(db), []);
  const people = useLiveQuery(async () => (await db.people.orderBy('name').toArray()).filter((p) => !p.archived), []);
  // Who a quick scan (or expense) starts with.
  const start = useLiveQuery(() => quickStart(db), []);
  const [busy, setBusy] = useState(false);
  // The session a long press opened the menu for. It stays mounted once closed: an action it starts (a return) shows
  // its own sheet from there.
  const [menuFor, setMenuFor] = useState<Session | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expense, setExpense] = useState(false);
  const [allDone, setAllDone] = useState(false);
  // The session is read when pressed: only the latest press opens its menu (two quick presses, reads finishing out of
  // order), and not once Home is gone.
  const pressed = useRef<string | null>(null);
  useEffect(() => () => void (pressed.current = null), []);
  const openMenu = async (id: string) => {
    pressed.current = id;
    const s = await db.sessions.get(id);
    if (!s || pressed.current !== id) return;
    setMenuFor(s);
    setMenuOpen(true);
  };

  /** One tap: new session with last time's people, store the photos, scan on the capture page. */
  const quickScan = async (files: File[]) => {
    setBusy(true);
    try {
      const s = await startQuickSession(db);
      if (!s) return navigate({ name: 'people' });
      await scanInto(s.id, files);
    } catch (e) {
      toastSaveError(e);
    } finally {
      setBusy(false);
    }
  };
  const needsBackup = useLiveQuery(async () => {
    const last = await getSetting<string | null>(db, 'lastBackupAt', null);
    return (await db.sessions.count()) > 0 && (!last || Date.now() - Date.parse(last) > 30 * 86_400_000);
  }, []);

  // Sessions with something left to do come first; settled ones are history.
  const all = sessions?.map((s) => ({ s, p: s.progress })) ?? [];
  // (One where the default member would owe for every line, and nobody has picked any yet, is not done either.)
  const isOpen = ({ p }: (typeof all)[number]) => !p.settled || (p.next === 'assign' && p.transfers.length > 0);
  const open = all.filter(isOpen);
  const isDue = ({ p }: (typeof all)[number]) => p.paid < p.transfers.length;
  const done = all.filter((x) => !isOpen(x)).sort((a, b) => Number(isDue(b)) - Number(isDue(a)));
  // Every trip someone still owes money for, and the latest others: hundreds of paid trips stay one tap away.
  const recent = allDone ? done : done.slice(0, Math.max(RECENT, done.filter(isDue).length));
  // No trip yet, or nobody left from the last one: Home walks through it, until a trip is started with the new names.
  const first = !!people && !!sessions && start !== undefined && !start?.again;
  // A name typed there but not entered yet still belongs to the trip about to start.
  const addTypedRef = useRef<AddTyped>(async () => undefined);

  return (
    <Page
      title={
        <span className="cursor-default touch-manipulation select-none" onClick={tapName}>
          <Wordmark />
        </span>
      }
      subtitle={slogan}
      actions={
        <>
          <Button variant="ghost" onClick={() => navigate({ name: 'people' })}>
            {t('home.people')}
          </Button>
          <IconButton icon="chart" label={t('insights.title')} onClick={() => navigate({ name: 'insights' })} />
          <IconButton icon="settings" label={t('home.settings')} onClick={() => navigate({ name: 'settings' })} />
        </>
      }
    >
      {!people || !sessions || start === undefined ? null : first ? <FirstTrip people={people} busy={busy} onFiles={(f) => void quickScan(f)} addTypedRef={addTypedRef} t={t} /> : (
        <section className="flex flex-col gap-4 rounded-card bg-accent p-5 text-on-fill">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-control bg-on-fill/15">
              <Icon name="camera" size={22} />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-xl font-bold">{busy ? t('home.preparing') : t('home.quickScan')}</h2>
              <span className="flex flex-wrap items-center gap-1.5 text-sm opacity-90">
                {t('home.lastPeople')}
                {/* A thin light ring keeps a teal (or dark) member colour visible on the teal card. */}
                {start?.people.map((m) => (
                  <span key={m.id} className="inline-flex rounded-full ring-2 ring-on-fill/70">
                    <MemberChip member={m} size="sm" active />
                  </span>
                ))}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <PhotoPicker camera className="bg-on-fill font-semibold text-accent-strong" onFiles={(f) => void quickScan(f)} disabled={busy}>
              {t('capture.camera')}
            </PhotoPicker>
            <PhotoPicker className="ring-1 ring-on-fill/60" onFiles={(f) => void quickScan(f)} disabled={busy}>
              {t('capture.gallery')}
            </PhotoPicker>
          </div>
        </section>
      )}
      {!!sessions && !!people?.length && <div className="grid grid-cols-2 gap-2">
        <Button size="narrow" aria-label={t('home.manualSession')} onClick={() => void addTypedRef.current().then(() => navigate({ name: 'newSession' }), toastSaveError)}>
          <Icon name="plus" size={16} />
          {t('home.newSession')}
        </Button>
        <Button size="narrow" onClick={() => setExpense(true)}>
          {t('expense.title')}
        </Button>
      </div>}
      {expense && <QuickExpense people={people ?? []} last={start} onClose={() => setExpense(false)} />}
      {/* A new phone: the data lives on the old one, or in a backup of it. */}
      {first && !sessions.length && <Button variant="ghost" className="self-center" onClick={() => navigate({ name: 'settings' })}>{t('home.restore')}</Button>}

      {open.length > 0 && (
        <>
          <h2 className="px-1 pt-2 text-sm font-semibold text-muted">{t('home.inProgress')}</h2>
          <ul className="flex flex-col gap-2">
            {open.map(({ s, p }) => (
              <LongPressItem key={s.id} onLongPress={() => void openMenu(s.id)} className="relative flex flex-col gap-3 rounded-card bg-card p-4 shadow-sm ring-1 ring-line">
                <SessionHeading s={s} t={t} onOpen={() => navigate({ name: 'session', id: s.id })} onMenu={() => void openMenu(s.id)} />
                <Steps progress={p} t={t} compact />
                <button type="button" onClick={() => navigate(tripStepRoute(s.id, p))} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control bg-accent-tint px-3 text-sm font-semibold text-accent-deep">
                  {t('home.continue', { action: nextLabel(p, t) })}
                  <Icon name="next" size={14} />
                </button>
              </LongPressItem>
            ))}
          </ul>
        </>
      )}

      {done.length > 0 && (
        <>
          <h2 className="px-1 pt-2 text-sm font-semibold text-muted">{t('home.sessions')}</h2>
          <ul className="flex flex-col overflow-hidden rounded-card bg-card shadow-sm ring-1 ring-line">
            {recent.map(({ s, p }) => {
              const unpaid = p.transfers.length - p.paid;
              const name = (id: string) => s.members.find((m) => m.personId === id)?.initials ?? '?';
              return (
                <LongPressItem key={s.id} onLongPress={() => void openMenu(s.id)} className="flex items-center gap-1 border-b border-line-soft pr-2 last:border-b-0">
                  <button className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-3 pl-4 text-left" onClick={() => navigate(tripStepRoute(s.id, p))}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{tripName(s, t)}</div>
                      <div className="truncate text-xs text-muted tabular-nums">
                        {p.transfers.length
                          ? p.transfers.map((tr) => `${name(tr.from)} → ${name(tr.to)} ${formatMoney(tr.amount)}`).join(' · ')
                          : `${s.date ?? ''} · ${t('home.receipts', { n: s.receipts })}`}
                      </div>
                    </div>
                    <Badge tone={unpaid > 0 ? 'amber' : 'green'}>{paymentStatus(t, p.transfers.length, p.paid)}</Badge>
                  </button>
                  <IconButton icon="more" label={t('home.tripMenu', { name: tripName(s, t) })} onClick={() => void openMenu(s.id)} />
                </LongPressItem>
              );
            })}
          </ul>
          {recent.length < done.length && <Button variant="ghost" className="self-center" onClick={() => setAllDone(true)}>{t('home.showOlder', { n: done.length - recent.length })}</Button>}
        </>
      )}

      {/* A long press on a session: its menu, as on its page. */}
      {menuFor && <SessionMenu key={menuFor.id} session={menuFor} open={menuOpen} onClose={() => setMenuOpen(false)} onOpen={() => navigate(sessions?.find((o) => o.id === menuFor.id)?.progress.settled ? { name: 'settle', id: menuFor.id } : { name: 'session', id: menuFor.id })} />}

      {needsBackup && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-control bg-warn-soft p-3 text-sm text-warn-deep ring-1 ring-warn-line">
          <span>{t('home.backupReminder')}</span>
          <Button className="shrink-0" onClick={() => void import('../settings/exportNow.ts').then((m) => m.exportNow()).catch(toastSaveError)}>{t('home.backupNow')}</Button>
        </div>
      )}
    </Page>
  );
}

/** The first trip, from an empty app to a scan without leaving Home: who is splitting, then the receipt. */
function FirstTrip({ people, busy, onFiles, addTypedRef, t }: { people: Person[]; busy: boolean; onFiles: (files: File[]) => void; addTypedRef: RefObject<AddTyped>; t: T }) {
  const [editing, setEditing] = useState<Person | null>(null);
  const scan = (files: File[]) => void addTypedRef.current().then(() => onFiles(files), toastSaveError);
  const ready = people.length > 1;
  const number = (n: number, done: boolean) => (
    <span aria-hidden className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${done ? 'bg-accent text-on-fill' : 'bg-accent-tint text-accent-deep'}`}>
      {done ? <Icon name="check" size={13} /> : n}
    </span>
  );
  return (
    <Card className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold">{t('home.welcome')}</h2>
        <p className="mt-1 text-sm text-secondary">{t('home.startHelp')}</p>
      </div>
      <section className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 font-semibold">{number(1, ready)}{t('home.firstPeople')}</h3>
        {people.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {people.map((p) => (
              <button key={p.id} type="button" onClick={() => setEditing(p)} aria-label={`${t('common.edit')} ${p.name}`} className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full bg-accent-soft px-2.5 text-sm font-medium text-accent-deep ring-1 ring-accent-line focus-visible:outline-2 focus-visible:outline-focus">
                <MemberChip member={p} size="sm" active />
                <span className="min-w-0 truncate">{p.name}</span>
                <Icon name="edit" size={12} />
              </button>
            ))}
          </div>
        )}
        <AddPerson label={t('home.firstPeopleHelp')} addTypedRef={addTypedRef} />
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 font-semibold">{number(2, false)}{t('home.firstPhoto')}</h3>
        <p className="text-sm text-secondary">{busy ? t('home.preparing') : t(ready ? 'home.firstPhotoHelp' : 'home.firstNeedTwo')}</p>
        <div className="grid grid-cols-2 gap-2">
          <PhotoPicker camera className="bg-accent text-on-fill" onFiles={scan} disabled={busy || !ready}>
            <Icon name="camera" size={18} />
            {t('capture.camera')}
          </PhotoPicker>
          <PhotoPicker className="bg-card ring-1 ring-line-strong" onFiles={scan} disabled={busy || !ready}>
            <Icon name="gallery" size={18} />
            {t('capture.gallery')}
          </PhotoPicker>
        </div>
      </section>
      {editing && <PersonSheet person={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function SessionHeading({ s, t, onOpen, onMenu }: { s: SessionOverview; t: T; onOpen: () => void; onMenu: () => void }) {
  const total = s.total;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <button
          type="button"
          onClick={onOpen}
          className="block min-h-11 max-w-full truncate rounded-control text-left font-semibold focus-visible:outline-2 focus-visible:outline-focus"
        >
          {tripName(s, t)}
        </button>
        <div className="text-xs text-muted">
          {s.date} · {t('home.receipts', { n: s.receipts })} · {s.members.map((m) => m.initials).join(' ')}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {s.receipts > 0 && <span className="font-semibold tabular-nums">{total === null ? '—' : formatMoney(total)}</span>}
        <IconButton icon="more" label={t('home.tripMenu', { name: tripName(s, t) })} onClick={onMenu} />
      </div>
    </div>
  );
}

/** A list item with a menu on a long press (or right-click); its tap still opens the session. */
function LongPressItem({ onLongPress, className, children }: { onLongPress: () => void; className: string; children: ReactNode }) {
  const press = useLongPress(onLongPress);
  // No text selection or iOS callout while the finger is held.
  return (
    <li {...press} className={`select-none [-webkit-touch-callout:none] ${className}`}>
      {children}
    </li>
  );
}
