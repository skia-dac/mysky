import { useEffect } from 'react';
import { AppState } from 'react-native';

import { getSupabase } from '@/modules/identity';

import { sendErrorReports } from './service';

const START_DELAY_MS = 5000;

/** Sans affichage : envoie les rapports en attente (si activés) au lancement et au retour de l'app. */
export function ErrorReportsGate() {
  useEffect(() => {
    const client = getSupabase();
    if (!client) return;
    // Un échec d'envoi n'est pas journalisé : il créerait lui-même un rapport.
    const run = () => void sendErrorReports(client).catch(() => undefined);
    const timer = setTimeout(run, START_DELAY_MS);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && run());
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, []);
  return null;
}
