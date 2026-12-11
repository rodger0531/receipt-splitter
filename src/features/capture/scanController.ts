import type { Receipt } from '../../core/types.ts';
import { receiptStatus } from '../../core/session.ts';
import type { ScanStage } from '../../ocr/pipeline.ts';
import type { Reader } from '../../ocr-browser/engine.ts';
import type { ScanAcceptance } from '../../app/scanFlow.ts';
import type { DraftPhoto, PhotoRevision } from '../../storage/db.ts';
import type { DuplicateMatch } from '../../core/receiptDuplicates.ts';

export type ScanProgress = { photo: number; photos: number; stage: ScanStage | 'loading' };
export type ScanResult = { receipts: Receipt[]; uncovered: number; duplicates: Map<string, DuplicateMatch> };
type Engine = { warm(): Promise<void>; terminate(): Promise<void> };

type State = {
  progress: ScanProgress | null;
  reader: Reader | null;
  result: (ScanResult & { photos: PhotoRevision[] }) | null;
  added: string[];
  saving: boolean;
};

type Dependencies<E extends Engine> = {
  createEngine: () => Promise<E>;
  read: (engine: E, photos: DraftPhoto[], signal: AbortSignal, update: (progress: ScanProgress, reader: Reader | null) => void) => Promise<ScanResult>;
  save: (receipts: Receipt[], photos: readonly PhotoRevision[], current: () => boolean) => Promise<ScanAcceptance>;
  report: (event: 'failed' | 'cancelled' | 'stale') => void;
};

export function createScanController<E extends Engine>({ createEngine, read, save, report }: Dependencies<E>) {
  let state: State = { progress: null, reader: null, result: null, added: [], saving: false };
  const listeners = new Set<() => void>();
  const update = (next: Partial<State>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };

  let active = false;
  let revision = 0;
  let run: AbortController | null = null;
  let queued: DraftPhoto[] | null = null;
  let engine: Promise<E> | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const getEngine = () => (engine ??= createEngine());
  function close(which = engine) {
    if (!which) return;
    if (engine === which) engine = null;
    void which.then((opened) => opened.terminate()).catch(() => undefined);
  }
  function closeWhenIdle(which: Promise<E>) {
    if (!active || run || engine !== which) return;
    clearTimeout(idle);
    idle = setTimeout(() => close(which), 120_000);
  }

  async function accept(receipts: Receipt[], photos: readonly PhotoRevision[], current: () => boolean) {
    update({ saving: true });
    try {
      const ids = await save(receipts, photos, current);
      if (ids === 'stale') {
        if (current()) {
          update({ result: null });
          report('stale');
        }
        return true;
      }
      if (ids && active) {
        const used = new Set(receipts.filter((r) => ids.includes(r.id)).flatMap((r) => r.photos.map((p) => p.photoId)));
        queued = queued?.filter((p) => !used.has(p.id)) ?? null;
        update({ added: [...state.added, ...ids], result: null });
      }
      return ids !== null;
    } catch {
      if (current()) report('failed');
      return false;
    } finally {
      if (active) update({ saving: false });
      if (!run) next();
    }
  }
  function next() {
    const photos = queued;
    queued = null;
    if (photos && active) void scan(photos);
  }

  async function scan(photos: DraftPhoto[], atRevision = revision) {
    if (!active || atRevision !== revision || !photos.length) return;
    const version = ++revision;
    if (run || state.saving) {
      queued = photos;
      return;
    }
    clearTimeout(idle);
    const ctrl = new AbortController();
    run = ctrl;
    const current = () => active && run === ctrl && !ctrl.signal.aborted && revision === version;
    update({ result: null, progress: { photo: 0, photos: photos.length, stage: 'loading' }, reader: null });
    const opening = getEngine();
    try {
      const opened = await opening;
      if (ctrl.signal.aborted) return;
      const result = await read(opened, photos, ctrl.signal, (progress, reader) => {
        if (active && run === ctrl && !ctrl.signal.aborted) update({ progress, reader });
      });
      if (!current()) return;
      const clean = result.receipts.length && !result.uncovered && !result.duplicates.size
        && result.receipts.every((r) => receiptStatus(r).state === 'matched');
      const revisions = photos.map(({ id, revision }) => ({ id, revision }));
      if (clean && await accept(result.receipts, revisions, current)) return;
      if (current()) update({ result: { ...result, photos: revisions } });
    } catch {
      close(opening);
      if (current()) report('failed');
    } finally {
      if (run === ctrl) {
        run = null;
        update({ progress: null, reader: null });
        if (queued) next();
        else closeWhenIdle(opening);
      }
    }
  }

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    activate() { active = true; },
    dispose() {
      active = false;
      revision++;
      run?.abort();
      run = null;
      queued = null;
      clearTimeout(idle);
      close();
    },
    warm() {
      if (!active || engine) return;
      const opening = getEngine();
      void opening.then((opened) => opened.warm()).then(() => closeWhenIdle(opening), () => {
        if (!run) close(opening);
      });
    },
    scan,
    invalidate() {
      revision++;
      queued = null;
      update({ result: null });
      return revision;
    },
    cancel() {
      if (!run) return;
      run.abort();
      run = null;
      queued = null;
      revision++;
      close();
      update({ progress: null, reader: null });
      report('cancelled');
    },
    async acceptSelected(ids: ReadonlySet<string>) {
      const result = state.result;
      if (!active || run || !result || state.saving) return;
      const receipts = result.receipts.filter((receipt) => ids.has(receipt.id));
      if (!receipts.length) return;
      const version = revision;
      await accept(receipts, result.photos, () => active && revision === version);
    },
  };
}
