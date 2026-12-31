import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ageGroups, type ConsentInput } from '@/modules/identity';
import { useTheme } from '@/shared/theme';
import { AppText, Checkbox, ChoiceChips, fieldLimits, TextField } from '@/shared/ui';

type Props = {
  value: ConsentInput;
  onChange: (patch: Partial<ConsentInput>) => void;
  errors: Partial<Record<string, string>>;
};

/**
 * Âge (18 ans ou plus, ou moins) et, pour un mineur, l'accord de son parent ou responsable légal,
 * donné sur ce téléphone. L'humeur et le poids ont leur propre case, facultative. Rien n'est coché
 * d'avance.
 */
export function ConsentFields({ value, onChange, errors }: Props) {
  const { t } = useTranslation();
  const { spacing } = useTheme();
  return (
    <View style={{ gap: spacing.md }}>
      <ChoiceChips
        label={t('consent.age')}
        options={ageGroups.map((g) => ({ value: g, label: t(`consent.${g}`) }))}
        selected={value.ageGroup ? [value.ageGroup] : []}
        onToggle={(ageGroup) => onChange({ ageGroup })}
      />
      {errors.ageGroup ? (
        <AppText variant="caption" color="danger">
          {t(errors.ageGroup)}
        </AppText>
      ) : null}
      {value.ageGroup === 'minor' ? (
        <View style={{ gap: spacing.md }}>
          <AppText>{t('consent.guardianIntro')}</AppText>
          <TextField
            label={t('consent.guardianName')}
            required
            value={value.guardianName}
            onChangeText={(guardianName) => onChange({ guardianName })}
            error={errors.guardianName}
            limit={fieldLimits.person}
          />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Checkbox
              checked={value.guardianAgrees}
              accessibilityLabel={t('consent.guardianAgrees')}
              onToggle={() => onChange({ guardianAgrees: !value.guardianAgrees })}
            />
            <AppText style={{ flex: 1 }}>{t('consent.guardianAgrees')}</AppText>
          </View>
          {errors.guardianAgrees ? (
            <AppText variant="caption" color="danger">
              {t(errors.guardianAgrees)}
            </AppText>
          ) : null}
        </View>
      ) : null}
      {value.ageGroup ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Checkbox
            checked={value.healthSync === true}
            accessibilityLabel={t('consent.health')}
            onToggle={() => onChange({ healthSync: !value.healthSync })}
          />
          <View style={{ flex: 1, gap: spacing.xxs }}>
            <AppText>{t('consent.health')}</AppText>
            <AppText variant="caption" color="muted">
              {t('consent.healthHint')}
            </AppText>
          </View>
        </View>
      ) : null}
    </View>
  );
}
