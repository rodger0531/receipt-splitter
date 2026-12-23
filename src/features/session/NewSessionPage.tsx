import { useRef, useState } from 'react';
import { localDate, memberFromPerson, newSession } from '../../core/factory.ts';
import { db } from '../../storage/db.ts';
import { saveSession, setSuggestedPayer } from '../../storage/repo.ts';
import { saveIssue, toastSaveIssue, usePeople, usePresets } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { blankPerson, PersonSheet } from '../people/PeoplePage.tsx';
import { homeTrail } from '../common.tsx';
import { Button, Card, dateInputClass, Field, inputClass, MemberChip, Select } from '../../components/ui.tsx';

export function NewSessionPage() {
  const t = useT();
  const people = usePeople()?.filter((p) => !p.archived);
  const presets = usePresets();
  const today = localDate();
  const [adding, setAdding] = useState<ReturnType<typeof blankPerson> | null>(null);
  const [name, setName] = useState('');
  const [date, setDate] = useState(today);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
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
    setSelectedIds(active);
    setPreferredId(p.defaultMemberId && active.includes(p.defaultMemberId) ? p.defaultMemberId : '');
    if (!name) setName(p.name);
  };
  const toggle = (id: string) => {
    const next = memberIds.includes(id) ? memberIds.filter((m) => m !== id) : [...memberIds, id];
    setSelectedIds(next);
    if (!next.includes(defaultMemberId)) setPreferredId('');
  };

  // One session per tap, however fast the second tap comes.
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    const members = memberIds.map((id) => activeById.get(id)!).map(memberFromPerson);
    const s = await saveSession(db, newSession({ name: name.trim(), date: date || null, members, defaultMemberId: defaultMemberId || null }));
    const preset = presets?.find((p) => p.id === presetId);
    if (preset?.defaultPayerId && memberIds.includes(preset.defaultPayerId)) await setSuggestedPayer(db, s.id, preset.defaultPayerId);
    navigate({ name: 'session', id: s.id }, { replace: true });
  };

  return (
    <Page title={t('session.new')} trail={homeTrail(t)}>
      <Card className="flex flex-col gap-3">
        {!!presets?.length && (
          <Field label={t('session.preset')}>
            {(id) => <Select id={id} value={presetId} onChange={applyPreset} options={[{ value: '', label: t('common.none') }, ...presets.map((p) => ({ value: p.id, label: p.name }))]} />}
          </Field>
        )}
        <Field label={t('session.name')} hint={t('session.namePlaceholder')}>
          {(id) => <input id={id} className={inputClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t('common.date')}>{(id) => <input id={id} type="date" className={dateInputClass} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-label">{t('session.members')}</legend>
          <div className="flex flex-wrap gap-2">
            {people?.map((p) => (
              <MemberChip showName key={p.id} member={p} active={memberIds.includes(p.id)} onClick={() => toggle(p.id)} />
            ))}
            <Button variant={people?.length ? 'ghost' : 'primary'} onClick={() => setAdding(blankPerson(people?.length ?? 0))}>
              {t('people.add')}
            </Button>
          </div>
        </fieldset>
        {adding && <PersonSheet person={adding} onClose={() => setAdding(null)} onSaved={(p) => setSelectedIds((ids) => [...new Set([...ids, p.id])])} />}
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
      </Card>
      <Button variant="primary" disabled={!memberIds.length || busy} onClick={() => void create().catch((e: unknown) => toastSaveIssue(saveIssue(e))).finally(() => ((creating.current = false), setBusy(false)))}>
        {memberIds.length ? t('session.create') : t('session.needMembers')}
      </Button>
    </Page>
  );
}
