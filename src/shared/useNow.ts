import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { addDaysIso, atTime, toIsoDate, type IsoDate } from './dates';

/** Heure actuelle, rafraîchie régulièrement (compte à rebours, prochain cours). */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/**
 * Jour affiché : il change à minuit, et au retour de l'app, sans attendre qu'on quitte l'écran.
 * `setTimeout` s'arrête en arrière-plan : d'où la vérification au retour.
 */
export function useToday(): IsoDate {
  const [today, setToday] = useState(() => toIsoDate(new Date()));
  useEffect(() => {
    const check = () => setToday(toIsoDate(new Date()));
    const midnight = atTime(addDaysIso(today, 1), '00:00').getTime() - Date.now();
    const timer = setTimeout(check, Math.max(0, midnight) + 500);
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') check();
    });
    return () => {
      clearTimeout(timer);
      app.remove();
    };
  }, [today]);
  return today;
}
