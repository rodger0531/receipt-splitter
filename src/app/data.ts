// React-facing data helpers on top of the repo.
import { useLiveQuery } from 'dexie-react-hooks';
import type { Session } from '../core/types.ts';
import { db } from '../storage/db.ts';
import { saveSession } from '../storage/repo.ts';
import { toast } from '../components/ui.tsx';

export const useSession = (id: string) => useLiveQuery(() => db.sessions.get(id), [id]);
export const usePeople = () => useLiveQuery(() => db.people.orderBy('name').toArray(), []);
export const usePresets = () => useLiveQuery(() => db.presets.orderBy('name').toArray(), []);

/** Read-modify-write a session (autosave). The recipe mutates a fresh copy. */
export async function mutateSession(id: string, recipe: (s: Session) => void): Promise<void> {
  try {
    const current = await db.sessions.get(id);
    if (!current) return;
    const next = structuredClone(current);
    recipe(next);
    await saveSession(db, next);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}
