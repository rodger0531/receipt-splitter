import { useState } from 'react';
import { newId } from '../../core/factory.ts';
import type { Person, Preset } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { removePerson, RepoError, savePerson, savePreset } from '../../storage/repo.ts';
import { saveIssue, saveIssueKey, toastSaveError, usePeople, usePresets } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { Page } from '../../app/Shell.tsx';
import { homeTrail } from '../common.tsx';
import { Badge, Button, Card, confirmDialog, Field, Icon, inputClass, MemberChip, PALETTE, Select, Sheet } from '../../components/ui.tsx';

export function PeoplePage() {
  const t = useT();
  const people = usePeople();
  const presets = usePresets();
  const [editing, setEditing] = useState<Person | null>(null);
  const [editingPreset, setEditingPreset] = useState<Preset | null>(null);
  const active = people?.filter((p) => !p.archived) ?? [];

  const addSuggested = async () => {
    const seed: [string, string][] = [['R', 'R'], ['J', 'J'], ['C', 'C'], ['H', t('people.household')]];
    for (const [i, [initials, name]] of seed.entries()) {
      if (active.some((p) => p.initials === initials)) continue;
      await savePerson(db, { id: newId(), name, initials, color: PALETTE[i % PALETTE.length]!, archived: false });
    }
  };

  return (
    <Page title={t('people.title')} trail={homeTrail(t)}>
      <Card>
        {active.length === 0 && <p className="text-sm text-secondary">{t('people.empty')}</p>}
        <ul className="divide-y divide-line-soft">
          {people?.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2">
              <MemberChip member={p} active />
              <span className="min-w-0 flex-1 break-words">{p.name}</span>
              {p.archived && <Badge>{t('people.archived')}</Badge>}
              <Button variant="ghost" onClick={() => setEditing(p)}>
                {t('common.edit')}
              </Button>
            </li>
          ))}
        </ul>
        <Button variant="primary" className="mt-2 w-full" onClick={() => setEditing(blankPerson(people?.length ?? 0))}>
          <Icon name="plus" size={16} />
          {t('people.add')}
        </Button>
        {active.length === 0 && <Button className="mt-2 w-full" variant="ghost" onClick={() => void addSuggested().catch(toastSaveError)}>{t('people.addSuggested')}</Button>}
      </Card>

      <Card>
        <h2 className="font-semibold">{t('presets.title')}</h2>
        <p className="mb-2 text-sm text-muted">{t('presets.help')}</p>
        <ul className="divide-y divide-line-soft">
          {presets?.map((pr) => (
            <li key={pr.id} className="flex items-center gap-2 py-2">
              <span className="flex-1">{pr.name}</span>
              <span className="flex min-w-0 flex-wrap gap-1">
                {pr.memberIds.map((id) => {
                  const p = people?.find((x) => x.id === id);
                  return p ? <MemberChip key={id} member={p} size="sm" active={id === pr.defaultMemberId} /> : null;
                })}
              </span>
              <Button variant="ghost" onClick={() => setEditingPreset(pr)}>
                {t('common.edit')}
              </Button>
            </li>
          ))}
        </ul>
        <Button className="mt-2 w-full" disabled={active.length === 0} onClick={() => setEditingPreset({ id: newId(), name: '', memberIds: [], defaultMemberId: null, defaultPayerId: null })}>
          <Icon name="plus" size={16} />
          {t('presets.add')}
        </Button>
      </Card>

      {editing && <PersonSheet person={editing} onClose={() => setEditing(null)} />}
      {editingPreset && <PresetSheet preset={editingPreset} people={active} onClose={() => setEditingPreset(null)} />}
    </Page>
  );
}

export function blankPerson(index: number): Person {
  return { id: newId(), name: '', initials: '', color: PALETTE[index % PALETTE.length]!, archived: false };
}

export function PersonSheet({ person, onClose, onSaved }: { person: Person; onClose: () => void; onSaved?: (person: Person) => void }) {
  const t = useT();
  const [p, setP] = useState(person);
  const [error, setError] = useState<string | null>(null);
  const isNew = !person.name;
  const save = async () => {
    try {
      const saved = await savePerson(db, p);
      onSaved?.(saved);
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
        <Field label={t('common.name')}>{(id) => <input id={id} className={inputClass} value={p.name} required maxLength={60} onChange={(e) => setP({ ...p, name: e.target.value })} />}</Field>
        <Field label={t('people.initials')} hint={t('people.initialsHelp')} error={error}>
          {(id) => <input id={id} className={inputClass} value={p.initials} required maxLength={4} autoCapitalize="characters" onChange={(e) => setP({ ...p, initials: e.target.value })} />}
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

function PresetSheet({ preset, people, onClose }: { preset: Preset; people: Person[]; onClose: () => void }) {
  const t = useT();
  const [p, setP] = useState(preset);
  const isNew = !preset.name;
  const toggle = (id: string) => {
    const memberIds = p.memberIds.includes(id) ? p.memberIds.filter((m) => m !== id) : [...p.memberIds, id];
    setP({ ...p, memberIds, defaultMemberId: memberIds.includes(p.defaultMemberId ?? '') ? p.defaultMemberId : null, defaultPayerId: memberIds.includes(p.defaultPayerId ?? '') ? p.defaultPayerId : null });
  };
  const options = [{ value: '', label: t('common.none') }, ...p.memberIds.map((id) => ({ value: id, label: people.find((x) => x.id === id)?.name ?? id }))];
  const save = async () => {
    try {
      await savePreset(db, p);
      onClose();
    } catch (e) {
      toastSaveError(e);
    }
  };
  const remove = async () => {
    if (!(await confirmDialog(t('presets.removeConfirm', { name: preset.name }), true))) return;
    try {
      await db.presets.delete(preset.id);
      onClose();
    } catch (e) {
      toastSaveError(e);
    }
  };
  return (
    <Sheet open onClose={onClose} title={isNew ? t('presets.add') : preset.name}>
      <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), void save())}>
        <Field label={t('common.name')}>{(id) => <input id={id} className={inputClass} value={p.name} required maxLength={60} onChange={(e) => setP({ ...p, name: e.target.value })} />}</Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-label">{t('session.members')}</legend>
          <div className="flex flex-wrap gap-2">
            {people.map((person) => (
              <MemberChip showName key={person.id} member={person} active={p.memberIds.includes(person.id)} onClick={() => toggle(person.id)} />
            ))}
          </div>
        </fieldset>
        <Field label={t('presets.defaultMember')}>{(id) => <Select id={id} value={p.defaultMemberId ?? ''} onChange={(v) => setP({ ...p, defaultMemberId: v || null })} options={options} />}</Field>
        <Field label={t('presets.defaultPayer')}>{(id) => <Select id={id} value={p.defaultPayerId ?? ''} onChange={(v) => setP({ ...p, defaultPayerId: v || null })} options={options} />}</Field>
        <div className="flex justify-between gap-2 pt-2">
          {!isNew ? (
            <Button variant="danger" onClick={() => void remove()}>
              {t('common.delete')}
            </Button>
          ) : (
            <span />
          )}
          <Button variant="primary" type="submit" disabled={p.memberIds.length === 0}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
