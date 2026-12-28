// Where a session stands: the four steps (scan → check → assign → settle), what to do next, and which transfers are paid.
import { chargeables, isBlank, receiptStatus } from './session.ts';
import { settleSession, type Transfer } from './settle.ts';
import type { Receipt, Session } from './types.ts';

export type Step = 'scan' | 'review' | 'assign' | 'settle';

export type SessionProgress = {
  receipts: number;
  /** Receipts with nothing left to check: every amount known, the total agrees, every flagged reading confirmed. */
  checked: number;
  /** The first receipt that still needs checking. */
  toCheck: Receipt | null;
  /** Lines that cost something, and how many someone picked (default-member lines are still open, as on Assign). */
  lines: number;
  picked: number;
  /** Lines to fix on Assign before settling: nobody pays for them (no pick and no default member), or their split is not valid. */
  unassigned: number;
  /** The one obvious next step. */
  next: Step;
  /** The settlement can be shown and shared. */
  settled: boolean;
  transfers: Transfer[];
  paid: number;
};

/** A receipt still holds something to check before it can be trusted for settling (the payer is asked for on Settle). */
export function needsCheck(r: Receipt): boolean {
  const st = receiptStatus(r);
  return st.unknownLines.length > 0 || st.unconfirmedLines.length > 0 || st.state === 'mismatch';
}

const sameTransfer = (a: Transfer, b: Transfer) => a.from === b.from && a.to === b.to && a.amount === b.amount;

/** Marked as paid on Settle. A mark only counts while the transfer is still exactly the same (same people, same amount). */
export const isTransferPaid = (s: Session, tr: Transfer): boolean => (s.paidTransfers ?? []).some((p) => sameTransfer(p, tr));

export function unpaidFirst(s: Session, transfers: readonly Transfer[]): Transfer[] {
  return [...transfers].sort((a, b) => Number(isTransferPaid(s, a)) - Number(isTransferPaid(s, b)));
}

/**
 * Mark or unmark a transfer as paid; marks for transfers that no longer exist are dropped. Once everyone has paid, nobody
 * questions the receipts any more: those that add up count as reviewed (so their prices are kept).
 */
export function setTransferPaid(s: Session, current: readonly Transfer[], tr: Transfer, paid: boolean): void {
  const kept = (s.paidTransfers ?? []).filter((p) => current.some((c) => sameTransfer(c, p)) && !sameTransfer(p, tr));
  s.paidTransfers = paid ? [...kept, { from: tr.from, to: tr.to, amount: tr.amount }] : kept;
  if (!current.every((c) => isTransferPaid(s, c))) return;
  for (const r of s.receipts) if (!isBlank(r) && receiptStatus(r).canMarkReviewed) r.reviewed = true;
}

export function sessionProgress(s: Session): SessionProgress {
  // Only blank receipts: nothing to split yet, so they come first. (One left blank beside real ones changes nothing.)
  const toCheck = s.receipts.every(isBlank) ? s.receipts : s.receipts.filter(needsCheck);
  const cs = s.receipts.flatMap((r) => chargeables(r, s.defaultMemberId)).filter((c) => c.net !== 0);
  const picked = cs.filter((c) => c.origin === 'manual').length;
  // Every owed problem but an unknown amount (fixed on the receipt) is fixed on Assign: no one on the line, or a split that
  // no longer fits (fixed amounts over the line's amount, a member no longer in the session).
  const st = settleSession(s);
  const unassigned = st.owedDetail.problems.filter((p) => p.message !== 'unknown amount').length;
  const transfers = st.ok ? unpaidFirst(s, st.transfers) : [];
  // A default member covers every line, but nobody has picked one yet: Assign first, or it would be skipped unseen.
  const untouched = picked === 0 && cs.length > 0 && s.members.length > 1 && !s.paidTransfers?.length;
  const next: Step = s.receipts.length === 0 ? 'scan' : toCheck.length ? 'review' : unassigned || untouched ? 'assign' : 'settle';
  return {
    receipts: s.receipts.length,
    checked: s.receipts.length - toCheck.length,
    toCheck: toCheck[0] ?? null,
    lines: cs.length,
    picked,
    unassigned,
    next,
    settled: s.receipts.length > 0 && !toCheck.length && st.ok, // an empty session settles to nothing, but is not done
    transfers,
    paid: transfers.filter((tr) => isTransferPaid(s, tr)).length,
  };
}
