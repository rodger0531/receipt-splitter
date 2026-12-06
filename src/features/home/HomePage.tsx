import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import { db } from '../../storage/db.ts';
import { getSetting, listSessions, startQuickSession } from '../../storage/repo.ts';
import { addPhotos, useAutoScan } from '../../app/scanFlow.ts';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { useState } from 'react';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Badge, Button, Card, Icon, IconButton, toast } from '../../components/ui.tsx';
import { sessionTotal } from '../common.tsx';

export function HomePage() {
  const t = useT();
  const sessions = useLiveQuery(() => listSessions(db), []);
  const hasPeople = useLiveQuery(async () => (await db.people.toArray()).some((p) => !p.archived), []);
  const [busy, setBusy] = useState(false);

  /** One tap: new session with last time's people, store the photos, scan on the capture page. */
  const quickScan = async (files: File[]) => {
    setBusy(true);
    try {
      const s = await startQuickSession(db);
      if (!s) return navigate({ name: 'people' });
      for (const name of await addPhotos(s.id, files)) toast(t('capture.decodeFailed', { name }));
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

  return (
    <Page
      title={t('app.title')}
      actions={
        <>
          <Button variant="ghost" onClick={() => navigate({ name: 'people' })}>
            {t('home.people')}
          </Button>
          <IconButton icon="settings" label={t('home.settings')} onClick={() => navigate({ name: 'settings' })} />
        </>
      }
    >
      {hasPeople === false ? (
        <Button variant="primary" className="w-full text-base" onClick={() => navigate({ name: 'people' })}>
          {t('home.quickScanSetup')}
        </Button>
      ) : (
        <PhotoPicker className="min-h-16 w-full flex-col bg-teal-700 text-white" onFiles={(f) => void quickScan(f)} disabled={busy || hasPeople === undefined}>
          <span className="inline-flex items-center gap-2 text-lg">
            <Icon name="camera" size={20} />
            {busy ? t('home.preparing') : t('home.quickScan')}
          </span>
          <span className="text-xs font-normal opacity-90">{t('home.quickScanHelp')}</span>
        </PhotoPicker>
      )}
      <Button variant="ghost" className="w-full" onClick={() => navigate({ name: 'newSession' })}>
        <Icon name="plus" size={16} />
        {t('home.manualSession')}
      </Button>
      <h2 className="px-1 pt-2 text-sm font-semibold text-slate-500">{t('home.sessions')}</h2>
      {sessions?.length === 0 && <p className="px-1 text-sm text-slate-500">{t('home.empty')}</p>}
      <ul className="flex flex-col gap-2">
        {sessions?.map((s) => {
          const total = sessionTotal(s);
          const reviewed = s.receipts.length > 0 && s.receipts.every((r) => r.reviewed);
          return (
            <li key={s.id}>
              <button className="w-full text-left" onClick={() => navigate({ name: 'session', id: s.id })}>
                <Card className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{s.name || s.date}</div>
                    <div className="text-xs text-slate-500">
                      {s.date} · {t('home.receipts', { n: s.receipts.length })} · {s.members.map((m) => m.initials).join(' ')}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="tabular-nums">{total === null ? '—' : formatMoney(total)}</span>
                    <Badge tone={reviewed ? 'green' : 'slate'}>{reviewed ? t('status.reviewed') : t('status.draft')}</Badge>
                  </div>
                </Card>
              </button>
            </li>
          );
        })}
      </ul>
      {needsBackup && (
        <div className="flex items-center justify-between gap-2 mt-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <span>{t('home.backupReminder')}</span>
          <Button onClick={() => navigate({ name: 'settings' })}>{t('home.backupNow')}</Button>
        </div>
      )}
    </Page>
  );
}
