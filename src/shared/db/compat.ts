import type { SQLiteDatabase } from 'expo-sqlite';

import type { MigratableDatabase } from './migrate';
import type { Db } from './types';

const LOCK_RETRIES_MS = [40, 80, 160, 320, 640];

/**
 * Une autre transaction (synchronisation, tâche de fond) tient parfois la base un court instant : on
 * réessaie au lieu d'annoncer un échec. Sans risque : la transaction refusée a été entièrement
 * annulée. Son corps peut donc s'exécuter plusieurs fois : il remet à zéro ses propres compteurs.
 */
async function retryWhileLocked(run: () => Promise<void>): Promise<void> {
  for (const delay of LOCK_RETRIES_MS) {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof Error) || !/database is locked/i.test(e.message)) throw e;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return run();
}

const ready = new WeakSet<object>();

/**
 * La base du téléphone, vue par nos interfaces (vérifié à la compilation : si expo-sqlite change
 * son API, TypeScript refusera ce fichier). Toutes les transactions réessaient si la base est
 * occupée : écriture, restauration, migration, synchronisation. L'objet reste le même (posé une
 * seule fois par base) : les écrans peuvent s'en servir comme dépendance stable.
 */
export function asDb(db: SQLiteDatabase): Db & MigratableDatabase {
  if (!ready.has(db)) {
    ready.add(db);
    const transaction = db.withExclusiveTransactionAsync;
    db.withExclusiveTransactionAsync = (task) => retryWhileLocked(() => transaction.call(db, task));
  }
  return db;
}
