import { Directory, File, Paths } from 'expo-file-system';

import { DATABASE_NAME, openDatabase } from '@/shared/db';
import { logger } from '@/shared/logger';

import { listBackups, readBackup, restoreBackup } from './files';

/** Dossier d'expo-sqlite, dans les documents de l'app. */
const DATABASE_DIR = 'SQLite';
/** Bases abîmées gardées de côté, un dossier par réparation. Effacé avec toutes les données. */
export const DAMAGED_DIR = 'damaged';
/**
 * `-wal` et `-shm` d'abord : si l'app est tuée au milieu, une base neuve ne doit jamais trouver le
 * journal de l'ancienne à côté d'elle.
 */
const SUFFIXES = ['-wal', '-shm', ''] as const;

/** Met de côté la base et ses deux fichiers compagnons, ensemble : tout ou rien. */
export function setDamagedDatabaseAside(now = new Date()): void {
  const target = new Directory(Paths.document, DAMAGED_DIR, now.toISOString().replace(/:/g, '-'));
  target.create({ intermediates: true, idempotent: true });
  const moved: string[] = [];
  try {
    for (const suffix of SUFFIXES) {
      const name = `${DATABASE_NAME}${suffix}`;
      const file = new File(Paths.document, DATABASE_DIR, name);
      if (!file.exists) continue;
      file.moveSync(new File(target, name));
      moved.push(name);
    }
  } catch (e) {
    for (const name of moved.reverse())
      new File(target, name).moveSync(new File(Paths.document, DATABASE_DIR, name));
    throw e;
  }
}

/**
 * Base abîmée : la met de côté, en crée une neuve et y remet la copie la plus récente qui se lit.
 * @returns la date de la copie remise, ou null (aucune copie lisible : l'app repart vide).
 * L'app doit redémarrer ensuite : SQLiteProvider garde l'échec d'ouverture en mémoire.
 */
export async function recoverDatabase(): Promise<string | null> {
  setDamagedDatabaseAside();
  const db = await openDatabase();
  try {
    for (const copy of listBackups()) {
      try {
        await restoreBackup(db, await readBackup(db, copy.uri));
        return copy.createdAt;
      } catch (e) {
        logger.error(e, { where: 'recoverDatabase' });
      }
    }
    return null;
  } finally {
    // Fermée avant le redémarrage : tout est alors dans le fichier principal.
    await db.closeAsync();
  }
}

/** Supprime les bases abîmées gardées de côté. */
export function deleteDamagedDatabases(): void {
  try {
    const dir = new Directory(Paths.document, DAMAGED_DIR);
    if (dir.exists) dir.delete();
  } catch {
    logger.warn('Base abîmée mise de côté non supprimée');
  }
}
