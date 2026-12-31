import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useDb } from '@/shared/db';
import { isAppError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { showError } from '@/shared/ui';

import { clearSharedLeftovers } from '../files/cache';
import { autoBackupIfDue } from './files';

/**
 * Composant sans affichage : lance la sauvegarde automatique quotidienne
 * après l'ouverture de l'app et à chaque retour au premier plan. Efface aussi, au lancement, les
 * fichiers laissés dans le cache par un partage précédent.
 */
export function BackupGate() {
  const db = useDb();
  useEffect(() => {
    clearSharedLeftovers();
    let warned = false;
    const run = () => {
      void autoBackupIfDue(db).catch((e: unknown) => {
        logger.error(e, { where: 'autoBackup' });
        // Base abîmée : plus aucune copie ne se fait, il faut le dire (une fois par lancement).
        if (warned || !isAppError(e) || e.messageKey !== 'backup.damaged') return;
        warned = true;
        showError('backup.damaged');
      });
    };
    const timer = setTimeout(run, 3000);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && run());
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [db]);
  return null;
}
