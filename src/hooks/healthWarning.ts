import type { TFunction } from 'i18next';

import { healthOnlyHereCount } from '@/modules/platform';
import type { Db } from '@/shared/db';

/**
 * À ajouter au message avant d'effacer le téléphone : l'humeur et le poids jamais envoyés (accord
 * pas donné) seront perdus, contrairement au reste. Vide s'il n'y en a pas.
 */
export async function healthWarning(db: Db, t: TFunction): Promise<string> {
  const count = await healthOnlyHereCount(db);
  return count > 0 ? `\n\n${t('account.healthOnlyHere', { count })}` : '';
}
