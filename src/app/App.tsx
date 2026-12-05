import { lazy, Suspense, useEffect } from 'react';
import { ConfirmHost, ToastHost } from '../components/ui.tsx';
import { db, requestPersistence } from '../storage/db.ts';
import { getSetting, purgeDraftPhotos } from '../storage/repo.ts';
import { useRoute } from './router.ts';
import { cacheFallbackCoreIfNeeded, cachePaddleAssets } from '../ocr-browser/warmup.ts';
import { StatusBar } from './Shell.tsx';
import { HomePage } from '../features/home/HomePage.tsx';
import { PeoplePage } from '../features/people/PeoplePage.tsx';
import { NewSessionPage } from '../features/session/NewSessionPage.tsx';
import { SessionPage } from '../features/session/SessionPage.tsx';
import { ReceiptPage } from '../features/review/ReceiptPage.tsx';
import { AssignPage } from '../features/assign/AssignPage.tsx';
import { SettlePage } from '../features/settle/SettlePage.tsx';
import { SettingsPage } from '../features/settings/SettingsPage.tsx';

// The capture page pulls in the OCR pipeline; load it only when needed.
const CapturePage = lazy(() => import('../features/capture/CapturePage.tsx').then((m) => ({ default: m.CapturePage })));

export function App() {
  const route = useRoute();
  useEffect(() => {
    void requestPersistence();
    void getSetting(db, 'photoRetentionDays', 7).then((days) => purgeDraftPhotos(db, days));
    // Best effort, each on its own; retried on next start.
    void cacheFallbackCoreIfNeeded().catch(() => undefined);
    void cachePaddleAssets().catch(() => undefined);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.name]);

  let page;
  switch (route.name) {
    case 'home':
      page = <HomePage />;
      break;
    case 'people':
      page = <PeoplePage />;
      break;
    case 'settings':
      page = <SettingsPage />;
      break;
    case 'newSession':
      page = <NewSessionPage />;
      break;
    case 'session':
      page = <SessionPage id={route.id} />;
      break;
    case 'capture':
      page = <CapturePage id={route.id} />;
      break;
    case 'receipt':
      page = <ReceiptPage id={route.id} receiptId={route.receiptId} />;
      break;
    case 'assign':
      page = <AssignPage id={route.id} />;
      break;
    case 'settle':
      page = <SettlePage id={route.id} />;
      break;
  }
  return (
    <div className="flex min-h-full flex-col">
      <StatusBar />
      <Suspense fallback={<p className="p-6 text-center text-slate-500">…</p>}>{page}</Suspense>
      <ConfirmHost />
      <ToastHost />
    </div>
  );
}
