// Regression tests for the second external review (findings 1–12).
import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { localDate, newLine, newReceipt, newSession } from '../../src/core/factory.ts';
import { settleSession } from '../../src/core/settle.ts';
import { displayName, settlementJson } from '../../src/core/export.ts';
import { linkCredits } from '../../src/ocr/merge.ts';
import { scanPhotos, type OcrEngine } from '../../src/ocr/pipeline.ts';
import { extractionToReceipt } from '../../src/ocr/toReceipt.ts';
import { AppDB } from '../../src/storage/db.ts';
import { addDraftPhoto, duplicateSession, purgeDraftPhotos, saveSession } from '../../src/storage/repo.ts';
import type { Entry } from '../../src/ocr/types.ts';
import type { Member, Session } from '../../src/core/types.ts';

const member = (id: string, name = id): Member => ({ personId: id, name, initials: id, color: '' });
const sole = (memberId: string) => ({ allocation: { kind: 'sole' as const, memberId }, origin: 'manual' as const });
const session = (r: ReturnType<typeof newReceipt>): Session => newSession({ members: [member('R'), member('J')], receipts: [r] });

describe('settlement only from trustworthy receipts (findings 1, 2)', () => {
  test('a known total mismatch blocks settlement', () => {
    const r = newReceipt({ printedTotal: 10000, lines: [newLine({ amount: 9000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' } });
    const st = settleSession(session(r));
    expect(st.ok).toBe(false);
    expect(st.transfers).toEqual([]);
    expect(st.receiptIssues).toContainEqual({ receiptId: r.id, kind: 'total_mismatch', count: undefined });
  });
  test('unconfirmed OCR flags block settlement until confirmed', () => {
    const line = newLine({ amount: 9000, assignment: sole('J'), review: { flagged: true, issues: ['amount_mismatch'], confirmed: false, alternatives: [] } });
    const r = newReceipt({ printedTotal: 9000, lines: [line], payment: { kind: 'single', memberId: 'R' } });
    expect(settleSession(session(r)).receiptIssues.map((x) => x.kind)).toEqual(['unconfirmed_lines']);
    line.review.confirmed = true;
    expect(settleSession(session(r)).ok).toBe(true);
  });
  test('a payer pre-filled from last time must be confirmed', () => {
    const r = newReceipt({ lines: [newLine({ amount: 9000, assignment: sole('J') })], payment: { kind: 'single', memberId: 'R' }, paymentAuto: true });
    const st = settleSession(session(r));
    expect(st.ok).toBe(false);
    expect(st.paid.get('R')).toBe(0); // never credited before confirmation
    expect(st.receiptIssues.map((x) => x.kind)).toEqual(['payer_unconfirmed']);
    r.paymentAuto = false;
    expect(settleSession(session(r)).transfers).toEqual([{ from: 'J', to: 'R', amount: 9000 }]);
  });
});

describe('storage (findings 4, 5)', () => {
  test('duplicating a session with an 80-character name stays valid', async () => {
    const db = new AppDB(`t-${crypto.randomUUID()}`);
    const s = await saveSession(db, newSession({ name: 'x'.repeat(80) }));
    const copy = await duplicateSession(db, s.id);
    expect(copy.name).toHaveLength(80);
    expect(copy.name.endsWith(' (copy)')).toBe(true);
  });
  test('photos of a "reviewed" receipt that no longer reconciles are kept', async () => {
    const db = new AppDB(`t-${crypto.randomUUID()}`);
    const s0 = await saveSession(db, newSession());
    const photo = await addDraftPhoto(db, s0.id, new Blob(['x']), 1, 1);
    const r = newReceipt({ reviewed: true, printedTotal: 10000, lines: [newLine({ amount: 9000 })], photos: [{ photoId: photo.id, region: null }] });
    const s = await saveSession(db, { ...s0, receipts: [r] });
    expect(await purgeDraftPhotos(db, 7)).toBe(0);
    await saveSession(db, { ...s, receipts: [{ ...r, printedTotal: 9000 }] });
    expect(await purgeDraftPhotos(db, 7)).toBe(1);
  });
});

describe('scanning (findings 7, 8)', () => {
  test('a footer-only photo is recorded on the receipt it completed', async () => {
    const pages = [
      'COSTCO\n台北市 內湖區 114\nSALE\n台灣松阪豬肉\n47530 1x 1,211 1,211',
      '(T=含稅)\n總金額 (T) 1,211\n聯名卡 1,211\n找零 0',
    ];
    let i = 0;
    const engine: OcrEngine = {
      lines: async () => (pages[i++] ?? '').split('\n').map((text, n) => ({ text, confidence: 90, bbox: { x0: 0, y0: n * 10, x1: 100, y1: n * 10 + 9 } })),
      text: async () => '',
    };
    const photo = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
    const res = await scanPhotos(engine, [photo, photo], { localize: false });
    expect(res.receipts).toHaveLength(1);
    expect(res.receipts[0]!.reconciliation.status).toBe('matched');
    expect(extractionToReceipt(res.receipts[0]!, ['p1', 'p2']).photos.map((p) => p.photoId)).toEqual(['p1', 'p2']);
  });

  const entry = (id: string, kind: Entry['kind'], sku: string, amount: number, relatedSku: string | null = null): Entry => ({
    id, kind, description: id, sku, quantity: 1, unitPrice: Math.abs(amount), amount, altAmounts: [], taxable: true, relatedSku, relatedEntryId: null,
    sourceImageIndex: 0, bbox: null, confidence: 90, descriptionConfidence: 90, issues: [], needsReview: false, rawLines: [],
  });
  test('a coupon whose SKU approximately matches two items is flagged', () => {
    const out = linkCredits([entry('a', 'item', '1990040', 599), entry('b', 'item', '1990041', 599), entry('c', 'coupon', '165112', -120, '1990042')]);
    expect(out[2]).toMatchObject({ needsReview: true });
    expect(out[2]!.issues).toContain('link_ambiguous');
  });
  test('a coupon whose printed SKU matches nothing is flagged even when adjacent', () => {
    const out = linkCredits([entry('a', 'item', '47530', 1211), entry('c', 'coupon', '444', -80, '9999999')]);
    expect(out[1]).toMatchObject({ relatedEntryId: 'a', needsReview: true });
  });
  test('an exact SKU match directly above needs no review', () => {
    const out = linkCredits([entry('a', 'item', '1022330', 319), entry('c', 'coupon', '444', -80, '1022330')]);
    expect(out[1]).toMatchObject({ relatedEntryId: 'a', needsReview: false });
  });
});

describe('exports and dates (findings 9, 12)', () => {
  test('members sharing a name stay distinct in JSON and transfers', () => {
    const s = newSession({
      members: [member('A', 'Alex'), member('B', 'Alex')],
      receipts: [newReceipt({ lines: [newLine({ amount: 1000, assignment: sole('B') })], payment: { kind: 'single', memberId: 'A' } })],
    });
    const json = settlementJson(s, settleSession(s));
    expect(json.members.map((m) => [m.id, m.balance])).toEqual([['A', 10], ['B', -10]]);
    expect(json.transfers).toEqual([{ fromId: 'B', from: 'Alex (B)', toId: 'A', to: 'Alex (A)', amount: 10 }]);
    expect(displayName(s, 'A')).toBe('Alex (A)');
  });
  test('the default date is the local calendar day', () => {
    expect(localDate(new Date(2026, 11, 5, 0, 30))).toBe('2026-12-05'); // 00:30 local is still the 5th
  });
});
