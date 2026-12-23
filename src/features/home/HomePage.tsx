import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import type { SessionOverview } from '../../core/overview.ts';
import type { Person, Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { getSetting, listOverviews, startQuickSession } from '../../storage/repo.ts';
import { saveIssue, toastSaveIssue } from '../../app/data.ts';
import { addPhotos, useAutoScan } from '../../app/scanFlow.ts';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { useLongPress } from '../../components/longPress.ts';
import { QuickExpense } from '../session/QuickExpense.tsx';
import { SessionMenu } from '../session/SessionMenu.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT, type T } from '../../app/i18n.ts';
import { navigate, tripStepRoute } from '../../app/router.ts';
import { Page, Wordmark } from '../../app/Shell.tsx';
import { Badge, Button, Icon, IconButton, MemberChip, toast } from '../../components/ui.tsx';
import { allSlogansSeen, pickSlogan, rememberSlogan, seenSlogans, SLOGANS } from '../../app/slogans.ts';
import { nextLabel, paymentStatus, Steps } from '../common.tsx';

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
  const people = useLiveQuery(() => db.people.toArray(), []);
  const hasPeople = people?.some((p) => !p.archived);
  const [busy, setBusy] = useState(false);
  // The session a long press opened the menu for. It stays mounted once closed: an action it starts (a return) shows
  // its own sheet from there.
  const [menuFor, setMenuFor] = useState<Session | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expense, setExpense] = useState(false);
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
      for (const f of await addPhotos(s.id, files)) toast(t(f.key, { name: f.name }));
      useAutoScan.getState().set(s.id);
      navigate({ name: 'capture', id: s.id });
    } catch (e) {
      toastSaveIssue(saveIssue(e));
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
  const open = all.filter(({ p }) => !p.settled);
  const done = all.filter(({ p }) => p.settled);
  // The people a quick scan will use, as startQuickSession picks them: last session's, with current names and colours,
  // archived ones dropped.
  const lastPeople = (sessions?.find((s) => !s.isReturn)?.members ?? []).map((m) => people?.find((p) => p.id === m.personId)).filter((p): p is Person => !!p && !p.archived);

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
      {hasPeople === undefined ? null : !hasPeople ? (
        <section className="flex flex-col gap-3 rounded-card bg-card p-5 ring-1 ring-line">
          <Icon name="camera" size={28} className="text-accent" />
          <h2 className="text-xl font-bold">{t('home.welcome')}</h2>
          <p className="text-sm text-secondary">{t('home.startHelp')}</p>
          <Button variant="primary" size="lg" aria-label={t('home.manualSession')} onClick={() => navigate({ name: 'newSession' })}>{t('home.newSession')}</Button>
        </section>
      ) : (
        <section className="flex flex-col gap-4 rounded-card bg-accent p-5 text-on-fill">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-control bg-on-fill/15">
              <Icon name="camera" size={22} />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-xl font-bold">{busy ? t('home.preparing') : t('home.quickScan')}</h2>
              {lastPeople.length ? (
                <span className="flex flex-wrap items-center gap-1.5 text-sm opacity-90">
                  {t('home.lastPeople')}
                  {/* A thin light ring keeps a teal (or dark) member colour visible on the teal card. */}
                  {lastPeople.map((m) => (
                    <span key={m.id} className="inline-flex rounded-full ring-2 ring-on-fill/70">
                      <MemberChip member={m} size="sm" active />
                    </span>
                  ))}
                </span>
              ) : (
                <span className="text-sm opacity-90">{t('home.quickScanHelp')}</span>
              )}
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
      {hasPeople && <div className="grid grid-cols-2 gap-2">
        <Button size="narrow" aria-label={t('home.manualSession')} onClick={() => navigate({ name: 'newSession' })}>
          <Icon name="plus" size={16} />
          {t('home.newSession')}
        </Button>
        <Button size="narrow" onClick={() => setExpense(true)}>
          {t('expense.title')}
        </Button>
      </div>}
      {expense && <QuickExpense people={(people ?? []).filter((person) => !person.archived)} onClose={() => setExpense(false)} />}

      {hasPeople && sessions?.length === 0 && <p className="px-1 text-sm text-muted">{t('home.ready')}</p>}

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
            {done.map(({ s, p }) => {
              const unpaid = p.transfers.length - p.paid;
              const name = (id: string) => s.members.find((m) => m.personId === id)?.initials ?? '?';
              return (
                <LongPressItem key={s.id} onLongPress={() => void openMenu(s.id)} className="flex items-center gap-1 border-b border-line-soft pr-2 last:border-b-0">
                  <button className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-3 pl-4 text-left" onClick={() => navigate({ name: 'settle', id: s.id })}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{s.name || s.date}</div>
                      <div className="truncate text-xs text-muted tabular-nums">
                        {p.transfers.length
                          ? p.transfers.map((tr) => `${name(tr.from)} → ${name(tr.to)} ${formatMoney(tr.amount)}`).join(' · ')
                          : `${s.date ?? ''} · ${t('home.receipts', { n: s.receipts })}`}
                      </div>
                    </div>
                    <Badge tone={unpaid > 0 ? 'amber' : 'green'}>{paymentStatus(t, p.transfers.length, p.paid)}</Badge>
                  </button>
                  <IconButton icon="more" label={t('home.tripMenu', { name: s.name || s.date || '' })} onClick={() => void openMenu(s.id)} />
                </LongPressItem>
              );
            })}
          </ul>
        </>
      )}

      {/* A long press on a session: its menu, as on its page. */}
      {menuFor && <SessionMenu key={menuFor.id} session={menuFor} open={menuOpen} onClose={() => setMenuOpen(false)} onOpen={() => navigate(sessions?.find((o) => o.id === menuFor.id)?.progress.settled ? { name: 'settle', id: menuFor.id } : { name: 'session', id: menuFor.id })} />}

      {needsBackup && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-control bg-warn-soft p-3 text-sm text-warn-deep ring-1 ring-warn-line">
          <span>{t('home.backupReminder')}</span>
          <Button onClick={() => navigate({ name: 'settings' })}>{t('home.backupNow')}</Button>
        </div>
      )}
    </Page>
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
          {s.name || s.date}
        </button>
        <div className="text-xs text-muted">
          {s.date} · {t('home.receipts', { n: s.receipts })} · {s.members.map((m) => m.initials).join(' ')}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {s.receipts > 0 && <span className="font-semibold tabular-nums">{total === null ? '—' : formatMoney(total)}</span>}
        <IconButton icon="more" label={t('home.tripMenu', { name: s.name || s.date || '' })} onClick={onMenu} />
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
