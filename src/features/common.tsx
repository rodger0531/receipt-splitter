// Display helpers shared by feature pages.
import type { ReceiptStatus } from '../core/session.ts';
export { sessionTotal } from '../core/session.ts';
import type { Allocation, Member, Payment, Receipt, Session } from '../core/types.ts';
import { allocationMembers } from '../core/allocation.ts';
import { Badge, Button, Icon } from '../components/ui.tsx';
import { navigate } from '../app/router.ts';
import { Page, type Crumb } from '../app/Shell.tsx';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../storage/db.ts';
import type { Step } from '../core/progress.ts';
import type { ProgressView } from '../core/overview.ts';
import type { T } from '../app/i18n.ts';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function StatusBadge({ status, reviewed, t }: { status: ReceiptStatus; reviewed: boolean; t: T }) {
  if (reviewed) return <Badge tone="green">{t('status.reviewed')}</Badge>;
  const tone = { matched: 'teal', mismatch: 'red', unverified: 'amber', incomplete: 'red' } as const;
  return <Badge tone={tone[status.state]}>{t(`status.${status.state}`)}</Badge>;
}

export const memberById = (s: Session, id: string | null | undefined): Member | undefined => s.members.find((m) => m.personId === id);

/** "2. 美食區 · 2026-12-07"; another shop's receipt shows its name in place of the section. */
export const receiptTitle = (r: Receipt, index: number, t: T) => {
  const place = r.section === 'manual' && r.merchant.trim() && !/^costco$/i.test(r.merchant.trim()) ? r.merchant.trim() : t(`section.${r.section}`);
  return `${index + 1}. ${place}${r.date ? ` · ${r.date}` : ''}`;
};

/** Whether a member is referenced by any assignment or payment in the session. */
export function memberInUse(s: Session, personId: string): boolean {
  const inAlloc = (a: { allocation: Allocation } | null) => !!a && allocationMembers(a.allocation).includes(personId);
  // A NT$0 part of a split payment is not a payment (a split lists everyone).
  const inPayment = (p: Payment | null) => !!p && (p.kind === 'single' ? p.memberId === personId : p.parts.some((x) => x.memberId === personId && x.amount !== 0));
  return s.receipts.some((r) => r.lines.some((l) => inAlloc(l.assignment)) || r.adjustments.some((a) => inAlloc(a.assignment)) || inPayment(r.payment));
}

export function download(filename: string, content: string | Blob, type = 'application/json') {
  const blob = typeof content === 'string' ? new Blob([content], { type }) : content;
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What the session's main button does next, in words ("確認藥局收據"). */
export function nextLabel(p: ProgressView, t: T): string {
  if (p.next === 'scan') return t('session.scan');
  if (p.next === 'review' && p.toCheck) return t('next.review', { section: t(`section.${p.toCheck.section}`) });
  if (p.next === 'assign') return t('next.assign', { n: p.unassigned });
  return t('session.settle');
}

type StepView = { key: Step; state: 'done' | 'current' | 'todo'; detail: string | null };

function stepViews(p: ProgressView): StepView[] {
  const has = p.receipts > 0;
  const allPaid = p.settled && p.paid === p.transfers.length;
  const view = (key: Step, done: boolean, detail: string | null): StepView => ({ key, state: done ? 'done' : p.next === key ? 'current' : 'todo', detail: done ? null : detail });
  return [
    view('scan', has, null),
    view('review', has && p.checked === p.receipts, has ? `${p.checked}/${p.receipts}` : null),
    view('assign', has && p.lines > 0 && p.unassigned === 0, p.lines ? `${p.lines - p.unassigned}/${p.lines}` : null),
    view('settle', has && allPaid, p.settled && p.transfers.length ? `${p.paid}/${p.transfers.length}` : null),
  ];
}

/**
 * The four steps of a session. `compact`: thin bars under each label (a home-screen card);
 * otherwise numbered dots (the session page), the current one showing how far along it is.
 */
export function Steps({ progress, t, compact }: { progress: ProgressView; t: T; compact?: boolean }) {
  const steps = stepViews(progress);
  if (compact) {
    return (
      <ol className="grid grid-cols-4 gap-1.5" aria-label={t('step.progress')}>
        {steps.map((s) => {
          const part = s.state === 'current' && s.detail ? s.detail.split('/').map(Number) : null;
          const pct = s.state === 'done' ? 100 : part && part[1] ? (part[0]! / part[1]) * 100 : 0;
          return (
            <li key={s.key} className="flex flex-col gap-1.5" aria-current={s.state === 'current' ? 'step' : undefined}>
              <span className="h-1.5 overflow-hidden rounded-full bg-line">
                <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </span>
              <span className={cx('text-xs', s.state === 'current' ? 'font-semibold text-ink' : 'text-secondary')}>
                {t(`step.${s.key}`)}
                {s.state === 'current' && s.detail ? ` ${s.detail}` : ''}
              </span>
            </li>
          );
        })}
      </ol>
    );
  }
  return (
    <ol className="grid grid-cols-4 gap-1 rounded-card bg-card p-3 ring-1 ring-line" aria-label={t('step.progress')}>
      {steps.map((s, i) => (
        <li key={s.key} className="flex flex-col items-center gap-1.5" aria-current={s.state === 'current' ? 'step' : undefined}>
          <span
            className={cx(
              'inline-flex h-8 min-w-8 items-center justify-center rounded-full px-1 text-xs font-semibold tabular-nums',
              s.state === 'done' ? 'bg-accent text-on-fill' : s.state === 'current' ? 'bg-warn-tint text-warn-deep ring-2 ring-warn' : 'text-muted ring-2 ring-line-strong',
            )}
          >
            {s.state === 'done' ? <Icon name="check" size={14} /> : s.state === 'current' && s.detail ? s.detail : i + 1}
          </span>
          <span className={cx('text-xs', s.state === 'current' ? 'font-semibold text-ink' : 'text-secondary')}>{t(`step.${s.key}`)}</span>
        </li>
      ))}
    </ol>
  );
}

/** A session that is not on this device (deleted, or a broken link): say so, with the way home. */
export function MissingSession({ t }: { t: T }) {
  return (
    <Page title="—" trail={homeTrail(t)}>
      <p className="px-1 text-sm text-secondary">{t('session.missing')}</p>
      <Button variant="primary" onClick={() => navigate({ name: 'home' })}>
        {t('session.missingHome')}
      </Button>
    </Page>
  );
}

/** Pages right under Home (settings, people, insights, a new session). */
export const homeTrail = (t: T): Crumb[] => [{ label: t('nav.home'), to: { name: 'home' } }];

/**
 * Where a session's pages are: Home, then (for a return) the trip it came from, then the session itself unless the
 * page is the session's own. A trip deleted since is still named, not linked.
 */
export function useSessionTrail(session: Session | null | undefined, t: T, withSession = true): Crumb[] {
  const from = session?.returnOf;
  const original = useLiveQuery(async () => (from ? ((await db.sessions.get(from.sessionId)) ?? null) : null), [from?.sessionId]);
  const trail = homeTrail(t);
  if (from) trail.push({ label: original?.name || from.name || t('session.new'), to: original ? { name: 'session', id: original.id } : undefined });
  if (session && withSession) trail.push({ label: session.name || t('session.new'), to: { name: 'session', id: session.id } });
  return trail;
}

export function paymentStatus(t: T, count: number, paid: number): string {
  if (!count) return t('settle.ready');
  const due = count - paid;
  return due === 0 ? t('settle.allPaid') : due === 1 ? t('settle.oneDue') : t('settle.toPay', { n: due });
}
