import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import { sessionProgress, type SessionProgress } from '../../core/progress.ts';
import type { Person, Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { getSetting, listSessions, startQuickSession } from '../../storage/repo.ts';
import { addPhotos, useAutoScan } from '../../app/scanFlow.ts';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { useLongPress } from '../../components/longPress.ts';
import { SessionMenu } from '../session/SessionMenu.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT, type T } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Page, Wordmark } from '../../app/Shell.tsx';
import { Badge, Button, Icon, IconButton, MemberChip, toast } from '../../components/ui.tsx';
import { allSlogansSeen, pickSlogan, rememberSlogan, seenSlogans, SLOGANS } from '../../app/slogans.ts';
import { nextLabel, sessionTotal, Steps } from '../common.tsx';

/**
 * Each session's progress (a full settlement) is worked out again only when the session was saved since: Home lists
 * every trip and renders often (a tap, the menu), and years of trips would make each render slow on a phone. Keyed by
 * `updatedAt`, which every save of a changed session stamps (saveSession).
 */
const progressCache = new Map<string, { at: string; p: SessionProgress }>();
function progressOf(s: Session): SessionProgress {
  const hit = progressCache.get(s.id);
  if (hit?.at === s.updatedAt) return hit.p;
  const p = sessionProgress(s);
  progressCache.set(s.id, { at: s.updatedAt, p });
  return p;
}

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
  const sessions = useLiveQuery(() => listSessions(db), []);
  const people = useLiveQuery(() => db.people.toArray(), []);
  const hasPeople = people?.some((p) => !p.archived);
  const [busy, setBusy] = useState(false);
  // The session a long press opened the menu for. It stays mounted once closed: an action it starts (a return) shows
  // its own sheet from there.
  const [menuFor, setMenuFor] = useState<Session | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const openMenu = (s: Session) => {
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
    } finally {
      setBusy(false);
    }
  };
  const needsBackup = useLiveQuery(async () => {
    const last = await getSetting<string | null>(db, 'lastBackupAt', null);
    return (await db.sessions.count()) > 0 && (!last || Date.now() - Date.parse(last) > 30 * 86_400_000);
  }, []);

  // Sessions with something left to do come first; settled ones are history.
  const all = sessions?.map((s) => ({ s, p: progressOf(s) })) ?? [];
  const open = all.filter(({ p }) => !p.settled);
  const done = all.filter(({ p }) => p.settled);
  // The people a quick scan will use, as startQuickSession picks them: last session's, with current names and colours,
  // archived ones dropped.
  const lastPeople = (sessions?.find((s) => !s.returnOf)?.members ?? []).map((m) => people?.find((p) => p.id === m.personId)).filter((p): p is Person => !!p && !p.archived);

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
      {hasPeople === false ? (
        <Button variant="primary" size="lg" className="w-full" onClick={() => navigate({ name: 'people' })}>
          {t('home.quickScanSetup')}
        </Button>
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
            <PhotoPicker camera className="bg-on-fill font-semibold text-accent-strong" onFiles={(f) => void quickScan(f)} disabled={busy || hasPeople === undefined}>
              {t('capture.camera')}
            </PhotoPicker>
            <PhotoPicker className="ring-1 ring-on-fill/60" onFiles={(f) => void quickScan(f)} disabled={busy || hasPeople === undefined}>
              {t('capture.gallery')}
            </PhotoPicker>
          </div>
        </section>
      )}
      <Button variant="ghost" className="w-full" onClick={() => navigate({ name: 'newSession' })}>
        <Icon name="plus" size={16} />
        {t('home.manualSession')}
      </Button>

      {sessions?.length === 0 && <p className="px-1 text-sm text-muted">{t('home.empty')}</p>}

      {open.length > 0 && (
        <>
          <h2 className="px-1 pt-2 text-sm font-semibold text-muted">{t('home.inProgress')}</h2>
          <ul className="flex flex-col gap-2">
            {open.map(({ s, p }) => (
              <LongPressItem key={s.id} onLongPress={() => openMenu(s)} className="relative flex flex-col gap-3 rounded-card bg-card p-4 shadow-sm ring-1 ring-line">
                {/* The session's name is the control; its tap area stretches over the whole card, so the steps stay a real list. */}
                <SessionHeading s={s} t={t} onOpen={() => navigate({ name: 'session', id: s.id })} />
                <Steps progress={p} t={t} compact />
                <span className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control bg-accent-tint px-3 text-sm font-semibold text-accent-deep">
                  {t('home.continue', { action: nextLabel(p, t) })}
                  <Icon name="next" size={14} />
                </span>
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
                <LongPressItem key={s.id} onLongPress={() => openMenu(s)} className="border-b border-line-soft last:border-b-0">
                  <button className="flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => navigate({ name: 'settle', id: s.id })}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{s.name || s.date}</div>
                      <div className="truncate text-xs text-muted tabular-nums">
                        {p.transfers.length
                          ? p.transfers.map((tr) => `${name(tr.from)} → ${name(tr.to)} ${formatMoney(tr.amount)}`).join(' · ')
                          : `${s.date ?? ''} · ${t('home.receipts', { n: s.receipts.length })}`}
                      </div>
                    </div>
                    {unpaid > 0 ? <Badge tone="amber">{t('home.unpaid', { n: unpaid })}</Badge> : <Badge tone="green">{t('home.allPaid')}</Badge>}
                  </button>
                </LongPressItem>
              );
            })}
          </ul>
        </>
      )}

      {/* A long press on a session: its menu, as on its page. */}
      {menuFor && <SessionMenu key={menuFor.id} session={menuFor} open={menuOpen} onClose={() => setMenuOpen(false)} onOpen={() => navigate(progressOf(menuFor).settled ? { name: 'settle', id: menuFor.id } : { name: 'session', id: menuFor.id })} />}

      {needsBackup && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-control bg-warn-soft p-3 text-sm text-warn-deep ring-1 ring-warn-line">
          <span>{t('home.backupReminder')}</span>
          <Button onClick={() => navigate({ name: 'settings' })}>{t('home.backupNow')}</Button>
        </div>
      )}
    </Page>
  );
}

function SessionHeading({ s, t, onOpen }: { s: Session; t: T; onOpen: () => void }) {
  const total = sessionTotal(s);
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <button
          type="button"
          onClick={onOpen}
          className="block max-w-full truncate text-left font-semibold focus-visible:outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:outline-2 focus-visible:after:outline-focus"
        >
          {s.name || s.date}
        </button>
        <div className="text-xs text-muted">
          {s.date} · {t('home.receipts', { n: s.receipts.length })} · {s.members.map((m) => m.initials).join(' ')}
        </div>
      </div>
      {s.receipts.length > 0 && <span className="font-semibold tabular-nums">{total === null ? '—' : formatMoney(total)}</span>}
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
