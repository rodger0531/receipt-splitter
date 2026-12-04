// Constructors with safe defaults.
import type { Member, Person, Receipt, ReceiptLine, Session } from './types.ts';

export const newId = (): string => crypto.randomUUID();
export const nowIso = (): string => new Date().toISOString();

export function newLine(p: Partial<ReceiptLine> = {}): ReceiptLine {
  return {
    id: newId(),
    kind: 'item',
    description: '',
    sku: null,
    quantity: 1,
    unitPrice: null,
    amount: null,
    appliesTo: null,
    assignment: null,
    review: { flagged: false, issues: [], confirmed: false, alternatives: [] },
    source: null,
    ...p,
  };
}

export function newReceipt(p: Partial<Receipt> = {}): Receipt {
  return {
    id: newId(),
    section: 'manual',
    merchant: 'Costco',
    date: null,
    lines: [],
    adjustments: [],
    payment: null,
    printedTotal: null,
    totalEvidence: [],
    checks: [],
    warnings: [],
    photos: [],
    reviewed: false,
    ...p,
  };
}

export const memberFromPerson = (p: Person): Member => ({ personId: p.id, name: p.name, initials: p.initials, color: p.color });

export function newSession(p: Partial<Session> = {}): Session {
  const now = nowIso();
  return {
    id: newId(),
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    name: '',
    date: now.slice(0, 10),
    currency: 'TWD',
    members: [],
    defaultMemberId: null,
    receipts: [],
    ...p,
  };
}
