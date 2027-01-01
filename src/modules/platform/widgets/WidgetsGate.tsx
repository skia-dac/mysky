import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState } from 'react-native';

import { SYNCED_TABLES, subscribeToChanges, useDb } from '@/shared/db';
import { logger } from '@/shared/logger';
import { useTheme } from '@/shared/theme';

import { loadWidgetTimeline } from './load';
import { anyWidgetInstalled, syncWidgets } from './sync';

/** Après un changement, on attend un peu : une saisie en entraîne souvent d'autres. */
const AFTER_CHANGE_MS = 2000;
/** Ce que les widgets ne montrent pas : ces changements ne relancent rien. */
const NOT_SHOWN = new Set<string>([
  'profiles',
  'notes',
  'note_categories',
  'attachments',
  'work_subtasks',
  'habit_checkpoints',
  'mood_logs',
]);
const SHOWN = new Set<string>([
  ...SYNCED_TABLES.filter((table) => !NOT_SHOWN.has(table)),
  'app_settings',
]);

/**
 * Composant sans affichage : recalcule les widgets après un changement de données, et au retour de
 * l'app au premier plan. Sans widget sur l'écran d'accueil (Android), rien n'est lu ni calculé.
 */
export function WidgetsGate() {
  const db = useDb();
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const lang = i18n.language;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = async () => {
      if (!(await anyWidgetInstalled())) return;
      await syncWidgets(await loadWidgetTimeline(db, scheme));
    };
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        refresh().catch((e: unknown) => logger.error(e, { where: 'WidgetsGate' }));
      }, AFTER_CHANGE_MS);
    };
    soon();
    const unsubscribe = subscribeToChanges((tables) => {
      for (const table of tables) if (SHOWN.has(table)) return soon();
    });
    const app = AppState.addEventListener('change', (s) => s === 'active' && soon());
    return () => {
      unsubscribe();
      app.remove();
      if (timer) clearTimeout(timer);
    };
  }, [db, scheme, lang]);

  return null;
}
