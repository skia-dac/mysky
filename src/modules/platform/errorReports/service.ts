import type { SupabaseClient } from '@supabase/supabase-js';
import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { z } from 'zod';

import { newId, nowIso } from '@/shared/db';
import { setErrorSink } from '@/shared/logger';

import { addReport, buildReport, errorReportSchema, isExpected, type ErrorReport } from './domain';

/**
 * Journal des erreurs, dans un petit fichier privé et non dans la base : l'écriture est synchrone
 * (elle aboutit même quand l'app plante) et marche si la base ne s'ouvre pas.
 * Le fichier EST le consentement : il n'existe que si l'utilisateur a activé les rapports ; sans
 * lui, rien n'est gardé ni envoyé. Il est hors sauvegarde et hors synchronisation.
 */
export const ERROR_REPORTS_FILE = 'error-reports.json';

const journalSchema = z.object({
  /** Identifiant aléatoire créé à l'activation, effacé à la désactivation : limite les envois. */
  ref: z.string(),
  reports: z.array(errorReportSchema),
});
type Journal = z.infer<typeof journalSchema>;

const file = () => new File(Paths.document, ERROR_REPORTS_FILE);

function read(): Journal | null {
  const f = file();
  if (!f.exists) return null;
  try {
    return journalSchema.parse(JSON.parse(f.textSync()));
  } catch {
    // Fichier abîmé : le consentement reste, le contenu est perdu.
    return { ref: newId(), reports: [] };
  }
}

function save(journal: Journal): void {
  file().write(JSON.stringify(journal));
}

export function errorReportsEnabled(): boolean {
  try {
    return file().exists;
  } catch {
    return false;
  }
}

/** Désactiver efface aussi les rapports pas encore envoyés. */
export function setErrorReportsEnabled(on: boolean): void {
  const f = file();
  if (on && !f.exists) {
    try {
      f.create();
      save({ ref: newId(), reports: [] });
    } catch (e) {
      // Pas de fichier à moitié créé : il vaudrait consentement alors que l'activation a échoué.
      if (f.exists) f.delete();
      throw e;
    }
  } else if (!on && f.exists) f.delete();
}

/** Garde une erreur si l'utilisateur l'a accepté. Ne lève jamais (appelée pendant un plantage). */
export function recordError(error: unknown, place: unknown, fatal: boolean): void {
  try {
    if (!fatal && isExpected(error)) return;
    const journal = read();
    if (!journal) return;
    const report = buildReport(error, place, fatal, {
      id: newId(),
      appVersion: Constants.expoConfig?.version ?? '?',
      os: `${Platform.OS} ${String(Platform.Version)}`,
      at: nowIso(),
    });
    save({ ...journal, reports: addReport(journal.reports, report) });
  } catch {
    // Un rapport perdu ne doit jamais aggraver la panne.
  }
}

/** Envoie les rapports en attente. Un échec les garde pour la prochaine fois. */
export async function sendErrorReports(client: SupabaseClient): Promise<number> {
  const journal = read();
  if (!journal || journal.reports.length === 0) return 0;
  const { error } = await client.rpc('mysky_report_errors', {
    p: { ref: journal.ref, reports: journal.reports.map(payload) },
  });
  if (error) return 0;
  // Relu : une erreur a pu arriver pendant l'envoi, ou l'utilisateur tout désactiver.
  const sent = new Set(journal.reports.map((r) => r.id));
  const now = read();
  if (now) save({ ...now, reports: now.reports.filter((r) => !sent.has(r.id)) });
  return sent.size;
}

function payload(r: ErrorReport) {
  const { appVersion, at, ...rest } = r;
  return { ...rest, app_version: appVersion, happened_at: at };
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;
type ErrorUtilsLike = {
  getGlobalHandler(): GlobalHandler;
  setGlobalHandler(handler: GlobalHandler): void;
};

/** À appeler une fois, avant le premier écran. Le comportement d'origine de React Native est gardé. */
export function installErrorReporting(): void {
  setErrorSink((error, place) => recordError(error, place, false));
  const utils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (!utils) return;
  const previous = utils.getGlobalHandler();
  utils.setGlobalHandler((error, isFatal) => {
    recordError(error, 'global', isFatal === true);
    previous(error, isFatal);
  });
}
