// The opening screen: OnlyFunds on a receipt, shown for a moment when the site is opened, then faded into the page.
// A tap, Enter or any key skips it. It never waits for anything loading behind it (the OCR engine, the database).
import { useEffect, useRef, useState } from 'react';
import { Wordmark } from './Shell.tsx';

/** How long the receipt stays, and how long it takes to fade out (none when the phone asks for reduced motion). */
export const SPLASH_MS = 1200;
const FADE_MS = 300;

const SHOWN = 'splashShown';

/**
 * Once per browser session: a reload in the same tab (an update, iOS reopening the installed app) skips it. Only
 * reads (safe while rendering); the splash marks itself shown once it is on screen.
 */
export function splashDue(): boolean {
  try {
    return !sessionStorage.getItem(SHOWN);
  } catch {
    return true; // no session storage (blocked site data): show it, as on any first visit
  }
}

function markShown() {
  try {
    sessionStorage.setItem(SHOWN, '1');
  } catch {
    // Not remembered: a reload shows it again.
  }
}

export function Splash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    markShown();
    // Focused, so a screen reader announces it and Enter skips it.
    button.current?.focus({ preventScroll: true });
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fade = setTimeout(() => setLeaving(true), SPLASH_MS);
    const done = setTimeout(onDone, SPLASH_MS + (still ? 0 : FADE_MS));
    const skip = () => onDone();
    window.addEventListener('keydown', skip);
    return () => {
      clearTimeout(fade);
      clearTimeout(done);
      window.removeEventListener('keydown', skip);
    };
  }, [onDone]);

  const leader = <span aria-hidden className="mb-1 flex-1 border-b-2 border-dotted border-line-strong" />;
  return (
    // One full-screen button over the page, which loads underneath: what it says is its name, and pressing it skips it.
    <button
      ref={button}
      type="button"
      aria-label="OnlyFunds：沒有情色，只有金額。No nudity. Just numbers.（點一下略過）"
      data-testid="splash"
      onClick={onDone}
      className={`fixed inset-0 z-50 flex cursor-default items-center justify-center bg-page px-10 outline-none transition-opacity duration-300 motion-reduce:transition-none ${leaving ? 'opacity-0' : 'opacity-100'}`}
    >
      <span aria-hidden className="flex w-[300px] max-w-full flex-col text-left">
        <span className="flex flex-col gap-[18px] rounded-t-md bg-card px-6 pb-6 pt-8 shadow-[0_20px_40px_rgba(15,23,42,0.08)]">
          <span className="block text-center text-[38px] leading-tight">
            <Wordmark />
          </span>
          <span className="block border-t-2 border-dashed border-line-strong" />
          <span className="flex flex-col gap-2.5 font-mono text-[15px] tabular-nums text-label">
            <span className="flex gap-2">
              <span>情色</span>
              {leader}
              <span>NT$0</span>
            </span>
            <span className="flex gap-2">
              <span>金額</span>
              {leader}
              <span className="font-bold text-brand">全部</span>
            </span>
          </span>
          <span className="block border-t-2 border-dashed border-line-strong" />
          <span className="flex flex-col gap-1.5 text-center">
            <span className="text-[17px] font-bold text-ink">沒有情色，只有金額。</span>
            <span className="text-sm text-secondary">No nudity. Just numbers.</span>
          </span>
        </span>
        {/* The receipt's torn edge, in the card's colour. */}
        <svg className="block h-3.5 w-full text-card" viewBox="0 0 300 14" preserveAspectRatio="none">
          <path d={`M0 0h300v2l${'-12.5 12-12.5-12'.repeat(12)}L0 2z`} fill="currentColor" />
        </svg>
      </span>
    </button>
  );
}
