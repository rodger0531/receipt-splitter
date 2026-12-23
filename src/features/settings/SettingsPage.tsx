import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { describeAllocation } from '../../core/allocationEdit.ts';
import { toastSaveError, usePeople } from '../../app/data.ts';
import { localDate, memberFromPerson, nowIso } from '../../core/factory.ts';
import { db } from '../../storage/db.ts';
import { exportBackup, previewBackup, restoreBackup, type BackupPreview } from '../../storage/backup.ts';
import { clearPriceHistory, getSetting, rememberSkuName, setSetting } from '../../storage/repo.ts';
import { useLang, useT, type Lang } from '../../app/i18n.ts';
import { readPref, writePref } from '../../app/localPrefs.ts';
import { useTheme, type ThemePref } from '../../app/theme.ts';
import { Page } from '../../app/Shell.tsx';
import { Button, Card, CommitInput, confirmDialog, Field, IconButton, Select, toast } from '../../components/ui.tsx';
import { download, homeTrail } from '../common.tsx';
import { cachePaddleAssets, lowMemory, paddleStatus } from '../../ocr-browser/warmup.ts';

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;

export function SettingsPage() {
  const t = useT();
  const { lang, setLang } = useLang();
  const { pref: theme, setPref: setTheme } = useTheme();
  const [splash, setSplash] = useState(() => readPref('splash') !== 'off');
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [storage, setStorage] = useState<{ used: number; quota: number; persisted: boolean } | null>(null);
  const people = usePeople();
  const rules = useLiveQuery(() => db.itemRules.orderBy('sku').toArray(), []);
  const skuNames = useLiveQuery(() => db.skuNames.orderBy('sku').toArray(), []);
  const priceCounts = useLiveQuery(async () => ({ records: await db.prices.count(), items: (await db.prices.orderBy('key').uniqueKeys()).length }), []);
  const retention = useLiveQuery(() => getSetting(db, 'photoRetentionDays', 7), []);

  // PaddleOCR (the text reader) is downloaded in the background; with Data Saver on, or after a failed
  // download, it can be fetched from here. Until then scans read with Tesseract.
  const [ocr, setOcr] = useState<{ cached: boolean; bytes: number | null } | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  useEffect(() => {
    void paddleStatus().then(setOcr, () => undefined);
  }, []);
  const downloadOcr = async () => {
    setOcrBusy(true);
    try {
      await cachePaddleAssets({ force: true });
    } catch {
      toast(t('settings.ocrFailed'));
    } finally {
      setOcrBusy(false);
      setOcr(await paddleStatus().catch(() => null));
    }
  };

  useEffect(() => {
    void (async () => {
      const est = await navigator.storage?.estimate?.();
      const persisted = (await navigator.storage?.persisted?.()) ?? false;
      if (est) setStorage({ used: est.usage ?? 0, quota: est.quota ?? 0, persisted });
    })();
  }, []);

  const exportNow = async () => {
    download(`receipt-splitter-backup-${localDate()}.json`, JSON.stringify(await exportBackup(db), null, 2));
    await setSetting(db, 'lastBackupAt', nowIso());
  };
  const restore = async (mode: 'merge' | 'replace') => {
    if (!preview?.ok) return;
    if (mode === 'replace' && !(await confirmDialog(t('settings.replaceConfirm'), true))) return;
    try {
      await restoreBackup(db, preview.backup, mode);
      toast(t('settings.restored'));
      setPreview(null);
    } catch (e) {
      toast(t('common.error', { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  return (
    <Page title={t('settings.title')} trail={homeTrail(t)}>
      <Card className="flex flex-col gap-3">
        <Field label={t('settings.language')}>
          {(id) => <Select<Lang> id={id} value={lang} onChange={setLang} options={[{ value: 'zh-TW', label: '繁體中文' }, { value: 'en', label: 'English' }]} />}
        </Field>
        <Field label={t('settings.theme')}>
          {(id) => (
            <Select<ThemePref>
              id={id}
              value={theme}
              onChange={setTheme}
              options={[
                { value: 'system', label: t('settings.theme.system') },
                { value: 'light', label: t('settings.theme.light') },
                { value: 'dark', label: t('settings.theme.dark') },
              ]}
            />
          )}
        </Field>
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="size-5" checked={splash} onChange={(e) => {
            setSplash(e.target.checked);
            writePref('splash', e.target.checked ? null : 'off');
          }} />
          {t('settings.splash')}
        </label>
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('settings.backup')}</h2>
        <p className="text-sm text-secondary">{t('settings.backupHelp')}</p>
        <Button variant="primary" onClick={() => void exportNow().catch(toastSaveError)}>
          {t('settings.export')}
        </Button>
        <label className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-control bg-card text-sm font-medium ring-1 ring-line-strong">
          {t('settings.restore')}
          <input type="file" accept="application/json,.json" className="sr-only" onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) setPreview(previewBackup(await f.text()));
          }} />
        </label>
        {preview && !preview.ok && (
          <div className="rounded-control bg-danger-soft p-3 text-sm text-danger-strong" role="alert">
            {t('settings.invalidBackup')}
            <ul className="list-disc pl-4">
              {preview.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}
        {preview?.ok && (
          <div className="flex flex-col gap-2 rounded-control bg-inset p-3 text-sm">
            {t('settings.restorePreview', preview.counts)}
            <div className="flex gap-2">
              <Button onClick={() => void restore('merge')}>{t('settings.merge')}</Button>
              <Button variant="danger" onClick={() => void restore('replace')}>
                {t('settings.replace')}
              </Button>
              <Button variant="ghost" onClick={() => setPreview(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('settings.skuNames')}</h2>
        <p className="text-sm text-secondary">{t('settings.skuNamesHelp')}</p>
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {skuNames?.map((s) => (
            <li key={s.sku} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-2 text-sm">
              <span className="tabular-nums text-muted">#{s.sku}</span>
              <CommitInput aria-label={s.sku} value={s.name} maxLength={200} onCommit={async (v) => {
                try {
                  await (v.trim() ? rememberSkuName(db, s.sku, v) : db.skuNames.delete(s.sku));
                } catch (e) {
                  toastSaveError(e);
                  return false;
                }
              }} />
              <IconButton icon="close" label={t('common.delete')} onClick={() => void db.skuNames.delete(s.sku).catch(toastSaveError)} />
            </li>
          ))}
        </ul>
        {!!skuNames?.length && (
          <Button variant="danger" onClick={async () => (await confirmDialog(t('settings.clearSkuConfirm'), true)) && void db.skuNames.clear().catch(toastSaveError)}>
            {t('common.clear')}
          </Button>
        )}
      </Card>

      {!!rules?.length && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">{t('settings.itemRules')}</h2>
          <ul className="flex flex-col gap-1">
            {rules.map((rule) => (
              <li key={rule.sku} className="flex items-center justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <div className="break-words font-medium">{rule.label || rule.sku}</div>
                  <div className="text-secondary">#{rule.sku} · {describeAllocation(rule.allocation, (people ?? []).map(memberFromPerson))}</div>
                </div>
                <IconButton icon="close" label={t('settings.removeItemRule', { sku: rule.sku })} onClick={() => void db.itemRules.delete(rule.sku).catch(toastSaveError)} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('settings.prices')}</h2>
        <p className="text-sm text-secondary">{t('settings.pricesHelp', { items: priceCounts?.items ?? 0, records: priceCounts?.records ?? 0 })}</p>
        {!!priceCounts?.records && (
          <Button variant="danger" onClick={async () => (await confirmDialog(t('settings.clearPricesConfirm'), true)) && void clearPriceHistory(db).catch(toastSaveError)}>
            {t('common.clear')}
          </Button>
        )}
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('settings.storage')}</h2>
        <Field label={t('settings.photos')}>
          {(id) => <Select id={id} value={String(retention ?? 7)} onChange={(v) => void setSetting(db, 'photoRetentionDays', Number(v)).catch(toastSaveError)} options={['1', '3', '7', '14', '30'].map((v) => ({ value: v, label: v }))} />}
        </Field>
        {storage && (
          <p className="text-sm text-secondary">
            {t('settings.storageUsage', { used: mb(storage.used), quota: mb(storage.quota) })} {storage.persisted ? t('settings.persistedYes') : t('settings.persistedNo')}
          </p>
        )}
        {ocr && (
          <div className="flex items-center justify-between gap-2 text-sm text-secondary">
            <span>
              {ocr.cached ? t('settings.ocrReady') : t('settings.ocrMissing', { size: ocr.bytes ? mb(ocr.bytes) : '?' })}
              {!ocr.cached && lowMemory() && <span className="mt-1 block">{t('settings.ocrLowMemory')}</span>}
            </span>
            {!ocr.cached && (
              <Button className="shrink-0" disabled={ocrBusy || !navigator.onLine} onClick={() => void downloadOcr()}>
                {ocrBusy ? t('settings.ocrDownloading') : t('settings.ocrDownload')}
              </Button>
            )}
          </div>
        )}
      </Card>

      <Card>
        <h2 className="font-semibold">{t('settings.install')}</h2>
        <p className="text-sm text-secondary">{t('settings.installHelp')}</p>
      </Card>
      <Card>
        <h2 className="font-semibold">{t('settings.privacy')}</h2>
        <p className="text-sm text-secondary">{t('settings.privacyText')}</p>
      </Card>
    </Page>
  );
}
