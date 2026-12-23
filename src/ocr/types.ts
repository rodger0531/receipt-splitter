// Shared types of the scanner. Everything in src/ocr is pure (no Node, DOM or network).

import type { ScanNote } from '../core/types.ts';

export type BBox = { x0: number; y0: number; x1: number; y1: number };

/** One text line as returned by the OCR engine. */
export type OcrLine = {
  text: string;
  confidence: number; // 0-100, engine-reported
  bbox: BBox | null;
  imageIndex: number;
};

export type EntryKind = 'item' | 'coupon' | 'void' | 'discount';

export type Issue =
  | 'amount_mismatch' // extended amount != qty x unit price
  | 'amount_from_unit_price' // extended amount unreadable, derived from qty x unit
  | 'amount_missing'
  | 'unit_price_missing'
  | 'quantity_inferred'
  | 'sign_inferred' // credit sign taken from COUPON / 取消 marker, not from a printed '-'
  | 'description_missing'
  | 'link_fuzzy' // coupon/void target matched by approximate SKU
  | 'link_ambiguous' // several items match the coupon's printed SKU approximately
  | 'link_adjacent' // coupon/void target guessed from position only
  | 'link_missing'
  | 'low_confidence'
  | 'edge_partial' // entry at a photo boundary looked cut off
  | 'sku_uncertain' // a stray character was glued to the SKU and dropped
  | 'resolved_by_total'; // the alternative reading was chosen because it is the only one matching the printed total

/** One receipt entry (item, coupon, void) in TWD whole dollars. */
export type Entry = {
  id: string;
  kind: EntryKind;
  description: string;
  sku: string | null;
  quantity: number | null;
  unitPrice: number | null; // magnitude
  amount: number | null; // signed extended amount; negative for credits
  altAmounts: number[]; // other plausible signed readings when columns disagree
  taxable: boolean;
  relatedSku: string | null; // printed reference (COUPON FOR xxx / #xxx回饋金)
  relatedEntryId: string | null; // resolved target, a hint for review
  sourceImageIndex: number; // photo index
  bbox: BBox | null; // union of description + amount lines, for a crop preview
  confidence: number;
  descriptionConfidence: number; // engine confidence of the description line alone (0 when there is none)
  issues: Issue[];
  needsReview: boolean;
  rawLines: string[];
};

export type Footer = {
  printedTotal: number | null; // first-pass reading of the (inverted) total box
  totalSource: 'first_pass' | 'reread' | null;
  rereadTotal: number | null; // second, inverted digits-only reading of the total box
  tenders: { label: string; amount: number }[];
  change: number | null;
  date: string | null; // YYYY-MM-DD
  totalLine: OcrLine | null; // kept so the OCR layer can re-read an unreadable total
  dateLine: OcrLine | null; // "MM/DD/YYYY hh:mm store …"; the date is printed inverted
  couponCount: number | null; // 折價券數量 = N
  itemCount: number | null; // 商品數總計: N (food court)
  barcode: { date: string; total: number | null } | null; // digits under the barcode
  unlabeledAmounts: number[]; // footer amounts whose label was unreadable
};

export type Section = 'main' | 'food_court' | 'pharmacy';

export type ParsedImage = {
  imageIndex: number; // segment index (a photo may hold several receipts)
  photoIndex: number; // photo this segment was read from
  section: Section | null;
  hasHeader: boolean;
  /** A receipt of its own even without a readable header (a second print column in the photo). */
  separate?: boolean;
  hasFooter: boolean;
  entries: Entry[];
  footer: Footer;
  warnings: ScanNote[];
};

export type Reconciliation = {
  computedTotal: number | null; // null when any amount is unknown
  printedTotal: number | null;
  totalSource: 'printed_total' | 'tender_minus_change' | 'barcode' | 'unlabeled' | null;
  agreeing: ('printed_total' | 'tender_minus_change' | 'barcode' | 'unlabeled')[]; // independent readings that agree with printedTotal
  difference: number | null; // computed - printed
  status: 'matched' | 'mismatch' | 'unverified' | 'incomplete';
};

export type ReceiptExtraction = {
  schemaVersion: 1;
  source: 'ocr:costco-tw';
  merchant: 'Costco';
  section: Section;
  photoIndexes: number[]; // every photo that contributed, including footer-only ones
  date: string | null;
  currency: 'TWD';
  entries: Entry[];
  reconciliation: Reconciliation;
  checks: { name: 'coupon_count' | 'item_count'; printed: number; found: number; ok: boolean }[];
  warnings: ScanNote[];
};
