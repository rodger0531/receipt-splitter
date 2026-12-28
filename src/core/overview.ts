// A session at a glance, as lists show it: worked out once when the session is saved and stored beside it, so Home and
// Insights need not read (and settle) every trip each time they render.
import { sessionDay } from './factory.ts';
import { sessionProgress, type SessionProgress } from './progress.ts';
import { sessionTotal } from './session.ts';
import type { Member, Receipt, Session } from './types.ts';

/** Progress as lists use it: the receipt to check is named by its id and section only. */
export type ProgressView = Omit<SessionProgress, 'toCheck'> & { toCheck: Pick<Receipt, 'id' | 'section'> | null };

export type SessionOverview = {
  id: string;
  createdAt: string;
  /** The session's own `updatedAt`: an overview with another is out of date. */
  updatedAt: string;
  name: string;
  date: string | null;
  /** YYYY-MM the session counts in (its date, else the day it was made), as Insights groups it. */
  month: string;
  isReturn: boolean;
  members: Member[];
  receipts: number;
  /** What the receipts add up to; null while an amount is unknown. */
  total: number | null;
  progress: ProgressView;
};

/**
 * Raise when what an overview holds, or how it is worked out (progress, totals, the month), changes: stored overviews are
 * then rebuilt at the next start (syncOverviews), not left as the old code made them until each trip is saved again.
 */
export const OVERVIEW_VERSION = 3;

export function sessionOverview(s: Session): SessionOverview {
  const { toCheck, ...progress } = sessionProgress(s);
  return {
    id: s.id,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    name: s.name,
    date: s.date,
    month: sessionDay(s).slice(0, 7),
    isReturn: Boolean(s.returnOf),
    members: s.members.map((m) => ({ ...m })),
    receipts: s.receipts.length,
    total: sessionTotal(s),
    progress: { ...progress, toCheck: toCheck && { id: toCheck.id, section: toCheck.section } },
  };
}
