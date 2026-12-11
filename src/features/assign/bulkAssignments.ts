import type { Allocation, Assignment, Session } from '../../core/types.ts';

type Target = { receiptId: string; id: string };
export type AssignmentChange = { target: Target; before: Assignment | null; after: Assignment | null };

const same = (a: Assignment | null, b: Assignment | null) => JSON.stringify(a) === JSON.stringify(b);

export function assignmentTarget(session: Session, target: Target) {
  const receipt = session.receipts.find((r) => r.id === target.receiptId);
  return receipt?.lines.find((line) => line.id === target.id) ?? receipt?.adjustments.find((line) => line.id === target.id);
}

export function setAssignment(session: Session, target: Target, next: Allocation | null | ((current: Allocation | null) => Allocation | null)) {
  const item = assignmentTarget(session, target);
  if (!item) return;
  const allocation = typeof next === 'function' ? next(item.assignment?.allocation ?? null) : next;
  item.assignment = allocation ? { allocation, origin: 'manual' } : null;
}

export function bulkAssignments(session: Session, edits: { target: Target; allocation: Allocation | null; onlyUnassigned?: boolean }[]): AssignmentChange[] {
  const changes: AssignmentChange[] = [];
  for (const { target, allocation, onlyUnassigned } of edits) {
    const item = assignmentTarget(session, target);
    if (!item || (onlyUnassigned && item.assignment)) continue;
    const after: Assignment | null = allocation ? { allocation, origin: 'manual' } : null;
    if (same(item.assignment, after)) continue;
    changes.push({ target, before: item.assignment, after });
    item.assignment = after;
  }
  return changes;
}

/** An intervening edit to a line takes precedence over the bulk action. */
export function undoAssignments(session: Session, changes: AssignmentChange[]) {
  let restored = 0;
  for (const change of changes) {
    const item = assignmentTarget(session, change.target);
    if (!item || !same(item.assignment, change.after)) continue;
    item.assignment = change.before;
    restored++;
  }
  return restored;
}
