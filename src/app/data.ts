// React-facing data helpers on top of the repo.
import { toast } from '../components/ui.tsx';
import { translate, useLang } from './i18n.ts';
import { $ZodError } from 'zod/v4/core';
import Dexie, { type Table } from 'dexie';
import { create } from 'zustand';
import { useLiveQuery } from 'dexie-react-hooks';
import { suggestedSessionName } from '../core/session.ts';
import type { Session } from '../core/types.ts';
import { db } from '../storage/db.ts';
import { RefundTooLargeError, saveSession, sessionTables, type SessionEdit } from '../storage/repo.ts';

/** The session; undefined while loading, null when there is none (deleted, or a broken link). */
export const useSession = (id: string) => useLiveQuery(async () => (await db.sessions.get(id)) ?? null, [id]);
export const usePeople = () => useLiveQuery(() => db.people.orderBy('name').toArray(), []);
export const usePresets = () => useLiveQuery(() => db.presets.orderBy('name').toArray(), []);

export type SaveIssue = 'quota' | 'missing' | 'invalid' | 'refund' | 'changed' | 'unavailable';
type FailedEdit = { key: number; issue: SaveIssue; retry: () => Promise<boolean> };
export const useFailedEdits = create<Record<string, FailedEdit[]>>(() => ({}));
let editKey = 0;

export function saveIssue(error: unknown): SaveIssue {
  if (error instanceof RefundTooLargeError) return 'refund';
  if (error instanceof $ZodError) return 'invalid';
  if (error instanceof Error && error.name === 'QuotaExceededError') return 'quota';
  return 'unavailable';
}

export const saveIssueKey = (issue: SaveIssue) => (issue === 'refund' ? 'return.tooMuch' as const : `save.${issue}` as const);
const toastSaveIssue = (issue: SaveIssue) => toast(translate(useLang.getState().lang, saveIssueKey(issue)));
/** For a save outside `mutateSession`: say that it failed, and why. */
export const toastSaveError = (error: unknown) => toastSaveIssue(saveIssue(error));

export function dismissFailedEdit(id: string, key: number) {
  useFailedEdits.setState((state) => ({ [id]: (state[id] ?? []).filter((edit) => edit.key !== key) }));
}

/** Apply edits to the latest saved state. Keep failed edits in memory for an explicit retry. */
export async function mutateSession(
  id: string,
  recipe: (s: Session) => void | false | Promise<void | false>,
  { edit = 'full', retain = true, current = () => true, tables = [], onRetrySaved }: {
    edit?: SessionEdit; retain?: boolean; current?: () => boolean; tables?: Table[]; onRetrySaved?: () => void;
  } = {},
): Promise<boolean> {
  const key = ++editKey;
  let base: Session | undefined;
  let retrying = false;
  async function attempt(retry: boolean): Promise<boolean> {
    let issue: SaveIssue = 'missing';
    try {
      const saved = await db.transaction('rw', [...sessionTables(db, edit), ...tables], async () => {
        const stored = await db.sessions.get(id);
        if (!current()) return null;
        if (!stored) return false;
        if (retry && base && JSON.stringify(base) !== JSON.stringify(stored)) {
          issue = 'changed';
          return false;
        }
        base = stored;
        const next = structuredClone(stored);
        if (await recipe(next) === false || !current()) return null;
        // A trip without a name, or still named after its receipts, follows a change of their shops or day.
        const [was, name] = [suggestedSessionName(stored), suggestedSessionName(next)];
        if (name !== was && (!next.name || next.name === was)) next.name = name ?? '';
        await saveSession(db, next, edit);
        if (!current()) Dexie.currentTransaction?.abort();
        return true;
      });
      if (saved === null) return false;
      if (saved) {
        if (retry) {
          dismissFailedEdit(id, key);
          onRetrySaved?.();
        }
        return true;
      }
    } catch (error) {
      if (!current()) return false;
      issue = saveIssue(error);
    }
    if (!retain) {
      toastSaveIssue(issue);
      return false;
    }
    useFailedEdits.setState((state) => {
      const edits = (state[id] ?? []).filter((edit) => edit.key !== key);
      return { [id]: [...edits, { key, issue, retry: async () => {
        if (retrying) return false;
        retrying = true;
        try { return await attempt(true); } finally { retrying = false; }
      } }] };
    });
    return false;
  }
  return attempt(false);
}
