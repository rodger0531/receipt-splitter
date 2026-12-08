// Lucky totals: a session that comes to a number with a meaning gets a line (and, for some, a shower of sparks) on
// Settle. 520 sounds like 我愛你, 1314 like 一生一世, 888 like 發發發; 666 is 溜 (smooth).
import { MINOR_PER_UNIT } from '../core/money.ts';
import { readPref, writePref } from './localPrefs.ts';

export type Lucky = { amount: 520 | 1314 | 888 | 666; sparks: 'pink' | 'gold' | null };

const LUCKY: readonly Lucky[] = [
  { amount: 520, sparks: 'pink' },
  { amount: 1314, sparks: 'pink' },
  { amount: 888, sparks: 'gold' },
  { amount: 666, sparks: null },
];

/** The lucky number a total (in minor units) is exactly, if any: NT$520.00, not NT$520.50. */
export function luckyTotal(total: number): Lucky | null {
  return LUCKY.find((l) => l.amount * MINOR_PER_UNIT === total) ?? null;
}

const CELEBRATED = 'luckyCelebrated';

/**
 * Whether this session's lucky total is new here: true once (remembered on the device, for the last 50), so coming
 * back to Settle, after fixing a receipt, does not celebrate it again; a different lucky total later does.
 */
export function firstCelebration(sessionId: string, lucky: Lucky): boolean {
  const key = `${sessionId}:${lucky.amount}`;
  let done: string[] = [];
  try {
    const list: unknown = JSON.parse(readPref(CELEBRATED) ?? '[]');
    if (Array.isArray(list)) done = list.filter((x): x is string => typeof x === 'string');
  } catch {
    // A broken list: start again.
  }
  if (done.includes(key)) return false;
  writePref(CELEBRATED, JSON.stringify([...done, key].slice(-50)));
  return true;
}

/**
 * A short shower of sparks rising up the screen, on a canvas of its own over everything (never taking a tap), gone
 * after about two seconds. None with reduced motion.
 */
export function sparks(colour: 'pink' | 'gold'): void {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.testid = 'sparks';
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:60';
  document.body.append(canvas);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const hue = colour === 'gold' ? 45 : 330;
  const r = Math.random;
  const bits = Array.from({ length: 90 }, () => ({
    x: r() * w,
    y: h + r() * 60,
    vx: (r() - 0.5) * 60,
    vy: -(260 + r() * 340),
    size: 1.5 + r() * 2.5,
    life: 1.1 + r() * 0.9,
    delay: r() * 0.5,
    ph: r() * 6,
  }));
  const start = performance.now();
  let last = start;
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const age = (now - start) / 1000;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    let alive = 0;
    for (const b of bits) {
      const t = age - b.delay;
      if (t < 0 || t > b.life) {
        if (t < 0) alive++;
        continue;
      }
      alive++;
      b.vy += 220 * dt; // slows as it rises
      b.x += (b.vx + Math.sin(t * 8 + b.ph) * 30) * dt;
      b.y += b.vy * dt;
      const a = 1 - t / b.life;
      ctx.fillStyle = `hsla(${hue},100%,${55 + 20 * a}%,${a})`;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.size * (0.6 + 0.4 * a), 0, 7);
      ctx.fill();
    }
    if (alive) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
