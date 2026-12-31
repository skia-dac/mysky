import { clearSyncCursors } from '@/modules/identity';
import { readAppSetting, writeAppSetting, type Db } from '@/shared/db';

/** Version de la base du téléphone lors de la dernière synchronisation. */
const SCHEMA_KEY = 'sync_schema';
/** Présent tant qu'une relecture complète du compte est à faire (ou a été interrompue). */
export const REFILL_KEY = 'sync_refill';

/**
 * Colonne synchronisée ajoutée par une mise à jour : l'ancienne version de l'app a reçu les lignes
 * SANS cette colonne, et leur numéro de version n'a pas changé depuis. On relit donc une fois tout
 * le compte (curseurs remis à zéro une seule fois : une relecture interrompue reprend où elle en
 * était). @returns vrai si la réception doit aussi comparer les lignes de même version.
 */
export async function prepareRefill(db: Db): Promise<boolean> {
  let refill = false;
  await db.withExclusiveTransactionAsync(async (txn) => {
    const row = await txn.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
    const schema = row?.user_version ?? 0;
    const known = await readAppSetting(txn, SCHEMA_KEY);
    if (known !== schema) {
      const cursor = await txn.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM app_settings WHERE key LIKE 'sync_cursor:%'",
        [],
      );
      // Première synchronisation (aucun curseur) : tout sera reçu de toute façon.
      if (known !== undefined || (cursor?.n ?? 0) > 0) {
        await clearSyncCursors(txn);
        await writeAppSetting(txn, REFILL_KEY, true, true);
      }
      await writeAppSetting(txn, SCHEMA_KEY, schema, true);
    }
    refill = (await readAppSetting(txn, REFILL_KEY)) === true;
  });
  return refill;
}

/** Réception complète terminée : les prochaines ignorent de nouveau les versions déjà connues. */
export async function finishRefill(db: Db): Promise<void> {
  await db.runAsync('DELETE FROM app_settings WHERE key = ?', [REFILL_KEY]);
}
