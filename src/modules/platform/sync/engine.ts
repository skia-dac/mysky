import { getSyncCursor, setLastSyncAt, setSyncCursor } from '@/modules/identity';
import {
  logForeignKeyOrphans,
  newId,
  notifyChange,
  nowIso,
  SYNCED_TABLES,
  type Db,
  type SqlValue,
} from '@/shared/db';
import { logger } from '@/shared/logger';

import { deleteLocalFile } from '../files/attachments';
import { healthRemote, heldTables } from './healthSync';
import { finishRefill, prepareRefill } from './refill';

/** Colonnes qui désignent un fichier sur le téléphone : effacé quand la ligne arrive supprimée. */
const FILE_COLUMNS: Partial<Record<string, string>> = {
  attachments: 'local_path',
  profiles: 'photo_path',
  habit_checkpoints: 'photo_path',
};

/**
 * Moteur de synchronisation (architecture §7) :
 * 1. envoi : la file `sync_outbox` (toutes les écritures faites sur le téléphone) est envoyée,
 *    regroupée par élément, avec le numéro de version connu ;
 * 2. réception : les lignes modifiées sur le serveur depuis le dernier curseur sont appliquées,
 *    sauf celles qui ont des modifications locales pas encore envoyées ;
 * 3. conflit (l'élément a changé ailleurs) : des champs différents sont fusionnés. Pour un même
 *    champ, la modification la plus récente gagne et l'autre version est gardée dans
 *    `sync_conflicts` : rien n'est perdu en silence.
 */

export type SyncedTable = (typeof SYNCED_TABLES)[number];
type Row = Record<string, SqlValue>;

export type Mutation = {
  mutation_id: string;
  entity: SyncedTable;
  entity_id: string;
  operation: 'create' | 'update' | 'delete';
  base_version: number | null;
  payload: Row;
};

export type PushResult =
  | { mutation_id: string; status: 'applied'; version: number }
  | { mutation_id: string; status: 'missing' }
  | { mutation_id: string; status: 'rejected'; reason: string }
  /** Table ou colonne inconnue du serveur (il est plus ancien que l'app) : à renvoyer plus tard. */
  | { mutation_id: string; status: 'unsupported'; error: string }
  | {
      mutation_id: string;
      status: 'conflict';
      server: Record<string, unknown>;
      /** Heure du serveur, au format de `updated_at`. */
      server_now?: string | undefined;
    };

/**
 * Position de lecture : `since` = dernier `server_updated_at` appliqué ; `afterId` = id de la dernière
 * ligne de la page précédente dans la même passe (page suivante), absent pour reprendre depuis le curseur
 * enregistré (avec une marge de relecture, voir remote.ts).
 */
export type PullCursor = { since: string; afterId: string | null };

/** Ce que le moteur attend du serveur (Supabase en vrai, un faux serveur dans les tests). */
export interface RemoteApi {
  push(mutations: Mutation[]): Promise<PushResult[]>;
  /**
   * Lignes modifiées après le curseur, triées par (`server_updated_at`, `id`) ; null si le serveur
   * n'a pas (encore) cette table.
   */
  pull(
    table: SyncedTable,
    cursor: PullCursor | null,
    limit: number,
  ): Promise<Record<string, unknown>[] | null>;
}

export type SyncReport = {
  pushed: number;
  pulled: number;
  conflicts: number;
  skipped: number;
  /** Modifications refusées par le serveur (données invalides) : gardées dans `sync_conflicts`. */
  rejected: number;
  /** Modifications que le serveur ne sait pas encore ranger : elles restent dans la file. */
  unsupported: number;
};

export type SyncOptions = { pageSize?: number };

const PUSH_BATCH = 100;
/** Réponses appliquées par transaction : court, pour ne pas faire attendre une saisie. */
const APPLY_BATCH = 20;
export const PULL_PAGE = 500;
const MAX_ROUNDS = 4;
const LOCAL_ONLY = new Set(['sync_status']);
const SERVER_ONLY = new Set(['user_id', 'server_updated_at']);

const isSynced = (t: string): t is SyncedTable => (SYNCED_TABLES as readonly string[]).includes(t);

const columnCache = new Map<string, Set<string>>();
async function columnsOf(db: Db, table: SyncedTable): Promise<Set<string>> {
  const cached = columnCache.get(table);
  if (cached) return cached;
  const cols = new Set(
    (await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`, [])).map((c) => c.name),
  );
  columnCache.set(table, cols);
  return cols;
}

type OutboxRow = {
  mutation_id: string;
  entity: string;
  entity_id: string;
  operation: 'create' | 'update' | 'delete';
  payload: string;
  created_at: string;
};

type Group = { entity: SyncedTable; id: string; ids: string[]; mutation: Mutation };

async function localRow(db: Db, table: SyncedTable, id: string): Promise<Row | null> {
  return db.getFirstAsync<Row>(`SELECT * FROM ${table} WHERE id = ?`, [id]);
}

/** Toutes les colonnes métier d'une ligne locale (sans id, version, sync_status). */
function fullPayload(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === 'version' || LOCAL_ONLY.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function parsePayload(text: string): Row {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Row) : {};
  } catch {
    return {};
  }
}

/** Regroupe la file par élément : une seule modification par élément, dans l'ordre d'origine. */
async function buildGroups(db: Db): Promise<Group[]> {
  // Ordre d'insertion, jamais l'heure : l'horloge du téléphone peut reculer.
  const rows = await db.getAllAsync<OutboxRow>(
    'SELECT mutation_id, entity, entity_id, operation, payload, created_at FROM sync_outbox ORDER BY rowid',
    [],
  );
  const groups = new Map<string, { entity: SyncedTable; id: string; rows: OutboxRow[] }>();
  for (const r of rows) {
    if (!isSynced(r.entity)) continue;
    const key = `${r.entity}:${r.entity_id}`;
    const g = groups.get(key) ?? { entity: r.entity, id: r.entity_id, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  const out: Group[] = [];
  for (const g of groups.values()) {
    const row = await localRow(db, g.entity, g.id);
    if (!row) {
      // L'élément n'existe plus sur le téléphone : rien à envoyer.
      await deleteOutbox(
        db,
        g.rows.map((r) => r.mutation_id),
      );
      continue;
    }
    const first = g.rows[0]!;
    const last = g.rows[g.rows.length - 1]!;
    const payload: Row = {};
    for (const r of g.rows) Object.assign(payload, parsePayload(r.payload));
    const status = String(row.sync_status ?? '');
    const operation =
      first.operation === 'create' && status === 'pending_create'
        ? 'create'
        : last.operation === 'delete'
          ? 'delete'
          : 'update';
    out.push({
      entity: g.entity,
      id: g.id,
      ids: g.rows.map((r) => r.mutation_id),
      mutation: {
        mutation_id: last.mutation_id,
        entity: g.entity,
        entity_id: g.id,
        operation,
        base_version: operation === 'create' ? null : Number(row.version ?? 0),
        payload: operation === 'create' ? fullPayload(row) : payload,
      },
    });
  }
  return out;
}

async function deleteOutbox(db: Db, ids: readonly string[]): Promise<void> {
  for (const id of ids) await db.runAsync('DELETE FROM sync_outbox WHERE mutation_id = ?', [id]);
}

async function markSynced(db: Db, g: Group, version: number): Promise<void> {
  await deleteOutbox(db, g.ids);
  const left = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_outbox WHERE entity = ? AND entity_id = ?',
    [g.entity, g.id],
  );
  if ((left?.n ?? 0) === 0)
    await db.runAsync(`UPDATE ${g.entity} SET version = ?, sync_status = 'synced' WHERE id = ?`, [
      version,
      g.id,
    ]);
  else await db.runAsync(`UPDATE ${g.entity} SET version = ? WHERE id = ?`, [version, g.id]);
}

/**
 * Une ligne en `pending_*` sans plus aucune entrée dans la file (modification refusée, ou mise de
 * côté puis ignorée) : on la remet à `synced` pour que la réception puisse de nouveau la mettre à
 * jour. Sa version reste la dernière version du serveur connue (celle sur laquelle elle était basée).
 */
export async function settleIfNothingPending(
  db: Db,
  table: SyncedTable,
  id: string,
): Promise<void> {
  const left = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_outbox WHERE entity = ? AND entity_id = ?',
    [table, id],
  );
  if ((left?.n ?? 0) > 0) return;
  await db.runAsync(
    `UPDATE ${table} SET sync_status = 'synced' WHERE id = ? AND sync_status != 'synced'`,
    [id],
  );
}

async function enqueue(
  db: Db,
  table: SyncedTable,
  id: string,
  operation: 'create' | 'update' | 'delete',
  payload: Row,
  base: Row | null = null,
): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_outbox (mutation_id, entity, entity_id, operation, payload, base_version, created_at, base_payload)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      table,
      id,
      operation,
      JSON.stringify(payload),
      null,
      nowIso(),
      base ? JSON.stringify(base) : null,
    ],
  );
}

/**
 * Exceptions de cours : une seule ligne vivante par (série, date) (index unique, migration 16).
 * Deux appareils hors ligne ont pu en créer chacun une : la ligne au plus petit id est gardée
 * partout (règle identique sur chaque appareil), l'autre est supprimée logiquement via la file,
 * pour que le serveur l'apprenne aussi. Renvoie la ligne à écrire, et l'id à marquer supprimé.
 */
async function resolveExceptionDuplicate(
  db: Db,
  server: Record<string, unknown>,
): Promise<{ row: Record<string, unknown>; loser: string | null }> {
  if (server.deleted_at) return { row: server, loser: null };
  const id = String(server.id);
  const dup = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM course_exceptions WHERE series_id = ? AND date = ? AND deleted_at IS NULL AND id != ?',
    [String(server.series_id ?? ''), String(server.date ?? ''), id],
  );
  if (!dup) return { row: server, loser: null };
  const now = nowIso();
  const payload = { deleted_at: now, updated_at: now };
  if (dup.id < id) {
    await enqueue(db, 'course_exceptions', id, 'delete', payload);
    return { row: { ...server, ...payload }, loser: id };
  }
  await db.runAsync(
    `UPDATE course_exceptions SET deleted_at = ?, updated_at = ?, sync_status = 'pending_delete' WHERE id = ?`,
    [now, now, dup.id],
  );
  await enqueue(db, 'course_exceptions', dup.id, 'delete', payload);
  return { row: server, loser: null };
}

/** Écrit une ligne reçue du serveur dans la base du téléphone (sans passer par la file d'envoi). */
async function applyServerRow(
  db: Db,
  table: SyncedTable,
  received: Record<string, unknown>,
): Promise<void> {
  const { row: server, loser } =
    table === 'course_exceptions'
      ? await resolveExceptionDuplicate(db, received)
      : { row: received, loser: null };
  const cols = await columnsOf(db, table);
  const entries = Object.entries(server).filter(
    ([k]) => cols.has(k) && !SERVER_ONLY.has(k) && !LOCAL_ONLY.has(k),
  );
  const names = entries.map(([k]) => k);
  const values = entries.map(([, v]) =>
    v === undefined || v === null
      ? null
      : typeof v === 'boolean'
        ? v
          ? 1
          : 0
        : typeof v === 'object'
          ? JSON.stringify(v)
          : (v as SqlValue),
  );
  const updates = names.filter((n) => n !== 'id').map((n) => `${n} = excluded.${n}`);
  await db.runAsync(
    `INSERT INTO ${table} (${[...names, 'sync_status'].join(', ')}) VALUES (${[...names, 's'].map(() => '?').join(', ')})
     ON CONFLICT(id) DO UPDATE SET ${[...updates, "sync_status = 'synced'"].join(', ')}`,
    [...values, 'synced'],
  );
  if (loser)
    await db.runAsync(`UPDATE ${table} SET sync_status = 'pending_delete' WHERE id = ?`, [loser]);
}

async function recordConflict(
  db: Db,
  table: SyncedTable,
  local: Row,
  server: Record<string, unknown>,
) {
  await db.runAsync(
    `INSERT INTO sync_conflicts (id, entity, entity_id, local_payload, server_payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId(), table, String(local.id), JSON.stringify(local), JSON.stringify(server), nowIso()],
  );
}

/** Effet d'un envoi, compté seulement une fois la transaction validée. */
type PushOutcome = Pick<SyncReport, 'pushed' | 'conflicts' | 'rejected' | 'unsupported'> & {
  retry: boolean;
  changed: string[];
};

/**
 * Applique sur le téléphone la réponse du serveur pour un élément. `txn` : toujours dans une
 * transaction, car vider la file et mettre la ligne à jour doivent réussir ou échouer ensemble.
 */
async function applyPushResult(
  txn: Db,
  g: Group,
  r: PushResult,
  outcome: PushOutcome,
): Promise<void> {
  if (r.status === 'applied') {
    await markSynced(txn, g, r.version);
    outcome.pushed++;
  } else if (r.status === 'missing') {
    // Absent du serveur : on le recrée à partir de la ligne locale complète.
    await txn.runAsync(`UPDATE ${g.entity} SET sync_status = 'pending_create' WHERE id = ?`, [
      g.id,
    ]);
    await rewriteOutbox(txn, g, 'create');
    outcome.retry = true;
  } else if (r.status === 'rejected') {
    // Le serveur refuse cette modification (contrainte violée…) : on la retire de la file pour
    // ne pas bloquer les autres, et on garde la ligne locale de côté avec la raison.
    const local = await localRow(txn, g.entity, g.id);
    if (local) await recordConflict(txn, g.entity, local, { reason: r.reason });
    await deleteOutbox(txn, g.ids);
    // Plus rien à envoyer pour cette ligne : elle redevient « synchronisée » (sur la version
    // du serveur qu'elle connaît), sinon la réception la sauterait pour toujours.
    await settleIfNothingPending(txn, g.entity, g.id);
    logger.warn('sync.rejected', { entity: g.entity, reason: r.reason });
    outcome.changed.push(g.entity);
    outcome.rejected++;
  } else if (r.status === 'unsupported') {
    // Rien ne bouge : la file garde la modification jusqu'à la mise à jour du serveur.
    logger.warn('sync.unsupported', { entity: g.entity, reason: r.error });
    outcome.unsupported++;
  } else {
    const local = await localRow(txn, g.entity, g.id);
    if (!local) return;
    if (await mergeFields(txn, g, local, r.server, r.server_now, outcome)) return;
    const serverUpdated = String(r.server.updated_at ?? '');
    if (editedAt(local, r.server_now) >= serverUpdated) {
      // Notre modification est la plus récente : on la renvoie sur la version du serveur. Une
      // création déjà arrivée (réponse perdue) n'est pas un conflit : c'est la même saisie.
      if (g.mutation.operation !== 'create' && differs(local, r.server)) {
        await recordConflict(txn, g.entity, serverAsRow(r.server), { ...local, ...KEPT_LOCAL });
        outcome.changed.push(g.entity);
        outcome.conflicts++;
      }
      await txn.runAsync(`UPDATE ${g.entity} SET version = ? WHERE id = ?`, [
        Number(r.server.version ?? 0),
        g.id,
      ]);
      await rewriteOutbox(txn, g, 'update');
      outcome.retry = true;
    } else {
      // Celle du serveur est plus récente : elle gagne, la nôtre est gardée de côté.
      await recordConflict(txn, g.entity, local, r.server);
      await deleteOutbox(txn, g.ids);
      await applyServerRow(txn, g.entity, r.server);
      outcome.changed.push(g.entity);
      outcome.conflicts++;
    }
  }
}

const emptyOutcome = (): PushOutcome => ({
  pushed: 0,
  conflicts: 0,
  rejected: 0,
  unsupported: 0,
  retry: false,
  changed: [],
});

/**
 * Applique un petit lot de réponses dans une transaction : si l'app est fermée au milieu, la file
 * reste entière et le lot est renvoyé (le serveur reconnaît les modifications déjà appliquées).
 * Un élément impossible à appliquer (ex. son parent n'est pas encore reçu) est annulé seul : il
 * reste dans la file pour la prochaine synchro, sans bloquer les autres ni la réception.
 */
async function applyPushResults(
  db: Db,
  groups: readonly Group[],
  byId: ReadonlyMap<string, PushResult>,
): Promise<PushOutcome> {
  let total = emptyOutcome();
  await db.withExclusiveTransactionAsync(async (txn) => {
    total = emptyOutcome();
    for (const g of groups) {
      const r = byId.get(g.mutation.mutation_id);
      if (!r) continue;
      const one = emptyOutcome();
      await txn.execAsync('SAVEPOINT push_item');
      try {
        await applyPushResult(txn, g, r, one);
      } catch (e) {
        await txn.execAsync('ROLLBACK TO push_item; RELEASE push_item');
        logger.error(e, { where: 'push.apply' });
        continue;
      }
      await txn.execAsync('RELEASE push_item');
      total.pushed += one.pushed;
      total.conflicts += one.conflicts;
      total.rejected += one.rejected;
      total.unsupported += one.unsupported;
      total.retry ||= one.retry;
      total.changed.push(...one.changed);
    }
  });
  return total;
}

/** Marque un conflit où la version de CE téléphone a gagné (celle mise de côté vient d'ailleurs). */
export const KEPT_LOCAL = { _kept: 'local' } as const;

const norm = (v: unknown) =>
  v === undefined || v === null ? null : typeof v === 'boolean' ? String(Number(v)) : String(v);
const same = (a: unknown, b: unknown) => norm(a) === norm(b);
const TECHNICAL = new Set(['id', 'version', 'sync_status', 'created_at', 'updated_at']);

const differs = (local: Row, server: Record<string, unknown>) =>
  Object.keys(local).some((k) => !TECHNICAL.has(k) && k in server && !same(local[k], server[k]));

/** Écart d'horloge négligé (durée de l'échange, petites différences). */
const CLOCK_TOLERANCE_MS = 5 * 60_000;

/**
 * Heure de la modification locale, à l'heure du serveur : un téléphone dont l'horloge avance (ou
 * retarde) ne doit pas gagner (ou perdre) tous les conflits. Jamais après l'heure du serveur.
 */
function editedAt(local: Row, serverNow: string | undefined): string {
  const at = String(local.updated_at ?? '');
  const now = Date.parse(serverNow ?? '');
  const edited = Date.parse(at);
  if (!serverNow || Number.isNaN(now) || Number.isNaN(edited)) return at;
  const gap = now - Date.now();
  const fixed = Math.abs(gap) > CLOCK_TOLERANCE_MS ? new Date(edited + gap).toISOString() : at;
  return serverNow < fixed ? serverNow : fixed;
}

const serverAsRow = (server: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(server).filter(([k]) => !SERVER_ONLY.has(k))) as Row;

/**
 * Deux téléphones ont modifié le même élément : garde les champs changés de chaque côté. Pour un
 * champ changé des deux côtés, le plus récent gagne et l'autre version va dans `sync_conflicts`.
 * Retourne `false` si la fusion n'est pas possible (création, suppression, ancienne file sans
 * valeurs de départ) : la règle « ligne entière, la plus récente gagne » s'applique alors.
 */
async function mergeFields(
  txn: Db,
  g: Group,
  local: Row,
  server: Record<string, unknown>,
  serverNow: string | undefined,
  outcome: PushOutcome,
): Promise<boolean> {
  if (server.deleted_at || local.deleted_at) return false;
  // Relu ici : une saisie a pu s'ajouter pendant l'échange avec le serveur.
  const rows = await txn.getAllAsync<OutboxRow & { base_payload: string | null }>(
    'SELECT * FROM sync_outbox WHERE entity = ? AND entity_id = ? ORDER BY rowid',
    [g.entity, g.id],
  );
  const base: Row = {};
  const sent = new Map<string, unknown[]>();
  for (const r of rows) {
    if (r.operation !== 'update' || r.base_payload === null) return false;
    const before = parsePayload(r.base_payload);
    for (const [k, v] of Object.entries(parsePayload(r.payload))) {
      if (TECHNICAL.has(k)) continue;
      if (!(k in base)) base[k] = before[k] ?? null;
      sent.set(k, [...(sent.get(k) ?? []), v]);
    }
  }
  const mine = [...sent.keys()].filter((k) => k in local);
  // Changé ailleurs aussi, vers une autre valeur (et pas par un de nos envois, réponse perdue).
  const contested = mine.filter(
    (k) =>
      !same(server[k], base[k]) &&
      !same(server[k], local[k]) &&
      !sent.get(k)!.some((v) => same(v, server[k])),
  );
  const localWins = editedAt(local, serverNow) >= String(server.updated_at ?? '');
  const kept = mine.filter(
    (k) => !same(server[k], local[k]) && (localWins || !contested.includes(k)),
  );
  if (contested.length > 0) {
    if (localWins)
      await recordConflict(txn, g.entity, serverAsRow(server), { ...local, ...KEPT_LOCAL });
    else await recordConflict(txn, g.entity, local, server);
    outcome.conflicts++;
  }
  await deleteOutbox(
    txn,
    rows.map((r) => r.mutation_id),
  );
  await applyServerRow(txn, g.entity, server);
  outcome.changed.push(g.entity);
  if (kept.length === 0) return true;
  const values: Row = Object.fromEntries(kept.map((k) => [k, local[k] ?? null]));
  values.updated_at = nowIso();
  const names = Object.keys(values);
  await txn.runAsync(
    `UPDATE ${g.entity} SET ${names.map((n) => `${n} = ?`).join(', ')}, sync_status = 'pending_update' WHERE id = ?`,
    [...names.map((n) => values[n] ?? null), g.id],
  );
  const serverBase = Object.fromEntries(kept.map((k) => [k, (server[k] ?? null) as SqlValue]));
  await enqueue(txn, g.entity, g.id, 'update', values, serverBase);
  outcome.retry = true;
  return true;
}

async function push(db: Db, remote: RemoteApi, report: SyncReport, changed: Set<string>) {
  // Modifications que ce serveur ne sait pas ranger : une seule tentative par synchronisation.
  const unsupported = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const groups = (await buildGroups(db)).filter((g) => !unsupported.has(`${g.entity}:${g.id}`));
    if (groups.length === 0) return;
    let retry = false;
    for (let i = 0; i < groups.length; i += PUSH_BATCH) {
      const batch = groups.slice(i, i + PUSH_BATCH);
      const results = await remote.push(batch.map((g) => g.mutation));
      const byId = new Map(results.map((r) => [r.mutation_id, r]));
      for (const g of batch)
        if (byId.get(g.mutation.mutation_id)?.status === 'unsupported')
          unsupported.add(`${g.entity}:${g.id}`);
      for (let j = 0; j < batch.length; j += APPLY_BATCH) {
        const outcome = await applyPushResults(db, batch.slice(j, j + APPLY_BATCH), byId);
        report.pushed += outcome.pushed;
        report.conflicts += outcome.conflicts;
        report.rejected += outcome.rejected;
        report.unsupported += outcome.unsupported;
        for (const table of outcome.changed) changed.add(table);
        retry ||= outcome.retry;
      }
    }
    if (!retry) return;
  }
}

/**
 * Répare les lignes bloquées par une ancienne version de l'app, fermée au milieu d'une synchro :
 * marquées « à envoyer » (`pending_*`) alors que la file n'a plus rien pour elles. Sans cela, la
 * réception les saute pour toujours et leur dernière modification n'est jamais envoyée.
 * On remet la ligne complète dans la file ; si le serveur a changé entre-temps, la règle
 * habituelle des conflits s'applique (rien n'est écrasé en silence).
 * @returns le nombre de lignes remises dans la file (0 sur une base saine)
 */
export async function repairStuckRows(db: Db): Promise<number> {
  let repaired = 0;
  await db.withExclusiveTransactionAsync(async (txn) => {
    repaired = 0;
    for (const table of SYNCED_TABLES) {
      const rows = await txn.getAllAsync<Row>(
        `SELECT * FROM ${table} WHERE sync_status != 'synced' AND NOT EXISTS (
           SELECT 1 FROM sync_outbox o WHERE o.entity = ? AND o.entity_id = ${table}.id)`,
        [table],
      );
      for (const row of rows) {
        const operation =
          row.sync_status === 'pending_create' ? 'create' : row.deleted_at ? 'delete' : 'update';
        await enqueue(txn, table, String(row.id), operation, fullPayload(row));
        repaired++;
      }
    }
  });
  if (repaired > 0) logger.warn('sync.repaired', { rows: repaired });
  return repaired;
}

/** Remplace les modifications d'un élément par une seule, avec la ligne locale complète. */
async function rewriteOutbox(db: Db, g: Group, operation: 'create' | 'update'): Promise<void> {
  const local = await localRow(db, g.entity, g.id);
  if (!local) return;
  await deleteOutbox(db, g.ids);
  await db.runAsync(
    `INSERT INTO sync_outbox (mutation_id, entity, entity_id, operation, payload, base_version, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [newId(), g.entity, g.id, operation, JSON.stringify(fullPayload(local)), null, nowIso()],
  );
}

/** Une page : au plus une ligne par id (la dernière reçue gagne), dans l'ordre du serveur. */
function dedupeById(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of rows) byId.set(String(row.id), row);
  return [...byId.values()];
}

async function pull(
  db: Db,
  remote: RemoteApi,
  report: SyncReport,
  changed: Set<string>,
  pageSize: number,
) {
  const refill = await prepareRefill(db);
  for (const table of SYNCED_TABLES) {
    const saved = await getSyncCursor(db, table);
    let cursor: PullCursor | null = saved ? { since: saved, afterId: null } : null;
    for (;;) {
      const page = await remote.pull(table, cursor, pageSize);
      // Table absente d'un serveur plus ancien : son curseur reste, les autres tables continuent.
      if (!page || page.length === 0) break;
      let filesToDelete: string[] = [];
      let pulled = 0;
      let skipped = 0;
      await db.withExclusiveTransactionAsync(async (txn) => {
        // La transaction peut être rejouée (base occupée) : rien ne doit compter deux fois.
        filesToDelete = [];
        pulled = 0;
        skipped = 0;
        // Un enfant peut arriver avant son parent (autre table) : clés étrangères vérifiées à la fin.
        await txn.execAsync('PRAGMA defer_foreign_keys = ON');
        for (const row of dedupeById(page)) {
          const id = String(row.id);
          const local = await txn.getFirstAsync<{ sync_status: string; version: number }>(
            `SELECT sync_status, version FROM ${table} WHERE id = ?`,
            [id],
          );
          if (local && local.sync_status !== 'synced') {
            skipped++;
            continue;
          }
          // Déjà appliquée (relecture avec marge) : même version = même contenu, sauf une colonne
          // que l'ancienne version de l'app ne connaissait pas (voir refill.ts).
          if (local && Number(local.version) === Number(row.version)) {
            const full = refill ? await localRow(txn, table, id) : null;
            if (!full || !differs(full, row)) continue;
          }
          const fileColumn = FILE_COLUMNS[table];
          if (fileColumn && row.deleted_at) {
            const local = await txn.getFirstAsync<Record<string, unknown>>(
              `SELECT ${fileColumn} AS path FROM ${table} WHERE id = ?`,
              [id],
            );
            // Même garde que la synchro des fichiers : jamais un chemin qui remonte.
            if (typeof local?.path === 'string' && local.path && !local.path.includes('..'))
              filesToDelete.push(local.path);
          }
          await applyServerRow(txn, table, row);
          pulled++;
        }
      });
      report.pulled += pulled;
      report.skipped += skipped;
      if (pulled > 0) changed.add(table);
      // Supprimé sur un autre appareil : le fichier n'a plus de raison de rester ici.
      for (const path of filesToDelete) {
        try {
          deleteLocalFile(path);
        } catch (e) {
          logger.error(e, { where: 'pull.deleteLocalFile' });
        }
      }
      const last = page[page.length - 1]!;
      cursor = { since: String(last.server_updated_at), afterId: String(last.id) };
      await setSyncCursor(db, table, cursor.since);
      if (page.length < pageSize) break;
    }
  }
  if (refill) await finishRefill(db);
}

/** Une synchronisation complète : réparation des lignes bloquées, envoi, puis réception. */
export async function syncOnce(
  db: Db,
  server: RemoteApi,
  options: SyncOptions = {},
): Promise<SyncReport> {
  // Humeur et poids : seulement avec l'accord séparé (voir healthSync.ts).
  const remote = await healthRemote(db, server);
  const report: SyncReport = {
    pushed: 0,
    pulled: 0,
    conflicts: 0,
    skipped: 0,
    rejected: 0,
    unsupported: 0,
  };
  const changed = new Set<string>();
  try {
    // Au lancement comme aux suivantes : rapide, et sans effet sur une base saine.
    await repairStuckRows(db);
    // Une modification rejetée n'empêche pas la réception : le pull suit toujours le push.
    await push(db, remote, report, changed);
    await pull(db, remote, report, changed, options.pageSize ?? PULL_PAGE);
    if (report.pulled > 0) await logForeignKeyOrphans(db, 'pull');
    await setLastSyncAt(db, nowIso());
  } finally {
    if (changed.size > 0) notifyChange([...changed, 'sync_conflicts']);
  }
  return report;
}

/** Nombre de modifications locales pas encore envoyées (sans celles retenues faute d'accord). */
export async function pendingCount(db: Db): Promise<number> {
  const held = await heldTables(db);
  const r = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(DISTINCT entity || '/' || entity_id) AS n FROM sync_outbox
      WHERE entity NOT IN (${held.map(() => '?').join(', ')})`,
    [...held],
  );
  return r?.n ?? 0;
}

/** Ids des conflits encore à régler (pour repérer les nouveaux, pas seulement leur nombre). */
export async function conflictIds(db: Db): Promise<string[]> {
  const rows = await db.getAllAsync<{ id: string }>(
    'SELECT id FROM sync_conflicts WHERE resolved_at IS NULL',
    [],
  );
  return rows.map((r) => r.id);
}

export async function conflictCount(db: Db): Promise<number> {
  const r = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL',
    [],
  );
  return r?.n ?? 0;
}
