import { Linking, Platform } from 'react-native';

import { resetScheduledPlan } from './scheduler';

/**
 * Android 12 et plus : sans l'autorisation « Alarmes et rappels », le système peut retarder les
 * rappels. Elle se donne seulement dans les réglages du téléphone.
 */
export const EXACT_ALARM_CHOICE = Platform.OS === 'android' && Number(Platform.Version) >= 31;

export function openExactAlarmSettings(): void {
  // Au retour, les rappels sont tous reprogrammés : ceux déjà posés garderaient l'heure approximative.
  resetScheduledPlan();
  Linking.sendIntent('android.settings.REQUEST_SCHEDULE_EXACT_ALARM').catch(() =>
    Linking.openSettings(),
  );
}
