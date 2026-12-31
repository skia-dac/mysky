import { logger } from '../logger';
import type { Db } from './types';

/**
 * Erreurs SQLite qui veulent dire « le fichier est abîmé » (codes 11 et 26), et rien d'autre : ni
 * une base plus récente que l'app, ni une base occupée, ni un disque plein.
 */
const DAMAGED = /disk image is malformed|malformed database schema|file is not a database/i;

/** Le fichier de la base est-il vraiment abîmé ? Regarde aussi les causes (`AppError`). */
export function isDatabaseDamaged(error: unknown): boolean {
  let e = error;
  for (let depth = 0; e instanceof Error && depth < 5; depth++) {
    if (DAMAGED.test(e.message)) return true;
    e = e.cause;
  }
  return false;
}

/** Contrôle rapide du fichier par SQLite. `false` : abîmé. */
export async function isDatabaseSound(db: Pick<Db, 'getFirstAsync'>): Promise<boolean> {
  try {
    const row = await db.getFirstAsync<{ quick_check: string }>('PRAGMA quick_check(1)', []);
    return row?.quick_check === 'ok';
  } catch (e) {
    if (isDatabaseDamaged(e)) return false;
    throw e;
  }
}

/**
 * Compte (et journalise) les lignes dont le parent manque. Sur le téléphone, les clés étrangères ne
 * sont pas vérifiées dans `withExclusiveTransactionAsync` (nouvelle connexion) : à appeler après
 * une réception ou une restauration, HORS transaction. Ne lève jamais : c'est un constat.
 */
export async function logForeignKeyOrphans(
  db: Pick<Db, 'getAllAsync'>,
  where: string,
): Promise<number> {
  try {
    const rows = await db.getAllAsync<{ table: string }>('PRAGMA foreign_key_check', []);
    if (rows.length > 0) {
      const tables = [...new Set(rows.map((r) => r.table))].sort().join(', ');
      logger.warn('Lignes sans parent', { where, count: rows.length, tables });
    }
    return rows.length;
  } catch (e) {
    logger.error(e, { where: `${where}.foreignKeyCheck` });
    return 0;
  }
}
