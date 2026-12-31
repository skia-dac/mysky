import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import { asDb } from './compat';
import { isDatabaseDamaged } from './health';
import { migrate } from './migrate';
import { migrationPreparations, migrations } from './migrations';
import { repairDivergentSchema } from './repair';

export const DATABASE_NAME = 'mysky.db';

/**
 * Appelé une fois à l'ouverture de la base (SQLiteProvider onInit).
 * Rappel sécurité : toujours passer les valeurs en paramètres
 * (db.runAsync('… WHERE id = ?', [id])), jamais par concaténation de texte.
 */
export async function setupDatabase(db: SQLiteDatabase): Promise<void> {
  try {
    await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    // Une base de développement peut annoncer une version sans en avoir les colonnes : on répare
    // d'abord ce qui manque, puis on migre normalement.
    await repairDivergentSchema(asDb(db));
    await migrate(asDb(db), migrations, migrationPreparations);
  } catch (e) {
    // Fichier abîmé : on le ferme, pour que l'écran de secours puisse le déplacer (recovery.ts).
    if (isDatabaseDamaged(e)) await db.closeAsync().catch(() => undefined);
    throw e;
  }
}

/** Ouvre et prépare la base sans SQLiteProvider (écran de secours). À fermer après usage. */
export async function openDatabase(): Promise<SQLiteDatabase> {
  const db = await openDatabaseAsync(DATABASE_NAME);
  await setupDatabase(db);
  return db;
}
