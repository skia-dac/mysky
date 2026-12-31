import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { accountMessageKey, useAuth } from '@/modules/identity';
import { healthRemovalPending, isHealthSyncOn } from '@/modules/platform';
import { useDb, useLiveQuery } from '@/shared/db';
import { userMessageKey } from '@/shared/errors';
import { useTheme } from '@/shared/theme';
import { AppText, Card, confirmAction, confirmDestructive, showError, Toggle } from '@/shared/ui';
import { changeHealthSync } from '@/workflows';

/** Compte › copier aussi l'humeur et le poids : accord séparé, éteint par défaut. */
export function HealthSyncCard({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const db = useDb();
  const { spacing } = useTheme();
  const { session } = useAuth();
  const [busy, setBusy] = useState(false);
  const state = useLiveQuery(
    async (d) => ({ on: await isHealthSyncOn(d), removing: await healthRemovalPending(d) }),
    ['app_settings'],
    [],
  ).data;
  const minor = session?.user.user_metadata?.age_group === 'minor';

  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = on
        ? await confirmAction(
            t('healthSync.onTitle'),
            t(minor ? 'healthSync.onMessageMinor' : 'healthSync.onMessage'),
            t(minor ? 'healthSync.onConfirmMinor' : 'healthSync.onConfirm'),
          )
        : await confirmDestructive(
            t('healthSync.offTitle'),
            t('healthSync.offMessage'),
            t('healthSync.offConfirm'),
          );
      if (ok) await changeHealthSync(db, userId, on);
    } catch (e) {
      showError(accountMessageKey(e, userMessageKey));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <View style={{ flex: 1, gap: spacing.xxs }}>
          <AppText variant="bodyStrong">{t('healthSync.label')}</AppText>
          <AppText variant="caption" color="muted">
            {t(
              state?.removing
                ? 'healthSync.removing'
                : state?.on
                  ? 'healthSync.hintOn'
                  : 'healthSync.hintOff',
            )}
          </AppText>
        </View>
        <Toggle
          accessibilityLabel={t('healthSync.label')}
          value={state?.on === true}
          disabled={busy || !state}
          onValueChange={(on) => void change(on)}
        />
      </View>
    </Card>
  );
}
