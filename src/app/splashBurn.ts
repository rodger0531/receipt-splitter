// The splash's exit: the whole opening screen burns open, from the stamp and a few stray sparks, and Home shows through
// the holes. Plain canvas, no libraries.
//
// A noise map gives every point of the screen the moment it catches (0 to 1). As the burn runs, a point just past its
// moment glows, a little later it chars, then it is gone. "Gone" is a CSS mask on the splash: a few dozen frames made
// ahead into one image (while the receipt is on show, in slices so nothing stutters), so the burn itself only moves
// the mask to the next frame (a skip starts burning at once and holds, glowing, until its sheet is there). The glow
// and char are painted each frame on a small canvas inside the splash, scaled up; embers, ash and smoke on one canvas
// over it, which never takes taps. On a phone that cannot keep up, the smoke goes first, then half the embers.

export type Point = { x: number; y: number };
/** Where the fire starts, and how late (in units of the burn) it catches there. */
export type Seed = Point & { delay: number };

/** The bands, in units of the normalised ignition time: paper browns ahead of the flame, glows, chars, then is gone. */
export const SCORCH = 0.07;
export const GLOW = 0.035;
export const CHAR = 0.1;
/** Where the burn ends: every point past its char band. */
export const END = 1 + CHAR + 0.02;

/** The noise map's (and mask's) size: at most 0.4 of a CSS pixel per cell, and at most this many cells in all. */
const MAX_SCALE = 0.4;
const MAX_CELLS = 60_000;
/** How long embers, ash and smoke may linger once the screen has burned through. */
const TAIL_MS = 900;
/** How far the burn must be before taps go through to the page: by then most of the screen has gone. */
export const OPEN_AT = 0.6 * END;
const MAX_PARTICLES = 260;

/** Smooth fractal noise in 0..1 (4 octaves of value noise), the same for the same seed. */
export function makeNoise(seed: number): (x: number, y: number) => number {
  let s = seed >>> 0;
  const rand = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const perm = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [perm[i], perm[j]] = [perm[j]!, perm[i]!];
  }
  const val = Float32Array.from({ length: 256 }, rand);
  const at = (i: number, j: number) => val[perm[(perm[i & 255]! + j) & 255]!]!;
  const value = (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = at(xi, yi);
    const b = at(xi + 1, yi);
    const c = at(xi, yi + 1);
    const d = at(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  return (x, y) => {
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    for (let o = 0; o < 4; o++) {
      sum += amp * value(x * freq, y * freq);
      amp *= 0.5;
      freq *= 2.03;
    }
    return sum / 0.9375;
  };
}

/** The first seed, then `extra` stray sparks anywhere on the screen that catch a little later. */
export function scatterSeeds(first: Point, width: number, height: number, extra: number, rand = Math.random): Seed[] {
  return [
    { ...first, delay: 0 },
    ...Array.from({ length: extra }, () => ({ x: rand() * width, y: rand() * height, delay: 0.18 + 0.16 * rand() })),
  ];
}

/**
 * The screen's noise, cell by cell: where the edge runs ragged, and the glow's flicker. It does not depend on where
 * the fire starts, so it is made once, ahead, and a skip only adds the distances from its seeds.
 */
export type Grid = { width: number; height: number; cols: number; rows: number; noise: Float32Array; flicker: Float32Array };

function newGrid(width: number, height: number, seed: number) {
  const scale = Math.min(MAX_SCALE, Math.sqrt(MAX_CELLS / Math.max(1, width * height)));
  const cols = Math.max(8, Math.round(width * scale));
  const rows = Math.max(8, Math.round(height * scale));
  const rough = makeNoise(seed);
  const shimmer = makeNoise(seed + 77);
  const grid: Grid = { width, height, cols, rows, noise: new Float32Array(cols * rows), flicker: new Float32Array(cols * rows) };
  const fillRow = (r: number) => {
    const y = ((r + 0.5) / rows) * height;
    for (let c = 0; c < cols; c++) {
      const x = ((c + 0.5) / cols) * width;
      grid.noise[r * cols + c] = rough(x / 55, y / 55);
      grid.flicker[r * cols + c] = shimmer(x / 8, y / 8);
    }
  };
  return { grid, fillRow };
}

export function makeGrid(width: number, height: number, seed: number): Grid {
  const { grid, fillRow } = newGrid(width, height, seed);
  for (let r = 0; r < grid.rows; r++) fillRow(r);
  return grid;
}

/** The same grid as makeGrid, made a few rows at a time, yielding to the page every `sliceMs`. Null if cancelled. */
export async function makeGridSliced(width: number, height: number, seed: number, sliceMs: number, cancelled: () => boolean): Promise<Grid | null> {
  const { grid, fillRow } = newGrid(width, height, seed);
  let slice = performance.now();
  for (let r = 0; r < grid.rows; r++) {
    fillRow(r);
    if (performance.now() - slice > sliceMs) {
      await pause();
      if (cancelled()) return null;
      slice = performance.now();
    }
  }
  return grid;
}

/** Every cell's ignition time (0 first, 1 last), and the grid's flicker. */
export type Field = { cols: number; rows: number; ignite: Float32Array; flicker: Float32Array };

export function ignitionField(grid: Grid, seeds: readonly Seed[]): Field {
  const { width, height, cols, rows, noise, flicker } = grid;
  const diag = Math.hypot(width, height);
  const ignite = new Float32Array(cols * rows);
  let min = Infinity;
  let max = -Infinity;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = ((c + 0.5) / cols) * width;
      const y = ((r + 0.5) / rows) * height;
      let near = Infinity;
      for (const s of seeds) near = Math.min(near, (Math.hypot(x - s.x, y - s.y) / diag) * 1.5 + s.delay);
      const i = r * cols + c;
      const t = near + 0.32 * noise[i]!;
      ignite[i] = t;
      if (t < min) min = t;
      if (t > max) max = t;
    }
  }
  const span = max - min || 1;
  for (let i = 0; i < ignite.length; i++) ignite[i] = (ignite[i]! - min) / span;
  return { cols, rows, ignite, flicker };
}

/** The mask's opacity for a point `d` past its ignition: whole until well into the char, then crumbling away. */
export function maskAlpha(d: number): number {
  const from = CHAR * 0.55;
  if (d < from) return 255;
  if (d >= CHAR) return 0;
  return Math.round(255 * (1 - (d - from) / (CHAR - from)));
}

/** How far the burn is (0..END) at a fraction of its run: slow to catch, then quicker. */
export function progressAt(t: number): number {
  return END * Math.min(1, Math.max(0, t)) ** 1.3;
}

/**
 * The mask frame for progress `p`, of a sheet of `frames`: the last one at or before it, never one ahead (a mask ahead
 * of the fire opens points that are still glowing or charring, and the char ring blinks out for a frame).
 */
export function frameAt(p: number, frames: number): number {
  return Math.max(0, Math.min(frames - 1, Math.floor((p / END) * (frames - 1) + 1e-9)));
}

/** The fraction of its run at which the burn reaches `p` (progressAt's inverse). */
export function timeAt(p: number): number {
  return (Math.min(END, Math.max(0, p)) / END) ** (1 / 1.3);
}

const STOPS = [
  [255, 248, 214],
  [255, 198, 80],
  [246, 112, 26],
  [176, 40, 12],
  [72, 24, 9],
] as const;

/**
 * Paints the glow and char (RGBA, one pixel per cell) for progress `p`; `now` makes the glow flicker. `cool` (0..1):
 * how far a doused fire has gone out, its glow turned to char. `maskP`: the progress of the mask frame showing, which
 * lags `p` by up to a frame of the sheet: a point past its char band that the mask has not opened yet stays charred,
 * so no unburnt patch shows between the char and the hole.
 */
export function paintChar(px: Uint8ClampedArray, field: Field, p: number, now: number, cool = 0, maskP = p) {
  const { ignite, flicker } = field;
  for (let i = 0; i < ignite.length; i++) {
    const d = p - ignite[i]!;
    const o = i * 4;
    if (d < -SCORCH || (d >= CHAR && maskP - ignite[i]! >= CHAR)) {
      px[o + 3] = 0;
    } else if (d >= CHAR) {
      px[o] = 22;
      px[o + 1] = 12;
      px[o + 2] = 8;
      px[o + 3] = 255;
    } else if (d < 0) {
      const q = 1 + d / SCORCH;
      px[o] = 120;
      px[o + 1] = 66;
      px[o + 2] = 22;
      px[o + 3] = q * q * 140;
    } else if (d < GLOW) {
      const q = (d / GLOW) * 0.75 + 0.3 * (1 - cool) * Math.sin(now / 55 + flicker[i]! * 30) * (1 - d / GLOW);
      const x = Math.min(0.9999, Math.max(0, q)) * (STOPS.length - 1);
      const k = Math.floor(x);
      const f = x - k;
      const a = STOPS[k]!;
      const b = STOPS[k + 1]!;
      px[o] = a[0] + (b[0] - a[0]) * f + (60 - a[0] - (b[0] - a[0]) * f) * cool;
      px[o + 1] = a[1] + (b[1] - a[1]) * f + (22 - a[1] - (b[1] - a[1]) * f) * cool;
      px[o + 2] = a[2] + (b[2] - a[2]) * f + (9 - a[2] - (b[2] - a[2]) * f) * cool;
      px[o + 3] = 255;
    } else {
      const q = (d - GLOW) / (CHAR - GLOW);
      px[o] = 72 - 50 * q;
      px[o + 1] = 24 - 12 * q;
      px[o + 2] = 9 - q;
      px[o + 3] = 255;
    }
  }
}

/** Whether this browser can mask an element with an image and draw on a canvas. */
export function burnSupported(): boolean {
  try {
    const css = typeof CSS !== 'undefined' && (CSS.supports('mask-image', 'none') || CSS.supports('-webkit-mask-image', 'none'));
    return css && !!document.createElement('canvas').getContext('2d');
  } catch {
    return false;
  }
}

/**
 * Watches the burn's frame times (seconds) and says true, once, when it keeps falling behind: 6 slow frames in a row.
 * Slow is half again the display's own frame time (the shortest seen), but never under 20 ms, so a 30 Hz screen (iOS
 * Low Power Mode) or a 120 Hz one settling at 60 is not slow; anything over 45 ms (under ~22 fps) always is. A lone
 * hiccup resets nothing it shouldn't: the run starts again.
 */
export function frameWatch(): (dt: number) => boolean {
  let base = Infinity;
  let run = 0;
  let tripped = false;
  return (dt) => {
    if (tripped || !(dt > 0)) return false;
    base = Math.min(base, dt);
    const slow = dt > 0.045 || dt > Math.max(0.02, base * 1.5 + 0.002);
    run = slow ? run + 1 : 0;
    if (run < 6) return false;
    tripped = true;
    return true;
  };
}

/** A phone that says it has little memory (Chrome on Android tells): no smoke from the start. */
export function lowEndDevice(): boolean {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return memory !== undefined && memory <= 2;
}

/**
 * The mask frames sit side by side in one image (a sheet), each with a gutter repeating its edge cells, so a frame
 * never picks up its neighbour's edge when scaled. The burn sets the sheet once and steps through it with
 * mask-position: swapping in a new image per frame flickers in WebKit (iOS Safari, and Chrome on iOS), which shows
 * an image not yet loaded for CSS as an empty mask, so the whole splash blinks out.
 */
export type Sheet = { across: number; down: number; gutter: number; cellW: number; cellH: number; width: number; height: number };

export function sheetLayout(cols: number, rows: number, frames: number, gutter = 2): Sheet {
  const across = Math.ceil(Math.sqrt(frames));
  const down = Math.ceil(frames / across);
  const cellW = cols + 2 * gutter;
  const cellH = rows + 2 * gutter;
  return { across, down, gutter, cellW, cellH, width: across * cellW, height: down * cellH };
}

/** Where frame `f` starts in the sheet, in sheet pixels (the corner of its cells, past the gutter). */
export function frameOrigin(sheet: Sheet, f: number): Point {
  return {
    x: (f % sheet.across) * sheet.cellW + sheet.gutter,
    y: Math.floor(f / sheet.across) * sheet.cellH + sheet.gutter,
  };
}

/** A burn's mask: its sheet of frames, as an image. */
export type Mask = {
  sheet: Sheet;
  frames: number;
  /** The sheet as a blob: URL; free it with `dispose`. */
  url: string;
  dispose: () => void;
  /** When `primeMask` put it on the splash (performance.now()). */
  primedAt?: number;
};

function pause() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * Makes a sheet of `frames` mask frames for the field, yielding to the page every `sliceMs` of work (Infinity: all at
 * once). Null if cancelled or there is no canvas. Put it on the target with `primeMask` well before it must open holes
 * (a burn given it primes it itself, and waits).
 */
export async function makeMask(field: Field, frames: number, sliceMs: number, cancelled: () => boolean): Promise<Mask | null> {
  const { cols, rows, ignite } = field;
  const sheet = sheetLayout(cols, rows, frames);
  const canvas = document.createElement('canvas');
  canvas.width = sheet.width;
  canvas.height = sheet.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const { cellW, cellH, gutter } = sheet;
  const cell = ctx.createImageData(cellW, cellH);
  let slice = performance.now();
  for (let f = 0; f < frames; f++) {
    const p = (f / (frames - 1)) * END;
    for (let y = 0; y < cellH; y++) {
      const r = Math.min(rows - 1, Math.max(0, y - gutter)) * cols;
      for (let x = 0; x < cellW; x++) {
        const c = Math.min(cols - 1, Math.max(0, x - gutter));
        cell.data[(y * cellW + x) * 4 + 3] = maskAlpha(p - ignite[r + c]!);
      }
    }
    const at = frameOrigin(sheet, f);
    ctx.putImageData(cell, at.x - gutter, at.y - gutter);
    if (performance.now() - slice > sliceMs) {
      await pause();
      if (cancelled()) return null;
      slice = performance.now();
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  if (!blob || cancelled()) return null;
  const url = URL.createObjectURL(blob);
  // Loaded as a CSS image before it goes on the splash, and kept so: a 2 px element off screen masked by it. Chrome and
  // WebKit paint nothing of an element while one of its mask images is still loading (the solid layer does not
  // help), and an <img> of the same blob does not count: only CSS's own load does. Without this, Home flashed for a
  // frame as the mask went on. Ready a couple of frames later.
  const warm = document.createElement('div');
  warm.setAttribute('aria-hidden', 'true');
  warm.style.cssText = 'position:fixed;left:-4px;top:-4px;width:2px;height:2px;pointer-events:none;background:#000';
  warm.style.setProperty('mask-image', `url(${url})`);
  warm.style.setProperty('-webkit-mask-image', `url(${url})`);
  document.body.append(warm);
  const dispose = () => {
    warm.remove();
    URL.revokeObjectURL(url);
  };
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100))));
  if (cancelled()) {
    dispose();
    return null;
  }
  return { sheet, frames, url, dispose };
}

type Particle = {
  kind: 'ember' | 'ash' | 'smoke';
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  spin: number;
  turn: number;
};

function spawn(kind: Particle['kind'], x: number, y: number): Particle {
  const r = Math.random;
  if (kind === 'ember')
    return { kind, x, y, vx: (r() - 0.5) * 40, vy: -40 - r() * 90, age: 0, life: 0.5 + r() * 0.9, size: 0.8 + r() * 1.6, spin: r() * 6, turn: 0 };
  if (kind === 'ash')
    return { kind, x, y, vx: (r() - 0.5) * 50, vy: -15 - r() * 45, age: 0, life: 1 + r(), size: 1.5 + r() * 2.5, spin: r() * 6, turn: (r() - 0.5) * 8 };
  return { kind, x, y, vx: (r() - 0.5) * 12, vy: -18 - r() * 18, age: 0, life: 1.6 + r() * 0.9, size: 6 + r() * 6, spin: 0, turn: 0 };
}

/** A soft round sprite, drawn once, so smoke and the fire's light cost one image draw each instead of a gradient. */
function sprite(rgb: string, alpha: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, `rgba(${rgb},${alpha})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  return c;
}

function setStyle(el: HTMLElement, props: Record<string, string>) {
  for (const [name, value] of Object.entries(props)) {
    el.style.setProperty(name, value);
    el.style.setProperty(`-webkit-${name}`, value);
  }
}

/**
 * How long the sheet must have been on the target (primed) before the burn may open holes with it. WebKit decodes a
 * large image the first time it paints it, and paints nothing for it until then: as a mask, nothing hides the whole
 * splash, so Home would flash for a frame. Primed, the sheet is painted (and decoded) behind a solid second layer
 * that keeps the splash whole; the burn drops that layer once this has passed. (Priming needs the sheet already
 * loaded as a CSS image, which makeMask sees to: a mask image still loading hides the whole element, solid layer or
 * not.)
 */
const PRIME_MS = 200;
/**
 * Until then the burn's clock is held at this progress: it glows and chars where it caught, but no point is past the
 * crumbling part of its char band (where the mask starts to open), so nothing shows a patch the mask cannot open yet.
 */
const HOLD_P = CHAR * 0.5;
/** If the mask is still not there (or not usable) this long into the burn, it gives up: `onFail`. */
const HOLD_LIMIT_MS = 1500;

type MaskFit = { sx: number; sy: number };

/** The sheet's layer at frame `f` (and, while `whole`, a solid layer under it that keeps the target fully shown). */
function setMask(target: HTMLElement, mask: Mask, fit: MaskFit, f: number, whole: boolean, all: boolean) {
  const at = frameOrigin(mask.sheet, f);
  const position = `${-at.x * fit.sx}px ${-at.y * fit.sy}px`;
  if (!all) {
    setStyle(target, { 'mask-position': whole ? `${position}, 0 0` : position });
    return;
  }
  const size = `${mask.sheet.width * fit.sx}px ${mask.sheet.height * fit.sy}px`;
  const image = `url(${mask.url})`;
  setStyle(
    target,
    whole
      ? {
          'mask-position': `${position}, 0 0`,
          'mask-size': `${size}, 100% 100%`,
          'mask-repeat': 'no-repeat, no-repeat',
          'mask-image': `${image}, linear-gradient(#000, #000)`,
        }
      : { 'mask-position': position, 'mask-size': size, 'mask-repeat': 'no-repeat', 'mask-image': image },
  );
}

const fitOf = (target: HTMLElement, field: Field): MaskFit => {
  const box = target.getBoundingClientRect();
  return { sx: box.width / field.cols, sy: box.height / field.rows };
};

/** Puts the burn's mask on the target, still whole, so it is painted and decoded before the burn needs it. */
export function primeMask(target: HTMLElement, field: Field, mask: Mask) {
  setMask(target, mask, fitOf(target, field), 0, true, true);
  mask.primedAt = performance.now();
}

export type RunOptions = {
  field: Field;
  /** Its mask, or one still being made: until it is there (and primed PRIME_MS), the burn holds at HOLD_P. */
  mask: Mask | Promise<Mask | null>;
  /** What burns away: masked, frame by frame, until nothing of it shows. */
  target: HTMLElement;
  /** Inside the target, covering it: the glow and char. */
  char: HTMLCanvasElement;
  /** Over the target, covering it: embers, ash and smoke. */
  fx: HTMLCanvasElement;
  durationMs: number;
  smoke: boolean;
  /** Once most of the screen has burned (OPEN_AT): from then, taps may go through to the page. */
  onOpen: () => void;
  /** Once burned through and the last embers have gone (or after TAIL_MS). */
  onSettled: () => void;
  /** The mask never came (or no canvas): the burn has stopped, its embers cleared; the target is still whole. */
  onFail: () => void;
  /** After `douse`: the fire is out and its smoke has cleared (DOUSE_MS). */
  onDoused?: () => void;
};

/** A running burn: stop it, or douse it (put the fire out where it is; false once it is too late, past OPEN_AT). */
export type BurnControl = { stop: () => void; douse: () => boolean };

/** How long a doused fire takes to go out and its smoke to clear. */
const DOUSE_MS = 1300;

/** Runs the burn; returns a stop. */
export function runBurn({ field, mask: given, target, char, fx, durationMs, smoke, onOpen, onSettled, onFail, onDoused }: RunOptions): BurnControl {
  const { cols, rows, ignite } = field;
  char.width = cols;
  char.height = rows;
  const cctx = char.getContext('2d');
  const fctx = fx.getContext('2d');
  if (!cctx || !fctx) {
    onFail();
    return { stop: () => undefined, douse: () => false };
  }
  let stopped = false;
  let mask: Mask | undefined;
  let failed = false;
  if (given instanceof Promise)
    given.then(
      (m) => (m ? (mask = m) : (failed = true)),
      () => (failed = true),
    );
  else mask = given;

  const image = cctx.createImageData(cols, rows);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // Where the target and the effects canvas are, and how the sheet fits the target: measured now and on every resize
  // (a phone turned mid-burn), when the mask is fitted again.
  let over = fx.getBoundingClientRect();
  let ox = 0;
  let oy = 0;
  let sx = 1;
  let sy = 1;
  let shown = -1;
  let whole = true;
  const measure = () => {
    const box = target.getBoundingClientRect();
    over = fx.getBoundingClientRect();
    fx.width = Math.round(over.width * dpr);
    fx.height = Math.round(over.height * dpr);
    ox = box.left - over.left;
    oy = box.top - over.top;
    sx = box.width / cols;
    sy = box.height / rows;
    if (mask?.primedAt !== undefined) setMask(target, mask, { sx, sy }, Math.max(0, shown), whole, true);
  };
  measure();
  window.addEventListener('resize', measure);
  const smokeSprite = sprite('110,105,110', 1);
  const lightSprite = sprite('255,120,30', 0.1);

  const parts: Particle[] = [];
  const lights: Point[] = [];
  let smokeOn = smoke;
  let emberRate = 0.1;
  const behind = frameWatch();
  let opened = false;
  let begun = -1;
  let start = -1;
  let last = -1;
  let burntAt = -1;
  let raf = 0;
  // Doused: the progress it stopped at, and when.
  let p = 0;
  let dousedAt = -1;
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', measure);
  };

  const frame = (now: number) => {
    if (stopped) return;
    if (start < 0) begun = start = last = now;
    const raw = (now - last) / 1000;
    const dt = Math.min(0.05, raw);
    last = now;
    // Falling behind (a slow phone): the smoke goes first, then half the embers. Not judged in the first 150 ms, while
    // the first masks go up.
    if (now - begun > 150 && behind(raw)) {
      smokeOn = false;
      emberRate = 0.05;
    }

    if (dousedAt >= 0) {
      // Put out: the glow cools to char where it stopped, the holes stay, the smoke rises and clears.
      paintChar(image.data, field, p, now, Math.min(1, (now - dousedAt) / 400), whole || !mask ? p : (shown / (mask.frames - 1)) * END);
      cctx.putImageData(image, 0, 0);
      if (now - dousedAt > DOUSE_MS) {
        stop();
        onDoused?.();
        return;
      }
    } else if (burntAt < 0) {
      p = progressAt((now - start) / durationMs);
      if (whole) {
        if (failed || now - begun > HOLD_LIMIT_MS) {
          stop();
          fctx.setTransform(1, 0, 0, 1, 0, 0);
          fctx.clearRect(0, 0, fx.width, fx.height);
          onFail();
          return;
        }
        if (mask && mask.primedAt === undefined) {
          primeMask(target, field, mask);
          measure();
        }
        const held = Math.min(p, HOLD_P);
        if (mask && now - mask.primedAt! >= PRIME_MS) {
          // The mask can open holes now: the clock goes on from where it was held.
          whole = false;
          start = now - timeAt(held) * durationMs;
          setMask(target, mask, { sx, sy }, (shown = frameAt(held, mask.frames)), false, true);
        }
        p = held;
      }
      if (mask) {
        const m = frameAt(p, mask.frames);
        if (m !== shown) setMask(target, mask, { sx, sy }, (shown = m), whole, false);
      }
      // What the mask has opened: nothing while whole; else its frame's progress, never ahead of the fire.
      paintChar(image.data, field, p, now, 0, whole || !mask ? p : (shown / (mask.frames - 1)) * END);
      cctx.putImageData(image, 0, 0);
      if (!opened && p >= OPEN_AT) {
        opened = true;
        onOpen();
      }
      // Embers and smoke from the burning edge, ash from the char as it crumbles; a little orange light on what's near.
      for (let n = 0; n < 220 && parts.length < MAX_PARTICLES; n++) {
        const i = (Math.random() * ignite.length) | 0;
        const d = p - ignite[i]!;
        if (d < 0 || d >= CHAR) continue;
        const x = ox + ((i % cols) + 0.5) * sx;
        const y = oy + (Math.floor(i / cols) + 0.5) * sy;
        if (d < GLOW) {
          if (Math.random() < emberRate) parts.push(spawn('ember', x, y));
          if (smokeOn && Math.random() < 0.012) parts.push(spawn('smoke', x, y));
          if (lights.length < 10 && Math.random() < 0.1) lights.push({ x, y });
        } else if (d > CHAR * 0.7 && Math.random() < 0.05) parts.push(spawn('ash', x, y));
      }
      if (!whole && p >= END) burntAt = now;
    }

    fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fctx.clearRect(0, 0, over.width, over.height);
    fctx.globalCompositeOperation = 'lighter';
    for (const l of lights) fctx.drawImage(lightSprite, l.x - 46, l.y - 46, 92, 92);
    lights.length = 0;
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i]!;
      q.age += dt;
      if (q.age >= q.life) {
        parts.splice(i, 1);
        continue;
      }
      const a = 1 - q.age / q.life;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      if (q.kind === 'ember') {
        q.x += Math.sin(q.age * 9 + q.spin) * 12 * dt;
        fctx.globalCompositeOperation = 'lighter';
        fctx.fillStyle = `hsla(${18 + 22 * a},100%,${45 + 20 * a}%,${a})`;
        fctx.beginPath();
        fctx.arc(q.x, q.y, q.size * (0.6 + 0.4 * a), 0, 7);
        fctx.fill();
      } else if (q.kind === 'ash') {
        q.spin += q.turn * dt;
        fctx.globalCompositeOperation = 'source-over';
        fctx.save();
        fctx.translate(q.x, q.y);
        fctx.rotate(q.spin);
        fctx.scale(1, Math.abs(Math.cos(q.spin * 1.3)) + 0.2);
        fctx.fillStyle = `rgba(40,34,30,${a * 0.85})`;
        fctx.fillRect(-q.size / 2, -q.size / 2, q.size, q.size);
        fctx.restore();
      } else {
        const r = q.size + q.age * 22;
        fctx.globalCompositeOperation = 'source-over';
        fctx.globalAlpha = 0.16 * a;
        fctx.drawImage(smokeSprite, q.x - r, q.y - r, r * 2, r * 2);
        fctx.globalAlpha = 1;
      }
    }
    fctx.globalCompositeOperation = 'source-over';

    if (burntAt >= 0 && (parts.length === 0 || now - burntAt > TAIL_MS)) {
      stop();
      onSettled();
      return;
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  const douse = () => {
    if (stopped || dousedAt >= 0 || opened || burntAt >= 0) return false;
    dousedAt = performance.now();
    // A puff of smoke (and some ash) off the burning edge, smoke even on a phone that dropped it.
    for (let n = 0, puffs = 0; n < 4000 && puffs < 36; n++) {
      const i = (Math.random() * ignite.length) | 0;
      const d = p - ignite[i]!;
      if (d < 0 || d >= CHAR) continue;
      const x = ox + ((i % cols) + 0.5) * sx;
      const y = oy + (Math.floor(i / cols) + 0.5) * sy;
      const puff = spawn('smoke', x, y);
      puff.vy *= 1.8;
      puff.size *= 1.6;
      parts.push(puff, ...(puffs % 3 === 0 ? [spawn('ash', x, y)] : []));
      puffs++;
    }
    return true;
  };
  return { stop, douse };
}
