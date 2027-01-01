import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logger';

import type { Mutation, PullCursor, PushResult, RemoteApi, SyncedTable } from './engine';

/**
 * Marge de relecture : deux écritures concurrentes peuvent devenir visibles dans l'ordre inverse
 * de leur `server_updated_at` ; on relit donc quelques secondes en arrière (l'écriture locale est idempotente).
 */
export const PULL_MARGIN_MS = 10_000;

export function withMargin(since: string): string {
  const t = new Date(since).getTime();
  return Number.isFinite(t) ? new Date(t - PULL_MARGIN_MS).toISOString() : since;
}

/**
 * Version du dialogue avec `mysky_push`. Le serveur refuse (MSK26) une app devenue trop ancienne
 * pour lui parler sans risque ; à augmenter seulement si le sens des échanges change.
 */
export const SYNC_PROTOCOL = 1;

/** Refus de tout l'envoi, que seul l'utilisateur peut débloquer. La file reste entière. */
export const SYNC_BLOCKERS = {
  MSK26: { state: 'updateRequired', messageKey: 'sync.updateRequired' },
  MSK27: { state: 'consentRequired', messageKey: 'sync.consentRequired' },
} as const;
export type SyncBlock = (typeof SYNC_BLOCKERS)[keyof typeof SYNC_BLOCKERS]['state'];

/** Réponses du serveur vérifiées avant usage : une forme inattendue devient une erreur claire. */
const pushResultSchema = z.discriminatedUnion('status', [
  z.object({ mutation_id: z.string(), status: z.literal('applied'), version: z.number() }),
  z.object({ mutation_id: z.string(), status: z.literal('missing') }),
  z.object({ mutation_id: z.string(), status: z.literal('rejected'), reason: z.string() }),
  z.object({
    mutation_id: z.string(),
    status: z.literal('conflict'),
    server: z.record(z.string(), z.unknown()),
    server_now: z.string().optional(),
  }),
  z.object({
    mutation_id: z.string(),
    status: z.literal('unsupported'),
    error: z.string(),
  }),
]);
const pushResponseSchema = z.array(pushResultSchema);
const pullResponseSchema = z.array(z.record(z.string(), z.unknown()));

function parseResponse<T>(schema: z.ZodType<T>, data: unknown, where: string): T {
  const parsed = schema.safeParse(data ?? []);
  if (!parsed.success) throw new AppError('unknown', `${where}: réponse inattendue`);
  return parsed.data;
}

/** Pas de réseau ou délai dépassé : à réessayer plus tard, ce n'est pas une erreur de l'app. */
export function isNetworkError(error: unknown): boolean {
  const m = String((error as { message?: unknown } | null)?.message ?? '').toLowerCase();
  return ['network', 'fetch', 'timeout', 'internet', 'unable to resolve host'].some((w) =>
    m.includes(w),
  );
}

/** La synchronisation a été arrêtée exprès (`withSyncStopped`) : ni une panne, ni « hors ligne ». */
export class SyncStopped extends Error {}

/** PostgREST ou Postgres : la table n'existe pas (encore) sur ce serveur. */
export function isMissingTable(error: { code?: string }): boolean {
  return error.code === 'PGRST205' || error.code === '42P01';
}

function toError(error: { message?: string; code?: string }, where: string): AppError {
  const blocked = SYNC_BLOCKERS[error.code as keyof typeof SYNC_BLOCKERS];
  if (blocked)
    return new AppError('unknown', `${where}: ${error.code}`, {
      cause: error,
      messageKey: blocked.messageKey,
    });
  return isNetworkError(error)
    ? new AppError('network', where, { cause: error })
    : new AppError('unknown', `${where}: ${error.code ?? ''}`, { cause: error });
}

/** Serveur réel : fonction SQL `mysky_push` pour l'envoi, lecture par curseur pour la réception. */
export function supabaseRemote(client: SupabaseClient): RemoteApi {
  return {
    async push(mutations: Mutation[]): Promise<PushResult[]> {
      const { data, error } = await client.rpc('mysky_push', {
        p_mutations: mutations,
        p_protocol: SYNC_PROTOCOL,
      });
      if (error) throw toError(error, 'push');
      return parseResponse<PushResult[]>(pushResponseSchema, data, 'push');
    },
    async pull(table: SyncedTable, cursor: PullCursor | null, limit: number) {
      let q = client
        .from(table)
        .select('*')
        .order('server_updated_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor?.afterId) {
        // Page suivante d'une même passe : strictement après la dernière ligne lue (horodatage puis id),
        // pour ne perdre aucune ligne partageant le même horodatage.
        q = q.or(
          `server_updated_at.gt.${cursor.since},and(server_updated_at.eq.${cursor.since},id.gt.${cursor.afterId})`,
        );
      } else if (cursor) q = q.gte('server_updated_at', withMargin(cursor.since));
      const { data, error } = await q;
      if (error && isMissingTable(error)) {
        logger.warn('sync.missingTable', { table });
        return null;
      }
      if (error) throw toError(error, `pull:${table}`);
      return parseResponse(pullResponseSchema, data, `pull:${table}`);
    },
  };
}
