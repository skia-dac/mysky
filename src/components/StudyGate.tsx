import { useEffect } from 'react';
import { AppState } from 'react-native';

import { closeExpiredStudySessions } from '@/modules/productivity';
import { useDb } from '@/shared/db';
import { logger } from '@/shared/logger';

/** Sans affichage : clôt, à l'ouverture et au retour, une session finie pendant que l'app était fermée. */
export function StudyGate() {
  const db = useDb();
  useEffect(() => {
    const run = () =>
      void closeExpiredStudySessions(db).catch((e: unknown) =>
        logger.error(e, { where: 'study.expired' }),
      );
    run();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && run());
    return () => sub.remove();
  }, [db]);
  return null;
}
