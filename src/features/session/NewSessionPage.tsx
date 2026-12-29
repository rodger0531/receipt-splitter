import { useEffect, useRef, useState } from 'react';
import { localDate, memberFromPerson, newSession } from '../../core/factory.ts';
import type { Person } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { quickStart, saveSession, setSuggestedPayer } from '../../storage/repo.ts';
import { toastSaveError, usePeople, usePresets } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { scanInto } from '../../app/scanFlow.ts';
import { Page } from '../../app/Shell.tsx';
import { AddPerson, type AddTyped } from '../people/PersonSheet.tsx';
import { homeTrail } from '../common.tsx';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { Button, Card, dateInputClass, Field, Icon, inputClass, MemberChip, Select } from '../../components/ui.tsx';

export function NewSessionPage() {
  const t = useT();
  const people = usePeople()?.filter((p) => !p.archived);
  const presets = usePresets();
  const [name, setName] = useState('');
  const [date, setDate] = useState(() => localDate());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // A first trip starts with everyone, as Home's camera does: they have just been added there.
  useEffect(() => {
    void quickStart(db).then((start) => {
      if (start && !start.again) setSelectedIds((ids) => (ids.length ? ids : start.people.map((p) => p.id)));
    });
  }, []);
  const [preferredId, setPreferredId] = useState('');
  const activeById = new Map(people?.map((p) => [p.id, p]));
  const memberIds = selectedIds.filter((id) => activeById.has(id));
  const defaultMemberId = memberIds.includes(preferredId) ? preferredId : '';
  const [presetId, setPresetId] = useState('');

  const applyPreset = (id: string) => {
    setPresetId(id);
    const p = presets?.find((x) => x.id === id);
    if (!p) return;
    const active = p.memberIds.filter((m) => activeById.has(m)); // archived people drop out
    added.current = [];
    setSelectedIds(active);
    setPreferredId(p.defaultMemberId && active.includes(p.defaultMemberId) ? p.defaultMemberId : '');
    if (!name) setName(p.name);
  };
  const toggle = (id: string) => {
    added.current = added.current.filter((x) => x !== id);
    const next = memberIds.includes(id) ? memberIds.filter((m) => m !== id) : [...memberIds, id];
    setSelectedIds(next);
    if (!next.includes(defaultMemberId)) setPreferredId('');
  };

  // One session per tap, however fast the second tap comes.
  const creating = useRef(false);
  const addTypedRef = useRef<AddTyped>(async () => undefined);
  const added = useRef<string[]>([]); // people added here, known before the page shows them
  const [busy, setBusy] = useState<false | 'photos' | 'create'>(false);
  const create = async (files?: File[]) => {
    if (creating.current) return;
    creating.current = true;
    setBusy(files ? 'photos' : 'create');
    try {
      await addTypedRef.current();
      const chosen = (await db.people.bulkGet([...new Set([...selectedIds, ...added.current])])).filter((p): p is Person => !!p && !p.archived);
      const s = await saveSession(db, newSession({ name: name.trim(), date: date || null, members: chosen.map(memberFromPerson), defaultMemberId: defaultMemberId || null }));
      const preset = presets?.find((p) => p.id === presetId);
      if (preset?.defaultPayerId && memberIds.includes(preset.defaultPayerId)) await setSuggestedPayer(db, s.id, preset.defaultPayerId);
      // In place of this page: going back never lands on a form already used.
      if (files) await scanInto(s.id, files, { replace: true });
      else navigate({ name: 'session', id: s.id }, { replace: true });
    } catch (e) {
      toastSaveError(e);
    } finally {
      creating.current = false;
      setBusy(false);
    }
  };
  const ready = memberIds.length > 0 && !busy;

  return (
    <Page title={t('session.new')} trail={homeTrail(t)}>
      {/* Who first: the one thing a session needs. Everything else has a sensible value already. */}
      <Card className="flex flex-col gap-3">
        {!!presets?.length && (
          <Field label={t('session.preset')}>
            {(id) => <Select id={id} value={presetId} onChange={applyPreset} options={[{ value: '', label: t('common.none') }, ...presets.map((p) => ({ value: p.id, label: p.name }))]} />}
          </Field>
        )}
        <fieldset>
          <legend className="text-sm font-medium text-label">{t('session.members')}</legend>
          <p className="mb-2 text-[13px] text-secondary">{t('session.membersHelp')}</p>
          <div className="flex flex-wrap gap-2">
            {people?.map((p) => (
              <MemberChip showName key={p.id} member={p} active={memberIds.includes(p.id)} onClick={() => toggle(p.id)} />
            ))}
          </div>
        </fieldset>
        <AddPerson label={t('session.addNew')} addTypedRef={addTypedRef} onAdded={(p) => (added.current.push(p.id), setSelectedIds((ids) => [...new Set([...ids, p.id])]))} />
      </Card>
      <Card className="flex flex-col gap-3">
        <Field label={t('session.name')} hint={t('session.namePlaceholder')}>
          {(id) => <input id={id} className={inputClass} value={name} maxLength={80} autoCorrect="off" onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t('common.date')}>{(id) => <input id={id} type="date" className={dateInputClass} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <details>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-link">{t('session.defaultMember')}{defaultMemberId && `: ${activeById.get(defaultMemberId)!.name}`}</summary>
          <Field label={t('session.defaultMember')} hint={t('session.defaultMemberHelp')}>
            {(id) => (
              <Select
                id={id}
                value={defaultMemberId}
                onChange={setPreferredId}
                options={[{ value: '', label: t('common.none') }, ...memberIds.map((m) => ({ value: m, label: activeById.get(m)!.name }))]}
              />
            )}
          </Field>
        </details>
      </Card>
      {!memberIds.length && <p className="px-1 text-center text-sm text-secondary">{t('session.needMembers')}</p>}
      <PhotoPicker className="min-h-14 bg-accent text-lg text-on-fill" disabled={!ready} onFiles={(files) => void create(files)}>
        <Icon name="camera" size={20} />
        {t(busy === 'photos' ? 'home.preparing' : 'session.scan')}
      </PhotoPicker>
      <Button size="lg" disabled={!ready} onClick={() => void create()}>
        {t('session.create')}
      </Button>
    </Page>
  );
}
