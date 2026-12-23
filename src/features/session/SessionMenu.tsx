import { useState } from 'react';
import type { Session } from '../../core/types.ts';
import { returnableLines } from '../../core/returns.ts';
import { db } from '../../storage/db.ts';
import { deleteSession, duplicateSession } from '../../storage/repo.ts';
import { saveIssue, toastSaveIssue } from '../../app/data.ts';
import { useT } from '../../app/i18n.ts';
import { navigate } from '../../app/router.ts';
import { Button, confirmDialog, Icon, Sheet } from '../../components/ui.tsx';
import { ReturnSheet } from './Returns.tsx';

/** A session's actions (its page's ⋯ menu, a long press on it on the home screen): duplicate, return items, delete. */
export function SessionMenu({ session, open, onClose, onOpen, onDeleted }: { session: Session; open: boolean; onClose: () => void; onOpen?: () => void; onDeleted?: () => void }) {
  const t = useT();
  const [returning, setReturning] = useState(false);
  return (
    <>
      <Sheet open={open} onClose={onClose} title={session.name || session.date || ''}>
        <div className="flex flex-col gap-2">
          {onOpen && (
            <Button variant="primary" onClick={() => (onClose(), onOpen())}>
              {t('common.open')}
            </Button>
          )}
          <Button
            onClick={async () => {
              onClose(); // first, so a second tap cannot make a second copy
              try {
                const copy = await duplicateSession(db, session.id);
                navigate({ name: 'session', id: copy.id });
              } catch (e) {
                toastSaveIssue(saveIssue(e));
              }
            }}
          >
            {t('common.duplicate')}
          </Button>
          {!session.returnOf && returnableLines(session).length > 0 && (
            <Button onClick={() => (onClose(), setReturning(true))}>
              <Icon name="undo" size={16} />
              {t('return.start')}
            </Button>
          )}
          <Button
            variant="danger"
            onClick={async () => {
              if (!(await confirmDialog(t('session.deleteConfirm'), true))) return;
              onClose();
              try {
                await deleteSession(db, session.id);
                onDeleted?.();
              } catch (e) {
                toastSaveIssue(saveIssue(e));
              }
            }}
          >
            {t('common.delete')}
          </Button>
        </div>
      </Sheet>
      {returning && <ReturnSheet session={session} t={t} onClose={() => setReturning(false)} />}
    </>
  );
}
