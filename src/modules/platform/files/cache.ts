import { Directory, File, Paths } from 'expo-file-system';

import { logger } from '@/shared/logger';

/** Dossiers du cache où les sélecteurs et l'impression laissent une copie des fichiers. */
const PERSONAL_DIRS = new Set(['DocumentPicker', 'ImagePicker', 'Print']);
/** Fichiers écrits par l'app à la racine du cache pour être partagés (note, calendrier, données). */
const SHARED_FILE = /\.(pdf|ics|json)$/i;

function deleteEntries(keep: (entry: File | Directory) => boolean): void {
  let entries: (File | Directory)[] = [];
  try {
    entries = new Directory(Paths.cache).list();
  } catch {
    logger.warn('Cache illisible');
  }
  for (const entry of entries) {
    if (keep(entry)) continue;
    try {
      entry.delete();
    } catch {
      // Un fichier tenu par le système ne doit pas empêcher d'effacer les autres.
      logger.warn('Élément du cache non supprimé');
    }
  }
}

/** Vide tout le cache de l'app (suppression de toutes les données). */
export function clearCache(): void {
  deleteEntries(() => false);
}

let leftoversCleared = false;

/**
 * Efface les fichiers personnels laissés par un partage ou un sélecteur. Une seule fois, au
 * lancement : juste après un partage, l'autre app peut encore être en train de lire le fichier.
 * Le reste du cache (polices, images de l'app) est gardé : il sert peut-être déjà.
 */
export function clearSharedLeftovers(): void {
  if (leftoversCleared) return;
  leftoversCleared = true;
  deleteEntries((entry) =>
    entry instanceof File ? !SHARED_FILE.test(entry.name) : !PERSONAL_DIRS.has(entry.name),
  );
}
