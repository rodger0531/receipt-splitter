// Runtime validation for stored data and backups. Mirrors src/core/types.ts.
import { z } from 'zod';

const money = z.number().int().refine((v) => Math.abs(v) <= 1e13, 'out of range');
const id = z.string().min(1);
const bbox = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });

export const personSchema = z.object({
  id,
  name: z.string().min(1).max(60),
  initials: z.string().min(1).max(4),
  color: z.string(),
  archived: z.boolean(),
});

export const presetSchema = z.object({
  id,
  name: z.string().min(1).max(60),
  memberIds: z.array(id),
  defaultMemberId: id.nullable(),
  defaultPayerId: id.nullable(),
});

const remainderSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sole'), memberId: id }),
  z.object({ kind: z.literal('equal'), memberIds: z.array(id).min(1) }),
  z.object({ kind: z.literal('shares'), shares: z.array(z.object({ memberId: id, weight: z.number().int().positive() })).min(1) }),
]);
export const allocationSchema = z.union([
  remainderSchema,
  z.object({ kind: z.literal('fixed'), fixed: z.array(z.object({ memberId: id, amount: money })), remainder: remainderSchema }),
]);
const assignmentSchema = z.object({ allocation: allocationSchema, origin: z.literal('manual') });

export const lineSchema = z.object({
  id,
  kind: z.enum(['item', 'coupon', 'void', 'discount']),
  description: z.string().max(200),
  sku: z.string().max(20).nullable(),
  quantity: z.number().int().nullable(),
  unitPrice: money.nullable(),
  amount: money.nullable(),
  appliesTo: id.nullable(),
  assignment: assignmentSchema.nullable(),
  review: z.object({ flagged: z.boolean(), issues: z.array(z.string()), confirmed: z.boolean(), alternatives: z.array(money) }),
  source: z.object({ photoIndex: z.number().int(), bbox: bbox.nullable() }).nullable(),
  returnOf: z.object({ receiptId: id, lineId: id }).optional(),
});

const paymentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single'), memberId: id }),
  z.object({ kind: z.literal('split'), parts: z.array(z.object({ memberId: id, amount: money })).min(1) }),
]);

export const receiptSchema = z.object({
  id,
  section: z.enum(['main', 'food_court', 'pharmacy', 'manual']),
  merchant: z.string().max(60),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  lines: z.array(lineSchema),
  adjustments: z.array(z.object({ id, label: z.string().min(1).max(60), amount: money, assignment: assignmentSchema.nullable() })),
  payment: paymentSchema.nullable(),
  paymentAuto: z.boolean().optional(),
  printedTotal: money.nullable(),
  totalEvidence: z.array(z.object({ source: z.enum(['printed_total', 'tender_minus_change', 'barcode', 'unlabeled', 'manual', 'einvoice']), value: money })),
  checks: z.array(z.object({ name: z.enum(['coupon_count', 'item_count']), printed: z.number().int(), found: z.number().int() })),
  warnings: z.array(z.string()),
  photos: z.array(z.object({ photoId: z.string(), region: bbox.nullable() })),
  reviewed: z.boolean(),
  invoiceNumber: z.string().regex(/^[A-Z]{2}\d{8}$/).optional(),
  sellerId: z.string().regex(/^\d{8}$/).optional(),
  merchantNamedAt: z.string().max(40).optional(),
});

export const sessionSchema = z.object({
  id,
  schemaVersion: z.literal(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  name: z.string().max(80),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  currency: z.literal('TWD'),
  members: z.array(z.object({ personId: id, name: z.string(), initials: z.string(), color: z.string() })),
  defaultMemberId: id.nullable(),
  receipts: z.array(receiptSchema),
  paidTransfers: z.array(z.object({ from: id, to: id, amount: money })).optional(),
  returnOf: z.object({ sessionId: id, name: z.string().max(80) }).optional(),
}).superRefine((s, ctx) => {
  // A member listed twice would be charged twice (and someone else skipped); a receipt twice, counted twice.
  const dup = (ids: string[]) => ids.find((x, i) => ids.indexOf(x) !== i);
  const member = dup(s.members.map((m) => m.personId));
  if (member) ctx.addIssue({ code: 'custom', path: ['members'], message: `duplicate member ${member}` });
  const receipt = dup(s.receipts.map((r) => r.id));
  if (receipt) ctx.addIssue({ code: 'custom', path: ['receipts'], message: `duplicate receipt ${receipt}` });
});

export const skuNameSchema = z.object({ sku: z.string().min(1).max(20), name: z.string().min(1).max(200), updatedAt: z.string() });

export const priceRecordSchema = z.object({
  id,
  key: z.string().min(1).max(300), // n:<shop ≤ 60>:<name ≤ 200>, or a product number
  sku: z.string().max(20).nullable(),
  description: z.string().max(200),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  unitPrice: money,
  quantity: z.number().int().positive(),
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
  /** Added later: older backups have none (rebuilt from their sessions on restore). */
  prices: z.array(priceRecordSchema).optional(),
});
export type Backup = z.infer<typeof backupSchema>;
export type SkuName = z.infer<typeof skuNameSchema>;
