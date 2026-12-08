// The opening screen: OnlyFunds on a receipt, shown for a moment when the site is opened. Then a red 已結清 PAID stamp
// lands on it (the receipt jolts), and the receipt slides down off the screen: settled, like a trip at its end.
// A tap, Enter or any key skips it. It never waits for anything loading behind it (the OCR engine, the database).
import { useEffect, useRef, useState } from 'react';
import { Wordmark } from './Shell.tsx';

/** When the stamp lands, how long the stamped receipt stays to be read, and how long it takes to slide away. */
const STAMP_MS = 1500;
const HOLD_MS = 1200;
const LEAVE_MS = STAMP_MS + HOLD_MS;
const SLIDE_MS = 450;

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

type Phase = 'shown' | 'stamped' | 'leaving';

export function Splash({ onDone }: { onDone: () => void }) {
  const [phase, setPhase] = useState<Phase>('shown');
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    markShown();
    // Focused, so a screen reader announces it and Enter skips it.
    button.current?.focus({ preventScroll: true });
    // With reduced motion the stamp just appears, and the receipt goes without sliding (no leaving phase at all).
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const stamp = setTimeout(() => setPhase('stamped'), STAMP_MS);
    const leave = still ? undefined : setTimeout(() => setPhase('leaving'), LEAVE_MS);
    const done = setTimeout(onDone, LEAVE_MS + (still ? 0 : SLIDE_MS));
    const skip = () => onDone();
    window.addEventListener('keydown', skip);
    return () => {
      clearTimeout(stamp);
      clearTimeout(leave);
      clearTimeout(done);
      window.removeEventListener('keydown', skip);
    };
  }, [onDone]);

  const stamped = phase !== 'shown';
  const leaving = phase === 'leaving';
  const leader = <span aria-hidden className="mb-1 flex-1 border-b-2 border-dotted border-line-strong" />;
  return (
    // One full-screen button over the page, which loads underneath: what it says is its name, and pressing it skips it.
    // As the receipt slides away, its background clears to show the page, and taps go through to it.
    <button
      ref={button}
      type="button"
      aria-label="OnlyFunds：沒有情色，只有金額。No nudity. Just numbers.（點一下略過）"
      data-testid="splash"
      onClick={onDone}
      className={`fixed inset-0 z-50 flex cursor-default items-center justify-center overflow-hidden px-5 outline-none transition-colors duration-[450ms] ease-in motion-reduce:transition-none ${leaving ? 'pointer-events-none bg-transparent' : 'bg-page'}`}
    >
      {/* The receipt: jolts when the stamp hits, then drops off the bottom with a slight tilt (a small lift first). */}
      <span
        aria-hidden
        className={`relative flex w-[300px] max-w-full flex-col text-left transition-[translate,rotate] duration-[450ms] ease-[cubic-bezier(0.45,-0.3,0.8,0.4)] motion-reduce:animate-none motion-reduce:transition-none ${stamped ? 'animate-jolt' : ''} ${leaving ? 'translate-y-[110vh] rotate-6' : ''}`}
      >
        <span className="flex flex-col gap-[18px] rounded-t-md bg-card px-6 pb-6 pt-8 shadow-[0_20px_40px_rgba(15,23,42,0.08)]">
          <span className="block text-center text-[38px] leading-tight">
            <Wordmark />
          </span>
          <span className="block border-t-2 border-dashed border-line-strong" />
          <span className="relative block">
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
            {/* The stamp, centred on the amounts so it covers the dotted leaders and both amounts stay readable, at any
                receipt width: a double-ruled red box (the outer rule a ring that follows the corners), tilted as a hand
                would press it. */}
            {stamped && (
              <span
                data-testid="splash-stamp"
                className="absolute left-1/2 top-1/2 flex w-max -translate-x-1/2 -translate-y-1/2 -rotate-12 flex-col items-center rounded-lg border-[3px] border-stamp px-3 pb-1 pt-0.5 text-stamp shadow-[0_0_0_2px_var(--color-card),0_0_0_4px_var(--color-stamp)] animate-stamp motion-reduce:animate-none"
              >
                <span className="pl-[0.15em] text-[28px] font-black leading-tight tracking-[0.15em]">已結清</span>
                <span className="pl-[0.4em] text-xs font-bold tracking-[0.4em]">PAID</span>
              </span>
            )}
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
