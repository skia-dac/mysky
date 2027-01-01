import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { IsoDate } from '@/shared/dates';
import { useSpaces } from '@/shared/SpacesContext';
import { useTheme } from '@/shared/theme';
import { AppText, Button, Card, EmptyState, RiseIn } from '@/shared/ui';

type Props = {
  /** `study` : premier lancement avec Études ; `firstStep` : Pro ou Perso, rien encore noté. */
  kind: 'study' | 'firstStep' | null;
  /** Études actif sans matière : on le propose, même si le reste est déjà rempli. */
  noSubject: boolean;
  today: IsoDate | undefined;
};

/** Première action guidée d'« Aujourd'hui » : un seul bloc au lieu de plusieurs états vides. */
export function TodayWelcome({ kind, noSubject, today }: Props) {
  const { t } = useTranslation();
  const { spacing } = useTheme();
  const spaces = useSpaces();
  const newTask = () =>
    router.push({ pathname: '/work/form', params: today ? { date: today } : {} });

  if (kind === 'study')
    return (
      <EmptyState
        icon="book-open"
        title={t('today.firstSubject')}
        message={t('today.firstSubjectHint')}
        action={{
          label: t('profile.addSubject'),
          onPress: () => router.push('/subjects/form'),
        }}
        secondaryAction={{
          label: t('work.newTask'),
          onPress: newTask,
        }}
      />
    );
  if (kind === 'firstStep')
    return spaces.has('work') ? (
      <EmptyState
        icon="briefcase"
        title={t('today.firstStep.workTitle')}
        message={t('today.firstStep.workHint')}
        action={{
          label: t('work.newTask'),
          onPress: newTask,
        }}
        secondaryAction={{
          label: t('events.new'),
          onPress: () => router.push({ pathname: '/events/form', params: {} }),
        }}
      />
    ) : (
      <EmptyState
        icon="home"
        title={t('today.firstStep.personalTitle')}
        message={t('today.firstStep.personalHint')}
        action={{
          label: t('work.newTask'),
          onPress: newTask,
        }}
        secondaryAction={{
          label: t('habits.new'),
          onPress: () => router.push('/habits/form'),
        }}
      />
    );
  if (!noSubject) return null;
  return (
    <RiseIn>
      <Card>
        <View style={{ gap: spacing.md }}>
          <AppText variant="heading">{t('today.firstSubject')}</AppText>
          <AppText color="muted">{t('today.firstSubjectHint')}</AppText>
          <Button label={t('profile.addSubject')} onPress={() => router.push('/subjects/form')} />
        </View>
      </Card>
    </RiseIn>
  );
}
