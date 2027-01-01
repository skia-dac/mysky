import { getSupabase, mergeDuplicateProfiles, reconcileSettings } from '@/modules/identity';
import type { Db } from '@/shared/db';
import { isAppError } from '@/shared/errors';
import { logger } from '@/shared/logger';

import { syncOnce, type RemoteApi, type SyncReport } from './engine';
import { supabaseFileStore, syncFiles, type FileStore } from './files';
import { finishHealthRemoval, followHealthChoice } from './healthSync';
import { followServerEpoch } from './serverEpoch';
import { supabaseRemote, SYNC_BLOCKERS, SyncStopped } from './remote';
import { setSyncStatus } from './status';

/** Reprise après un échec : 30 s, puis le double à chaque échec, jusqu'à 5 min. */
export const RETRY_START_MS = 30_000;
export const RETRY_MAX_MS = 5 * 60 * 1000;

let running: Promise<SyncReport | null> | null = null;
let runningUser: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = RETRY_START_MS;
let scheduledDelay: number | null = null;
/** Travaux qui interdisent toute synchronisation (effacement, restauration) ; 0 = aucun. */
let holds = 0;
let stopRun: (() => void) | null = null;

/**
 * Exécute `work` (effacer ou restaurer le téléphone) sans aucune synchronisation : celle en cours
 * est arrêtée et attendue, et aucune ne démarre avant la fin. Sinon une réponse du serveur arrivée
 * après l'effacement réécrirait les données de l'ancien compte.
 */
export async function withSyncStopped<T>(work: () => Promise<T>): Promise<T> {
  holds++;
  try {
    cancelSyncRetry();
    stopRun?.();
    await running;
    return await work();
  } finally {
    holds--;
  }
}

function clearRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  scheduledDelay = null;
}

/** Annule la reprise programmée et remet le délai à zéro (réussite, déconnexion, changement de compte). */
export function cancelSyncRetry(): void {
  clearRetry();
  retryDelay = RETRY_START_MS;
}

/** Délai de la reprise automatique programmée, ou null s'il n'y en a pas. Pour les tests. */
export function pendingRetryDelay(): number | null {
  return scheduledDelay;
}

function scheduleRetry(db: Db, userId: string): void {
  clearRetry();
  scheduledDelay = retryDelay;
  retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    scheduledDelay = null;
    void start(db, userId, true);
  }, scheduledDelay);
}

/**
 * Lance une synchronisation (une seule à la fois). Ne lève jamais : l'état dit ce qui s'est passé.
 * Après un échec (hors ligne, erreur), une reprise est programmée avec un délai croissant ;
 * elle est annulée dès qu'un run réussit ou qu'un nouveau déclenchement arrive (qui repart de 30 s).
 * Un run demandé pour un autre compte pendant qu'un run tourne est refusé (jamais deux comptes mêlés).
 */
export function runSync(db: Db, userId: string): Promise<SyncReport | null> {
  return start(db, userId, false);
}

function start(db: Db, userId: string, fromRetry: boolean): Promise<SyncReport | null> {
  if (holds > 0) return Promise.resolve(null);
  if (running) return runningUser === userId ? running : Promise.resolve(null);
  if (fromRetry) clearRetry();
  else cancelSyncRetry();
  const client = getSupabase();
  if (!client) return Promise.resolve(null);
  runningUser = userId;
  let stopped = false;
  const halt = new Promise<never>((_, reject) => {
    stopRun = () => {
      stopped = true;
      reject(new SyncStopped());
    };
  });
  halt.catch(() => undefined);
  // Seules les attentes du serveur sont interrompues ; une écriture locale commencée se termine.
  const ask = async <T>(call: () => Promise<T>): Promise<T> => {
    if (stopped) throw new SyncStopped();
    return Promise.race([call(), halt]);
  };
  running = (async () => {
    setSyncStatus({ state: 'syncing' });
    try {
      const server = supabaseRemote(client);
      const remote: RemoteApi = {
        push: (mutations) => ask(() => server.push(mutations)),
        pull: (table, cursor, limit) => ask(() => server.pull(table, cursor, limit)),
      };
      const files = supabaseFileStore(client, () => stopped);
      const store: FileStore = {
        existsLocally: files.existsLocally,
        upload: (to, from) => ask(() => files.upload(to, from)),
        download: (from, to) => ask(() => files.download(from, to)),
        remove: (path) => ask(() => files.remove(path)),
      };
      await ask(() => followHealthChoice(db, client));
      await ask(() => followServerEpoch(db, client));
      let report = await syncOnce(db, remote);
      // Le pull vient de ramener le profil du compte : s'il double un profil créé hors ligne,
      // on fusionne tout de suite et on renvoie le résultat sans attendre la prochaine synchro.
      const merged = await mergeDuplicateProfiles(db);
      // Réglages du compte (devise, espaces, semaines A / B…) accordés avec ceux du téléphone.
      const settings = await reconcileSettings(db);
      if (merged || settings) report = await syncOnce(db, remote);
      await finishHealthRemoval(db, remote);
      await syncFiles(db, userId, store);
      cancelSyncRetry();
      setSyncStatus({ state: 'idle', lastError: null });
      return report;
    } catch (e) {
      if (e instanceof SyncStopped) {
        cancelSyncRetry();
        setSyncStatus({ state: 'idle', lastError: null });
        return null;
      }
      const blocked = Object.values(SYNC_BLOCKERS).find(
        (b) => isAppError(e) && e.messageKey === b.messageKey,
      );
      if (blocked) {
        // Réessayer ne sert à rien tant que l'utilisateur n'a pas agi ; la file reste entière.
        cancelSyncRetry();
        setSyncStatus({ state: blocked.state, lastError: blocked.messageKey });
        return null;
      }
      const offline = isAppError(e) && e.code === 'network';
      if (!offline) logger.error(e, { where: 'runSync' });
      setSyncStatus({
        state: offline ? 'offline' : 'error',
        lastError: offline ? 'errors.network' : 'sync.error',
      });
      scheduleRetry(db, userId);
      return null;
    } finally {
      running = null;
      runningUser = null;
      stopRun = null;
    }
  })();
  return running;
}
