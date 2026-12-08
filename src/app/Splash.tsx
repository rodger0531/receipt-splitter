// The opening screen: OnlyFunds (its icon over its name) on a receipt, shown for a moment when the site is opened. Then
// a red rubber stamp lands on it (a different one each visit: 先欠著 IOU, 老闆請客 ON THE HOUSE…; the receipt jolts), and
// the whole screen burns open from the stamp, Home showing through the holes. A tap, Enter or any key skips it with a
// quicker burn (from where it was tapped). With reduced motion, or where the burn cannot be drawn, it fades instead. It
// never waits for anything loading behind it (the OCR engine, the database).
import { useEffect, useRef, useState } from 'react';
import { PaidStamp } from '../components/PaidStamp.tsx';
// The app icon, inlined (not an <img>), so it is on the receipt from the first frame, before anything has loaded.
import iconSvg from '../../public/icons/icon.svg?raw';
import { Wordmark } from './Shell.tsx';
import { lateNight } from './lateNight.ts';
import { pickStamp, rememberStamp } from './stamps.ts';
import {
  burnSupported,
  ignitionField,
  lowEndDevice,
  makeGrid,
  makeGridSliced,
  makeMask,
  primeMask,
  runBurn,
  scatterSeeds,
  type BurnControl,
  type Field,
  type Grid,
  type Mask,
  type Point,
} from './splashBurn.ts';

/** When the stamp lands, how long the stamped receipt stays to be read, and how long the screen takes to burn open. */
const STAMP_MS = 1500;
const HOLD_MS = 1200;
const LEAVE_MS = STAMP_MS + HOLD_MS;
const BURN_MS = 1900;
/** A tap or key: a quicker burn, started at once (glowing where it caught while its fewer mask frames are made). */
const SKIP_BURN_MS = 700;
const FRAMES = 36;
const SKIP_FRAMES = 14;
const SKIP_SLICE_MS = 12;
/** The burn is made ahead while the receipt is still (before the stamp), in slices of this much work. */
const PREP_AT_MS = 300;
const PREP_SLICE_MS = 8;
/**
 * Its mask goes on the splash (still whole, to be painted and decoded before the burn) once the stamp has landed and
 * the receipt's jolt is over, so those animations never run under a full-screen mask.
 */
const PRIME_AT_MS = 2000;
/** If it is still not made this long after it was due (a very slow phone), the splash fades instead. */
const PREP_GRACE_MS = 1000;
/** With reduced motion, or no burn: a quick fade. */
const FADE_MS = 200;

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

/** Burning: taps on the splash do nothing. Open: most of it has burned, and taps go through to the page. */
type Phase = 'shown' | 'stamped' | 'burning' | 'open' | 'doused' | 'fading';

/** Hold the burning splash this long, still, and the fire goes out (until most of it has burned): longer than a tap. */
const HOLD_TO_DOUSE_MS = 600;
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
    let pressedAt = { x: 0, y: 0 };
    let holdTimer: number | undefined;
    // What is being made; a newer start (a skip) cancels the one before.
    let making = { cancelled: false };
    const begin = () => {
      making.cancelled = true;
      const mine = { cancelled: false };
      making = mine;
      return () => mine.cancelled || !alive;
    };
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
    // The screen's noise, made once (ahead, in slices, while the receipt is still) and again only if the screen changed
    // size; a skip that comes before it is ready makes it on the spot.
    let grid: Grid | undefined;
    const fits = (g: Grid | undefined, width: number, height: number): g is Grid => !!g && g.width === width && g.height === height;
    const seed = () => Math.floor(Math.random() * 2 ** 31);
    const gridNow = (width: number, height: number) => (fits(grid, width, height) ? grid : (grid = makeGrid(width, height, seed())));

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
        setPhase('doused');
        setDoused(true);
      }, HOLD_TO_DOUSE_MS);
    };

    // Ahead: the grid and the mask in slices, from the stamp, primed on the splash once the jolt is over.
    const prepareAhead = async (): Promise<{ field: Field; mask: Mask } | null> => {
      const cancelled = begin();
      const { width, height } = screen();
      try {
        const g = fits(grid, width, height) ? grid : await makeGridSliced(width, height, seed(), PREP_SLICE_MS, cancelled);
        if (!g || cancelled()) return null;
        grid = g;
        const field = ignitionField(g, scatterSeeds(stampCentre(), width, height, 3));
        const mask = await keep(makeMask(field, FRAMES, PREP_SLICE_MS, cancelled));
        if (!mask || cancelled()) return null;
        const prime = () => !cancelled() && button.current && primeMask(button.current, field, mask);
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
          making.cancelled = true;
          return fade();
        }
        burn(a.field, a.mask, BURN_MS);
      });
    });

    // A tap (from where it was tapped) or a key (from the stamp): a quick burn, started at once while its mask is made,
    // or with reduced motion straight away.
    const skip = (at?: Point) => {
      if (leaving) return;
      leaving = true;
      clearTimers();
      if (!canBurn) return done();
      const cancelled = begin();
      const s = screen();
      const from = at ? { x: at.x - s.left, y: at.y - s.top } : stampCentre();
      try {
        const field = ignitionField(gridNow(s.width, s.height), scatterSeeds(from, s.width, s.height, 2));
        // The mask is made after the burn's first frame is up, in slices, so the glow shows at once.
        const afterFirstFrame = new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        burn(field, keep(afterFirstFrame.then(() => makeMask(field, SKIP_FRAMES, SKIP_SLICE_MS, cancelled))), SKIP_BURN_MS);
      } catch {
        fade();
      }
    };
    const onKey = () => skip();
    // Enter or Space on the focused button also clicks it, with no position (detail 0): that is the key's skip.
    const onClick = (e: MouseEvent) => skip(e.detail === 0 ? undefined : { x: e.clientX, y: e.clientY });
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
      making.cancelled = true;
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
          it. Once most of it has burned (or as it fades), it is inert and taps go through to the page; until then, taps
          on what is left of it do nothing, so none lands on a button of the page that cannot be seen yet. */}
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
