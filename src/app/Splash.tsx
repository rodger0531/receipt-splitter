// The opening screen: OnlyFunds (its icon over its name) on a receipt, shown for a moment when the site is opened. Then
// a red stamp lands and the receipt burns away. A tap or key dismisses it immediately.
import { useEffect, useRef, useState } from 'react';
import { PaidStamp } from '../components/PaidStamp.tsx';
// The app icon, inlined (not an <img>), so it is on the receipt from the first frame, before anything has loaded.
import iconSvg from '../../public/icons/icon.svg?raw';
import { Wordmark } from './Shell.tsx';
import { readPref } from './localPrefs.ts';
import { lateNight } from './lateNight.ts';
import { pickStamp, rememberStamp } from './stamps.ts';
import {
  burnSupported,
  ignitionField,
  lowEndDevice,
  makeGridSliced,
  makeMask,
  primeMask,
  runBurn,
  scatterSeeds,
  type BurnControl,
  type Field,
  type Mask,
  type Point,
} from './splashBurn.ts';

/** When the stamp lands, how long the stamped receipt stays to be read, and how long the screen takes to burn open. */
const STAMP_MS = 180;
const HOLD_MS = 520;
const LEAVE_MS = STAMP_MS + HOLD_MS;
const BURN_MS = 540;
const FRAMES = 18;
const PREP_AT_MS = 20;
const PREP_SLICE_MS = 8;
const PRIME_AT_MS = 560;
const PREP_GRACE_MS = 150;
/** With reduced motion, or no burn: a quick fade. */
const FADE_MS = 200;

const SHOWN = 'splashShown';

/**
 * Once per browser session: a reload in the same tab (an update, iOS reopening the installed app) skips it. Only
 * reads (safe while rendering); the splash marks itself shown once it is on screen.
 */
export function splashDue(): boolean {
  if (readPref('splash') === 'off') return false;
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

/** Open: most of the splash has burned and taps reach the page. */
type Phase = 'shown' | 'stamped' | 'burning' | 'open' | 'doused' | 'fading';

/** Hold the burning splash this long, still, and the fire goes out (until most of it has burned): longer than a tap. */
const HOLD_TO_DOUSE_MS = 180;
/** Moving the pointer this far (px) is not holding still. */
const HOLD_SLOP = 10;

const TAGLINE = { zh: '沒有情色，只有金額。', en: 'No nudity. Just numbers.' };
const NIGHT_TAGLINE = { zh: '這麼晚還在分帳？', en: 'Splitting bills at this hour?' };
/** Creases of a crumpled receipt: faint folds, each a shadow beside a highlight. */
const CREASES = [
  'linear-gradient(112deg, transparent 31%, var(--color-crease-shade) 32%, var(--color-crease-light) 33%, transparent 35%)',
  'linear-gradient(64deg, transparent 58%, var(--color-crease-shade) 59%, var(--color-crease-light) 60%, transparent 62%)',
  'linear-gradient(170deg, transparent 70%, var(--color-crease-shade) 71%, var(--color-crease-light) 72%, transparent 74%)',
].join(', ');

/**
 * `onRelease`: the page underneath may take input now (most of the splash has burned, or it is fading); until then the
 * page should be inert, so no key or tap reaches a control it covers. `onDone`: it is gone.
 */
export function Splash({ onDone, onRelease }: { onDone: () => void; onRelease?: () => void }) {
  const [phase, setPhase] = useState<Phase>('shown');
  // A different stamp each visit (never the last one), and the night version from 2 to 5 am: chosen once.
  const [stamp] = useState(() => pickStamp());
  const [night] = useState(() => lateNight(new Date()));
  const [doused, setDoused] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const amounts = useRef<HTMLSpanElement>(null);
  const char = useRef<HTMLCanvasElement>(null);
  const fx = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    markShown();
    // Focused, so a screen reader announces it and Enter skips it.
    button.current?.focus({ preventScroll: true });
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canBurn = !still && burnSupported();
    let alive = true;
    let leaving = false;
    let control: BurnControl | undefined;
    // Held down (to douse the fire, once it burns).
    let pressed = false;
    let dousedByHold = false;
    let pressedAt = { x: 0, y: 0 };
    let holdTimer: number | undefined;
    // Stop preparing frames on unmount or timeout.
    let cancelled = false;
    // Every mask made (used or not), freed when the splash goes.
    const made: Mask[] = [];
    const keep = (m: Promise<Mask | null>) =>
      m.then(
        (x) => {
          if (x) made.push(x);
          return x;
        },
        () => null, // no canvas, out of memory: the burn gives up and fades
      );
    const timers: number[] = [];
    const after = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
    const clearTimers = () => timers.splice(0).forEach(clearTimeout);
    const mountedAt = performance.now();
    const done = () => alive && onDone();

    const screen = () => button.current?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
    // The stamp is centred on the amounts, so the burn starts there (it need not be on screen yet).
    const stampCentre = (): Point => {
      const r = amounts.current?.getBoundingClientRect();
      const s = screen();
      return r ? { x: r.left + r.width / 2 - s.left, y: r.top + r.height / 2 - s.top } : { x: s.width / 2, y: s.height / 2 };
    };
    const seed = () => Math.floor(Math.random() * 2 ** 31);
    // Once it starts to go, it lets go of focus (keys then reach the page, not the splash), and with it the screen
    // reader's attention.
    const letGo = () => button.current?.blur();
    const fade = () => {
      letGo();
      setPhase('fading');
      onRelease?.();
      after(FADE_MS, done);
    };
    const burn = (field: Field, mask: Mask | Promise<Mask | null>, ms: number) => {
      if (!alive) return;
      if (!button.current || !char.current || !fx.current) return fade();
      letGo();
      setPhase('burning');
      control = runBurn({
        field,
        mask,
        target: button.current,
        char: char.current,
        fx: fx.current,
        durationMs: ms,
        smoke: !lowEndDevice(),
        onOpen: () => {
          if (!alive) return;
          setPhase('open');
          onRelease?.();
        },
        onSettled: done,
        onFail: () => alive && fade(),
        onDoused: () => alive && fade(),
      });
      if (pressed) armHold();
    };
    // Held long enough while it burns: the fire goes out, and the receipt says so.
    const armHold = () => {
      window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        if (!control?.douse()) return;
        dousedByHold = true;
        setPhase('doused');
        setDoused(true);
      }, HOLD_TO_DOUSE_MS);
    };

    // Ahead: the grid and the mask in slices, from the stamp, primed on the splash once the jolt is over.
    const prepareAhead = async (): Promise<{ field: Field; mask: Mask } | null> => {
      const stopped = () => cancelled || !alive;
      const { width, height } = screen();
      try {
        const g = await makeGridSliced(width, height, seed(), PREP_SLICE_MS, stopped);
        if (!g || stopped()) return null;
        const field = ignitionField(g, scatterSeeds(stampCentre(), width, height, 3));
        const mask = await keep(makeMask(field, FRAMES, PREP_SLICE_MS, stopped));
        if (!mask || stopped()) return null;
        const prime = () => !stopped() && button.current && primeMask(button.current, field, mask);
        const wait = PRIME_AT_MS - (performance.now() - mountedAt);
        if (wait > 0) after(wait, prime);
        else prime();
        return { field, mask };
      } catch {
        return null;
      }
    };
    let ahead: Promise<{ field: Field; mask: Mask } | null> | undefined;
    if (canBurn) after(PREP_AT_MS, () => (ahead = prepareAhead()));
    after(STAMP_MS, () => {
      setPhase('stamped');
      rememberStamp(stamp);
    });
    after(LEAVE_MS, () => {
      if (!canBurn || !ahead) {
        leaving = true;
        return fade();
      }
      // Waiting for a late mask, a tap or key still skips (it gets there first, and this then does nothing).
      const late = new Promise<null>((resolve) => after(PREP_GRACE_MS, () => resolve(null)));
      void Promise.race([ahead, late]).then((a) => {
        if (leaving) return;
        leaving = true;
        if (!a) {
          cancelled = true;
          return fade();
        }
        burn(a.field, a.mask, BURN_MS);
      });
    });

    const skip = () => {
      if (dousedByHold) return;
      leaving = true;
      clearTimers();
      done();
    };
    const onKey = (event: KeyboardEvent) => {
      if (['Shift', 'Control', 'Meta', 'Alt'].includes(event.key) || button.current?.inert) return;
      event.preventDefault();
      skip();
    };
    const onClick = skip;
    const el = button.current;
    const onDown = (e: PointerEvent) => {
      pressed = true;
      pressedAt = { x: e.clientX, y: e.clientY };
      // Kept until it is let go, even once taps go through.
      el?.setPointerCapture?.(e.pointerId);
      if (control) armHold();
    };
    const onUp = () => {
      pressed = false;
      window.clearTimeout(holdTimer);
    };
    const onMove = (e: PointerEvent) => {
      if (pressed && Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) > HOLD_SLOP) onUp();
    };
    window.addEventListener('keydown', onKey);
    el?.addEventListener('click', onClick);
    el?.addEventListener('pointerdown', onDown);
    el?.addEventListener('pointermove', onMove);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el?.addEventListener(type, onUp);
    return () => {
      alive = false;
      cancelled = true;
      clearTimers();
      control?.stop();
      window.clearTimeout(holdTimer);
      made.forEach((m) => m.dispose());
      window.removeEventListener('keydown', onKey);
      el?.removeEventListener('click', onClick);
      el?.removeEventListener('pointerdown', onDown);
      el?.removeEventListener('pointermove', onMove);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el?.removeEventListener(type, onUp);
    };
  }, [onDone, onRelease, stamp]);

  const stamped = phase !== 'shown';
  const tagline = night ? NIGHT_TAGLINE : TAGLINE;
  const leader = <span aria-hidden className="mb-1 flex-1 border-b-2 border-dotted border-line-strong" />;
  return (
    <>
      {/* One full-screen button over the page, which loads underneath: what it says is its name, and pressing it skips
          it. Once most of it has burned (or as it fades), it is inert and taps go through to the page; until then a tap skips it. */}
      <button
        ref={button}
        type="button"
        aria-label={`OnlyFunds：${tagline.zh}${tagline.en}（點一下略過）`}
        data-testid="splash"
        inert={phase === 'open' || phase === 'fading'}
        onContextMenu={(e) => e.preventDefault()}
        className={`fixed inset-0 z-50 flex cursor-default touch-manipulation select-none items-center justify-center overflow-hidden bg-page px-5 outline-none [-webkit-touch-callout:none] ${
          phase === 'fading' ? 'pointer-events-none opacity-0 transition-opacity duration-200 ease-out' : 'transition-none'
        } ${phase === 'open' ? 'pointer-events-none' : ''}`}
      >
        {/* The receipt: jolts when the stamp hits; crumpled (tilted, creased) late at night. */}
        <span
          aria-hidden
          className={`relative flex w-[300px] max-w-full flex-col text-left motion-reduce:animate-none ${stamped ? 'animate-jolt' : ''} ${night ? '-rotate-2' : ''}`}
        >
          <span className="relative flex flex-col gap-[18px] rounded-t-md bg-card px-6 pb-6 pt-8 shadow-[0_20px_40px_rgba(15,23,42,0.08)]">
            {night && <span data-testid="splash-creases" className="pointer-events-none absolute inset-0 rounded-t-md" style={{ background: CREASES }} />}
            {/* The shop's logo at the head of the receipt: the app icon over its name. */}
            <span className="flex flex-col items-center gap-3">
              <span data-testid="splash-logo" className="block size-16 [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: iconSvg }} />
              <span className="block text-center text-[38px] leading-tight">
                <Wordmark />
              </span>
            </span>
            <span className="block border-t-2 border-dashed border-line-strong" />
            <span ref={amounts} className="relative block">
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
              {/* The stamp (a different one each visit), centred on the amounts so it covers the dotted leaders and both
                  amounts stay readable, at any receipt width. */}
              {stamped && <PaidStamp words={stamp} landing testId="splash-stamp" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />}
            </span>
            <span className="block border-t-2 border-dashed border-line-strong" />
            <span className="flex flex-col gap-1.5 text-center">
              <span className="text-[17px] font-bold text-ink">{tagline.zh}</span>
              <span className="text-sm text-secondary">{tagline.en}</span>
            </span>
          </span>
          {/* The receipt's torn edge, in the card's colour. */}
          <svg className="block h-3.5 w-full text-card" viewBox="0 0 300 14" preserveAspectRatio="none">
            <path d={`M0 0h300v2l${'-12.5 12-12.5-12'.repeat(12)}L0 2z`} fill="currentColor" />
          </svg>
        </span>
        {/* The glow and char of the burn, over the receipt and the background alike (a small canvas, scaled up). */}
        <canvas ref={char} aria-hidden className="pointer-events-none absolute inset-0 size-full" />
      </button>
      {/* Embers, ash and smoke, over the burning screen; never in the way of a tap. */}
      <canvas ref={fx} aria-hidden className="pointer-events-none fixed inset-0 z-50 size-full" />
      {/* Put out: the receipt objects (over the splash, so no hole burned in it can take a word). */}
      {doused && (
        <p
          role="status"
          data-testid="splash-doused"
          className={`pointer-events-none fixed inset-x-0 bottom-[14%] z-50 flex flex-col items-center gap-1 px-6 text-center animate-rise motion-reduce:animate-none ${phase === 'fading' ? 'opacity-0 transition-opacity duration-200' : ''}`}
        >
          <span className="text-2xl font-black text-stamp">還沒結清，不准燒！</span>
          <span className="text-sm font-semibold text-secondary">Not settled yet. No burning.</span>
        </p>
      )}
    </>
  );
}
