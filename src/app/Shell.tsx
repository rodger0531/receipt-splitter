import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { Icon, IconButton, useHeight } from '../components/ui.tsx';
import { useT, type T } from './i18n.ts';
import { navigate, routePath, type Route } from './router.ts';
import { allSlogansSeen } from './slogans.ts';

/** One level above the current page. Without `to` it is shown but not a link (a page that no longer exists). */
export type Crumb = { label: string; to?: Route };

/**
 * A page: its header, then its content. With a `trail` (every page but Home), the header shows where the page is:
 * the pages above it, each a link, over the page's title in large type. Once the title scrolls away, the bar keeps
 * the back button and the title (the trail scrolls away with it). `back` defaults to the last page of the trail.
 */
export function Page({ title, titleAction, subtitle, back, trail, actions, children }: { title: ReactNode; /** A button beside the large title (an edit pencil). */ titleAction?: ReactNode; /** A line under a page's title in the bar (Home's slogan). */ subtitle?: string; back?: Route; trail?: Crumb[]; actions?: ReactNode; children: ReactNode }) {
  const t = useT();
  const up = back ?? [...(trail ?? [])].reverse().find((c) => c.to)?.to;
  const backButton = up && <IconButton icon="back" label={t('common.back')} onClick={() => navigate(up)} />;
  // The large title out of view: the bar shows the title in place of the trail.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const hasTrail = trail !== undefined;
  // The bar is taller on a phone with a notch (safe area): the title counts as gone once it is under the bar.
  const [barRef, barHeight] = useHeight<HTMLElement>(56);
  const under = Math.round(barHeight);
  useEffect(() => {
    const el = titleRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setScrolled(!e!.isIntersecting), { rootMargin: `-${under}px 0px 0px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [hasTrail, under]);
  const bar = 'sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-page/95 px-2 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))] backdrop-blur';
  return (
    <div className="mx-auto flex min-h-full w-full max-w-lg flex-col">
      {trail ? (
        <>
          <header ref={barRef} className={bar}>
            {backButton}
            {scrolled ? (
              <span aria-hidden className="min-w-0 flex-1 truncate px-2 text-lg font-semibold">{title}</span>
            ) : (
              <Breadcrumbs trail={trail} t={t} />
            )}
            {actions}
          </header>
          <div className="flex items-start gap-1 px-4 pt-2">
            <h1 ref={titleRef} className="min-w-0 break-words text-2xl font-bold leading-tight">{title}</h1>
            {titleAction && <span className="-my-1.5 shrink-0">{titleAction}</span>}
          </div>
        </>
      ) : (
        <header className={bar}>
          {backButton}
          {subtitle ? (
            <div className="min-w-0 flex-1 px-2">
              <h1 className="truncate text-xl font-semibold leading-snug">{title}</h1>
              {/* One line on most phones; on the narrowest it wraps rather than cutting the slogan off. */}
              <p className="text-xs leading-snug text-secondary">{subtitle}</p>
            </div>
          ) : (
            <h1 className="min-w-0 flex-1 truncate px-2 text-lg font-semibold">{title}</h1>
          )}
          {actions}
        </header>
      )}
      <main className="flex flex-1 flex-col gap-3 p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}

const Sep = () => (
  <li aria-hidden className="flex shrink-0 text-faint">
    <Icon name="crumb" size={12} />
  </li>
);

function CrumbLink({ c, cut }: { c: Crumb; cut?: boolean }) {
  const cls = `flex min-h-11 items-center rounded-control px-1.5 text-sm font-medium whitespace-nowrap ${cut ? 'min-w-0' : 'shrink-0'}`;
  const text = <span className={cut ? 'block max-w-[11rem] truncate' : undefined}>{c.label}</span>;
  return c.to ? (
    <a href={routePath(c.to)} className={`${cls} text-link hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-focus`} title={c.label}>
      {text}
    </a>
  ) : (
    <span className={`${cls} text-secondary`} title={c.label}>
      {text}
    </span>
  );
}

/**
 * The pages above this one, Home first. Names that do not fit are shortened; with more than two levels the middle
 * ones fold into "…", which lists them. A › after the last level says "the title below is inside it"; Home alone
 * gets none (it would point at nothing).
 */
function Breadcrumbs({ trail, t }: { trail: Crumb[]; t: T }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // Opened: focus its first page, so the keyboard continues in the list.
    box.current?.querySelector<HTMLElement>('ul a')?.focus();
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return;
        setOpen(false);
        button.current?.focus(); // back where the user was
      } else if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const folded = trail.length > 2 ? trail.slice(1, -1) : [];
  const shown = folded.length ? [trail[0]!, trail[trail.length - 1]!] : trail;
  return (
    <nav aria-label={t('nav.where')} className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center">
        {shown.map((c, i) => (
          <Fragment key={`${i}-${c.label}`}>
            {i > 0 && <Sep />}
            {i === 1 && folded.length > 0 && (
              <>
                <li ref={box} className="relative flex shrink-0">
                  <button
                    ref={button}
                    type="button"
                    aria-expanded={open}
                    aria-label={t('nav.folded', { n: folded.length })}
                    onClick={() => setOpen(!open)}
                    className={`flex min-h-11 min-w-11 items-center justify-center rounded-control text-base font-bold text-link focus-visible:outline-2 focus-visible:outline-focus ${open ? 'bg-accent-soft' : 'hover:bg-accent-soft'}`}
                  >
                    …
                  </button>
                  {open && (
                    <ul className="absolute -left-16 top-full z-20 mt-1 flex w-60 flex-col rounded-card bg-card p-2 shadow-lg ring-1 ring-line">
                      {folded.map((f, k) => (
                        <li key={k}>
                          {f.to ? (
                            <a href={routePath(f.to)} onClick={() => setOpen(false)} className="flex min-h-12 items-center rounded-control px-3 text-sm font-medium text-link hover:bg-accent-soft">
                              {f.label}
                            </a>
                          ) : (
                            <span className="flex min-h-12 items-center px-3 text-sm text-secondary">{f.label}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
                <Sep />
              </>
            )}
            <li className={i ? 'flex min-w-0' : 'flex shrink-0'}>
              <CrumbLink c={c} cut={i > 0} />
            </li>
          </Fragment>
        ))}
        {trail.length > 1 && <Sep />}
      </ol>
    </nav>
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

/**
 * The app's name as a wordmark: "Only" light, "Funds" bold, close together, in two shades of the app's teal; in gold
 * once every slogan has been seen on this device.
 */
export function Wordmark() {
  const gold = allSlogansSeen();
  const goldText = 'bg-gradient-to-b from-amber-300 via-amber-500 to-amber-700 bg-clip-text text-transparent';
  return (
    <span className="tracking-tight" data-gold={gold || undefined}>
      <span className={`font-normal ${gold ? goldText : 'text-brand-light'}`}>Only</span>
      <span className={`font-extrabold ${gold ? goldText : 'text-brand'}`}>Funds</span>
    </span>
  );
}
