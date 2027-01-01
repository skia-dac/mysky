import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { getSupabase, hasConsent, signOut } from '@/modules/identity';
import { useDb } from '@/shared/db';
import { confirmDestructive } from '@/shared/ui';
import { claimLocalData, replaceLocalDataWithAccount, unsyncedCount } from '@/workflows';

import { healthWarning } from './healthWarning';

/**
 * Après une connexion réussie : relie les données du téléphone au compte.
 * Si le téléphone contient les données d'un AUTRE compte, on demande avant de les effacer.
 */
export function useAfterSignIn() {
  const { t } = useTranslation();
  const db = useDb();
  return async () => {
    const { data } = (await getSupabase()?.auth.getSession()) ?? { data: { session: null } };
    const userId = data.session?.user.id;
    if (!userId) return;
    if (!hasConsent(data.session?.user.user_metadata)) {
      // La page Compte demande l'accord avant de relier quoi que ce soit.
      router.dismissTo('/account');
      return;
    }
    if ((await claimLocalData(db, userId)) === 'otherAccount') {
      // Jamais envoyé à l'autre compte : ne pas dire que tout y est.
      const left = await unsyncedCount(db);
      const ok = await confirmDestructive(
        t('account.otherConfirmTitle'),
        (left > 0
          ? t('account.otherUnsyncedMessage', { count: left })
          : t('account.otherConfirmMessage')) + (await healthWarning(db, t)),
        t('account.otherConfirm'),
      );
      if (!ok) {
        await signOut();
        return;
      }
      await replaceLocalDataWithAccount(db, userId);
    }
    router.dismissTo('/account');
  };
}
