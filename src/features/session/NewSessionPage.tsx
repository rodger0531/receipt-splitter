import { useRef, useState } from 'react';
import { localDate, memberFromPerson, newSession } from '../../core/factory.ts';
import { db } from '../../storage/db.ts';
import { saveSession, setSuggestedPayer } from '../../storage/repo.ts';
import { usePeople, usePresets } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { homeTrail } from '../common.tsx';
import { Button, Card, dateInputClass, Field, inputClass, MemberChip, Select } from '../../components/ui.tsx';

export function NewSessionPage() {
  const t = useT();
  const people = usePeople()?.filter((p) => !p.archived);
  const presets = usePresets();
  const today = localDate();
  const [name, setName] = useState('');
  const [date, setDate] = useState(today);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [defaultMemberId, setDefault] = useState<string>('');
  const [presetId, setPresetId] = useState('');

  const applyPreset = (id: string) => {
    setPresetId(id);
    const p = presets?.find((x) => x.id === id);
    if (!p) return;
    const active = p.memberIds.filter((m) => people?.some((x) => x.id === m)); // archived people drop out
    setMemberIds(active);
    setDefault(p.defaultMemberId && active.includes(p.defaultMemberId) ? p.defaultMemberId : '');
    if (!name) setName(p.name);
  };
  const toggle = (id: string) => {
    const next = memberIds.includes(id) ? memberIds.filter((m) => m !== id) : [...memberIds, id];
    setMemberIds(next);
    if (!next.includes(defaultMemberId)) setDefault('');
  };

  // One session per tap, however fast the second tap comes.
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    const members = memberIds.map((id) => people!.find((p) => p.id === id)!).map(memberFromPerson);
    const s = await saveSession(db, newSession({ name: name.trim() || t('session.namePlaceholder', { date: date.slice(5).replace('-', '/') }), date: date || null, members, defaultMemberId: defaultMemberId || null }));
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
        <Field label={t('session.name')}>
          {(id) => <input id={id} className={inputClass} value={name} maxLength={80} placeholder={t('session.namePlaceholder', { date: date.slice(5).replace('-', '/') })} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t('common.date')}>{(id) => <input id={id} type="date" className={dateInputClass} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-label">{t('session.members')}</legend>
          {people?.length === 0 && (
            <Button className="w-full" onClick={() => navigate({ name: 'people' })}>
              {t('people.add')}
            </Button>
          )}
          <div className="flex flex-wrap gap-2">
            {people?.map((p) => (
              <MemberChip key={p.id} member={p} active={memberIds.includes(p.id)} onClick={() => toggle(p.id)} />
            ))}
          </div>
        </fieldset>
        <Field label={t('session.defaultMember')} hint={t('session.defaultMemberHelp')}>
          {(id) => (
            <Select
              id={id}
              value={defaultMemberId}
              onChange={setDefault}
              options={[{ value: '', label: t('common.none') }, ...memberIds.map((m) => ({ value: m, label: people?.find((p) => p.id === m)?.name ?? m }))]}
            />
          )}
        </Field>
      </Card>
      <Button variant="primary" disabled={memberIds.length === 0 || busy} onClick={() => void create().finally(() => ((creating.current = false), setBusy(false)))}>
        {memberIds.length ? t('session.create') : t('session.needMembers')}
      </Button>
    </Page>
  );
}
