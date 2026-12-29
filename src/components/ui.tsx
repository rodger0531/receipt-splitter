// Small accessible building blocks (≥44 px touch targets).
import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { faArrowDown, faArrowRight, faArrowUp, faCamera, faChartColumn, faCheck, faChevronDown, faChevronLeft, faChevronRight, faClockRotateLeft, faEllipsis, faGear, faImage, faLock, faPen, faPlus, faRotateLeft, faTriangleExclamation, faXmark } from '@fortawesome/free-solid-svg-icons';
import { create } from 'zustand';
import { parseMoney, toDecimalString } from '../core/money.ts';
import type { Member } from '../core/types.ts';
import { useT } from '../app/i18n.ts';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const variantStyles: Record<Variant, string> = {
  primary: 'bg-accent text-on-fill hover:bg-accent-strong disabled:bg-dim',
  secondary: 'bg-card text-ink-soft ring-1 ring-line-strong hover:bg-subtle disabled:text-faint',
  danger: 'bg-card text-danger ring-1 ring-danger-faint hover:bg-danger-soft disabled:text-danger-faint',
  ghost: 'text-link hover:bg-accent-soft disabled:text-dim',
};
const buttonBase = 'inline-flex items-center justify-center transition focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-not-allowed';

const buttonSizes = {
  sm: 'min-h-9 px-3 text-sm',
  md: 'min-h-11 px-4 text-sm',
  narrow: 'min-h-11 px-3 text-sm', // an icon button in a row
  lg: 'min-h-12 px-4 text-base',
  xl: 'min-h-14 px-4 text-lg',
} as const;

/**
 * Size, shape (`pill` rounds the ends fully: the main action of a bar) and colour are props, never className:
 * two classes for one property resolve by stylesheet order, which differs between the dev server and the build.
 */
export function Button({ variant = 'secondary', size = 'md', pill, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: keyof typeof buttonSizes; pill?: boolean }) {
  return <button type="button" className={cx(buttonBase, 'gap-2 font-medium', buttonSizes[size], pill ? 'rounded-full' : 'rounded-control', variantStyles[variant], className)} {...p} />;
}

// Font Awesome (free, solid) icons: only their path data, for the ones listed here.
const ICONS = {
  back: faChevronLeft,
  expand: faChevronDown,
  close: faXmark,
  up: faArrowUp,
  down: faArrowDown,
  more: faEllipsis,
  settings: faGear,
  plus: faPlus,
  check: faCheck,
  next: faArrowRight,
  camera: faCamera,
  gallery: faImage,
  lock: faLock,
  warning: faTriangleExclamation,
  history: faClockRotateLeft,
  crumb: faChevronRight,
  chart: faChartColumn,
  undo: faRotateLeft,
  edit: faPen,
} as const;
export type IconName = keyof typeof ICONS;

/** Decorative icon (hidden from screen readers; name the control with text or `aria-label`). Scales with `size` px and follows the text colour. */
export function Icon({ name, size = 24, className }: { name: IconName; size?: number; className?: string }) {
  // Drawn from the icon's own path, as Font Awesome's fixed-width icons are (1em high, 1.25em wide, centred), without
  // its runtime and stylesheet.
  const [width, height, , , path] = ICONS[name].icon;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={cx('inline-block h-[1em] w-[1.25em] shrink-0 overflow-visible align-[-0.125em]', className)} style={{ fontSize: size }} fill="currentColor" aria-hidden="true" focusable="false">
      <path d={typeof path === 'string' ? path : path.join(' ')} />
    </svg>
  );
}

/** A square icon-only button: 48 px (44 px when `small`), named for screen readers by `label`. */
export function IconButton({ icon, label, variant = 'ghost', small, className, ...p }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { icon: IconName; label: string; variant?: Variant; small?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} className={cx(buttonBase, 'shrink-0 rounded-control', small ? 'h-11 w-11' : 'h-12 w-12', variantStyles[variant], className)} {...p}>
      <Icon name={icon} size={small ? 20 : 24} />
    </button>
  );
}

/** Height of an element, kept current as it resizes (e.g. a fixed bar whose content wraps). */
export function useHeight<E extends HTMLElement>(initial = 0): [(el: E | null) => void, number] {
  const [height, setHeight] = useState(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: E | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(() => setHeight(el.getBoundingClientRect().height));
    observer.current.observe(el);
  }, []);
  return [ref, height];
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-label">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-[13px] text-secondary">{hint}</p>}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}

export const inputClass = 'min-h-11 w-full rounded-control border border-line-strong bg-card px-3 text-base focus:border-focus focus:outline-none';
/** Date input: iOS Safari sizes it to its content (even when empty), wider than a half-width column, so let it shrink to the column. */
export const dateInputClass = `${inputClass} min-w-0 max-w-full appearance-none text-left`;

type CommitResult = void | boolean | Promise<void | boolean>;
type Commit<T> = (value: T, onRetrySaved: () => void) => CommitResult;

function useInputDraft(value: string) {
  const [draft, setDraft] = useState<{ text: string } | null>(null);
  return {
    text: draft?.text ?? value,
    change: (text: string) => setDraft({ text }),
    commit(save: (onRetrySaved: () => void) => CommitResult) {
      if (!draft) return;
      const saved = () => setDraft((current) => current === draft ? null : current);
      void Promise.resolve(save(saved)).then((ok) => {
        if (ok !== false) saved();
      }, () => undefined);
    },
  };
}

/**
 * Text input that commits on blur/Enter, so typing does not write to the database on every key. No autocorrect, here and
 * on every other name: iOS swaps a word it doubts as the field is left ("Tea" → "Yea"), after the last look at it.
 */
export function CommitInput({ value, onCommit, className, ...p }: { value: string; onCommit: Commit<string> } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const draft = useInputDraft(value);
  return (
    <input
      autoCorrect="off"
      {...p}
      className={cx(inputClass, className)}
      value={draft.text}
      onChange={(e) => draft.change(e.target.value)}
      onBlur={() => draft.commit((saved) => draft.text !== value ? onCommit(draft.text, saved) : undefined)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** Money in NT$ (decimal text), committed as minor units; empty = null. Invalid input is shown, not saved. */
export function MoneyInput({ value, onCommit, allowNull = true, ...p }: { value: number | null; onCommit: Commit<number | null>; allowNull?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const draft = useInputDraft(value === null ? '' : toDecimalString(value));
  const [bad, setBad] = useState(false);
  const commit = () => draft.commit((saved) => {
    const empty = draft.text.trim() === '';
    const amount = empty ? null : parseMoney(draft.text);
    if (amount === null && (!empty || !allowNull)) {
      setBad(true);
      return false;
    }
    setBad(false);
    return amount !== value ? onCommit(amount, saved) : undefined;
  });
  return (
    <input
      {...p}
      inputMode="decimal"
      aria-invalid={bad}
      className={cx(inputClass, 'text-right tabular-nums', bad && 'border-danger-edge bg-danger-soft', p.className)}
      value={draft.text}
      onChange={(e) => draft.change(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** Drawn without the native chrome: iOS Safari ignores min-height on a native select, leaving it shorter than the other inputs. */
export function Select<V extends string>({ value, onChange, options, className, ...p }: { value: V; onChange: (v: V) => void; options: { value: V; label: string }[] } & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  return (
    <div className={cx('relative min-w-0', className)}>
      <select {...p} className={cx(inputClass, 'h-11 appearance-none pr-9')} value={value} onChange={(e) => onChange(e.target.value as V)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="expand" size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted" />
    </div>
  );
}

/** Bottom sheet built on <dialog> (focus trap, Esc to close). */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useT();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} className="mx-auto mb-0 mt-auto w-full max-w-lg rounded-t-card bg-card p-0 backdrop:bg-scrim/40" aria-label={title}>
      {open && (
        <div className="flex max-h-[85dvh] flex-col">
          <div className="flex items-center justify-between border-b border-line px-4 py-2">
            <h2 className="text-base font-semibold">{title}</h2>
            <IconButton icon="close" label={t('common.close')} onClick={onClose} className="-mr-2" />
          </div>
          <div className="overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
        </div>
      )}
    </dialog>
  );
}

// ---- confirm & toast (global hosts) ----------------------------------------

type ConfirmReq = { message: string; danger?: boolean; resolve: (ok: boolean) => void };
const useConfirmStore = create<{ req: ConfirmReq | null; set: (r: ConfirmReq | null) => void }>((set) => ({ req: null, set: (req) => set({ req }) }));
export const confirmDialog = (message: string, danger = false) => new Promise<boolean>((resolve) => useConfirmStore.getState().set({ message, danger, resolve }));

export function ConfirmHost() {
  const { req, set } = useConfirmStore();
  const t = useT();
  const done = (ok: boolean) => {
    req?.resolve(ok);
    set(null);
  };
  return (
    <Sheet open={!!req} onClose={() => done(false)} title={t('common.confirm')}>
      <p className="mb-4 text-sm">{req?.message}</p>
      <div className="flex justify-end gap-2">
        <Button onClick={() => done(false)}>{t('common.cancel')}</Button>
        <Button variant={req?.danger ? 'danger' : 'primary'} onClick={() => done(true)}>
          {t('common.confirm')}
        </Button>
      </div>
    </Sheet>
  );
}

// An object per toast: the same words again are a new toast, shown for its full time and over whatever opened since.
const useToastStore = create<{ msg: { text: string } | null; show: (text: string) => void }>((set) => ({
  msg: null,
  show: (text) => {
    const msg = { text };
    set({ msg });
    setTimeout(() => set((s) => (s.msg === msg ? { msg: null } : s)), 3500);
  },
}));
export const toast = (m: string) => useToastStore.getState().show(m);

export function ToastHost() {
  const msg = useToastStore((s) => s.msg);
  // A popover, so that it shows above an open sheet (a modal dialog covers any z-index).
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!msg || !el?.showPopover) return;
    el.showPopover();
    return () => el.hidePopover();
  }, [msg]);
  return (
    <div ref={host} popover="manual" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-auto bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 flex w-full justify-center overflow-visible bg-transparent px-4">
      {msg && <div className="rounded-control bg-inverse px-4 py-3 text-sm text-on-fill shadow-lg">{msg.text}</div>}
    </div>
  );
}

// ---- display ------------------------------------------------------------------

function contrastingText(color: string): string {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color)?.[1];
  if (!hex) return 'var(--color-on-fill)';
  const width = hex.length / 3;
  const channel = (index: number) => {
    const value = Number.parseInt(hex.slice(index * width, (index + 1) * width), 16) / (width === 1 ? 15 : 255);
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  // Member colours look the same in every theme, so text on them uses the fixed on-fill pair, not the theme's ink.
  return luminance > Math.sqrt(0.05 * 1.05) - 0.05 ? 'var(--color-on-pale)' : 'var(--color-on-fill)';
}

function pieGradient(filled: string, empty: string, boundary: string): string {
  return `conic-gradient(${filled} 0turn ${boundary}, ${empty} ${boundary} 1turn)`;
}

/** A member's part of a line: `ratio` in 0..1 draws the ring; `label` ("1/3", "25%") is read out and shown on hover. */
export type ChipShare = { ratio: number; label: string };

export function MemberChip({ member, active, dashed, onClick, showName, size = 'md', share: part }: {
  member: Pick<Member, 'initials' | 'color' | 'name'>;
  active?: boolean;
  dashed?: boolean;
  showName?: boolean;
  onClick?: () => void;
  size?: 'sm' | 'md';
  share?: ChipShare;
}) {
  const dim = size === 'sm' ? 'h-7 min-w-7 text-xs' : 'h-11 min-w-11 text-sm';
  const shown = active ? part : undefined;
  const share = shown?.label;
  // A whole line is a solid chip; anything less is a ring (an empty one for a NT$0 part).
  const boundary = shown && shown.ratio < 1 ? `${Math.max(0, shown.ratio)}turn` : undefined;
  // Every selected chip (with a share or not: filters, payers, the bar) puts dark or white letters on its colour, whichever reads.
  const text = active ? contrastingText(member.color) : undefined;
  // A split shows its share as a pie on the rim, and the initials on a solid hub in the middle,
  // so no slice edge ever runs through the letters. The rest of the rim is a tint, never white,
  // so a split chip never looks unselected.
  // Outlines, letters on the card and pie slices take the member colour lifted by --member-lift (0 in light,
  // lighter in dark mode, where a deep colour would vanish against the card). Solid fills keep the real colour,
  // which the text contrast above is worked out for.
  const vivid = `color-mix(in oklab, ${member.color}, white var(--member-lift))`;
  const style = !active
    ? { borderColor: vivid, color: vivid }
    : boundary
      ? { backgroundImage: pieGradient(vivid, `color-mix(in srgb, ${member.color} 20%, var(--color-card))`, boundary), borderColor: member.color }
      : { backgroundColor: member.color, borderColor: member.color, color: text };
  const hub = size === 'sm' ? 'h-5 min-w-5 px-1' : 'h-7 min-w-7 px-1.5';
  const initials = boundary ? (
    <span className={cx('inline-flex items-center justify-center rounded-full', hub)} style={{ backgroundColor: member.color, color: text }}>
      {member.initials}
    </span>
  ) : member.initials;
  // With a hub, the chip's side padding matches the rim's width (6 px, or 2 px when small), so the ring stays even around wide initials.
  const pad = boundary ? (size === 'sm' ? 'px-0.5' : 'px-1.5') : 'px-2';
  const cls = cx('inline-flex items-center justify-center rounded-full border-2 font-semibold', pad, dim, !active && 'bg-card', dashed && !active && 'border-dashed');
  if (showName && onClick) return (
    <button type="button" aria-pressed={!!active} aria-label={member.name} onClick={onClick}
      className={cx('inline-flex min-h-11 max-w-full items-center gap-2 rounded-full px-2.5 text-sm font-medium ring-1 focus-visible:outline-2 focus-visible:outline-focus', active ? 'bg-accent-soft text-accent-deep ring-accent' : 'bg-card ring-line-strong')}>
      <MemberChip member={member} size="sm" active={active} />
      <span className="break-all">{member.name}</span>
      {active && <Icon name="check" size={14} />}
    </button>
  );
  return onClick ? (
    <button type="button" className={cls} style={style} onClick={onClick} aria-pressed={!!active} aria-label={member.name} aria-description={share} title={share ? `${member.name} · ${share}` : member.name}>
      {initials}
    </button>
  ) : (
    <span className={cls} style={style} title={member.name}>
      {initials}
    </span>
  );
}

export function Badge({ tone = 'slate', children }: { tone?: 'slate' | 'green' | 'amber' | 'red' | 'teal'; children: ReactNode }) {
  const tones = { slate: 'bg-subtle text-label', green: 'bg-success-tint text-success-strong', amber: 'bg-warn-tint text-warn-deep', red: 'bg-danger-tint text-danger-strong', teal: 'bg-accent-tint text-accent-deep' };
  return <span className={cx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>;
}

// A card's colours come only from `tone` and `highlight`, never from className: two background (or ring)
// classes on one element resolve by stylesheet order, which differs between the dev server and the build.
const cardTones = {
  plain: 'bg-card ring-line',
  inset: 'bg-inset ring-line',
  warn: 'bg-warn-soft ring-warn-line',
  danger: 'bg-danger-soft ring-danger-line',
  done: 'bg-accent-soft ring-accent-line',
} as const;
export type CardTone = keyof typeof cardTones;

export function Card({ children, className, tone = 'plain', highlight, compact, style }: {
  children: ReactNode;
  className?: string;
  tone?: CardTone;
  /** A 2 px ring in place of the tone's hairline: `warn` (needs checking) or `focus` (selected). */
  highlight?: 'warn' | 'focus';
  /** Tighter padding for list rows (padding, like colour, is set here only, never through className). */
  compact?: boolean;
  /** Inline colours (a member's tint) win over the tone's background without a class clash. */
  style?: CSSProperties;
}) {
  const [bg, ring] = cardTones[tone].split(' ');
  const edge = highlight ? cx('ring-2', highlight === 'warn' ? 'ring-warn' : 'ring-focus') : cx('ring-1', ring);
  return (
    <section className={cx('rounded-card shadow-sm', compact ? 'px-3 py-2' : 'p-4', bg, edge, className)} style={style}>
      {children}
    </section>
  );
}

export const PALETTE = ['#0f766e', '#b45309', '#7c3aed', '#be123c', '#1d4ed8', '#15803d', '#a16207', '#475569'];
