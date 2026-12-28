import { localDate, nowIso } from '../../core/factory.ts';
import { exportBackup } from '../../storage/backup.ts';
import { db } from '../../storage/db.ts';
import { setSetting } from '../../storage/repo.ts';
import { download } from '../common.tsx';

/** Save a backup file, and remember when (Home reminds after 30 days). */
export async function exportNow(): Promise<void> {
  download(`receipt-splitter-backup-${localDate()}.json`, JSON.stringify(await exportBackup(db), null, 2));
  await setSetting(db, 'lastBackupAt', nowIso());
}
