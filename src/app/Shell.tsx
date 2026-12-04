import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { Button } from '../components/ui.tsx';
import { useT } from './i18n.ts';
import { navigate, type Route } from './router.ts';

export function Page({ title, back, actions, children }: { title: string; back?: Route; actions?: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <div className="mx-auto flex min-h-full w-full max-w-lg flex-col">
      <header className="sticky top-0 z-10 flex items-center gap-1 border-b border-slate-200 bg-slate-50/95 px-2 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))] backdrop-blur">
        {back && (
          <Button variant="ghost" onClick={() => navigate(back)} aria-label={t('common.back')} className="px-3">
            ‹
          </Button>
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
      {!online && <div className="bg-amber-100 px-3 py-1 text-center text-xs text-amber-900">{t('common.offline')}</div>}
      {update && (
        <div className="flex items-center justify-center gap-3 bg-teal-800 px-3 py-1 text-sm text-white">
          {t('common.updateReady')}
          <button className="min-h-9 rounded-lg bg-white px-3 font-medium text-teal-900" onClick={() => void update()}>
            {t('common.updateNow')}
          </button>
        </div>
      )}
    </>
  );
}
