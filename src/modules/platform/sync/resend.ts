import { SYNCED_TABLES, type Db } from '@/shared/db';

/**
 * Serveur remis à une date passée (copie restaurée après une panne) : il a perdu les dernières
 * modifications que ce téléphone croit « synchronisées ». Prépare le renvoi de TOUT le téléphone.
 *
 * Volontairement absent de l'interface : à brancher dans une mise à jour, après une vraie
 * restauration du serveur (voir le guide de restauration). Ordre à respecter, sinon des données
 * récentes du téléphone seraient remplacées par les anciennes du serveur :
 * 1. ne PAS effacer les curseurs de réception, et ne lancer aucune réception avant l'envoi ;
 * 2. cette fonction, sans synchronisation en cours : lignes « synced » → « pending_update »,
 *    versions à 0, liste des fichiers envoyés vidée ;
 * 3. `syncOnce` / `runSync` : `repairStuckRows` remet les lignes dans la file, l'ENVOI passe
 *    d'abord, puis la réception, puis les fichiers.
 *
 * Version 0 : le serveur restauré réutilise d'anciens numéros. Un numéro égal par hasard ferait
 * accepter une vieille ligne à la place d'une plus récente envoyée par un autre téléphone. Avec 0,
 * chaque ligne passe par la règle des conflits : la plus récente gagne, l'autre est gardée de côté.
 */
export async function resendEverything(db: Db): Promise<void> {
  await db.withExclusiveTransactionAsync(async (txn) => {
    for (const table of SYNCED_TABLES) {
      await txn.runAsync(`UPDATE ${table} SET version = 0`, []);
      await txn.runAsync(
        `UPDATE ${table} SET sync_status = 'pending_update' WHERE sync_status = 'synced'`,
        [],
      );
    }
    await txn.runAsync('DELETE FROM sync_files', []);
  });
}
