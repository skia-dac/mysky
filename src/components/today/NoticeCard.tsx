import Feather from '@expo/vector-icons/Feather';
import type { ComponentProps } from 'react';
import { View } from 'react-native';

import { useTheme } from '@/shared/theme';
import { AppText, Card, IconBadge, RiseIn, Tappable } from '@/shared/ui';

type Props = {
  icon: ComponentProps<typeof IconBadge>['icon'];
  title: string;
  hint?: string;
  tone?: 'warning';
  chevron?: boolean;
  onPress?: () => void;
};

/** Carte d'une ligne d'« Aujourd'hui » : icône, titre, et une action si on peut l'ouvrir. */
export function NoticeCard({ icon, title, hint, tone, chevron = false, onPress }: Props) {
  const { colors, spacing } = useTheme();
  const card = (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <IconBadge
          icon={icon}
          {...(tone === 'warning' ? { color: 'warning', background: 'warningSoft' } : {})}
        />
        <View style={{ flex: 1 }}>
          <AppText variant="bodyStrong">{title}</AppText>
          {hint ? (
            <AppText variant="caption" color="muted">
              {hint}
            </AppText>
          ) : null}
        </View>
        {chevron ? <Feather name="chevron-right" size={20} color={colors.muted} /> : null}
      </View>
    </Card>
  );
  return (
    <RiseIn>
      {onPress ? (
        <Tappable accessibilityRole="button" onPress={onPress}>
          {card}
        </Tappable>
      ) : (
        card
      )}
    </RiseIn>
  );
}
