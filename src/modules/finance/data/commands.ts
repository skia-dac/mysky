import { addDaysIso, toIsoDate, type IsoDate } from '@/shared/dates';
import { write, type Db, type EntityWriter, type Values } from '@/shared/db';
import { AppError } from '@/shared/errors';
import { parseInput, ValidationError } from '@/shared/validation';

import {
  categoryInputSchema,
  TONTINE_EXPENSE,
  TONTINE_INCOME,
  type CategoryInput,
} from '../domain/category';
import { goalInputSchema, type GoalInput } from '../domain/goal';
import { loanInputSchema, type LoanInput } from '../domain/loan';
import { recurringInputSchema, type RecurringInput } from '../domain/recurring';
import { transactionInputSchema, type TransactionInput } from '../domain/transaction';
import { toRecurring, type RecurringRow } from './rows';

const ALIVE = 'deleted_at IS NULL';

// ---- Opérations ----
function transactionValues(input: TransactionInput): Values {
  const v = parseInput(transactionInputSchema, input);
  return {
    kind: v.kind,
    amount_minor: v.amountMinor,
    currency: v.currency,
    category_id: v.categoryId,
    date: v.date,
    note: v.note,
    recurring_id: v.recurringId,
    occurrence_date: v.occurrenceDate,
    goal_id: v.goalId,
    loan_id: v.loanId,
  };
}

/**
 * Un remboursement (`lend_back` / `borrow_back`) ne peut pas dépasser le reste dû du prêt
 * (`exceptId` = l'opération en cours de modification, non comptée).
 */
async function assertRepaymentFits(w: EntityWriter, values: Values, exceptId: string | null) {
  const kind = values.kind;
  if ((kind !== 'lend_back' && kind !== 'borrow_back') || !values.loan_id) return;
  const [out, back] = kind === 'lend_back' ? ['lend', 'lend_back'] : ['borrow', 'borrow_back'];
  const row = await w.db.getFirstAsync<{ outstanding: number | null }>(
    `SELECT SUM(CASE WHEN kind = ? THEN amount_minor WHEN kind = ? THEN -amount_minor ELSE 0 END)
       AS outstanding
     FROM money_transactions WHERE ${ALIVE} AND loan_id = ? AND id != ?`,
    [out, back, values.loan_id, exceptId ?? ''],
  );
  if ((values.amount_minor as number) > (row?.outstanding ?? 0))
    throw new ValidationError({ amountMinor: 'money.repayTooMuch' });
}

type Link = { goal_id: string | null; loan_id: string | null };

/** Ce qui reste sur un objectif ou un prêt, après toutes ses opérations. */
async function linkedNet(w: EntityWriter, column: 'goal_id' | 'loan_id', id: string) {
  const row = await w.db.getFirstAsync<{ net: number | null }>(
    `SELECT SUM(CASE WHEN kind IN ('saving', 'lend', 'borrow') THEN amount_minor
                     WHEN kind IN ('saving_back', 'lend_back', 'borrow_back') THEN -amount_minor
                     ELSE 0 END) AS net
     FROM money_transactions WHERE ${ALIVE} AND ${column} = ?`,
    [id],
  );
  return row?.net ?? 0;
}

/**
 * Fait `change`, puis refuse (rien n'est enregistré) si on aurait alors repris plus que ce qui est
 * mis de côté sur l'objectif, ou plus remboursé que prêté : ce serait de l'argent qui n'existe pas.
 * Un solde déjà négatif (deux téléphones hors ligne) peut toujours être corrigé vers le haut.
 */
async function keepingLinksPositive<T>(
  w: EntityWriter,
  links: readonly (Link | null)[],
  change: () => Promise<T>,
): Promise<T> {
  const goals = [...new Set(links.map((l) => l?.goal_id).filter((id) => !!id))] as string[];
  const loans = [...new Set(links.map((l) => l?.loan_id).filter((id) => !!id))] as string[];
  const before = new Map<string, number>();
  for (const id of goals) before.set(id, await linkedNet(w, 'goal_id', id));
  for (const id of loans) before.set(id, await linkedNet(w, 'loan_id', id));
  const result = await change();
  for (const id of goals) {
    const net = await linkedNet(w, 'goal_id', id);
    if (net < 0 && net < before.get(id)!)
      throw new ValidationError({ amountMinor: 'money.takeBackTooMuch' });
  }
  for (const id of loans) {
    const net = await linkedNet(w, 'loan_id', id);
    if (net < 0 && net < before.get(id)!)
      throw new ValidationError({ amountMinor: 'money.repayTooMuch' });
  }
  return result;
}

const linkOf = (values: Values): Link => ({
  goal_id: values.goal_id as string | null,
  loan_id: values.loan_id as string | null,
});

const savedLink = (w: EntityWriter, id: string) =>
  w.db.getFirstAsync<Link>(
    `SELECT goal_id, loan_id FROM money_transactions WHERE id = ? AND ${ALIVE}`,
    [id],
  );

export async function createTransaction(db: Db, input: TransactionInput): Promise<string> {
  const values = transactionValues(input);
  return write(db, async (w) => {
    await assertRepaymentFits(w, values, null);
    return keepingLinksPositive(w, [linkOf(values)], () => w.insert('money_transactions', values));
  });
}

export async function updateTransaction(db: Db, id: string, input: TransactionInput) {
  const values = transactionValues(input);
  return write(db, async (w) => {
    await assertRepaymentFits(w, values, id);
    await keepingLinksPositive(w, [await savedLink(w, id), linkOf(values)], () =>
      w.update('money_transactions', id, values),
    );
  });
}

export async function deleteTransaction(db: Db, id: string) {
  return write(db, async (w) =>
    keepingLinksPositive(w, [await savedLink(w, id)], () => w.softDelete('money_transactions', id)),
  );
}

// ---- Catégories personnelles ----
export async function createCategory(db: Db, input: CategoryInput): Promise<string> {
  const v = parseInput(categoryInputSchema, input);
  return write(db, async (w) => {
    const last = await w.db.getFirstAsync<{ p: number | null }>(
      `SELECT MAX(position) AS p FROM money_categories WHERE ${ALIVE}`,
      [],
    );
    return w.insert('money_categories', {
      kind: v.kind,
      name: v.name,
      icon: v.icon,
      color_id: v.colorId,
      position: (last?.p ?? -1) + 1,
      archived: 0,
    });
  });
}

export async function updateCategory(db: Db, id: string, input: CategoryInput) {
  const v = parseInput(categoryInputSchema, input);
  return write(db, (w) =>
    w.update('money_categories', id, { name: v.name, icon: v.icon, color_id: v.colorId }),
  );
}

/** Supprimer une catégorie : ses opérations restent, rangées dans « Autre ». */
export async function deleteCategory(db: Db, id: string) {
  return write(db, async (w) => {
    const row = await w.db.getFirstAsync<{ kind: string }>(
      'SELECT kind FROM money_categories WHERE id = ?',
      [id],
    );
    const other = row?.kind === 'income' ? 'other_in' : 'other';
    for (const table of ['money_transactions', 'money_recurring'] as const) {
      const used = await w.db.getAllAsync<{ id: string }>(
        `SELECT id FROM ${table} WHERE ${ALIVE} AND category_id = ?`,
        [id],
      );
      for (const u of used) await w.update(table, u.id, { category_id: other });
    }
    await w.softDelete('money_categories', id);
  });
}

// ---- Charges fixes et tontines ----
function recurringValues(input: RecurringInput): Values {
  const v = parseInput(recurringInputSchema, input);
  return {
    kind: v.kind,
    name: v.name,
    category_id: v.categoryId ?? (v.kind === 'tontine' ? TONTINE_EXPENSE : null),
    amount_minor: v.amountMinor,
    currency: v.currency,
    frequency: v.frequency,
    day_of_month: v.dayOfMonth,
    weekday: v.weekday,
    time: v.time,
    reminders: JSON.stringify([...new Set(v.reminders)].sort((a, b) => b - a)),
    start_date: v.startDate,
    end_date: v.endDate,
    active: v.active ? 1 : 0,
    payout_date: v.kind === 'tontine' ? v.payoutDate : null,
    payout_minor: v.kind === 'tontine' ? v.payoutMinor : null,
    payout_auto: v.payoutAuto ? 1 : 0,
    note: v.note,
  };
}

export async function createRecurring(db: Db, input: RecurringInput): Promise<string> {
  const values = recurringValues(input);
  return write(db, (w) => w.insert('money_recurring', { ...values, payout_recorded: 0 }));
}

/**
 * `samePayout` : la nouvelle date corrige le tour déjà compté (le reporte, s'il est à venir) ; sinon
 * c'est un nouveau tour. Non précisé : une date passée est une correction, une date à venir un
 * nouveau tour.
 */
export async function updateRecurring(
  db: Db,
  id: string,
  input: RecurringInput,
  { samePayout, today = toIsoDate(new Date()) }: { samePayout?: boolean; today?: IsoDate } = {},
) {
  const values = recurringValues(input);
  return write(db, async (w) => {
    const current = await w.db.getFirstAsync<{
      payout_date: string | null;
      payout_recorded: number;
      end_date: string | null;
      start_date: string;
      frequency: string;
    }>(
      `SELECT payout_date, payout_recorded, end_date, start_date, frequency FROM money_recurring WHERE id = ? AND ${ALIVE}`,
      [id],
    );
    if (!current) throw new AppError('notFound');
    let reset: Values = {};
    if (current.payout_date !== values.payout_date) {
      const date = values.payout_date as string | null;
      const received =
        current.payout_recorded === 1 && date && (samePayout ?? date <= today)
          ? await w.db.getFirstAsync<{ id: string }>(
              `SELECT id FROM money_transactions
                WHERE ${ALIVE} AND recurring_id = ? AND kind = 'income' AND occurrence_date = ?`,
              [id, current.payout_date],
            )
          : null;
      if (received && date && date <= today)
        // Même tour, date corrigée : l'entrée change de date, elle n'est pas comptée deux fois.
        await w.update('money_transactions', received.id, { date, occurrence_date: date });
      else {
        // Même tour, reporté : l'argent n'est pas encore là. Il sera compté à sa nouvelle date.
        if (received) await w.softDelete('money_transactions', received.id);
        reset = { payout_recorded: 0 };
      }
    }
    // Date de fin non fournie (`undefined`) : celle déjà enregistrée est gardée ; `null` l'efface.
    const endDate: Values = input.endDate === undefined ? { end_date: current.end_date } : {};
    // Mois ↔ semaine : les échéances déjà payées ne sont pas recalculées avec le nouveau rythme
    // (un loyer payé par mois deviendrait trois semaines impayées). Le rythme part de la suivante.
    let startDate: Values = {};
    if (current.frequency !== values.frequency && current.start_date === values.start_date) {
      const last = await w.db.getFirstAsync<{ d: string | null }>(
        `SELECT MAX(occurrence_date) AS d FROM money_transactions
          WHERE ${ALIVE} AND recurring_id = ? AND kind = 'expense'`,
        [id],
      );
      if (last?.d && last.d >= current.start_date)
        startDate = { start_date: addDaysIso(last.d, 1) };
    }
    await w.update('money_recurring', id, { ...values, ...reset, ...endDate, ...startDate });
  });
}

/** Supprimer une charge fixe : les paiements déjà notés restent (détachés). */
export async function deleteRecurring(db: Db, id: string) {
  return write(db, async (w) => {
    const paid = await w.db.getAllAsync<{ id: string }>(
      `SELECT id FROM money_transactions WHERE ${ALIVE} AND recurring_id = ?`,
      [id],
    );
    for (const p of paid)
      await w.update('money_transactions', p.id, { recurring_id: null, occurrence_date: null });
    await w.softDelete('money_recurring', id);
  });
}

async function recurringRow(w: EntityWriter, id: string) {
  const row = await w.db.getFirstAsync<RecurringRow>(
    `SELECT * FROM money_recurring WHERE id = ? AND ${ALIVE}`,
    [id],
  );
  if (!row) throw new AppError('notFound');
  return toRecurring(row);
}

/**
 * Id de l'opération qui règle une échéance (ou encaisse un tour) : le même sur chaque téléphone,
 * pour que deux appareils qui la notent avant de se synchroniser ne la comptent qu'une fois.
 */
function occurrenceId(recurringId: string, kind: 'expense' | 'income', date: string): string {
  return `${recurringId}:${kind}:${date}`;
}

/** « Payé » : l'échéance devient une dépense du jour choisi (par défaut, la date de l'échéance). */
export async function payDue(
  db: Db,
  recurringId: string,
  occurrenceDate: IsoDate,
  paidOn: IsoDate = occurrenceDate,
  amountMinor?: number,
): Promise<string> {
  return write(db, async (w) => {
    const r = await recurringRow(w, recurringId);
    const existing = await w.db.getFirstAsync<{ id: string }>(
      `SELECT id FROM money_transactions WHERE ${ALIVE} AND recurring_id = ? AND occurrence_date = ? AND kind = 'expense'`,
      [recurringId, occurrenceDate],
    );
    if (existing) return existing.id;
    const values = transactionValues({
      kind: 'expense',
      amountMinor: amountMinor ?? r.amountMinor,
      currency: r.currency,
      categoryId: r.categoryId ?? (r.kind === 'tontine' ? TONTINE_EXPENSE : null),
      date: paidOn,
      note: r.name,
      recurringId: r.id,
      occurrenceDate,
    });
    return w.insertOnce(
      'money_transactions',
      occurrenceId(recurringId, 'expense', occurrenceDate),
      values,
    );
  });
}

/** Annule un « payé » (la dépense correspondante est supprimée). */
export async function unpayDue(db: Db, recurringId: string, occurrenceDate: IsoDate) {
  return write(db, async (w) => {
    const rows = await w.db.getAllAsync<{ id: string }>(
      `SELECT id FROM money_transactions WHERE ${ALIVE} AND recurring_id = ? AND occurrence_date = ? AND kind = 'expense'`,
      [recurringId, occurrenceDate],
    );
    for (const r of rows) await w.softDelete('money_transactions', r.id);
  });
}

/**
 * Tours de tontine arrivés : ajoutés aux entrées (si « compter automatiquement » est activé),
 * une seule fois par tour. Retourne le nombre d'entrées ajoutées.
 */
export async function recordDuePayouts(db: Db, today: IsoDate): Promise<number> {
  const listDue = (from: Db) =>
    from.getAllAsync<RecurringRow>(
      `SELECT * FROM money_recurring WHERE ${ALIVE} AND kind = 'tontine' AND payout_auto = 1
       AND payout_recorded = 0 AND payout_date IS NOT NULL AND payout_date <= ? AND payout_minor > 0`,
      [today],
    );
  // Cas courant (rien à compter) : pas de transaction.
  if ((await listDue(db)).length === 0) return 0;
  return write(db, async (w) => {
    // Relu DANS la transaction : un autre passage a pu les compter entre-temps.
    const due = await listDue(w.db);
    for (const row of due) {
      const r = toRecurring(row);
      const date = r.payoutDate as string;
      await w.insertOnce(
        'money_transactions',
        occurrenceId(r.id, 'income', date),
        transactionValues({
          kind: 'income',
          amountMinor: r.payoutMinor ?? 0,
          currency: r.currency,
          categoryId: TONTINE_INCOME,
          date,
          note: r.name,
          recurringId: r.id,
          occurrenceDate: r.payoutDate,
        }),
      );
      await w.update('money_recurring', r.id, { payout_recorded: 1 });
    }
    return due.length;
  });
}

// ---- Épargne ----
function goalValues(input: GoalInput): Values {
  const v = parseInput(goalInputSchema, input);
  return { name: v.name, target_minor: v.targetMinor, currency: v.currency, deadline: v.deadline };
}

export async function createGoal(db: Db, input: GoalInput): Promise<string> {
  const values = goalValues(input);
  return write(db, (w) => w.insert('money_goals', { ...values, archived: 0 }));
}

export async function updateGoal(db: Db, id: string, input: GoalInput) {
  const values = goalValues(input);
  return write(db, (w) => w.update('money_goals', id, values));
}

export async function setGoalArchived(db: Db, id: string, archived: boolean) {
  return write(db, (w) => w.update('money_goals', id, { archived: archived ? 1 : 0 }));
}

/** Supprimer un objectif : l'argent mis de côté revient dans ce qu'il te reste. */
export async function deleteGoal(db: Db, id: string) {
  return write(db, async (w) => {
    const moves = await w.db.getAllAsync<{ id: string }>(
      `SELECT id FROM money_transactions WHERE ${ALIVE} AND goal_id = ?`,
      [id],
    );
    for (const m of moves) await w.softDelete('money_transactions', m.id);
    await w.softDelete('money_goals', id);
  });
}

// ---- Prêts ----
function loanValues(input: LoanInput): Values {
  const v = parseInput(loanInputSchema, input);
  return { direction: v.direction, person: v.person, due_date: v.dueDate, note: v.note };
}

/** Nouveau prêt : la fiche et le premier mouvement d'argent, dans une seule transaction. */
export async function createLoan(
  db: Db,
  input: LoanInput,
  first: { amountMinor: number; currency: string; date: IsoDate },
): Promise<string> {
  const values = loanValues(input);
  const kind = values.direction === 'lent' ? 'lend' : 'borrow';
  const tx = transactionValues({ kind, ...first });
  return write(db, async (w) => {
    const id = await w.insert('money_loans', { ...values, closed: 0, currency: first.currency });
    await w.insert('money_transactions', { ...tx, loan_id: id, note: values.person as string });
    return id;
  });
}

export async function updateLoan(db: Db, id: string, input: LoanInput) {
  const values = loanValues(input);
  return write(db, (w) => w.update('money_loans', id, values));
}

export async function setLoanClosed(db: Db, id: string, closed: boolean) {
  return write(db, (w) => w.update('money_loans', id, { closed: closed ? 1 : 0 }));
}

export async function deleteLoan(db: Db, id: string) {
  return write(db, async (w) => {
    const moves = await w.db.getAllAsync<{ id: string }>(
      `SELECT id FROM money_transactions WHERE ${ALIVE} AND loan_id = ?`,
      [id],
    );
    for (const m of moves) await w.softDelete('money_transactions', m.id);
    await w.softDelete('money_loans', id);
  });
}
