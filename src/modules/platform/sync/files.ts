import type { SupabaseClient } from '@supabase/supabase-js';
import { Directory, File, Paths } from 'expo-file-system';

import { newId, nowIso, type Db } from '@/shared/db';
import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { startDeadline } from '@/shared/timeout';

import { attachmentExists } from '../files/attachments';
import { isNetworkError, SyncStopped } from './remote';
import { FILES_BUCKET } from './serverSchema';

/** Téléchargement d'un fichier (25 Mo au plus) : abandonné après 5 min. */
export const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** Opérations sur les fichiers, séparées pour pouvoir être remplacées dans les tests. */
export type FileStore = {
  existsLocally(path: string): boolean;
  upload(remotePath: string, localPath: string): Promise<void>;
  download(remotePath: string, localPath: string): Promise<boolean>;
  remove(remotePath: string): Promise<void>;
};

/** `isStopped` : la synchronisation a été arrêtée (téléphone effacé), un fichier reçu ne doit plus être posé. */
export function supabaseFileStore(
  client: SupabaseClient,
  isStopped: () => boolean = () => false,
): FileStore {
  const bucket = () => client.storage.from(FILES_BUCKET);
  return {
    existsLocally: attachmentExists,
    async upload(remotePath, localPath) {
      const file = new File(Paths.document, localPath);
      const bytes = await file.bytes();
      const { error } = await bucket().upload(remotePath, bytes, {
        upsert: true,
        contentType: file.type || 'application/octet-stream',
      });
      if (error) throw error;
    },
    async download(remotePath, localPath) {
      const { data, error } = await bucket().createSignedUrl(remotePath, 120);
      if (error && isNetworkError(error)) throw error;
      if (error || !data) return false; // pas encore envoyé par l'autre appareil
      const target = new File(Paths.document, localPath);
      // D'abord dans le cache : une coupure ne doit pas laisser un fichier incomplet à sa place,
      // il serait ensuite pris pour le bon et envoyé au serveur.
      const partial = new File(Paths.cache, `download-${newId()}`);
      const deadline = startDeadline(DOWNLOAD_TIMEOUT_MS);
      try {
        await deadline.race(
          File.downloadFileAsync(data.signedUrl, partial, {
            idempotent: true,
            signal: deadline.signal,
          }),
        );
        if (isStopped()) throw new SyncStopped();
        new Directory(target.parentDirectory.uri).create({ intermediates: true, idempotent: true });
        await partial.move(target, { overwrite: true });
      } catch (e) {
        if (partial.exists) partial.delete();
        throw e;
      } finally {
        deadline.clear();
      }
      return true;
    },
    async remove(remotePath) {
      const { error } = await bucket().remove([remotePath]);
      if (error) throw error;
    },
  };
}

/** Fichiers dont le dernier essai a échoué depuis l'ouverture de l'app, dans l'ordre des échecs. */
const failedPaths = new Set<string>();

/** Fichiers des lignes vivantes (jamais un chemin qui remonte hors du dossier de l'app). */
async function livePaths(db: Db): Promise<string[]> {
  const rows = await db.getAllAsync<{ path: string }>(
    `SELECT local_path AS path FROM attachments WHERE deleted_at IS NULL
     UNION SELECT photo_path AS path FROM profiles WHERE deleted_at IS NULL AND photo_path IS NOT NULL`,
    [],
  );
  return rows.map((r) => r.path).filter((p) => p && !p.includes('..'));
}

async function sentPaths(db: Db): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ path: string }>('SELECT path FROM sync_files', []);
  return new Set(rows.map((r) => r.path));
}

/** Fichiers présents ici et pas encore sur le serveur : effacer le téléphone les perdrait. */
export async function pendingFileCount(
  db: Db,
  existsLocally: (path: string) => boolean = attachmentExists,
): Promise<number> {
  const sent = await sentPaths(db);
  return (await livePaths(db)).filter((p) => !sent.has(p) && existsLocally(p)).length;
}

/**
 * Pièces jointes et photo de profil : les fichiers suivent les lignes.
 * Présent sur le téléphone et pas encore envoyé → envoi ; absent du téléphone → téléchargement
 * (même s'il a déjà été envoyé : après une sauvegarde restaurée sur un autre téléphone, la fiche
 * dit « envoyé » mais le fichier n'est pas là).
 * Un fichier envoyé que plus aucune ligne vivante ne référence (pièce jointe supprimée, photo de
 * profil remplacée) est retiré du serveur.
 * Chemin sur le serveur : <id utilisateur>/<chemin local> (la règle du bucket l'impose).
 * Les photos de progression physique (habit_checkpoints) ne sont volontairement PAS envoyées :
 * elles restent sur le téléphone.
 * Sans réseau, on s'arrête au premier échec (20 fichiers feraient attendre 20 délais) : l'erreur
 * « réseau » met la synchronisation « hors ligne » et la reprise programmée continuera. Le fichier
 * en échec passe alors en dernier : un fichier qui n'aboutit jamais ne bloque pas les autres.
 */
export async function syncFiles(db: Db, userId: string, store: FileStore): Promise<number> {
  const live = await livePaths(db);
  const done = await sentPaths(db);
  let moved = 0;
  const alive = new Set(live);
  // Déjà envoyé mais plus référencé par une ligne vivante : on l'efface aussi du serveur.
  const gone = [...done].filter((p) => p && !alive.has(p) && !p.includes('..'));
  const jobs = [...gone, ...live];
  const inOrder = [
    ...jobs.filter((p) => !failedPaths.has(p)),
    // Le plus ancien échec d'abord.
    ...[...failedPaths].filter((p) => jobs.includes(p)),
  ];
  for (const path of inOrder) {
    if (!alive.has(path)) {
      try {
        await store.remove(`${userId}/${path}`);
        await db.runAsync('DELETE FROM sync_files WHERE path = ?', [path]);
        failedPaths.delete(path);
        moved++;
      } catch (e) {
        onFileError(e, path, 'syncFiles.remove');
      }
      continue;
    }
    const local = store.existsLocally(path);
    if (done.has(path) && local) continue;
    const remote = `${userId}/${path}`;
    try {
      if (local) await store.upload(remote, path);
      else if (!(await store.download(remote, path))) continue;
      await db.runAsync('INSERT OR REPLACE INTO sync_files (path, synced_at) VALUES (?, ?)', [
        path,
        nowIso(),
      ]);
      failedPaths.delete(path);
      moved++;
    } catch (e) {
      onFileError(e, path, 'syncFiles');
    }
  }
  return moved;
}

/** Un fichier en échec n'arrête pas les autres, sauf si c'est le réseau qui manque. */
function onFileError(e: unknown, path: string, where: string): void {
  if (e instanceof SyncStopped) throw e;
  // Retiré puis remis : il repasse derrière les autres fichiers en échec.
  failedPaths.delete(path);
  failedPaths.add(path);
  if (isNetworkError(e)) throw new AppError('network', where, { cause: e });
  logger.error(e, { where });
}
