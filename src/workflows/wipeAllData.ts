import {
  cancelAllReminders,
  clearCache,
  clearDatabase,
  deleteAllAttachments,
  deleteAllBackups,
  deleteDamagedDatabases,
  setErrorReportsEnabled,
  withSyncStopped,
} from '@/modules/platform';
import type { Db } from '@/shared/db';
import { logger } from '@/shared/logger';

/**
 * « Supprimer toutes mes données » : rappels annulés, base vidée (réglages compris),
 * pièces jointes, sauvegardes locales et cache (fichiers partagés ou choisis) effacés. L'app repart comme au premier lancement.
 * À n'appeler qu'après confirmation explicite de l'utilisateur.
 */
export async function wipeAllData(db: Db): Promise<void> {
  await withSyncStopped(() => wipe(db));
}

async function wipe(db: Db): Promise<void> {
  await cancelAllReminders().catch((e: unknown) => logger.error(e, { where: 'wipe.reminders' }));
  await clearDatabase(db);
  deleteAllAttachments();
  deleteAllBackups();
  deleteDamagedDatabases();
  clearCache();
  try {
    setErrorReportsEnabled(false);
  } catch (e) {
    logger.error(e, { where: 'wipe.errorReports' });
  }
}
