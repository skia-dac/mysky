import { listSubjects } from '@/modules/academic';
import { getActiveSpaces, getProgressWidgetHabit, getWeekStart } from '@/modules/identity';
import { listStudySessions } from '@/modules/productivity';
import {
  buildWidgetMoney,
  buildWidgetTimeline,
  loadAgenda,
  loadMoney,
  moneyInputOn,
  moneyOverview,
  type WidgetMoney,
  type WidgetTimelineEntry,
} from '@/projections';
import { addDaysIso, toIsoDate } from '@/shared/dates';
import type { Db } from '@/shared/db';
import {
  formatDuration,
  formatLongDate,
  formatMonthYear,
  formatShortDate,
  weekdayName,
} from '@/shared/format';
import { i18n } from '@/shared/i18n';
import { darkColors, lightColors } from '@/shared/theme';

/** Jours de révision lus en arrière (série de jours actifs). */
const STREAK_DAYS = 400;

/**
 * Tout ce que montrent les widgets, lu dans la base : même calcul dans l'app et dans la tâche de
 * fond. Un espace coupé n'apparaît pas non plus sur l'écran d'accueil.
 */
export async function loadWidgetTimeline(
  db: Db,
  scheme: 'light' | 'dark',
  now = new Date(),
): Promise<WidgetTimelineEntry[]> {
  const today = toIsoDate(now);
  const lang = i18n.language;
  const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);
  const [agenda, spaces, subjects, weekStart, progressHabitId, sessions] = await Promise.all([
    loadAgenda(db),
    getActiveSpaces(db),
    listSubjects(db),
    getWeekStart(db),
    getProgressWidgetHabit(db),
    listStudySessions(db, addDaysIso(today, -STREAK_DAYS), addDaysIso(today, 7)),
  ]);
  const study = spaces.includes('study');
  const byId = new Map(study ? subjects.map((s) => [s.id, s]) : []);
  const money = spaces.includes('personal') ? await loadMoney(db, 0, today) : null;
  const byDay = new Map<string, WidgetMoney>();
  const moneyOn = (day: string): WidgetMoney => {
    const { input, prefs } = money!;
    const known = byDay.get(day);
    if (known) return known;
    const built = buildWidgetMoney(
      moneyOverview(moneyInputOn(input, day)),
      input.categories,
      prefs.hideWidgetAmounts,
      {
        t,
        weekdayShort: (n) => weekdayName(n, lang, 'short'),
        shortDate: (iso) => formatShortDate(iso, lang),
      },
    );
    byDay.set(day, built);
    return built;
  };
  return buildWidgetTimeline(
    agenda,
    byId,
    now,
    {
      t,
      formatDate: (d) => formatLongDate(d, lang),
      subjectName: (id) => byId.get(id)?.name ?? '',
      weekdayShort: (n) => weekdayName(n, lang, 'short'),
      monthTitle: (day) => formatMonthYear(day, lang),
      duration: formatDuration,
      locale: lang,
    },
    { light: lightColors, dark: darkColors },
    {
      progressHabitId,
      sessions: study ? sessions : [],
      weekStart,
      scheme,
      ...(money ? { moneyOn } : {}),
    },
  );
}
