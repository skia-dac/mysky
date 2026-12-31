import type { SupabaseClient } from '@supabase/supabase-js';

import { healthSyncChoice } from '@/modules/identity';
import {
  newId,
  notifyChange,
  nowIso,
  readAppSetting,
  settingTable,
  writeAppSetting,
  type Db,
  type SqlValue,
} from '@/shared/db';
import { AppError } from '@/shared/errors';

import type { Mutation, PushResult, RemoteApi, SyncedTable } from './engine';

/**
 * Humeur, énergie, poids : envoyés au compte SEULEMENT avec un accord séparé (`health_sync` dans les
 * métadonnées du compte, éteint par défaut). Le moteur ne connaît pas cette règle : `healthRemote`
 * se place entre lui et le serveur.
 * - Éteint : rien ne part, rien de reçu n'écrase le téléphone.
 * - Rallumé : tout ce que le téléphone a est remis dans la file.
 * - Accord retiré : les valeurs sont vidées sur le serveur, jamais sur les téléphones.
 */

/** Tables entièrement « santé » : leurs modifications attendent dans la file. */
const HELD_TABLES: readonly SyncedTable[] = ['mood_logs'];
/** Colonnes « santé » d'une table par ailleurs synchronisée (la note parle du corps, comme le poids). */
const HEALTH_COLUMNS: Partial<Record<SyncedTable, readonly string[]>> = {
  habit_checkpoints: ['weight_kg', 'note'],
};
const CHECKPOINTS: SyncedTable = 'habit_checkpoints';
const CHECKPOINT_COLUMNS = HEALTH_COLUMNS[CHECKPOINTS]!;

/** Copie sur le téléphone du choix du compte ; `clear` : le serveur reste à vider. */
export const HEALTH_SYNC_SETTING = 'health_sync';
type State = { on: boolean; clear: boolean };

type Row = Record<string, unknown>;

async function readState(db: Db): Promise<State | null> {
  const v = (await readAppSetting(db, HEALTH_SYNC_SETTING)) as Partial<State> | null | undefined;
  return v && typeof v === 'object' ? { on: v.on === true, clear: v.clear === true } : null;
}

/** Dans le doute (choix jamais lu), non : rien ne part. */
export async function isHealthSyncOn(db: Db): Promise<boolean> {
  return (await readState(db))?.on === true;
}

/** L'accord est retiré mais le serveur n'est pas encore vidé (sera refait à la prochaine synchro). */
export async function healthRemovalPending(db: Db): Promise<boolean> {
  return (await readState(db))?.clear === true;
}

/** Tables dont la file est retenue volontairement : pas « en attente d'envoi ». */
export async function heldTables(db: Db): Promise<readonly SyncedTable[]> {
  return (await isHealthSyncOn(db)) ? [] : HELD_TABLES;
}

/** Éléments qui n'existent que sur ce téléphone parce que l'accord n'est pas donné. */
export async function healthOnlyHereCount(db: Db): Promise<number> {
  if (await isHealthSyncOn(db)) return 0;
  const r = await db.getFirstAsync<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM mood_logs WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM habit_checkpoints
              WHERE deleted_at IS NULL AND (weight_kg IS NOT NULL OR note IS NOT NULL)) AS n`,
    [],
  );
  return r?.n ?? 0;
}

const withoutKeys = <T extends Row>(row: T, keys: readonly string[]): T =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k))) as T;

/** Ligne d'humeur vidée sur le serveur après un retrait : à ne jamais prendre pour une suppression. */
const isBlankMood = (table: SyncedTable, row: Row) => table === 'mood_logs' && row.date === '';

const localRow = (db: Db, table: SyncedTable, id: unknown) =>
  db.getFirstAsync<Record<string, SqlValue>>(`SELECT * FROM ${table} WHERE id = ?`, [String(id)]);

/** Le serveur vu par le moteur, selon l'accord. Toute synchronisation passe par ici. */
export async function healthRemote(db: Db, remote: RemoteApi): Promise<RemoteApi> {
  const on = await isHealthSyncOn(db);

  /** Remplace les valeurs « santé » d'une ligne reçue par celles du téléphone quand il doit les garder. */
  const keepLocal = async (table: SyncedTable, row: Row): Promise<Row> => {
    const cols = HEALTH_COLUMNS[table];
    if (!cols) return row;
    const local = await localRow(db, table, row.id);
    if (on) {
      // Vidée par un retrait en cours sur un autre téléphone : `updated_at` n'a alors pas bougé.
      const blanked =
        local?.updated_at === row.updated_at && cols.every((c) => (row[c] ?? null) === null);
      if (!blanked) return row;
    }
    const out = withoutKeys(row, cols);
    if (local) for (const c of cols) out[c] = local[c] ?? null;
    return out;
  };

  return {
    async push(mutations) {
      // Une modification sans réponse reste dans la file : c'est ce qui retient l'humeur.
      const sent = on
        ? mutations
        : mutations
            .filter((m) => !HELD_TABLES.includes(m.entity))
            .map((m) => ({
              ...m,
              payload: withoutKeys(m.payload, HEALTH_COLUMNS[m.entity] ?? []),
            }));
      if (sent.length === 0) return [];
      const byId = new Map(sent.map((m) => [m.mutation_id, m]));
      const out: PushResult[] = [];
      const again: Mutation[] = [];
      for (const r of await remote.push(sent)) {
        const m = byId.get(r.mutation_id);
        if (r.status !== 'conflict' || !m) out.push(r);
        else if (!isBlankMood(m.entity, r.server))
          out.push({ ...r, server: await keepLocal(m.entity, r.server) });
        else {
          // Accord redonné : la ligne vidée du serveur reprend les valeurs du téléphone.
          const local = await localRow(db, m.entity, m.entity_id);
          const version = Number(r.server.version ?? 0);
          if (!local || local.deleted_at)
            out.push({ mutation_id: m.mutation_id, status: 'applied', version });
          else
            again.push({
              ...m,
              operation: 'update',
              base_version: version,
              payload: withoutKeys(local, ['version', 'sync_status']),
            });
        }
      }
      if (again.length > 0)
        out.push(...(await remote.push(again)).filter((r) => r.status === 'applied'));
      return out;
    },

    async pull(table, cursor, limit) {
      if (!on && HELD_TABLES.includes(table)) return [];
      const rows = await remote.pull(table, cursor, limit);
      if (!rows) return null;
      const out: Row[] = [];
      for (const row of rows) {
        // Jamais retirée de la page (le curseur en dépend) : même version = le moteur l'ignore.
        const local = isBlankMood(table, row) ? await localRow(db, table, row.id) : null;
        out.push(local ? { ...row, version: local.version } : await keepLocal(table, row));
      }
      return out;
    },
  };
}

async function requeue(txn: Db, table: SyncedTable, where: string, columns: readonly string[]) {
  const rows = await txn.getAllAsync<Record<string, SqlValue>>(
    `SELECT * FROM ${table} WHERE deleted_at IS NULL AND sync_status != 'pending_create' AND ${where}`,
    [],
  );
  for (const row of rows) {
    // `updated_at` inchangé : ce n'est pas une nouvelle modification.
    const payload = Object.fromEntries([...columns, 'updated_at'].map((c) => [c, row[c] ?? null]));
    const base = Object.fromEntries(columns.map((c) => [c, null]));
    await txn.runAsync(
      `INSERT INTO sync_outbox (mutation_id, entity, entity_id, operation, payload, base_version, created_at, base_payload)
       VALUES (?, ?, ?, 'update', ?, NULL, ?, ?)`,
      [newId(), table, row.id!, JSON.stringify(payload), nowIso(), JSON.stringify(base)],
    );
    await txn.runAsync(`UPDATE ${table} SET sync_status = 'pending_update' WHERE id = ?`, [
      row.id!,
    ]);
  }
}

/** Applique sur ce téléphone le choix du compte (`undefined` : jamais demandé, donc non). */
export async function applyHealthChoice(db: Db, choice: boolean | undefined): Promise<void> {
  const before = await readState(db);
  const on = choice === true;
  if (before && before.on === on) return;
  // Refus explicite vu pour la première fois ici : le téléphone qui a retiré l'accord a pu être
  // perdu avant d'avoir vidé le serveur, celui-ci s'en charge.
  const next: State = { on, clear: !on && (choice === false || before?.on === true) };
  await db.withExclusiveTransactionAsync(async (txn) => {
    if (on) {
      await requeue(txn, 'mood_logs', "date != ''", ['date', 'mood', 'energy', 'note']);
      await requeue(
        txn,
        CHECKPOINTS,
        '(weight_kg IS NOT NULL OR note IS NOT NULL)',
        CHECKPOINT_COLUMNS,
      );
    }
    await writeAppSetting(txn, HEALTH_SYNC_SETTING, next, true);
  });
  notifyChange(['app_settings', settingTable(HEALTH_SYNC_SETTING), 'sync_outbox']);
}

/**
 * Avant chaque synchronisation : relit le choix sur le serveur (la session du téléphone peut avoir
 * une heure de retard sur un retrait fait ailleurs). Illisible : on ne synchronise pas.
 */
export async function followHealthChoice(db: Db, client: SupabaseClient): Promise<void> {
  const { data, error } = await client.auth.getUser();
  if (error) {
    const offline = error.name === 'AuthRetryableFetchError' || error.status === 0;
    throw new AppError(offline ? 'network' : 'unknown', 'healthChoice', { cause: error });
  }
  await applyHealthChoice(db, healthSyncChoice(data.user?.user_metadata));
}

const PAGE = 500;
const BATCH = 100;
const MAX_ROUNDS = 3;

/** Lignes du serveur qui ont encore une valeur « santé ». */
async function filledRows(remote: RemoteApi, table: SyncedTable): Promise<Row[]> {
  const cols = HEALTH_COLUMNS[table];
  const out: Row[] = [];
  let cursor: Parameters<RemoteApi['pull']>[1] = null;
  for (;;) {
    const page = await remote.pull(table, cursor, PAGE);
    if (!page) return out;
    out.push(
      ...page.filter((r) =>
        cols ? cols.some((c) => (r[c] ?? null) !== null) : !isBlankMood(table, r),
      ),
    );
    if (page.length < PAGE) return out;
    const last = page[page.length - 1]!;
    cursor = { since: String(last.server_updated_at), afterId: String(last.id) };
  }
}

function blankPayload(table: SyncedTable, row: Row): Record<string, SqlValue> {
  const cols = HEALTH_COLUMNS[table];
  if (cols) return Object.fromEntries(cols.map((c) => [c, null]));
  const deleted_at = typeof row.deleted_at === 'string' ? row.deleted_at : nowIso();
  return { date: '', mood: 0, energy: 0, note: null, deleted_at };
}

/**
 * Accord retiré : vide humeur et poids sur le serveur. Les téléphones n'ont pas le droit d'effacer
 * une ligne du serveur : les valeurs sont remplacées par du vide. Repris à la synchro suivante tant
 * que tout n'est pas vidé.
 */
export async function finishHealthRemoval(db: Db, remote: RemoteApi): Promise<void> {
  if (!(await healthRemovalPending(db))) return;
  for (const table of [...HELD_TABLES, CHECKPOINTS]) {
    for (let round = 0; ; round++) {
      const rows = await filledRows(remote, table);
      if (rows.length === 0) break;
      if (round === MAX_ROUNDS) throw new AppError('unknown', 'healthRemoval');
      const mutations = rows.map<Mutation>((r) => ({
        mutation_id: newId(),
        entity: table,
        entity_id: String(r.id),
        operation: 'update',
        base_version: Number(r.version ?? 0),
        payload: blankPayload(table, r),
      }));
      for (let i = 0; i < mutations.length; i += BATCH)
        await remote.push(mutations.slice(i, i + BATCH));
    }
  }
  // Accord redonné pendant le vidage : ne pas écraser ce nouveau choix.
  const now = await readState(db);
  if (now && !now.on) await writeAppSetting(db, HEALTH_SYNC_SETTING, { on: false, clear: false });
}
