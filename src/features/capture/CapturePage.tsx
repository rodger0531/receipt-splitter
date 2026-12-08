import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatMoney } from '../../core/money.ts';
import { receiptStatus, suggestedSessionName } from '../../core/session.ts';
import type { Receipt } from '../../core/types.ts';
import { memoEngine, scanPhotos, type OcrMemo, type ScanStage } from '../../ocr/pipeline.ts';
import { extractionToReceipt } from '../../ocr/toReceipt.ts';
import type { EInvoice } from '../../ocr/einvoice.ts';
import { applyInvoices, skipTextRead } from '../../ocr/einvoiceReceipt.ts';
import { findInvoices } from '../../ocr-browser/qr.ts';
import { createBrowserEngine, type BrowserEngine, type Reader } from '../../ocr-browser/engine.ts';
import { blobToRgba } from '../../ocr-browser/photos.ts';
import { db, type DraftPhoto } from '../../storage/db.ts';
import { getSetting, saveCaptureOrder, sellerNameMap, setSetting, skuNameMap, unscannedPhotos } from '../../storage/repo.ts';
import { mutateSession, useSession } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { acceptReceipts, addPhotos, useAutoScan } from '../../app/scanFlow.ts';
import { Page } from '../../app/Shell.tsx';
import { Button, Card, CommitInput, Field, Icon, IconButton, toast } from '../../components/ui.tsx';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { receiptTitle, StatusBadge, MissingSession, useSessionTrail } from '../common.tsx';

type Progress = { photo: number; photos: number; stage: ScanStage | 'loading' };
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
    void saveCaptureOrder(db, id, ids);
  };
  const pending = useLiveQuery(() => pendingPhotos(id), [id]);
  const photos = pending && (order ? [...order.map((pid) => pending.find((p) => p.id === pid)).filter((p) => !!p), ...pending.filter((p) => !order.includes(p.id))] : pending);
  const [progress, setProgress] = useState<Progress | null>(null);
  // The engine reading the text, shown while scanning (Tesseract, the fallback, reads receipts less well).
  const [reader, setReader] = useState<Reader | null>(null);
  const [results, setResults] = useState<Receipt[] | null>(null);
  const [uncovered, setUncovered] = useState(0);
  const run = useRef<{ ctrl: AbortController } | null>(null);
  // Photos added while a scan runs: that scan saves nothing and a new one starts with them when it ends. Reads already
  // done are remembered (memo), so the new scan only reads the new photos.
  const queued = useRef<DraftPhoto[] | null>(null);
  // Receipts added to the session during this visit (scans that matched their totals are added at once). The page stays:
  // more photos can follow, the session's name is shown to edit, and assigning starts on a tap.
  const [added, setAdded] = useState<string[]>([]);
  // One OCR engine, loaded once there are photos to scan (models and workers take seconds on a phone) and kept for the
  // next scan (adding a photo rescans). Closed after two idle minutes, on leaving, and after a failure or cancel.
  const engineRef = useRef<Promise<BrowserEngine> | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const getEngine = () => (engineRef.current ??= createBrowserEngine());
  /** Close `which` (by default the current engine). A stale caller never closes a newer engine started since. */
  const dropEngine = (which = engineRef.current) => {
    if (!which) return;
    if (engineRef.current === which) engineRef.current = null;
    void which.then((x) => x.terminate()).catch(() => undefined);
  };
  const closeWhenIdle = () => {
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      if (!run.current) dropEngine();
    }, 120_000);
  };
  const warmUp = () => {
    const p = getEngine();
    p.then((e) => e.warm()).then(closeWhenIdle, () => dropEngine(p)); // a failed warm-up is retried by the scan
  };
  // OCR reads of this visit: adding a photo re-scans the pending ones but only reads the new one.
  const memo = useRef<OcrMemo>(new Map());
  // E-invoice QR codes per photo, looked for once per visit (most receipts have none: the invoice went to a carrier).
  const qr = useRef(new Map<string, Promise<EInvoice[]>>());
  const invoicesIn = (p: DraftPhoto) => {
    let hit = qr.current.get(p.id);
    if (!hit) qr.current.set(p.id, (hit = findInvoices(p.blob).catch(() => [])));
    return hit;
  };
  const helpSeen = useLiveQuery(() => getSetting(db, 'captureHelpSeen', false), []);
  const autoScan = useAutoScan();
  // Leaving Capture stops a running scan, so it cannot save receipts or navigate afterwards.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      run.current?.ctrl.abort();
      if (idle.current) clearTimeout(idle.current);
      dropEngine();
    };
  }, []);
  // Warm up while photos wait to be scanned (picked here, left from earlier, or handed over from Home); not for a visit
  // that only reorders or removes photos.
  const waiting = (pending?.length ?? 0) > 0 || autoScan.sessionId === id;
  useEffect(() => {
    if (waiting && !engineRef.current) warmUp();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- warm-up is keyed on photos waiting only
  }, [waiting]);

  const scan = async (list: DraftPhoto[]) => {
    if (!list.length || run.current) return;
    const ctrl = new AbortController();
    run.current = { ctrl };
    setResults(null);
    if (idle.current) clearTimeout(idle.current);
    const enginePromise = getEngine();
    try {
      setProgress({ photo: 0, photos: list.length, stage: 'loading' });
      // E-invoice QR codes first (a fraction of a second per photo): a lone photo that is only a complete invoice needs
      // no text read, since its receipt comes from the codes. Most receipts have none (the invoice went to a carrier).
      const found = await Promise.all(list.map((p) => invoicesIn(p)));
      if (ctrl.signal.aborted) return;
      const engine = await enginePromise;
      setReader(engine.reader);
      // Decoded one at a time as the scan reaches them: a full-size photo is ~27 MB of pixels.
      const res = await scanPhotos(memoEngine(engine, memo.current), list.map((p) => () => blobToRgba(p.blob)), {
        signal: ctrl.signal,
        onProgress: (p) => {
          setProgress(p);
          setReader(engine.reader);
        },
        skipRead: (photo, regions, size) => skipTextRead(list.length, found[photo] ?? [], regions, size),
      });
      if (ctrl.signal.aborted) return; // left the page or cancelled: never save or redirect
      if (queued.current) return; // photos were added meanwhile: scanned again with them (finally)
      const [names, sellers] = await Promise.all([skuNameMap(db), sellerNameMap(db)]);
      const read = res.receipts.map((x) => extractionToReceipt(x, list.map((p) => p.id), names));
      // A secondary source: invoice QR codes check a Costco receipt's total, or are another shop's receipt.
      const invoices = found.flatMap((inPhoto, photo) => inPhoto.map((invoice) => ({ photo, invoice })));
      const receipts = applyInvoices(res, read, invoices, list.map((p) => p.id), { merchant: (sellerId) => t('einvoice.merchant', { id: sellerId }), unlisted: t('einvoice.unlisted'), discount: t('einvoice.discount'), knownName: (sellerId) => sellers.get(sellerId) });
      // Invoices already in the session are not added again (acceptReceipts skips them): say so.
      const saved = new Set((await db.sessions.get(id))?.receipts.map((r) => r.invoiceNumber).filter(Boolean));
      // Cancelled (or left) during those lookups: still never save or redirect.
      if (ctrl.signal.aborted) {
        if (!left.current) toast(t('capture.cancelled'));
        return;
      }
      if (receipts.some((r) => r.invoiceNumber && saved.has(r.invoiceNumber))) toast(t('capture.duplicateInvoice'));
      void setSetting(db, 'captureHelpSeen', true);
      // Clean scans (every receipt matches its printed total, nothing read without a header) are added at once.
      setUncovered(res.uncoveredColumns);
      if (queued.current) return; // another photo was added meanwhile: the results wait for it
      if (receipts.length && res.uncoveredColumns === 0 && receipts.every((r) => receiptStatus(r).state === 'matched') && (await acceptReceipts(id, receipts))) {
        if (!left.current) setAdded((prev) => [...prev, ...receipts.map((r) => r.id)]);
        return;
      }
      setResults(receipts);
    } catch (e) {
      dropEngine(enginePromise); // a failed or cancelled engine is not reused: the next scan starts a fresh one
      if (left.current) return;
      if (ctrl.signal.aborted) toast(t('capture.cancelled'));
      else toast(t('capture.failed', { message: e instanceof Error ? e.message : String(e) }));
    } finally {
      run.current = null;
      setProgress(null);
      const next = queued.current;
      queued.current = null;
      // Scan again with the photos added meanwhile, unless cancelled or left (they wait, listed, for a tap on Scan).
      if (next && !ctrl.signal.aborted && !left.current) void scan(next);
      else if (!left.current) closeWhenIdle();
    }
  };

  // Photos picked on the home screen: start right away.
  const { sessionId: autoId, set: setAutoId } = autoScan;
  useEffect(() => {
    if (autoId !== id || !pending?.length) return;
    setAutoId(null);
    const list = pending;
    queueMicrotask(() => void scan(list)); // outside the effect body: scan updates state
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per hand-off from the home screen
  }, [autoId, id, pending]);

  /**
   * Add photos and rescan everything pending (later photos continue a long receipt). During a scan the photos are
   * queued: it ends without saving and a scan of them all follows.
   */
  const add = async (files: File[]) => {
    const failed = await addPhotos(id, files);
    for (const f of failed) toast(t(f.key, { name: f.name }));
    if (left.current) return; // stored: the session page offers to scan them
    const all = await pendingPhotos(id);
    const ordered = [...(photos ?? []).map((p) => all.find((x) => x.id === p.id)).filter((p) => !!p), ...all.filter((x) => !photos?.some((p) => p.id === x.id))];
    setOrder(ordered.map((p) => p.id));
    if (run.current) queued.current = ordered;
    else void scan(ordered);
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = photos!.map((p) => p.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setOrder(ids);
    setResults(null);
  };
  const remove = async (pid: string) => {
    await db.draftPhotos.delete(pid);
    setOrder((photos ?? []).map((p) => p.id).filter((x) => x !== pid));
    setResults(null);
  };
  const cancel = () => {
    run.current?.ctrl.abort();
    dropEngine(); // stops the reading under way at once (workers terminated)
  };
  // A second tap while saving does nothing (acceptReceipts is also idempotent).
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const accept = async () => {
    if (!results || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      // Added: listed with the others added here (if saving failed, the results stay so nothing is lost).
      if (await acceptReceipts(id, results)) {
        setAdded((prev) => [...prev, ...results.map((r) => r.id)]);
        setResults(null);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (session === null) return <MissingSession t={t} />;
  if (!session) return null;
  const busy = !!progress;
  const addedHere = session.receipts.map((r, i) => ({ r, i })).filter(({ r }) => added.includes(r.id));
  const suggestion = suggestedSessionName(session);
  return (
    <Page title={t('capture.title')} trail={trail}>
      <details open={helpSeen === false} className="rounded-card bg-card p-4 text-sm text-secondary ring-1 ring-line">
        <summary className="cursor-pointer font-medium text-ink-soft">{t('capture.howTo')}</summary>
        <p className="mt-2">{t('capture.help')}</p>
        <p className="mt-1 text-xs">
          <Icon name="lock" size={12} /> {t('capture.privacy')} {t('capture.offlineFirst')}</p>
      </details>
      <div className="grid grid-cols-2 gap-2">
        {/* Not disabled while scanning: a photo taken meanwhile joins the scan (a long receipt in parts). */}
        <PhotoPicker camera className="bg-accent text-on-fill" onFiles={(f) => void add(f)}>
          <Icon name="camera" size={18} />
          {photos?.length ? t('capture.addMore') : t('capture.camera')}
        </PhotoPicker>
        <PhotoPicker className="bg-card ring-1 ring-line-strong" onFiles={(f) => void add(f)}>
          <Icon name="gallery" size={18} />
          {t('capture.gallery')}
        </PhotoPicker>
      </div>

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
                {!busy && <div className="ml-auto flex gap-1">
                  <IconButton icon="up" variant="secondary" label={t('capture.moveUp')} disabled={busy} onClick={() => move(i, -1)} />
                  <IconButton icon="down" variant="secondary" label={t('capture.moveDown')} disabled={busy} onClick={() => move(i, 1)} />
                  <IconButton icon="close" variant="danger" label={t('capture.remove')} disabled={busy} onClick={() => void remove(p.id)} />
                </div>}
              </li>
              );
            })}
          </ol>
          {!busy && !results && (
            <Button variant="primary" className="mt-3 w-full" onClick={() => void scan(photos)}>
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
          {reader && <p className="text-xs text-secondary">{t('capture.reader', { name: t(`capture.reader.${reader}`) })}</p>}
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
          <Button variant="danger" onClick={cancel}>
            {t('capture.cancel')}
          </Button>
        </Card>
      )}

      {results && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">{results.length ? t('capture.found', { n: results.length }) : t('capture.none')}</h2>
          {results.map((r, i) => (
            <div key={r.id} className="flex items-center justify-between rounded-control bg-inset p-3">
              <div>
                <div className="font-medium">{receiptTitle(r, session.receipts.length + i, t)}</div>
                <div className="text-xs text-muted">{t('receipt.lines', { n: r.lines.length })}</div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="tabular-nums">{r.printedTotal === null ? '—' : formatMoney(r.printedTotal)}</span>
                <StatusBadge status={receiptStatus(r)} reviewed={false} t={t} />
              </div>
            </div>
          ))}
          {/* Not every total matched: often the photo missed part of a long receipt. (Clean results land here too when
              they waited for a photo that did not come.) */}
          {results.some((r) => receiptStatus(r).state !== 'matched') && <p className="text-sm text-warn-deep">{t('capture.incomplete')}</p>}
          {uncovered > 0 && <p className="text-sm font-medium text-warn-deep">{t('capture.uncovered')}</p>}
          <div className="grid grid-cols-2 gap-2">
            <PhotoPicker camera className="bg-card ring-1 ring-line-strong" onFiles={(f) => void add(f)}>
              <Icon name="camera" size={18} />
              {t('capture.addMore')}
            </PhotoPicker>
            <Button variant="primary" disabled={!results.length || saving} onClick={() => void accept()}>
              {t('capture.addToSession')}
            </Button>
          </div>
        </Card>
      )}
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
          <Field label={t('session.name')}>
            {(fid) => <CommitInput id={fid} value={session.name} maxLength={80} placeholder={suggestion ?? ''} onCommit={(v) => void mutateSession(id, (s) => void (s.name = v.trim()))} />}
          </Field>
          {suggestion && suggestion !== session.name && (
            <button type="button" className="-mt-2 self-start text-sm text-link" onClick={() => void mutateSession(id, (s) => void (s.name = suggestion))}>
              {t('capture.useName', { name: suggestion })}
            </button>
          )}
          <p className="text-xs text-secondary">{t('capture.addedMore')}</p>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => navigate({ name: 'assign', id })}>
            {t('session.assign')}
            <Icon name="next" size={16} />
          </Button>
        </Card>
      )}
    </Page>
  );
}
