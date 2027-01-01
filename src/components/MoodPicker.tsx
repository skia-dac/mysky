import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  energyEmoji,
  getMoodLog,
  moodEmoji,
  moodLevels,
  saveMoodLog,
} from '@/modules/productivity';
import type { IsoDate } from '@/shared/dates';
import { useDb, useLiveQuery } from '@/shared/db';
import { userMessageKey } from '@/shared/errors';
import { minTouchSize, useTheme } from '@/shared/theme';
import { AppText, Card, fieldLimits, showError, TextField, Tappable } from '@/shared/ui';

/**
 * Humeur et énergie du jour, de 1 à 5, avec une note facultative.
 * Enregistré dès que les deux sont choisis (et à chaque changement).
 */
export function MoodPicker({ date }: { date: IsoDate }) {
  // Une saisie appartient à son jour : à minuit, le nouveau jour repart de zéro.
  return <DayMood key={date} date={date} />;
}

function DayMood({ date }: { date: IsoDate }) {
  const { t } = useTranslation();
  const db = useDb();
  const { spacing } = useTheme();
  const saved = useLiveQuery((d) => getMoodLog(d, date), ['mood_logs'], [date]);
  // Ce que l'étudiant vient de choisir ; sinon, ce qui est enregistré pour ce jour.
  type Draft = { mood: number | null; energy: number | null; note: string };
  const [draft, setDraft] = useState<Draft | null>(null);
  const current: Draft = draft ?? {
    mood: saved.data?.mood ?? null,
    energy: saved.data?.energy ?? null,
    note: saved.data?.note ?? '',
  };
  const { mood, energy, note } = current;
  const change = (patch: Partial<Draft>) => setDraft({ ...current, ...patch });

  // Note tapée mais pas encore validée : enregistrée en partant (retour, ou minuit), à son jour.
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => () => pending.current?.(), []);

  const save = (m: number | null, e: number | null, n: string) => {
    pending.current = null;
    if (m === null || e === null) return;
    saveMoodLog(db, { date, mood: m, energy: e, note: n }).catch((err: unknown) =>
      showError(userMessageKey(err)),
    );
  };

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <LevelRow
          label={t('mood.moodLabel')}
          value={mood}
          emoji={moodEmoji}
          names="mood.levels"
          onPick={(v) => {
            change({ mood: v });
            save(v, energy, note);
          }}
        />
        <LevelRow
          label={t('mood.energyLabel')}
          value={energy}
          emoji={energyEmoji}
          names="mood.energyLevels"
          onPick={(v) => {
            change({ energy: v });
            save(mood, v, note);
          }}
        />
        {mood !== null && energy !== null ? (
          <TextField
            label={t('mood.note')}
            value={note}
            onChangeText={(v) => {
              change({ note: v });
              pending.current = () => save(mood, energy, v);
            }}
            onEndEditing={() => {
              save(mood, energy, note);
            }}
            placeholder={t('common.optional')}
            limit={fieldLimits.note500}
            multiline
          />
        ) : (
          <AppText variant="caption" color="muted">
            {t('mood.pickBoth')}
          </AppText>
        )}
      </View>
    </Card>
  );
}

function LevelRow({
  label,
  value,
  emoji,
  names,
  onPick,
}: {
  label: string;
  value: number | null;
  emoji: Record<number, string>;
  names: string;
  onPick: (v: number) => void;
}) {
  const { t } = useTranslation();
  const { colors, radius, spacing } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="bodyStrong">{label}</AppText>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {moodLevels.map((v) => {
          const selected = v === value;
          return (
            <Tappable
              key={v}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={t(`${names}.${v}`)}
              onPress={() => onPick(v)}
              style={{
                flex: 1,
                minHeight: minTouchSize + 4,
                borderRadius: radius.md,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 1.5,
                borderColor: selected ? colors.primary : colors.border,
                backgroundColor: selected ? colors.primarySoft : colors.surface,
              }}
            >
              <AppText variant="headline">{emoji[v]}</AppText>
            </Tappable>
          );
        })}
      </View>
    </View>
  );
}
