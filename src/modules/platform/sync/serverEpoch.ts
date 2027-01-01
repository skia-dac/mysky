import type { SupabaseClient } from '@supabase/supabase-js';

import { readAppSetting, writeAppSetting, type Db } from '@/shared/db';
import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logger';

import { isMissingTable, isNetworkError } from './remote';
import { resendEverything } from './resend';

/** Dernière « époque » du serveur vue par ce téléphone. */
const EPOCH_KEY = 'sync_server_epoch';

/**
 * Avant chaque synchronisation : le serveur a-t-il été remis à une date passée ? Après une
 * restauration, le propriétaire change `mysky_server.epoch` ; chaque téléphone renvoie alors, une
 * seule fois, tout ce qu'il a. Illisible : on ne synchronise pas (recevoir d'abord remplacerait des
 * données récentes par les anciennes). Table absente (SQL plus ancien) : rien à vérifier.
 */
export async function followServerEpoch(db: Db, client: SupabaseClient): Promise<void> {
  const { data, error } = await client.from('mysky_server').select('epoch').limit(1);
  if (error) {
    if (isMissingTable(error)) return;
    throw new AppError(isNetworkError(error) ? 'network' : 'unknown', 'serverEpoch', {
      cause: error,
    });
  }
  const epoch = (data as { epoch?: unknown }[] | null)?.[0]?.epoch;
  if (typeof epoch !== 'string') return;
  const known = await readAppSetting(db, EPOCH_KEY);
  if (known === epoch) return;
  if (typeof known === 'string') {
    logger.warn('sync.serverRestored', {});
    await resendEverything(db);
  }
  // Après le renvoi seulement : si l'app est fermée entre les deux, il recommence, sans risque.
  await writeAppSetting(db, EPOCH_KEY, epoch, true);
}
