/**
 * Point unique pour les journaux (logs).
 *
 * Règles :
 * - ne jamais y mettre de données personnelles (contenu des notes, emails, mots de passe…) ;
 * - en production, rien n'est affiché dans la console ; les erreurs passent par `setErrorSink`
 *   (rapports d'erreur, seulement si l'utilisateur les a activés : platform/errorReports).
 */
type Context = Record<string, string | number | boolean | undefined>;

type ErrorSink = (error: unknown, place: unknown) => void;
let sink: ErrorSink | null = null;

export function setErrorSink(next: ErrorSink | null): void {
  sink = next;
}

export const logger = {
  warn(message: string, context?: Context): void {
    if (__DEV__) console.warn(`[MySky] ${message}`, context ?? '');
  },
  error(error: unknown, context?: Context): void {
    if (__DEV__) console.error('[MySky]', error, context ?? '');
    sink?.(error, context?.where);
  },
};
