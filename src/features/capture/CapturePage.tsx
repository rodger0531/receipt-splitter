import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import { receiptStatus } from '../../core/session.ts';
import type { Receipt } from '../../core/types.ts';
import { scanPhotos, type ScanStage } from '../../ocr/pipeline.ts';
import { extractionToReceipt } from '../../ocr/toReceipt.ts';
import { createBrowserEngine, type BrowserEngine } from '../../ocr-browser/engine.ts';
import { blobToRgba, normalisePhoto } from '../../ocr-browser/photos.ts';
import { db } from '../../storage/db.ts';
import { addDraftPhoto, skuNameMap } from '../../storage/repo.ts';
import { mutateSession, useSession } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Page } from '../../app/Shell.tsx';
import { Button, Card, toast } from '../../components/ui.tsx';
import { receiptTitle, StatusBadge } from '../common.tsx';

type Progress = { photo: number; photos: number; stage: ScanStage | 'loading' };

function Thumb({ blob, label }: { blob: Blob; label: string }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img src={url} alt={label} className="h-24 w-18 rounded-lg object-cover ring-1 ring-slate-200" />;
}

export function CapturePage({ id }: { id: string }) {
  const t = useT();
  const session = useSession(id);
  // Draft photos of this session not yet used by a receipt, in capture order.
  const [order, setOrder] = useState<string[] | null>(null);
  const pending = useLiveQuery(async () => {
    const s = await db.sessions.get(id);
    const used = new Set(s?.receipts.flatMap((r) => r.photos.map((p) => p.photoId)));
    return (await db.draftPhotos.where('sessionId').equals(id).sortBy('createdAt')).filter((p) => !used.has(p.id));
  }, [id]);
  const photos = pending && (order ? order.map((pid) => pending.find((p) => p.id === pid)).filter((p) => !!p) : pending);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [results, setResults] = useState<Receipt[] | null>(null);
  const run = useRef<{ ctrl: AbortController; engine: BrowserEngine | null } | null>(null);

  const add = async (files: FileList | null) => {
    if (!files) return;
    const ids = photos?.map((p) => p.id) ?? [];
    for (const f of Array.from(files)) {
      try {
        const n = await normalisePhoto(f);
        ids.push((await addDraftPhoto(db, id, n.blob, n.width, n.height)).id);
      } catch {
        toast(t('capture.decodeFailed', { name: f.name }));
      }
    }
    setOrder(ids);
    setResults(null);
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = photos!.map((p) => p.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setOrder(ids);
  };
  const remove = async (pid: string) => {
    await db.draftPhotos.delete(pid);
    setOrder((photos ?? []).map((p) => p.id).filter((x) => x !== pid));
    setResults(null);
  };

  const scan = async () => {
    if (!photos?.length) return;
    const ctrl = new AbortController();
    run.current = { ctrl, engine: null };
    setResults(null);
    try {
      const engine = await createBrowserEngine(() => setProgress({ photo: 0, photos: photos.length, stage: 'loading' }));
      run.current.engine = engine;
      const rgba = [];
      for (const p of photos) rgba.push(await blobToRgba(p.blob));
      const res = await scanPhotos(engine, rgba, { signal: ctrl.signal, onProgress: (p) => setProgress(p) });
      const names = await skuNameMap(db);
      setResults(res.receipts.map((x) => extractionToReceipt(x, photos.map((p) => p.id), names)));
      await engine.terminate();
    } catch (e) {
      await run.current?.engine?.terminate();
      if (ctrl.signal.aborted) toast(t('capture.cancelled'));
      else toast(t('capture.failed', { message: e instanceof Error ? e.message : String(e) }));
    } finally {
      run.current = null;
      setProgress(null);
    }
  };
  const cancel = () => {
    run.current?.ctrl.abort();
    void run.current?.engine?.terminate();
  };
  const accept = async () => {
    if (!results) return;
    const saved = await mutateSession(id, (s) => {
      s.receipts.push(...results);
      if (!s.date) s.date = results.find((r) => r.date)?.date ?? s.date;
    });
    // Keep the results on screen if saving failed, so nothing is lost.
    if (saved) navigate({ name: 'session', id }, { replace: true });
  };

  if (!session) return null;
  return (
    <Page title={t('capture.title')} back={{ name: 'session', id }}>
      <Card className="flex flex-col gap-2 text-sm text-slate-600">
        <p>{t('capture.help')}</p>
        <p className="text-xs">🔒 {t('capture.privacy')} {t('capture.offlineFirst')}</p>
      </Card>
      <div className="grid grid-cols-2 gap-2">
        <label className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-xl bg-teal-700 font-medium text-white">
          📷 {t('capture.camera')}
          <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => void add(e.target.files).then(() => (e.target.value = ''))} />
        </label>
        <label className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-xl bg-white font-medium ring-1 ring-slate-300">
          🖼 {t('capture.gallery')}
          <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => void add(e.target.files).then(() => (e.target.value = ''))} />
        </label>
      </div>

      {!!photos?.length && (
        <Card>
          <h2 className="mb-2 text-sm font-semibold">{t('capture.photos', { n: photos.length })}</h2>
          <ol className="flex flex-col gap-2">
            {photos.map((p, i) => (
              <li key={p.id} className="flex items-center gap-3">
                <span className="w-5 text-center text-sm text-slate-500">{i + 1}</span>
                <Thumb blob={p.blob} label={`${i + 1}`} />
                <div className="ml-auto flex gap-1">
                  <Button aria-label={t('capture.moveUp')} disabled={!!progress} onClick={() => move(i, -1)}>
                    ↑
                  </Button>
                  <Button aria-label={t('capture.moveDown')} disabled={!!progress} onClick={() => move(i, 1)}>
                    ↓
                  </Button>
                  <Button variant="danger" aria-label={t('capture.remove')} disabled={!!progress} onClick={() => void remove(p.id)}>
                    ✕
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {progress ? (
        <Card className="flex flex-col gap-3" >
          <div role="status" aria-live="polite" className="text-sm">
            {t('capture.scanning', { photo: Math.min(progress.photo + 1, progress.photos), photos: progress.photos, stage: t(`capture.stage.${progress.stage}`) })}
          </div>
          <progress className="w-full" max={progress.photos * 4} value={progress.photo * 4 + ['loading', 'prepare', 'layout', 'read', 'verify'].indexOf(progress.stage)} />
          <Button variant="danger" onClick={cancel}>
            {t('capture.cancel')}
          </Button>
        </Card>
      ) : (
        <Button variant="primary" disabled={!photos?.length} onClick={() => void scan()}>
          {t('capture.scan', { n: photos?.length ?? 0 })}
        </Button>
      )}

      {results && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">{results.length ? t('capture.found', { n: results.length }) : t('capture.none')}</h2>
          {results.map((r, i) => {
            const st = receiptStatus(r);
            return (
              <div key={r.id} className="flex items-center justify-between rounded-xl bg-slate-50 p-3">
                <div>
                  <div className="font-medium">{receiptTitle(r, session.receipts.length + i, t)}</div>
                  <div className="text-xs text-slate-500">{t('receipt.lines', { n: r.lines.length })}</div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="tabular-nums">{r.printedTotal === null ? '—' : formatMoney(r.printedTotal)}</span>
                  <StatusBadge status={st} reviewed={false} t={t} />
                </div>
              </div>
            );
          })}
          {results.length > 0 && (
            <Button variant="primary" onClick={() => void accept()}>
              {t('capture.addToSession')}
            </Button>
          )}
        </Card>
      )}
    </Page>
  );
}
