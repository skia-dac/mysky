import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';

import type { NextCourse } from '@/projections';
import { formatDuration } from '@/shared/format';
import { useTheme } from '@/shared/theme';
import { AppText, Tappable } from '@/shared/ui';

const easeNextCard = FadeInDown.duration(320).springify().damping(18).stiffness(170);

/** Cours en cours ou prochain cours : la carte colorée d'« Aujourd'hui ». */
export function NextCourseCard({ next, subjectName }: { next: NextCourse; subjectName: string }) {
  const { t } = useTranslation();
  const { colors, radius, spacing } = useTheme();
  const reduced = useReducedMotion();
  const o = next.occurrence;
  const ongoing = next.state === 'ongoing';
  const time = formatDuration(next.minutes);
  const info = (icon: 'clock' | 'map-pin' | 'user', text: string | null) =>
    text ? (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        <Feather name={icon} size={15} color={colors.onPrimary} />
        <AppText color="onPrimary">{text}</AppText>
      </View>
    ) : null;

  return (
    // La carte et « Prendre des notes » sont deux boutons FRÈRES : un bouton dans un bouton
    // serait inatteignable avec VoiceOver (il lit la carte comme un seul élément).
    <Animated.View
      entering={reduced ? undefined : easeNextCard}
      style={{ backgroundColor: colors.primary, borderRadius: radius.xl, overflow: 'hidden' }}
    >
      <Tappable
        accessibilityRole="button"
        accessibilityLabel={`${ongoing ? t('today.ongoing') : t('today.nextCourse')} : ${subjectName}, ${o.startTime} – ${o.endTime}`}
        onPress={() =>
          router.push({
            pathname: '/courses/[id]',
            params: { id: o.seriesId, date: o.originalDate },
          })
        }
        style={() => ({
          padding: spacing.xl,
          paddingBottom: spacing.sm,
          gap: spacing.sm,
        })}
      >
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: spacing.sm,
          }}
        >
          <AppText variant="label" color="onPrimary" style={{ letterSpacing: 1 }}>
            {(ongoing ? t('today.ongoing') : t('today.nextCourse')).toLocaleUpperCase()}
          </AppText>
          <AppText variant="bodyStrong" color="onPrimary">
            {ongoing ? t('today.endsIn', { time }) : t('today.startsIn', { time })}
          </AppText>
        </View>
        <AppText variant="headline" color="onPrimary">
          {o.title ?? subjectName}
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg }}>
          {info('clock', `${o.startTime} – ${o.endTime}`)}
          {info('map-pin', o.room)}
          {info('user', o.teacher)}
        </View>
      </Tappable>
      <View style={{ paddingHorizontal: spacing.xl, paddingBottom: spacing.xl }}>
        <Tappable
          accessibilityRole="button"
          onPress={() =>
            router.push({
              pathname: '/notes/[id]',
              params: {
                id: 'new',
                subjectId: o.subjectId,
                courseSeriesId: o.seriesId,
                courseDate: o.originalDate,
              },
            })
          }
          style={() => ({
            marginTop: spacing.xs,
            minHeight: 46,
            borderRadius: radius.md,
            backgroundColor: colors.onPrimary,
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'row',
            gap: spacing.sm,
          })}
        >
          <Feather name="file-text" size={18} color={colors.primary} />
          <AppText variant="bodyStrong" color="primary">
            {t('notes.takeNotes')}
          </AppText>
        </Tappable>
      </View>
    </Animated.View>
  );
}
