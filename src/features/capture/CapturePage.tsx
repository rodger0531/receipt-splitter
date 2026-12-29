import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import { receiptStatus, suggestedSessionName } from '../../core/session.ts';
import { sessionProgress } from '../../core/progress.ts';
import { db, type DraftPhoto } from '../../storage/db.ts';
import { getSetting, replaceDraftPhoto, saveCaptureOrder, unscannedPhotos } from '../../storage/repo.ts';
import { normalisePhoto } from '../../ocr-browser/photos.ts';
import { captureScanner } from './captureScan.ts';
import { PhotoEditor } from './PhotoEditor.tsx';
import { mutateSession, useSession } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate, tripStepRoute } from '../../app/router.ts';
import { addManualReceipt, addPhotos, useAutoScan } from '../../app/scanFlow.ts';
import { Page } from '../../app/Shell.tsx';
import { Button, Card, CommitInput, Field, Icon, IconButton, toast } from '../../components/ui.tsx';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { WhoPaid } from '../session/PayerChips.tsx';
import { nextLabel, receiptTitle, StatusBadge, MissingSession, tripName, TripSteps, useSessionTrail } from '../common.tsx';

const STAGES = ['prepare', 'layout', 'read', 'verify'] as const;

function Thumb({ blob, label }: { blob: Blob; label: string }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img src={url} alt={label} className="h-24 w-18 rounded-lg object-cover ring-1 ring-line" />;
}

/** Draft photos of this session not yet used by a receipt, oldest first. */
const pendingPhotos = (id: string): Promise<DraftPhoto[]> => unscannedPhotos(db, id);

export function CapturePage({ id }: { id: string }) {
  const t = useT();
  const session = useSession(id);
  const trail = useSessionTrail(session, t);
  // Photo order as arranged here; saved, so resuming later (session page) keeps it.
  const [order, setLocalOrder] = useState<string[] | null>(null);
  const setOrder = (ids: string[]) => {
    setLocalOrder(ids);
    void saveCaptureOrder(db, id, ids).catch(() => toast(t('save.unavailable')));
  };
  const pending = useLiveQuery(() => pendingPhotos(id), [id]);
  const photos = pending && (order ? [...order.map((pid) => pending.find((p) => p.id === pid)).filter((p) => !!p), ...pending.filter((p) => !order.includes(p.id))] : pending);
  const [scanner] = useState(() => captureScanner(id));
  const { progress, reader, result, added, saving } = useSyncExternalStore(scanner.subscribe, scanner.snapshot);
  const results = result?.receipts;
  const [allowed, setAllowed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<DraftPhoto | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadingRef = useRef(false);
  const left = useRef(false);
  const helpSeen = useLiveQuery(() => getSetting(db, 'captureHelpSeen', false), []);
  const { sessionId: autoId, set: setAutoId } = useAutoScan();

  useEffect(() => {
    left.current = false;
    scanner.activate();
    return () => {
      left.current = true;
      scanner.dispose();
    };
  }, [scanner]);

  const waiting = (pending?.length ?? 0) > 0 || autoId === id;
  useEffect(() => {
    if (waiting) scanner.warm();
  }, [scanner, waiting]);

  useEffect(() => {
    if (autoId !== id || !pending?.length) return;
    setAutoId(null);
    queueMicrotask(() => void scanner.scan(pending));
  }, [autoId, id, pending, scanner, setAutoId]);

  const scan = (list: DraftPhoto[]) => {
    setAllowed(new Set());
    void scanner.scan(list);
  };
  const add = async (files: File[]) => {
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    setUploading(true);
    const revision = scanner.invalidate();
    try {
      for (const f of await addPhotos(id, files)) toast(t(f.key, { name: f.name }));
      if (left.current) return;
      const all = await pendingPhotos(id);
      const order = new Map(photos?.map((p, i) => [p.id, i]));
      all.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
      setOrder(all.map((p) => p.id));
      setAllowed(new Set());
      if (!left.current) void scanner.scan(all, revision);
    } catch {
      toast(t('save.unavailable'));
    } finally {
      uploadingRef.current = false;
      if (!left.current) setUploading(false);
    }
  };
  const replacePhoto = async (photo: DraftPhoto, image: { blob: Blob; width: number; height: number }) => {
    const saved = await replaceDraftPhoto(db, photo, image);
    if (saved && !left.current) scanner.invalidate();
    return saved;
  };
  const retake = async (photo: DraftPhoto, file: File) => {
    try {
      if (!(await replacePhoto(photo, await normalisePhoto(file)))) {
        toast(t('capture.photoEditFailed'));
        return false;
      }
      return true;
    } catch {
      toast(t('capture.photoEditFailed'));
      return false;
    }
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = photos!.map((p) => p.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setOrder(ids);
    scanner.invalidate();
  };
  const remove = async (pid: string) => {
    try {
      await db.draftPhotos.delete(pid);
      setOrder((photos ?? []).map((p) => p.id).filter((x) => x !== pid));
      scanner.invalidate();
    } catch {
      toast(t('save.unavailable'));
    }
  };
  const selected = new Set(results?.filter((receipt) => !result?.duplicates.has(receipt.id) || allowed.has(receipt.id)).map((receipt) => receipt.id));
  if (session === null) return <MissingSession t={t} />;
  if (!session) return null;
  const busy = !!progress;
  const addedHere = session.receipts.map((r, i) => ({ r, i })).filter(({ r }) => added.includes(r.id));
  const suggestion = suggestedSessionName(session);
  const progressNow = sessionProgress(session);
  // One main button at a time: the camera, until there is a photo to scan or a receipt to go on with.
  const cameraFirst = !photos?.length && !results && !addedHere.length;
  return (
    <Page title={t('capture.title')} trail={trail}>
      <TripSteps session={session} at="scan" busy={busy} t={t} />
      <div className="grid grid-cols-2 gap-2">
        {/* Not disabled while scanning: a photo taken meanwhile joins the scan (a long receipt in parts). */}
        <PhotoPicker camera className={cameraFirst ? 'bg-accent text-on-fill' : 'bg-card ring-1 ring-line-strong'} onFiles={(f) => void add(f)} disabled={uploading || saving || !!editing}>
          <Icon name="camera" size={18} />
          {cameraFirst ? t('capture.camera') : t('capture.addMore')}
        </PhotoPicker>
        <PhotoPicker className="bg-card ring-1 ring-line-strong" onFiles={(f) => void add(f)} disabled={uploading || saving || !!editing}>
          <Icon name="gallery" size={18} />
          {t('capture.gallery')}
        </PhotoPicker>
      </div>

      <details open={helpSeen === false && !photos?.length && !busy} className="rounded-card bg-card px-4 py-1 text-sm text-secondary ring-1 ring-line">
        <summary className="min-h-11 cursor-pointer py-3 font-medium text-ink-soft">{t('capture.howTo')}</summary>
        <p className="mt-2">{t('capture.help')}</p>
        <p className="mt-2">{t('capture.supported')}</p>
        <p className="mt-2 pb-3 text-[13px]">
          <Icon name="lock" size={12} /> {t('capture.privacy')} {t('capture.offlineFirst')}</p>
      </details>
      {!!photos?.length && (
        <Card>
          <h2 className="mb-2 text-sm font-semibold">{t('capture.photos', { n: photos.length })}</h2>
          <ol className="flex flex-col gap-2">
            {photos.map((p, i) => {
              // While scanning, each photo says where it is: read, being read (and at which stage), or waiting.
              const state = !progress ? null : progress.stage === 'loading' || i > progress.photo ? 'waiting' : i < progress.photo ? 'done' : 'current';
              return (
              <li key={p.id} className="flex items-center gap-3">
                <span className="w-5 text-center text-sm text-muted">{i + 1}</span>
                <span className={`rounded-lg ${state === 'current' ? 'ring-2 ring-accent ring-offset-2 ring-offset-card' : state === 'waiting' ? 'opacity-50' : ''}`}>
                  <Thumb blob={p.blob} label={`${i + 1}`} />
                </span>
                {state && (
                  <span className={`flex items-center gap-1 text-sm ${state === 'current' ? 'font-semibold text-link' : 'text-muted'}`}>
                    {state === 'done' && <Icon name="check" size={14} />}
                    {state === 'done' ? t('capture.donePhoto') : state === 'current' ? t(`capture.stage.${progress!.stage}`) : t('capture.waiting')}
                  </span>
                )}
                {!busy && <div className="ml-auto flex flex-wrap justify-end gap-1">
                  <IconButton icon="edit" variant="secondary" label={t('capture.editPhoto', { n: i + 1 })} disabled={uploading || saving} onClick={() => setEditing(p)} />
                  <IconButton icon="up" variant="secondary" label={t('capture.moveUp')} disabled={saving || uploading || i === 0} onClick={() => move(i, -1)} />
                  <IconButton icon="down" variant="secondary" label={t('capture.moveDown')} disabled={saving || uploading || i === photos.length - 1} onClick={() => move(i, 1)} />
                  <IconButton icon="close" variant="danger" label={t('capture.remove')} disabled={saving || uploading} onClick={() => void remove(p.id)} />
                </div>}
              </li>
              );
            })}
          </ol>
          {!busy && (!results || !results.length) && (
            <Button variant="primary" className="mt-3 w-full" disabled={uploading} onClick={() => scan(photos)}>
              {t('capture.scan', { n: photos.length })}
            </Button>
          )}
        </Card>
      )}

      {progress && (
        <Card className="flex flex-col gap-3">
          <div role="status" aria-live="polite" className="text-sm">
            {t('capture.scanning', { photo: Math.min(progress.photo + 1, progress.photos), photos: progress.photos, stage: t(`capture.stage.${progress.stage}`) })}
          </div>
          <p className="text-xs text-secondary">{t('capture.addWhileScanning')}</p>
          {reader === 'tesseract' && <p className="text-xs text-secondary">{t('capture.reader', { name: t('capture.reader.tesseract') })}</p>}
          {/* The four stages of the photo being read: done, under way, to come. */}
          <ol className="grid grid-cols-4 gap-1.5" aria-hidden>
            {STAGES.map((stage, i) => {
              const at = STAGES.indexOf(progress.stage as (typeof STAGES)[number]);
              return (
                <li key={stage} className="flex flex-col gap-1.5">
                  <span className={`h-1.5 rounded-full ${i < at ? 'bg-accent' : i === at ? 'animate-pulse bg-accent' : 'bg-line'}`} />
                  <span className={`text-xs ${i === at ? 'font-semibold text-ink' : 'text-secondary'}`}>{t(`capture.stage.${stage}`)}</span>
                </li>
              );
            })}
          </ol>
          <Button variant="danger" onClick={scanner.cancel}>
            {t('capture.cancel')}
          </Button>
        </Card>
      )}

      {results && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">{results.length ? t('capture.found', { n: results.length }) : t('capture.none')}</h2>
          {!results.length && <p className="text-sm text-secondary">{t('capture.supported')}</p>}
          {results.map((r, i) => {
            const match = result?.duplicates.get(r.id);
            return (
              <div key={r.id} className="rounded-control bg-inset p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium">{receiptTitle(r, session.receipts.length + i, t)}</div>
                    <div className="text-xs text-muted">{t('receipt.lines', { n: r.lines.length })}</div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="tabular-nums">{r.printedTotal === null ? '—' : formatMoney(r.printedTotal)}</span>
                    <StatusBadge status={receiptStatus(r)} reviewed={false} t={t} />
                  </div>
                </div>
                {match && (
                  <div className="mt-2 grid gap-2 rounded-control bg-warn-soft p-2 text-sm text-warn-deep">
                    <p>{t('capture.possibleDuplicate', { trip: tripName(match, t), date: match.date })}</p>
                    <label className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" className="h-5 w-5" checked={allowed.has(r.id)} disabled={saving} onChange={(e) => {
                        const keep = e.target.checked;
                        setAllowed((previous) => {
                          const next = new Set(previous);
                          if (keep) next.add(r.id);
                          else next.delete(r.id);
                          return next;
                        });
                      }} />
                      {t('capture.keepDuplicate')}
                    </label>
                  </div>
                )}
              </div>
            );
          })}
          {/* Not every total matched: often the photo missed part of a long receipt. (Clean results land here too when
              they waited for a photo that did not come.) */}
          {results.some((r) => receiptStatus(r).state !== 'matched') && <p className="text-sm text-warn-deep">{t('capture.incomplete')}</p>}
          {!!result?.uncovered && <p className="text-sm font-medium text-warn-deep">{t('capture.uncovered')}</p>}
          <div className="grid grid-cols-2 gap-2">
            <PhotoPicker camera className="bg-card ring-1 ring-line-strong" onFiles={(f) => void add(f)} disabled={uploading || saving || !!editing}>
              <Icon name="camera" size={18} />
              {t('capture.addMore')}
            </PhotoPicker>
            {results.length > 0 ? (
              <Button variant="primary" disabled={!selected.size || saving || uploading} onClick={() => void scanner.acceptSelected(selected)}>
                {t('capture.addToSession')}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void addManualReceipt(session)}>{t('session.addManual')}</Button>
            )}
          </div>
          {!!result?.duplicates.size && <Button variant="ghost" disabled={saving} onClick={scanner.invalidate}>{t('capture.dismissScan')}</Button>}
        </Card>
      )}
      {editing && <PhotoEditor key={editing.id} photo={editing} onClose={() => setEditing(null)} onReplace={replacePhoto} onRetake={retake} />}
      {addedHere.length > 0 && (
        <Card className="flex flex-col gap-3" tone="done">
          <h2 className="flex items-center gap-2 font-semibold text-accent-deep">
            <Icon name="check" size={16} />
            {t('capture.added', { n: addedHere.length })}
          </h2>
          <ul className="flex flex-col gap-2">
            {addedHere.map(({ r, i }) => (
              <li key={r.id} className="flex items-center justify-between gap-2 rounded-control bg-card p-3 ring-1 ring-line">
                <span className="min-w-0 truncate font-medium">{receiptTitle(r, i, t)}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="tabular-nums">{r.printedTotal === null ? '—' : formatMoney(r.printedTotal)}</span>
                  <StatusBadge status={receiptStatus(r)} reviewed={r.reviewed} t={t} />
                </span>
              </li>
            ))}
          </ul>
          <WhoPaid session={session} receipts={addedHere.map(({ r }) => r).filter((r) => r.payment?.kind !== 'split')} />
          <Field label={t('session.name')}>
            {(fid) => <CommitInput id={fid} value={session.name} maxLength={80} placeholder={suggestion ?? ''} onCommit={(v, onRetrySaved) => mutateSession(id, (s) => void (s.name = v.trim()), { onRetrySaved })} />}
          </Field>
          {suggestion && suggestion !== session.name && (
            <button type="button" className="-mt-2 self-start text-sm text-link" onClick={() => void mutateSession(id, (s) => void (s.name = suggestion))}>
              {t('capture.useName', { name: suggestion })}
            </button>
          )}
          <p className="text-xs text-secondary">{t('capture.addedMore')}</p>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => navigate(tripStepRoute(id, progressNow))}>
            {nextLabel(progressNow, t)}
            <Icon name="next" size={16} />
          </Button>
        </Card>
      )}
      {!busy && !results && !addedHere.length && (
        <Button variant="ghost" className="self-center" onClick={() => void addManualReceipt(session)}>{t('session.addManual')}</Button>
      )}
    </Page>
  );
}
