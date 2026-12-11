import { everyone } from '../core/allocationEdit.ts';
import { localDate, memberFromPerson, newLine, newReceipt, newSession } from '../core/factory.ts';
import { fromUnits } from '../core/money.ts';
import { receiptStatus } from '../core/session.ts';
import type { Assignment, Payment, Person, Receipt, ReceiptLine } from '../core/types.ts';
import { db, type AppDB } from '../storage/db.ts';
import { getSetting, savePerson, saveSession, setSetting } from '../storage/repo.ts';

const seedKey = 'devReceiptFixturesSeeded';
const mei = { id: 'dev-mei', name: 'Mei', initials: 'M', color: '#0f766e', archived: false } satisfies Person;
const jay = { id: 'dev-jay', name: 'Jay', initials: 'J', color: '#7c3aed', archived: false } satisfies Person;
const lin = { id: 'dev-lin', name: 'Lin', initials: 'L', color: '#be123c', archived: false } satisfies Person;
const people = [mei, jay, lin];

function share(...memberIds: string[]): Assignment | null {
  const allocation = everyone(memberIds);
  return allocation ? { allocation, origin: 'manual' } : null;
}

function item(description: string, units: number, assignment: Assignment | null = null): ReceiptLine {
  const amount = fromUnits(units);
  return newLine({ description, amount, unitPrice: amount, assignment });
}

function makeDemoSessions() {
  const date = localDate();
  const members = people.map(memberFromPerson);
  const session = (id: string, name: string, receipts: Receipt[], defaultMemberId: string | null = null) =>
    newSession({ id: `dev-receipt-${id}`, name: `Demo · ${name}`, date, members, receipts, defaultMemberId });
  const paidBy = (memberId: string): Payment => ({ kind: 'single', memberId });
  const reviewed = (section: Receipt['section'], payment: Payment, lines: ReceiptLine[]): Receipt => {
    const receipt = newReceipt({ section, date, payment, lines, reviewed: true });
    receipt.printedTotal = receiptStatus(receipt).computedTotal;
    return receipt;
  };

  const reviewTotal = fromUnits(477);
  const needsReview = session('review', 'OCR review needed', [newReceipt({
    section: 'main', date, payment: paidBy(mei.id), printedTotal: reviewTotal,
    totalEvidence: [{ source: 'printed_total', value: reviewTotal }, { source: 'barcode', value: reviewTotal }],
    lines: [
      newLine({ description: '烤雞', amount: fromUnits(229), review: { flagged: true, confirmed: false, issues: ['amount_mismatch'], alternatives: [fromUnits(279)] } }),
      item('嫩豆腐', 79),
      newLine({ description: '無糖豆漿', review: { flagged: true, confirmed: false, issues: ['amount_missing'], alternatives: [fromUnits(119)] } }),
    ],
  })]);

  const customShares = session('custom', 'Custom & default shares', [reviewed('manual', {
    kind: 'split', parts: [{ memberId: mei.id, amount: fromUnits(780) }, { memberId: jay.id, amount: fromUnits(518) }],
  }, [
    item('櫻桃', 399, { origin: 'manual', allocation: { kind: 'shares', shares: [{ memberId: mei.id, weight: 1 }, { memberId: jay.id, weight: 2 }, { memberId: lin.id, weight: 1 }] } }),
    item('綜合堅果', 800, { origin: 'manual', allocation: { kind: 'fixed', fixed: [{ memberId: lin.id, amount: fromUnits(200) }], remainder: { kind: 'equal', memberIds: [mei.id, jay.id] } } }),
    item('鮮奶', 99),
  ])], mei.id);

  const detergent = item('洗衣精', 970, share(mei.id, jay.id));
  const voidedItem = item('餅乾禮盒', 480);
  const multiReceipt = session('multiple', 'Multiple receipts, coupon & void', [
    reviewed('main', paidBy(mei.id), [
      detergent,
      newLine({ kind: 'coupon', description: '洗衣精折價券', amount: fromUnits(-230), appliesTo: detergent.id }),
      item('鮮奶', 210, share(lin.id)),
      voidedItem,
      newLine({ kind: 'void', description: '餅乾禮盒取消', amount: fromUnits(-480), appliesTo: voidedItem.id }),
    ]),
    reviewed('food_court', paidBy(jay.id), [
      item('披薩', 360, share(mei.id, jay.id, lin.id)),
      item('牛肉捲', 119, share(jay.id)),
    ]),
    reviewed('pharmacy', paidBy(lin.id), [item('維他命', 688, share(jay.id, lin.id))]),
  ]);

  const equalSplits = session('equal', 'Tap to split', [reviewed('main', paidBy(mei.id), [
    item('鮭魚切片', 1200, share(mei.id)),
    item('希臘優格', 359, share(mei.id, jay.id)),
    item('橄欖油', 619, share(mei.id, jay.id, lin.id)),
    item('巧克力', 329),
  ])]);

  return [needsReview, customShares, multiReceipt, equalSplits];
}

export async function seedDevReceipts(database: AppDB = db): Promise<void> {
  await database.transaction('rw', [database.settings, database.sessions, database.splits, database.overviews, database.people, database.prices], async () => {
    if (await getSetting(database, seedKey, false)) return;
    const samples = makeDemoSessions();
    const existing = await database.sessions.bulkGet(samples.map((sample) => sample.id));
    if (!(await database.people.count())) {
      for (const person of people) await savePerson(database, person);
    }
    for (const [index, sample] of samples.entries()) {
      if (!existing[index]) await saveSession(database, sample);
    }
    await setSetting(database, seedKey, true);
  });
}
