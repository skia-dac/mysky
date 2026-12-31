import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { toIsoDate } from '@/shared/dates';
import { nowIso, type Db, type SqlValue } from '@/shared/db';
import { AppError } from '@/shared/errors';
import { i18n } from '@/shared/i18n';
import { logger } from '@/shared/logger';

import { BACKUP_TABLES, LOCAL_ONLY_TABLES, readTables } from './snapshot';

/** Tout ce que l'utilisateur a saisi : ni réglages, ni états internes de la synchronisation. */
export const EXPORT_TABLES: readonly string[] = [...BACKUP_TABLES, ...LOCAL_ONLY_TABLES].filter(
  (t) => t !== 'app_settings' && !t.startsWith('sync_'),
);

/** Colonnes techniques de la synchronisation, sans intérêt pour l'utilisateur. */
const TECHNICAL_COLUMNS = new Set(['version', 'sync_status']);

/** Format différent de celui des copies de secours : MySky refuse de relire ce fichier. */
export const EXPORT_FORMAT = 'mysky-export';

export type DataExport = {
  format: typeof EXPORT_FORMAT;
  note: string;
  exportedAt: string;
  data: Record<string, Record<string, SqlValue>[]>;
};

/** Fichier de tes données (droit à la portabilité). Ce n'est pas une sauvegarde. */
export async function createDataExport(db: Db): Promise<DataExport> {
  const { tables } = await readTables(db, EXPORT_TABLES);
  const data: DataExport['data'] = {};
  for (const [table, rows] of Object.entries(tables)) {
    data[table] = rows.map((r) =>
      Object.fromEntries(Object.entries(r).filter(([column]) => !TECHNICAL_COLUMNS.has(column))),
    );
  }
  return { format: EXPORT_FORMAT, note: i18n.t('data.exportNote'), exportedAt: nowIso(), data };
}

/**
 * Écrit le fichier dans le cache (effacé au prochain lancement) et ouvre la feuille de partage.
 * À n'appeler qu'après l'avertissement : le fichier est lisible par tous ceux qui le reçoivent.
 * Retourne false si le partage n'est pas disponible sur ce téléphone.
 */
export async function shareDataExport(db: Db, now = new Date()): Promise<boolean> {
  if (!(await Sharing.isAvailableAsync())) return false;
  try {
    const file = new File(Paths.cache, `mysky-export-${toIsoDate(now)}.json`);
    file.write(JSON.stringify(await createDataExport(db), null, 2));
    await Sharing.shareAsync(file.uri, {
      mimeType: 'application/json',
      UTI: 'public.json',
      dialogTitle: i18n.t('data.export'),
    });
    return true;
  } catch (e) {
    logger.error(e, { where: 'shareDataExport' });
    throw new AppError('unknown', 'data export failed', { cause: e });
  }
}
