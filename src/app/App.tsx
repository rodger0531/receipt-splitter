import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType } from 'react';
import { ConfirmHost, ToastHost } from '../components/ui.tsx';
import { db, requestPersistence } from '../storage/db.ts';
import { getSetting, purgeDraftPhotos, syncOverviews } from '../storage/repo.ts';
import { routePath, useRoute } from './router.ts';
import { cacheFallbackCoreIfNeeded, cachePaddleAssets } from '../ocr-browser/warmup.ts';
import { SaveErrors } from './SaveErrors.tsx';
import { StatusBar } from './Shell.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { Splash, splashDue } from './Splash.tsx';
import { HomePage } from '../features/home/HomePage.tsx';

// Home is in the main bundle; every other page is its own chunk (the capture page also pulls in the
// OCR pipeline). All are fetched right after start, so navigating never waits; offline they are precached.
const pages = {
  people: () => import('../features/people/PeoplePage.tsx').then((m) => ({ default: m.PeoplePage })),
  settings: () => import('../features/settings/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })),
  newSession: () => import('../features/session/NewSessionPage.tsx').then((m) => ({ default: m.NewSessionPage })),
  session: () => import('../features/session/SessionPage.tsx').then((m) => ({ default: m.SessionPage })),
  capture: () => import('../features/capture/CapturePage.tsx').then((m) => ({ default: m.CapturePage })),
  receipt: () => import('../features/review/ReceiptPage.tsx').then((m) => ({ default: m.ReceiptPage })),
  assign: () => import('../features/assign/AssignPage.tsx').then((m) => ({ default: m.AssignPage })),
  settle: () => import('../features/settle/SettlePage.tsx').then((m) => ({ default: m.SettlePage })),
  insights: () => import('../features/insights/InsightsPage.tsx').then((m) => ({ default: m.InsightsPage })),
};
/**
 * A lazy page that is loaded again after a failed load (a dropped connection) once the user goes to another page:
 * React.lazy keeps a failed import for good, so coming back would show the same failure until a reload. Not swapped at
 * once, or React would retry the new load straight away, again and again while offline, and never show the error.
 */
function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const make = () =>
    lazy(() =>
      load().catch((e: unknown) => {
        window.addEventListener('hashchange', () => (current = make()), { once: true });
        throw e;
      }),
    );
  let current = make();
  return (props: P) => {
    const Page = current;
    return <Page {...props} />;
  };
}
const PeoplePage = lazyPage(pages.people);
const SettingsPage = lazyPage(pages.settings);
const NewSessionPage = lazyPage(pages.newSession);
const SessionPage = lazyPage(pages.session);
const CapturePage = lazyPage(pages.capture);
const ReceiptPage = lazyPage(pages.receipt);
const AssignPage = lazyPage(pages.assign);
const SettlePage = lazyPage(pages.settle);
const InsightsPage = lazyPage(pages.insights);

export function App() {
  const route = useRoute();
  // The opening screen, once per visit to the site: not on page changes, nor on a reload in the same tab.
  const [splash, setSplash] = useState(splashDue);
  const endSplash = useCallback(() => setSplash(false), []);
  // While the splash covers the page, the page is inert: no key (Shift+Tab, Enter) or tap reaches a control under it.
  const [released, setReleased] = useState(false);
  const releaseSplash = useCallback(() => setReleased(true), []);
  const covered = splash && !released;
  useEffect(() => {
    void requestPersistence();
    void syncOverviews(db).catch(() => undefined); // normally nothing to fix: every save keeps them in step
    void getSetting(db, 'photoRetentionDays', 7).then((days) => purgeDraftPhotos(db, days));
    // Best effort, each on its own; retried on next start.
    void cacheFallbackCoreIfNeeded().catch(() => undefined);
    void cachePaddleAssets().catch(() => undefined);
    // Load the other pages once the first screen is up.
    const prefetch = () => Object.values(pages).forEach((load) => void load().catch(() => undefined));
    if ('requestIdleCallback' in window) requestIdleCallback(prefetch, { timeout: 2000 });
    else setTimeout(prefetch, 500);
  }, []);
  // Every new route opens at the top: also session to session (a return's trail links to its trip).
  const path = routePath(route);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);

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
    case 'insights':
      page = <InsightsPage />;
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
      page = <ReceiptPage id={route.id} receiptId={route.receiptId} target={route.focus} />;
      break;
    case 'assign':
      page = <AssignPage id={route.id} target={route.focus} />;
      break;
    case 'settle':
      page = <SettlePage id={route.id} />;
      break;
  }
  return (
    <div className="flex min-h-full flex-col">
      <div className="contents" inert={covered}>
        <StatusBar />
        {'id' in route && <SaveErrors id={route.id} />}
        <ErrorBoundary key={path}>
          <Suspense fallback={<p className="p-6 text-center text-muted">…</p>}>{page}</Suspense>
        </ErrorBoundary>
        <ConfirmHost />
        <ToastHost />
      </div>
      {splash && <Splash onDone={endSplash} onRelease={releaseSplash} />}
    </div>
  );
}
