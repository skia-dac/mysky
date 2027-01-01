import type { Db } from '@/shared/db';

import type { WorkKind } from '../domain/workItem';
import {
  tableOf,
  toPersonalEvent,
  toWorkItem,
  type PersonalEventRow,
  type WorkItemRow,
} from './rows';
import { textMatch } from '@/shared/textSearch';

const ALIVE = 'deleted_at IS NULL';

export async function listWorkItems(db: Db, kind: WorkKind, filter: { subjectId?: string } = {}) {
  const table = tableOf(kind);
  const rows = filter.subjectId
    ? await db.getAllAsync<WorkItemRow>(
        `SELECT * FROM ${table} WHERE ${ALIVE} AND subject_id = ? ORDER BY due_date, due_time`,
        [filter.subjectId],
      )
    : await db.getAllAsync<WorkItemRow>(
        `SELECT * FROM ${table} WHERE ${ALIVE} ORDER BY due_date, due_time`,
        [],
      );
  return rows.map(toWorkItem(kind));
}

export async function getWorkItem(db: Db, kind: WorkKind, id: string) {
  const row = await db.getFirstAsync<WorkItemRow>(
    `SELECT * FROM ${tableOf(kind)} WHERE id = ? AND ${ALIVE}`,
    [id],
  );
  return row ? toWorkItem(kind)(row) : null;
}

/**
 * Un élément dont on ne connaît que l'id (lien sans `kind`) : cherché dans les tâches, puis dans
 * les devoirs. Le type vient de la table où il est trouvé.
 */
export async function findWorkItem(db: Db, id: string) {
  return (await getWorkItem(db, 'task', id)) ?? (await getWorkItem(db, 'assignment', id));
}

/** Avec `kind` connu : lecture directe ; sinon recherche dans les deux tables. */
export async function getWorkItemOfKind(db: Db, kind: string | undefined, id: string) {
  if (kind === 'task' || kind === 'assignment') return getWorkItem(db, kind, id);
  return findWorkItem(db, id);
}

export async function listPersonalEvents(db: Db) {
  const rows = await db.getAllAsync<PersonalEventRow>(
    `SELECT * FROM personal_events WHERE ${ALIVE} ORDER BY date, start_time`,
    [],
  );
  return rows.map(toPersonalEvent);
}

export async function getPersonalEvent(db: Db, id: string) {
  const row = await db.getFirstAsync<PersonalEventRow>(
    `SELECT * FROM personal_events WHERE id = ? AND ${ALIVE}`,
    [id],
  );
  return row ? toPersonalEvent(row) : null;
}

/** Nombre de tâches et devoirs liés à une matière (avant sa suppression). */
export async function countWorkForSubject(db: Db, subjectId: string) {
  const count = async (table: string) =>
    (
      await db.getFirstAsync<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE ${ALIVE} AND subject_id = ?`,
        [subjectId],
      )
    )?.n ?? 0;
  return {
    tasks: await count('tasks'),
    assignments: await count('assignments'),
    revisions: await count('revision_blocks'),
  };
}

export async function searchWorkItems(db: Db, kind: WorkKind, query: string) {
  const match = textMatch(['w.title', 'w.description', 's.name'], query);
  const rows = await db.getAllAsync<WorkItemRow>(
    `SELECT w.* FROM ${tableOf(kind)} w LEFT JOIN subjects s ON s.id = w.subject_id
     WHERE w.deleted_at IS NULL AND ${match.sql}
     ORDER BY w.due_date LIMIT 20`,
    match.params,
  );
  return rows.map(toWorkItem(kind));
}

export async function searchPersonalEvents(db: Db, query: string) {
  const match = textMatch(['title', 'description'], query);
  const rows = await db.getAllAsync<PersonalEventRow>(
    `SELECT * FROM personal_events WHERE ${ALIVE} AND ${match.sql} ORDER BY date LIMIT 20`,
    match.params,
  );
  return rows.map(toPersonalEvent);
}

/**
 * Tâches ou devoirs de l'agenda : tout ce qui reste à faire (même sans date ou très ancien),
 * et les éléments terminés seulement à partir de `from` (échéance ou date de fin). Les vieux
 * éléments terminés, avec ou sans date, ne sont plus relus à chaque modification.
 * (`due_date` NULL ne passe pas `due_date >= ?` : un terminé sans date compte par sa date de fin.)
 */
export async function listWorkItemsSince(db: Db, kind: WorkKind, from: string) {
  const rows = await db.getAllAsync<WorkItemRow>(
    `SELECT * FROM ${tableOf(kind)} WHERE ${ALIVE}
       AND (status <> 'done' OR due_date >= ? OR completed_at >= ?)
     ORDER BY due_date, due_time`,
    [from, from],
  );
  return rows.map(toWorkItem(kind));
}

/** Instants où une tâche ou un devoir a été terminé depuis `from` (série de jours actifs). */
export async function listCompletionTimes(db: Db, from: string): Promise<string[]> {
  const rows = await db.getAllAsync<{ at: string }>(
    `SELECT completed_at AS at FROM tasks WHERE ${ALIVE} AND status = 'done' AND completed_at >= ?
     UNION SELECT completed_at FROM assignments WHERE ${ALIVE} AND status = 'done' AND completed_at >= ?`,
    [from, from],
  );
  return rows.map((r) => r.at);
}

/** Rendez-vous à partir de `from` (agenda : les anciens ne sont pas relus). */
export async function listPersonalEventsSince(db: Db, from: string) {
  const rows = await db.getAllAsync<PersonalEventRow>(
    `SELECT * FROM personal_events WHERE ${ALIVE} AND date >= ? ORDER BY date, start_time`,
    [from],
  );
  return rows.map(toPersonalEvent);
}
