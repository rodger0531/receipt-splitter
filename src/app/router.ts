// Minimal hash router (GitHub Pages has no server-side routing).
import type { ProgressView } from '../core/overview.ts';
import type { Step } from '../core/progress.ts';
import { useSyncExternalStore } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'people' }
  | { name: 'settings' }
  | { name: 'insights' }
  | { name: 'newSession' }
  | { name: 'session'; id: string }
  | { name: 'capture'; id: string }
  | { name: 'receipt'; id: string; receiptId: string; focus?: string }
  | { name: 'assign'; id: string; focus?: string }
  | { name: 'settle'; id: string };

/** Where a trip's step is done; by default its next one. With nothing to check, that is the trip's page (its receipts). */
export function tripStepRoute(id: string, progress: Pick<ProgressView, 'next' | 'toCheck'>, step: Step = progress.next): Route {
  if (step === 'scan') return { name: 'capture', id };
  if (step === 'review') return progress.toCheck ? { name: 'receipt', id, receiptId: progress.toCheck.id } : { name: 'session', id };
  return { name: step, id };
}

export function parseRoute(hash: string): Route {
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s; // a malformed escape (a cut-off link): kept as text, so the page says it is missing
    }
  };
  const query = hash.indexOf('?');
  const path = query === -1 ? hash : hash.slice(0, query);
  const focus = query === -1 ? null : new URLSearchParams(hash.slice(query + 1)).get('focus');
  const parts = path.replace(/^#\/?/, '').split('/').filter(Boolean).map(decode);
  const [a, b, c, d] = parts;
  if (a === 'people') return { name: 'people' };
  if (a === 'settings') return { name: 'settings' };
  if (a === 'insights') return { name: 'insights' };
  if (a === 'new') return { name: 'newSession' };
  if (a === 's' && b) {
    if (c === 'capture') return { name: 'capture', id: b };
    if (c === 'assign') return { name: 'assign', id: b, ...(focus ? { focus } : {}) };
    if (c === 'settle') return { name: 'settle', id: b };
    if (c === 'r' && d) return { name: 'receipt', id: b, receiptId: d, ...(focus ? { focus } : {}) };
    return { name: 'session', id: b };
  }
  return { name: 'home' };
}

export function routePath(r: Route): string {
  switch (r.name) {
    case 'home':
      return '#/';
    case 'people':
      return '#/people';
    case 'settings':
      return '#/settings';
    case 'insights':
      return '#/insights';
    case 'newSession':
      return '#/new';
    case 'session':
      return `#/s/${r.id}`;
    case 'capture':
      return `#/s/${r.id}/capture`;
    case 'receipt':
      return `#/s/${r.id}/r/${r.receiptId}${r.focus ? `?focus=${encodeURIComponent(r.focus)}` : ''}`;
    case 'assign':
      return `#/s/${r.id}/assign${r.focus ? `?focus=${encodeURIComponent(r.focus)}` : ''}`;
    case 'settle':
      return `#/s/${r.id}/settle`;
  }
}

export const navigate = (r: Route, opts: { replace?: boolean } = {}) => {
  if (opts.replace) location.replace(routePath(r));
  else location.hash = routePath(r);
};

const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  return parseRoute(hash);
}
