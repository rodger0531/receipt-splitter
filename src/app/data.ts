// React-facing data helpers on top of the repo.
import { useLiveQuery } from 'dexie-react-hooks';
import type { Session } from '../core/types.ts';
import { db } from '../storage/db.ts';
import { RefundTooLargeError, saveSession } from '../storage/repo.ts';
import { translate, useLang } from './i18n.ts';
import { toast } from '../components/ui.tsx';

/** The session; undefined while loading, null when there is none (deleted, or a broken link). */
export const useSession = (id: string) => useLiveQuery(async () => (await db.sessions.get(id)) ?? null, [id]);
export const usePeople = () => useLiveQuery(() => db.people.orderBy('name').toArray(), []);
export const usePresets = () => useLiveQuery(() => db.presets.orderBy('name').toArray(), []);

/**
 * Read-modify-write a session (autosave). Runs in a transaction so overlapping
 * edits (blur commit + tap, fast chip taps) apply in order instead of
 * overwriting each other. The recipe mutates a fresh copy of the latest data.
 * Returns false (after showing the error) when nothing was saved.
 */
export async function mutateSession(id: string, recipe: (s: Session) => void): Promise<boolean> {
  try {
    return await db.transaction('rw', [db.sessions, db.overviews, db.prices, db.settings], async () => {
      const current = await db.sessions.get(id);
      if (!current) return false;
      const next = structuredClone(current);
      recipe(next);
      await saveSession(db, next);
      return true;
    });
  } catch (e) {
    toast(e instanceof RefundTooLargeError ? translate(useLang.getState().lang, 'return.tooMuch') : e instanceof Error ? e.message : String(e));
    return false;
  }
}
