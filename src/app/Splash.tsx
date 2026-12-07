// The opening screen: OnlyFunds on a receipt, shown for a moment when the app opens, then faded into the page.
// A tap or any key skips it. It never waits for anything loading behind it (the OCR engine, the database).
import { useEffect, useState } from 'react';

/** How long the receipt stays, and how long it takes to fade out (none when the phone asks for reduced motion). */
export const SPLASH_MS = 1200;
const FADE_MS = 300;

export function Splash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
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
    // Decoration over the page, which is already there underneath: hidden from screen readers; a tap skips it.
    <div
      aria-hidden
      data-testid="splash"
      onClick={onDone}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-page px-10 transition-opacity duration-300 ${leaving ? 'opacity-0' : 'opacity-100'}`}
    >
      <div className="flex w-[300px] max-w-full flex-col">
        <div className="flex flex-col gap-[18px] rounded-t-md bg-card px-6 pb-6 pt-8 shadow-[0_20px_40px_rgba(15,23,42,0.08)]">
          <p className="text-center text-[38px] leading-tight tracking-tight">
            <span className="font-normal text-brand-light">Only</span>
            <span className="font-extrabold text-brand">Funds</span>
          </p>
          <div className="border-t-2 border-dashed border-line-strong" />
          <div className="flex flex-col gap-2.5 font-mono text-[15px] tabular-nums text-label">
            <div className="flex gap-2">
              <span>情色</span>
              {leader}
              <span>NT$0</span>
            </div>
            <div className="flex gap-2">
              <span>金額</span>
              {leader}
              <span className="font-bold text-brand">全部</span>
            </div>
          </div>
          <div className="border-t-2 border-dashed border-line-strong" />
          <p className="flex flex-col gap-1.5 text-center">
            <span className="text-[17px] font-bold text-ink">沒有情色，只有金額。</span>
            <span className="text-sm text-secondary">No nudity. Just numbers.</span>
          </p>
        </div>
        {/* The receipt's torn edge, in the card's colour. */}
        <svg aria-hidden className="block h-3.5 w-full text-card" viewBox="0 0 300 14" preserveAspectRatio="none">
          <path d={`M0 0h300v2l${'-12.5 12-12.5-12'.repeat(12)}L0 2z`} fill="currentColor" />
        </svg>
      </div>
    </div>
  );
}
