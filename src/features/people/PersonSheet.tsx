// Adding and editing people, wherever the need comes up: by name alone, or every detail in a sheet.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { newId, suggestInitials } from '../../core/factory.ts';
import type { Person } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { removePerson, RepoError, savePerson } from '../../storage/repo.ts';
import { saveIssue, saveIssueKey, toastSaveError, usePeople } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { Button, confirmDialog, Field, inputClass, PALETTE, Sheet } from '../../components/ui.tsx';

/** A new person, in the first colour nobody active has. */
export function blankPerson(active: readonly Person[]): Person {
  const color = PALETTE.find((c) => active.every((p) => p.color !== c)) ?? PALETTE[active.length % PALETTE.length]!;
  return { id: newId(), name: '', initials: '', color, archived: false };
}

/** Adds the name typed but not entered yet, and waits until everyone added is saved; throws when someone is not. */
export type AddTyped = () => Promise<unknown>;

/**
 * Type a name, Enter, type the next: initials and colour are picked for each (both can be changed in People). A name
 * someone active already has picks that person. `addTypedRef`: for a button that goes on, so that nobody typed here is
 * left out.
 */
export function AddPerson({ label, onAdded, addTypedRef }: { label: string; onAdded?: (person: Person) => void; addTypedRef?: RefObject<AddTyped> }) {
  const t = useT();
  const [name, setName] = useState('');
  const [failed, setFailed] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  // Everyone being saved, one after the other: two names entered in a moment must not get the same initials.
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const save = async (typed: string) => {
    const active = (await db.people.toArray()).filter((p) => !p.archived);
    const same = active.find((p) => p.name.toLowerCase() === typed.toLowerCase());
    // (Not inside `onAdded?.(…)`: without a listener its argument is never evaluated, so nobody would be saved.)
    const person = same ?? (await savePerson(db, { ...blankPerson(active), name: typed, initials: suggestInitials(typed, active.map((p) => p.initials)) }));
    onAdded?.(person);
  };
  const addTyped: AddTyped = () => {
    const typed = name.trim();
    if (!typed) return pending.current;
    setName(''); // now, not once saved: the next name may be half typed by then
    const before = pending.current;
    const saved = before.catch(() => undefined).then(() => save(typed));
    saved.then(() => setFailed((names) => names.filter((n) => n !== typed)), () => setFailed((names) => [...new Set([...names, typed])]));
    const all = saved.then(() => before); // both over, and failed when either did
    pending.current = all;
    all.catch(() => undefined).then(() => {
      if (pending.current === all) pending.current = Promise.resolve(); // a failure is said once, then it is up to the user
    });
    return all;
  };
  useEffect(() => {
    if (addTypedRef) addTypedRef.current = addTyped;
  });
  const submit = () => {
    if (!name.trim()) return input.current?.blur(); // Enter with nothing typed: done, the keyboard goes
    input.current?.focus(); // phones keep the keyboard up for the next name
    addTyped().catch(() => undefined); // said under the field
  };
  return (
    <form onSubmit={(e) => (e.preventDefault(), submit())}>
      <Field label={label} error={failed.length ? t('people.notAdded', { names: failed.join('、') }) : null}>
        {(id) => (
          <div className="flex gap-2">
            <input ref={input} id={id} className={inputClass} value={name} maxLength={60} placeholder={t('people.namePlaceholder')} autoComplete="off" autoCorrect="off" enterKeyHint="done" onChange={(e) => setName(e.target.value)} />
            <Button type="submit" className="shrink-0" disabled={!name.trim()}>{t('common.add')}</Button>
          </div>
        )}
      </Field>
    </form>
  );
}

export function PersonSheet({ person, onClose }: { person: Person; onClose: () => void }) {
  const t = useT();
  const people = usePeople();
  const [p, setP] = useState(person);
  const [error, setError] = useState<string | null>(null);
  const isNew = !person.name;
  // A new person's initials follow the name until someone types their own.
  const [ownInitials, setOwnInitials] = useState(!isNew);
  const rename = (name: string) => {
    const taken = (people ?? []).filter((o) => !o.archived).map((o) => o.initials);
    setP({ ...p, name, initials: ownInitials ? p.initials : suggestInitials(name, taken) });
  };
  const save = async () => {
    try {
      await savePerson(db, p);
      onClose();
    } catch (e) {
      setError(t(e instanceof RepoError ? 'people.initialsTaken' : saveIssueKey(saveIssue(e))));
    }
  };
  const remove = async () => {
    if (!(await confirmDialog(t('people.removeConfirm', { name: person.name }), true))) return;
    try {
      await removePerson(db, person.id);
      onClose();
    } catch (e) {
      toastSaveError(e);
    }
  };
  return (
    <Sheet open onClose={onClose} title={isNew ? t('people.add') : person.name}>
      <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), void save())}>
        <Field label={t('common.name')}>{(id) => <input id={id} className={inputClass} value={p.name} required maxLength={60} autoCorrect="off" onChange={(e) => rename(e.target.value)} />}</Field>
        <Field label={t('people.initials')} hint={t('people.initialsHelp')} error={error}>
          {(id) => <input id={id} className={inputClass} value={p.initials} required maxLength={4} autoCapitalize="characters" autoCorrect="off" onChange={(e) => (setOwnInitials(true), setP({ ...p, initials: e.target.value }))} />}
        </Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-label">{t('people.color')}</legend>
          <div className="flex flex-wrap gap-2">
            {PALETTE.map((c) => (
              <button key={c} type="button" aria-label={c} aria-pressed={p.color === c} onClick={() => setP({ ...p, color: c })} className="h-11 w-11 rounded-full ring-offset-2" style={{ backgroundColor: c, boxShadow: p.color === c ? `0 0 0 3px white, 0 0 0 5px ${c}` : undefined }} />
            ))}
          </div>
        </fieldset>
        {person.archived && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-5 w-5" checked={p.archived} onChange={(e) => setP({ ...p, archived: e.target.checked })} /> {t('people.archived')}
          </label>
        )}
        <div className="flex justify-between gap-2 pt-2">
          {!isNew ? (
            <Button variant="danger" onClick={() => void remove()}>
              {t('common.delete')}
            </Button>
          ) : (
            <span />
          )}
          <Button variant="primary" type="submit">
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
