import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ConsentFields } from '@/components/ConsentFields';
import { useAfterSignIn } from '@/hooks/useAfterSignIn';
import { accountMessageKey, emptyConsent, saveConsent, signOut } from '@/modules/identity';
import { userMessageKey } from '@/shared/errors';
import { useTheme } from '@/shared/theme';
import { AppText, Button, Card, showError, TextButton, useSave } from '@/shared/ui';

/**
 * Compte connecté sans accord enregistré (Google, Apple) : on le demande avant tout envoi.
 * Tant qu'il manque, les données restent sur le téléphone.
 * `onAccepted` : après l'enregistrement (ex. relancer la synchronisation que le serveur refusait).
 */
export function ConsentCard({ onAccepted }: { onAccepted?: () => void }) {
  const { t } = useTranslation();
  const { spacing } = useTheme();
  const after = useAfterSignIn();
  const [consent, setConsent] = useState(emptyConsent);
  const { errors, saving, run } = useSave((e) => accountMessageKey(e, userMessageKey));
  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <AppText variant="heading">{t('consent.title')}</AppText>
        <AppText color="muted">{t('consent.intro')}</AppText>
        <ConsentFields
          value={consent}
          onChange={(patch) => setConsent((c) => ({ ...c, ...patch }))}
          errors={errors}
        />
        <Button
          label={t('consent.accept')}
          disabled={saving}
          onPress={() =>
            void run(async () => {
              await saveConsent(consent);
              await after();
              onAccepted?.();
            })
          }
        />
        <TextButton
          label={t('privacy.open')}
          color="muted"
          onPress={() => router.push('/privacy')}
        />
        <TextButton
          label={t('consent.decline')}
          color="danger"
          onPress={() =>
            void signOut().catch((e: unknown) => showError(accountMessageKey(e, userMessageKey)))
          }
        />
      </View>
    </Card>
  );
}
