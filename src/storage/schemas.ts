// Runtime validation for stored data and backups. Mirrors src/core/types.ts.
// zod/mini: the same checks as zod, much smaller (it is in the main bundle: every save is checked).
import { z } from 'zod/mini';
import { en } from 'zod/locales';
import { SCAN_NOTES } from '../core/types.ts';

// zod/mini has no messages of its own: a save or a backup that does not validate says why in plain English.
z.config(en());

const money = z.int().check(z.refine((v) => Math.abs(v) <= 1e13, 'out of range'));
const id = z.string().check(z.minLength(1));
const bbox = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });

export const personSchema = z.object({
  id,
  name: z.string().check(z.minLength(1), z.maxLength(60)),
  initials: z.string().check(z.minLength(1), z.maxLength(4)),
  color: z.string(),
  archived: z.boolean(),
});

export const presetSchema = z.object({
  id,
  name: z.string().check(z.minLength(1), z.maxLength(60)),
  memberIds: z.array(id),
  defaultMemberId: z.nullable(id),
  defaultPayerId: z.nullable(id),
});

const remainderSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sole'), memberId: id }),
  z.object({ kind: z.literal('equal'), memberIds: z.array(id).check(z.minLength(1)) }),
  z.object({ kind: z.literal('shares'), shares: z.array(z.object({ memberId: id, weight: z.int().check(z.positive()) })).check(z.minLength(1)), quantity: z.optional(z.int().check(z.refine((value) => value >= 2, 'at least two units'))) }),
]);
export const allocationSchema = z.union([
  remainderSchema,
  z.object({ kind: z.literal('fixed'), fixed: z.array(z.object({ memberId: id, amount: money })), remainder: remainderSchema }),
]);
export const itemRuleSchema = z.object({
  sku: z.string().check(z.minLength(1), z.maxLength(20)),
  label: z.string().check(z.maxLength(200)),
  allocation: remainderSchema.check(z.refine((a) => a.kind !== 'shares' || a.quantity === undefined, 'rules use proportions')),
});
const assignmentSchema = z.object({ allocation: allocationSchema, origin: z.literal('manual') });

export const lineSchema = z.object({
  id,
  kind: z.enum(['item', 'coupon', 'void', 'discount']),
  description: z.string().check(z.maxLength(200)),
  sku: z.nullable(z.string().check(z.maxLength(20))),
  quantity: z.nullable(z.int()),
  unitPrice: z.nullable(money),
  amount: z.nullable(money),
  appliesTo: z.nullable(id),
  assignment: z.nullable(assignmentSchema),
  review: z.object({ flagged: z.boolean(), issues: z.array(z.string()), confirmed: z.boolean(), alternatives: z.array(money) }),
  source: z.nullable(z.object({ photoIndex: z.int(), bbox: z.nullable(bbox) })),
  returnOf: z.optional(z.object({ receiptId: id, lineId: id })),
});

const paymentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single'), memberId: id }),
  z.object({ kind: z.literal('split'), parts: z.array(z.object({ memberId: id, amount: money })).check(z.minLength(1)) }),
]);

export const receiptSchema = z.object({
  id,
  section: z.enum(['main', 'food_court', 'pharmacy', 'manual']),
  merchant: z.string().check(z.maxLength(60)),
  date: z.nullable(z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/))),
  lines: z.array(lineSchema),
  adjustments: z.array(z.object({ id, label: z.string().check(z.minLength(1), z.maxLength(60)), amount: money, assignment: z.nullable(assignmentSchema) })),
  payment: z.nullable(paymentSchema),
  paymentAuto: z.optional(z.boolean()),
  printedTotal: z.nullable(money),
  totalEvidence: z.array(z.object({ source: z.enum(['printed_total', 'tender_minus_change', 'barcode', 'unlabeled', 'manual', 'einvoice']), value: money })),
  checks: z.array(z.object({ name: z.enum(['coupon_count', 'item_count']), printed: z.int(), found: z.int() })),
  warnings: z.array(z.union([z.string(), z.object({ key: z.enum(SCAN_NOTES), vars: z.optional(z.record(z.string(), z.union([z.string(), z.number()]))) })])),
  photos: z.array(z.object({ photoId: z.string(), region: z.nullable(bbox) })),
  reviewed: z.boolean(),
  invoiceNumber: z.optional(z.string().check(z.regex(/^[A-Z]{2}\d{8}$/))),
  sellerId: z.optional(z.string().check(z.regex(/^\d{8}$/))),
  merchantNamedAt: z.optional(z.string().check(z.maxLength(40))),
});

export const sessionSchema = z.object({
  id,
  schemaVersion: z.literal(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  name: z.string().check(z.maxLength(80)),
  date: z.nullable(z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/))),
  currency: z.literal('TWD'),
  members: z.array(z.object({ personId: id, name: z.string(), initials: z.string(), color: z.string() })),
  defaultMemberId: z.nullable(id),
  receipts: z.array(receiptSchema),
  paidTransfers: z.optional(z.array(z.object({ from: id, to: id, amount: money }))),
  returnOf: z.optional(z.object({ sessionId: id, name: z.string().check(z.maxLength(80)) })),
}).check(
  z.superRefine((s, ctx) => {
    // A member listed twice would be charged twice (and someone else skipped); a receipt twice, counted twice.
    const dup = (ids: string[]) => ids.find((x, i) => ids.indexOf(x) !== i);
    const member = dup(s.members.map((m) => m.personId));
    if (member) ctx.addIssue({ code: 'custom', path: ['members'], message: `duplicate member ${member}` });
    const receipt = dup(s.receipts.map((r) => r.id));
    if (receipt) ctx.addIssue({ code: 'custom', path: ['receipts'], message: `duplicate receipt ${receipt}` });
  }),
);

export const skuNameSchema = z.object({ sku: z.string().check(z.minLength(1), z.maxLength(20)), name: z.string().check(z.minLength(1), z.maxLength(200)), updatedAt: z.string() });

export const priceRecordSchema = z.object({
  id,
  key: z.string().check(z.minLength(1), z.maxLength(300)), // n:<shop ≤ 60>:<name ≤ 200>, or a product number
  sku: z.nullable(z.string().check(z.maxLength(20))),
  description: z.string().check(z.maxLength(200)),
  date: z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/)),
  unitPrice: money,
  quantity: z.int().check(z.positive()),
  net: money,
  sessionId: id,
  receiptId: id,
});

export const BACKUP_FORMAT = 'receipt-splitter-backup';
export const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(1),
  exportedAt: z.string(),
  people: z.array(personSchema),
  presets: z.array(presetSchema),
  sessions: z.array(sessionSchema),
  skuNames: z.array(skuNameSchema),
  itemRules: z.optional(z.array(itemRuleSchema)),
  /** Added later: older backups have none (rebuilt from their sessions on restore). */
  prices: z.optional(z.array(priceRecordSchema)),
});
export type Backup = z.infer<typeof backupSchema>;
export type SkuName = z.infer<typeof skuNameSchema>;
