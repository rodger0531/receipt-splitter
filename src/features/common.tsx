// Display helpers shared by feature pages.
import type { ReceiptStatus } from '../core/session.ts';
export { sessionTotal } from '../core/session.ts';
import type { Allocation, Member, Payment, Receipt, Session } from '../core/types.ts';
import { allocationMembers } from '../core/allocation.ts';
import { Badge, Button, Icon } from '../components/ui.tsx';
import { navigate, routePath, tripStepRoute } from '../app/router.ts';
import { Page, type Crumb } from '../app/Shell.tsx';
import type { ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../storage/db.ts';
import type { Step } from '../core/progress.ts';
import { sessionProgress } from '../core/progress.ts';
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

/** What a trip is called: its name, else its day (its receipts name it once a scan adds them). */
export const tripName = (s: Pick<Session, 'name' | 'date'>, t: T) => s.name || (s.date ? t('session.onDay', { date: s.date.slice(5).replace('-', '/') }) : t('session.unnamed'));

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
  if (p.next === 'review' && p.toCheck) return p.lines ? t('next.review', { section: t(`section.${p.toCheck.section}`) }) : t('receipt.addLine');
  if (p.next === 'assign') return p.unassigned ? t('next.assign', { n: p.unassigned }) : t('session.assign');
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
    view('assign', p.lines > 0 && p.unassigned === 0 && (p.picked > 0 || p.next === 'settle'), p.unassigned ? `${p.lines - p.unassigned}/${p.lines}` : null),
    view('settle', has && allPaid, p.settled && p.transfers.length ? `${p.paid}/${p.transfers.length}` : null),
  ];
}

/**
 * The four steps of a session. `compact`: thin bars under each label (a home-screen card);
 * otherwise numbered dots (the session page), the current one showing how far along it is.
 * `hrefOf`: makes a step a link. `at`: the step whose page this is, marked instead of the next one.
 */
export function Steps({ progress, t, compact, hrefOf, at }: { progress: ProgressView; t: T; compact?: boolean; hrefOf?: (step: Step) => string | undefined; at?: Step }) {
  const steps = stepViews(progress);
  const step = (s: StepView, className: string, children: ReactNode) => {
    const href = hrefOf?.(s.key);
    const here = at ? at === s.key : s.state === 'current';
    return (
      <li key={s.key} aria-current={here ? 'step' : undefined} className={here ? 'font-semibold text-ink' : 'text-secondary'}>
        {href ? <a href={href} className={cx(className, 'rounded-control focus-visible:outline-2 focus-visible:outline-focus')}>{children}</a> : <span className={className}>{children}</span>}
      </li>
    );
  };
  if (compact) {
    return (
      <ol className="grid grid-cols-4 gap-1.5" aria-label={t('step.progress')}>
        {steps.map((s) => {
          const part = s.detail?.split('/').map(Number);
          const pct = s.state === 'done' ? 100 : part && part[1] ? (part[0]! / part[1]) * 100 : 0;
          return step(s, cx('flex flex-col gap-1.5', at && 'min-h-11 pt-2'), (
            <>
              <span className={cx('h-1.5 overflow-hidden rounded-full', s.key === at ? 'bg-accent-line' : 'bg-line')}>
                <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </span>
              <span className="text-xs">
                {t(`step.${s.key}`)}
                {s.state === 'current' && s.detail ? ` ${s.detail}` : ''}
              </span>
            </>
          ));
        })}
      </ol>
    );
  }
  return (
    <ol className="grid grid-cols-4 gap-1 rounded-card bg-card p-3 ring-1 ring-line" aria-label={t('step.progress')}>
      {steps.map((s, i) => step(s, 'flex flex-col items-center gap-1.5', (
        <>
          <span
            className={cx(
              'inline-flex h-8 min-w-8 items-center justify-center rounded-full px-1 text-xs font-semibold tabular-nums',
              s.state === 'done' ? 'bg-accent text-on-fill' : s.state === 'current' ? 'bg-warn-tint text-warn-deep ring-2 ring-warn' : 'text-muted ring-2 ring-line-strong',
            )}
          >
            {s.state === 'done' ? <Icon name="check" size={14} /> : s.state === 'current' && s.detail ? s.detail : i + 1}
          </span>
          <span className="text-xs">{t(`step.${s.key}`)}</span>
        </>
      )))}
    </ol>
  );
}

/**
 * The steps on a trip's own pages, each a link: where this page is, what is done, and any step one tap away. `at`: this
 * page's step (none: the trip's page). `busy`: no links, as leaving would stop what runs here (a scan).
 */
export function TripSteps({ session, at, busy, t }: { session: Session; at?: Step; busy?: boolean; t: T }) {
  const progress = sessionProgress(session);
  const hrefOf = (step: Step) => {
    if (busy || step === at || (step !== 'scan' && !progress.receipts)) return undefined; // nothing past Scan without a receipt
    const to = tripStepRoute(session.id, progress, step);
    return !at && to.name === 'session' ? undefined : routePath(to); // the trip's page does not link to itself
  };
  return <Steps progress={progress} t={t} compact={!!at} hrefOf={hrefOf} at={at} />;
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
  if (from) trail.push({ label: original ? tripName(original, t) : from.name || t('session.unnamed'), to: original ? { name: 'session', id: original.id } : undefined });
  if (session && withSession) trail.push({ label: tripName(session, t), to: { name: 'session', id: session.id } });
  return trail;
}

export function paymentStatus(t: T, count: number, paid: number): string {
  if (!count) return t('settle.ready');
  const due = count - paid;
  return due === 0 ? t('settle.allPaid') : due === 1 ? t('settle.oneDue') : t('settle.toPay', { n: due });
}
