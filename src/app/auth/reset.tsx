import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  accountMessageKey,
  completeFromUrl,
  hasPassword,
  PASSWORD_MIN,
  redirectUrl,
  updatePassword,
  useAuth,
} from '@/modules/identity';
import { userMessageKey } from '@/shared/errors';
import {
  EmptyState,
  FormScreen,
  LoadingScreen,
  showInfo,
  TextField,
  fieldLimits,
  useSave,
} from '@/shared/ui';

/**
 * Nouveau mot de passe : après le lien « mot de passe oublié » (`code`),
 * ou depuis la page du compte quand on est déjà connecté. Dans ce second cas, l'ancien mot de passe
 * est demandé (s'il y en a un) : un téléphone laissé ouvert ne suffit pas pour prendre le compte.
 */
export default function ResetPasswordScreen() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const params = useLocalSearchParams<{ code?: string }>();
  const [ready, setReady] = useState(!params.code);
  const [linkError, setLinkError] = useState<string | null>(null);
  /** Un lien « mot de passe oublié » vient d'être accepté. */
  const [recovered, setRecovered] = useState(false);
  const [form, setForm] = useState({ current: '', password: '', confirm: '' });
  const { errors, saving, run } = useSave((e) => accountMessageKey(e, userMessageKey));

  useEffect(() => {
    if (!params.code) return;
    completeFromUrl(`${redirectUrl('auth/reset')}?code=${encodeURIComponent(params.code)}`)
      .then((proved) => {
        setRecovered(proved);
        setReady(true);
      })
      .catch((e: unknown) => setLinkError(accountMessageKey(e, userMessageKey)));
  }, [params.code]);

  if (linkError) return <EmptyState icon="alert-circle" title={t(linkError)} />;
  if (!ready) return <LoadingScreen />;
  if (!session) return <EmptyState icon="lock" title={t('auth.error.linkExpired')} />;

  const askCurrent = !recovered && hasPassword(session.user);

  return (
    <FormScreen
      submitLabel={t('auth.savePassword')}
      saving={saving}
      onSubmit={() =>
        run(async () => {
          const { othersSignedOut } = await updatePassword({
            email: session.user.email ?? '',
            password: form.password,
            confirm: form.confirm,
            ...(askCurrent ? { current: form.current } : {}),
          });
          showInfo(
            t('auth.passwordSavedTitle'),
            t(othersSignedOut ? 'auth.passwordSaved' : 'auth.passwordSavedOthersLeft'),
          );
          router.dismissTo('/account');
        })
      }
    >
      <Stack.Screen options={{ title: t('auth.newPasswordTitle') }} />
      {askCurrent ? (
        <TextField
          label={t('auth.currentPassword')}
          value={form.current}
          onChangeText={(current) => setForm((f) => ({ ...f, current }))}
          error={errors.current}
          limit={fieldLimits.password}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          autoFocus
        />
      ) : null}
      <TextField
        label={t('auth.newPassword')}
        value={form.password}
        onChangeText={(password) => setForm((f) => ({ ...f, password }))}
        error={errors.password}
        limit={fieldLimits.newPassword}
        hint={t('auth.passwordRules', { min: PASSWORD_MIN })}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        autoFocus={!askCurrent}
      />
      <TextField
        label={t('auth.confirm')}
        value={form.confirm}
        onChangeText={(confirm) => setForm((f) => ({ ...f, confirm }))}
        error={errors.confirm}
        limit={fieldLimits.password}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
      />
    </FormScreen>
  );
}
