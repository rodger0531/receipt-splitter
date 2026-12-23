// Domain model. All money is integer minor units (TWD: 100 = NT$1).

export type Money = number;
export type BBox = { x0: number; y0: number; x1: number; y1: number };

export type Person = {
  id: string;
  name: string;
  initials: string; // unique (case-insensitive) among non-archived people
  color: string;
  archived: boolean;
};

export type Preset = {
  id: string;
  name: string;
  memberIds: string[];
  defaultMemberId: string | null;
  defaultPayerId: string | null;
};

export type Member = { personId: string; name: string; initials: string; color: string };

export type Allocation =
  | { kind: 'sole'; memberId: string }
  | { kind: 'equal'; memberIds: string[] }
  | { kind: 'shares'; shares: { memberId: string; weight: number }[]; quantity?: number }
  | { kind: 'fixed'; fixed: { memberId: string; amount: Money }[]; remainder: RemainderAllocation };
export type RemainderAllocation = Exclude<Allocation, { kind: 'fixed' }>;

export type ItemRule = { sku: string; label: string; allocation: RemainderAllocation };

export type Assignment = { allocation: Allocation; origin: 'manual' };

export type LineKind = 'item' | 'coupon' | 'void' | 'discount';

export type ReceiptLine = {
  id: string;
  kind: LineKind;
  description: string;
  sku: string | null;
  quantity: number | null;
  unitPrice: Money | null;
  amount: Money | null; // signed as printed; credits negative; null = unknown
  appliesTo: string | null; // credit → item line id
  assignment: Assignment | null; // null = unassigned (falls back to the session default member)
  review: { flagged: boolean; issues: string[]; confirmed: boolean; alternatives: Money[] };
  source: { photoIndex: number; bbox: BBox | null } | null;
  /** On a return session: the original session line this refunds (in `session.returnOf`). */
  returnOf?: { receiptId: string; lineId: string };
};

export type Adjustment = { id: string; label: string; amount: Money; assignment: Assignment | null };

export type Payment = { kind: 'single'; memberId: string } | { kind: 'split'; parts: { memberId: string; amount: Money }[] };

export type TotalSource = 'printed_total' | 'tender_minus_change' | 'barcode' | 'unlabeled' | 'manual' | 'einvoice';

/** Shown as the text `scan.<key>`. */
export const SCAN_NOTES = ['separate', 'cutMarker', 'invoiceTotal', 'totalDisagree', 'totalSingle', 'photoOrder', 'headerMissing', 'totalMissing', 'noOverlap', 'usedAlternative', 'overlapResolved', 'severalMatch', 'overlapAmbiguous', 'impliedAmount'] as const;
export type ScanNote = { key: (typeof SCAN_NOTES)[number]; vars?: Record<string, string | number> };

export type Receipt = {
  id: string;
  section: 'main' | 'food_court' | 'pharmacy' | 'manual';
  merchant: string;
  date: string | null; // YYYY-MM-DD
  lines: ReceiptLine[];
  adjustments: Adjustment[];
  payment: Payment | null;
  paymentAuto?: boolean; // payer was pre-filled from last time and not yet confirmed by a tap
  printedTotal: Money | null;
  totalEvidence: { source: TotalSource; value: Money }[];
  checks: { name: 'coupon_count' | 'item_count'; printed: number; found: number }[];
  /** What the scan was unsure of. Plain text on receipts scanned before the notes were translated. */
  warnings: (ScanNote | string)[];
  photos: { photoId: string; region: BBox | null }[];
  reviewed: boolean;
  /** The e-invoice number from its QR code, when one was read: the same invoice is never added twice. */
  invoiceNumber?: string;
  /** Another shop's invoice: the seller's tax ID (統編), the only thing its codes say about the shop. */
  sellerId?: string;
  /** When someone named this shop (edited its name): the latest name is used for the same tax ID on later scans. */
  merchantNamedAt?: string;
};

export type Session = {
  id: string;
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
  name: string;
  date: string | null;
  currency: 'TWD';
  members: Member[]; // snapshot, order = stable tie-break order
  defaultMemberId: string | null;
  receipts: Receipt[];
  /** Transfers marked as paid on Settle; a mark counts only while the same transfer (people and amount) is still due. */
  paidTransfers?: { from: string; to: string; amount: Money }[];
  /** A return: refunds for lines of an earlier session, settled on their own. */
  returnOf?: { sessionId: string; name: string };
};
