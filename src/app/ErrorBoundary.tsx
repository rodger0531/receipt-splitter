import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '../components/ui.tsx';
import { useT } from './i18n.ts';
import { navigate, parseRoute } from './router.ts';

/**
 * A page that throws while rendering, or whose code fails to load (a dropped connection on the first visit), would
 * otherwise blank the whole app. This keeps the bars and offers a reload, or Home. The parent keys it by route, so
 * moving to another page tries again (a page whose code failed to load is loaded again: see lazyPage).
 */
// `failed` apart from `error`: whatever was thrown (`undefined` too) shows the error, never the page throwing it again.
type State = { failed: boolean; error: unknown };

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false, error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  override render() {
    return this.state.failed ? <PageError error={this.state.error} /> : this.props.children;
  }
}

function PageError({ error }: { error: unknown }) {
  const t = useT();
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="mx-auto flex w-full max-w-lg flex-col items-center gap-3 p-6 text-center">
      <h1 className="text-lg font-semibold">{t('error.title')}</h1>
      <p className="text-sm text-muted">{t('error.body')}</p>
      <p className="max-w-full break-words font-mono text-xs text-faint">{message}</p>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => location.reload()}>
          {t('error.reload')}
        </Button>
        {/* On Home itself, going Home would change nothing: only Reload is offered. */}
        {parseRoute(location.hash).name !== 'home' && <Button onClick={() => navigate({ name: 'home' })}>{t('nav.home')}</Button>}
      </div>
    </div>
  );
}
