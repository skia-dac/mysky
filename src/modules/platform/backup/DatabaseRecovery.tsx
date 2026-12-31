import { reloadAppAsync } from 'expo';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView } from 'react-native';

import { formatDateTime } from '@/shared/format';
import { logger } from '@/shared/logger';
import { useTheme } from '@/shared/theme';
import { AppText, Button, confirmDestructive, showError } from '@/shared/ui';

import { listBackups } from './files';
import { recoverDatabase } from './recovery';

/**
 * Écran de secours, seulement quand le fichier de la base est vraiment abîmé
 * (`isDatabaseDamaged`) : repartir de la dernière copie, sans rien effacer du fichier abîmé.
 */
export function DatabaseRecovery() {
  const { t, i18n } = useTranslation();
  const { colors, spacing } = useTheme();
  const [busy, setBusy] = useState(false);
  const [latest] = useState(() => listBackups()[0] ?? null);
  const lang = i18n.language.startsWith('en') ? 'en' : 'fr';

  const recover = async () => {
    const label = t(latest ? 'recovery.fromCopy' : 'recovery.fromZero');
    if (!(await confirmDestructive(t('recovery.confirmTitle'), t('recovery.confirm'), label)))
      return;
    setBusy(true);
    try {
      await recoverDatabase();
      await reloadAppAsync('database recovered');
    } catch (e) {
      logger.error(e, { where: 'DatabaseRecovery' });
      showError('recovery.failed');
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: 'center',
        padding: spacing.xxl,
        gap: spacing.lg,
      }}
    >
      <AppText variant="heading" accessibilityRole="header">
        {t('recovery.title')}
      </AppText>
      <AppText>{t('recovery.message')}</AppText>
      <AppText>
        {latest
          ? t('recovery.copy', { date: formatDateTime(new Date(latest.createdAt), lang) })
          : t('recovery.noCopy')}
      </AppText>
      <AppText color="muted">{t('recovery.account')}</AppText>
      <Button
        label={t(latest ? 'recovery.fromCopy' : 'recovery.fromZero')}
        disabled={busy}
        accessibilityState={{ busy }}
        onPress={() => void recover()}
      />
      <Button
        variant="secondary"
        label={t('errors.retry')}
        disabled={busy}
        onPress={() => void reloadAppAsync('database retry')}
      />
    </ScrollView>
  );
}
