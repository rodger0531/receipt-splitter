import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { IconButton } from '../components/ui.tsx';
import { useT } from './i18n.ts';
import { navigate, type Route } from './router.ts';

export function Page({ title, back, actions, children }: { title: string; back?: Route; actions?: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <div className="mx-auto flex min-h-full w-full max-w-lg flex-col">
      <header className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-page/95 px-2 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))] backdrop-blur">
        {back && (
          <IconButton icon="back" label={t('common.back')} onClick={() => navigate(back)} />
        )}
        <h1 className="min-w-0 flex-1 truncate px-2 text-lg font-semibold">{title}</h1>
        {actions}
      </header>
      <main className="flex flex-1 flex-col gap-3 p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}

const onlineSub = (cb: () => void) => {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
};

/** Offline indicator and the service-worker update prompt (never reloads by itself, so drafts are safe). */
export function StatusBar() {
  const t = useT();
  const online = useSyncExternalStore(onlineSub, () => navigator.onLine);
  const [update, setUpdate] = useState<null | (() => Promise<void>)>(null);
  useEffect(() => {
    if (import.meta.env.DEV) return;
    const updateSW = registerSW({ onNeedRefresh: () => setUpdate(() => () => updateSW(true)) });
  }, []);
  return (
    <>
      {!online && <div className="bg-warn-tint px-3 py-1 text-center text-xs text-warn-deep">{t('common.offline')}</div>}
      {update && (
        <div className="flex items-center justify-center gap-3 bg-accent-strong px-3 py-1 text-sm text-on-fill">
          {t('common.updateReady')}
          <button className="min-h-9 rounded-lg bg-card px-3 font-medium text-accent-deep" onClick={() => void update()}>
            {t('common.updateNow')}
          </button>
        </div>
      )}
    </>
  );
}
