import { z } from 'zod';

/**
 * Rapports d'erreur : règles pures (pas d'Expo ici).
 * Un rapport dit OÙ l'app a échoué, jamais avec quelles données : le message de l'erreur n'est
 * ni gardé ni envoyé, car il peut contenir un texte de l'utilisateur.
 */
export const MAX_REPORTS = 20;
const MAX_FRAMES = 15;
const NAME = /^[A-Za-z][A-Za-z0-9_.]{0,59}$/;
const PLACE = /^[A-Za-z][A-Za-z0-9_.:-]{0,59}$/;
/** « at fonction (chemin/fichier.js:12:34) » : on garde fonction, nom du fichier et position. */
const FRAME =
  /^\s*at (?:async )?(?:([\w$.<>?]{1,80}) )?\(?(?:address at )?(?:[^\s()]*[\\/])?([\w.-]{1,60}\.(?:bundle|jsbundle|hbc|js|jsx|ts|tsx)):(\d{1,9}):(\d{1,9})\)?\s*$/;

export const errorReportSchema = z.object({
  id: z.string(),
  name: z.string().regex(NAME),
  place: z.string().regex(PLACE).nullable(),
  fatal: z.boolean(),
  stack: z.string().max(2500),
  appVersion: z.string(),
  os: z.string(),
  at: z.string(),
});
export type ErrorReport = z.infer<typeof errorReportSchema>;

/** Positions dans le code seulement : le message (même sur plusieurs lignes) est retiré. */
export function cleanStack(error: Error): string {
  let text = error.stack ?? '';
  const at = error.message ? text.indexOf(error.message) : -1;
  if (at >= 0) text = text.slice(at + error.message.length);
  const frames: string[] = [];
  for (const line of text.split('\n')) {
    const m = FRAME.exec(line);
    if (!m) continue;
    frames.push(`${m[1] ?? '?'} ${m[2]}:${m[3]}:${m[4]}`);
    if (frames.length === MAX_FRAMES) break;
  }
  return frames.join('\n');
}

/** Hors ligne, saisie refusée… : situations normales, pas des pannes. */
const EXPECTED_CODES = new Set(['network', 'validation', 'notFound']);

export function isExpected(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && EXPECTED_CODES.has(code);
}

export type ReportContext = Pick<ErrorReport, 'id' | 'appVersion' | 'os' | 'at'>;

export function buildReport(
  error: unknown,
  place: unknown,
  fatal: boolean,
  context: ReportContext,
): ErrorReport {
  const e = error instanceof Error ? error : null;
  // AppError enveloppe la vraie panne : c'est son type et sa position qui aident à corriger.
  const cause = e?.cause instanceof Error ? e.cause : null;
  const name = e && cause ? `${e.name}.${cause.name}` : e?.name;
  return {
    ...context,
    name: name && NAME.test(name) ? name : 'Error',
    place: typeof place === 'string' && PLACE.test(place) ? place : null,
    fatal,
    stack: (cause && cleanStack(cause)) || (e ? cleanStack(e) : ''),
  };
}

/** Ajoute un rapport : la même erreur au même endroit n'est gardée qu'une fois ; 20 au plus. */
export function addReport(list: readonly ErrorReport[], report: ErrorReport): ErrorReport[] {
  const same = (r: ErrorReport) =>
    r.name === report.name &&
    r.place === report.place &&
    r.stack === report.stack &&
    r.fatal === report.fatal;
  if (list.some(same)) return [...list];
  return [...list, report].slice(-MAX_REPORTS);
}
