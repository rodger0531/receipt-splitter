import { useState, type FormEvent } from 'react';
import { saveIssue, saveIssueKey } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Button, Field, inputClass, MemberChip, Sheet } from '../../components/ui.tsx';
import { memberFromPerson, newLine, newReceipt, newSession } from '../../core/factory.ts';
import { parseMoney } from '../../core/money.ts';
import type { Person } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { saveSession } from '../../storage/repo.ts';

/** `last`: who paid and who shared last time, filled in to confirm or change. */
export function QuickExpense({ people, last, onClose }: { people: Person[]; last?: { payerId: string | null; people: readonly Person[] } | null; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState('');
  const [amountText, setAmountText] = useState('');
  const [payer, setPayer] = useState(last?.payerId ?? '');
  const [split, setSplit] = useState<string[]>(() => last?.people.map((p) => p.id) ?? []);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof saveIssue> | null>(null);
  const amount = parseMoney(amountText);
  const valid = name.trim() && amount !== null && amount > 0 && people.some((person) => person.id === payer)
    && people.some((person) => split.includes(person.id));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || saving || amount === null) return;
    setSaving(true);
    setFailure(null);
    try {
      const participants = people.filter((p) => p.id === payer || split.includes(p.id));
      const selected = participants.filter((p) => split.includes(p.id)).map((p) => p.id);
      const session = newSession({ name: name.trim(), members: participants.map(memberFromPerson) });
      session.receipts.push(newReceipt({
        merchant: session.name,
        date: session.date,
        lines: [newLine({
          description: session.name,
          amount,
          assignment: { origin: 'manual', allocation: selected.length === 1 ? { kind: 'sole', memberId: selected[0]! } : { kind: 'equal', memberIds: selected } },
        })],
        payment: { kind: 'single', memberId: payer },
        printedTotal: amount,
        totalEvidence: [{ source: 'manual', value: amount }],
        reviewed: true,
      }));
      await saveSession(db, session);
      onClose();
      navigate({ name: 'settle', id: session.id });
    } catch (error) {
      setFailure(saveIssue(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Sheet open onClose={onClose} title={t('expense.title')}>
      {!people.length ? (
        <div className="grid gap-3">
          <p>{t('expense.needPeople')}</p>
          <Button variant="primary" onClick={() => navigate({ name: 'people' })}>{t('home.quickScanSetup')}</Button>
        </div>
      ) : (
        <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
          <Field label={t('expense.label')}>{(id) => <input id={id} className={inputClass} maxLength={60} autoCorrect="off" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label={t('expense.amount')}>{(id) => <input id={id} className={inputClass} inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} />}</Field>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="mb-2 text-sm font-medium">{t('expense.payer')}</legend>
            {people.map((p) => <MemberChip showName key={p.id} member={p} active={payer === p.id} onClick={() => setPayer(p.id)} />)}
          </fieldset>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="mb-2 text-sm font-medium">{t('expense.split')}</legend>
            {people.map((p) => <MemberChip showName key={p.id} member={p} active={split.includes(p.id)} onClick={() => setSplit((ids) => ids.includes(p.id) ? ids.filter((id) => id !== p.id) : [...ids, p.id])} />)}
          </fieldset>
          {failure && <p role="alert" className="text-sm text-danger">{t(saveIssueKey(failure))}</p>}
          <Button type="submit" variant="primary" disabled={!valid || saving}>{t('expense.save')}</Button>
        </form>
      )}
    </Sheet>
  );
}
