import { z } from 'zod';

import {
  addDaysIso,
  fromIsoDate,
  isoWeekday,
  startOfWeekOn,
  toIsoDate,
  type IsoDate,
} from '@/shared/dates';
import { fieldLimits, MONEY_MAX_MINOR } from '@/shared/fieldLimits';
import { isoDate, optionalId, optionalText, optionalTime, requiredText } from '@/shared/validation';

/**
 * Ce qui revient : une charge fixe (loyer, eau, électricité, internet…) ou une tontine / njangi
 * (cotisation régulière, et le jour où c'est ton tour de recevoir la cagnotte).
 */
export const recurringKinds = ['charge', 'tontine'] as const;
export type RecurringKind = (typeof recurringKinds)[number];
export const frequencies = ['monthly', 'weekly'] as const;
export type Frequency = (typeof frequencies)[number];

/** Rappels proposés, en minutes avant : 10 min, 1 h, 3 h, la veille, 2 jours, 3 jours. */
export const reminderChoices = [10, 60, 180, 1440, 2880, 4320] as const;
export const MAX_REMINDERS = 3;

const amount = z
  .number({ error: 'money.invalidAmount' })
  .int({ error: 'money.invalidAmount' })
  .positive({ error: 'money.invalidAmount' })
  .max(MONEY_MAX_MINOR, { error: 'money.invalidAmount' });

export const recurringInputSchema = z
  .object({
    kind: z.enum(recurringKinds),
    name: requiredText(fieldLimits.name60.max),
    categoryId: optionalId,
    amountMinor: amount,
    currency: z.string().min(3).max(3),
    frequency: z.enum(frequencies),
    /** Mensuel : le jour du mois (31 = le dernier jour des mois plus courts). */
    dayOfMonth: z.number().int().min(1).max(31).default(1),
    /** Hebdomadaire : 1 = lundi … 7 = dimanche. */
    weekday: z.number().int().min(1).max(7).default(6),
    time: optionalTime,
    reminders: z
      .array(z.number().int().min(1).max(10080))
      .max(MAX_REMINDERS, { error: 'money.tooManyReminders' })
      .default([]),
    startDate: isoDate,
    endDate: isoDate.nullish().transform((v) => v ?? null),
    active: z.boolean().default(true),
    /** Tontine : le jour où c'est ton tour, et ce que tu reçois. */
    payoutDate: isoDate.nullish().transform((v) => v ?? null),
    payoutMinor: amount.nullish().transform((v) => v ?? null),
    /** Le tour compte tout seul comme une entrée d'argent le jour venu (modifiable). */
    payoutAuto: z.boolean().default(true),
    note: optionalText(fieldLimits.note200.max),
  })
  .superRefine((r, ctx) => {
    if (r.endDate && r.endDate < r.startDate)
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'validation.untilAfterFrom' });
    if (r.payoutDate && !r.payoutMinor)
      ctx.addIssue({ code: 'custom', path: ['payoutMinor'], message: 'money.invalidAmount' });
  });

export type RecurringInput = z.input<typeof recurringInputSchema>;
export type Recurring = z.output<typeof recurringInputSchema> & {
  id: string;
  /** Le tour de tontine a déjà été ajouté aux entrées. */
  payoutRecorded: boolean;
};

function dayOfMonthIn(year: number, month: number, day: number): IsoDate {
  const last = new Date(year, month + 1, 0).getDate();
  return toIsoDate(new Date(year, month, Math.min(day, last)));
}

/** Les dates où la charge ou la cotisation tombe entre `from` et `to` (inclus). */
export function occurrencesBetween(
  r: Pick<Recurring, 'frequency' | 'dayOfMonth' | 'weekday' | 'startDate' | 'endDate' | 'active'>,
  from: IsoDate,
  to: IsoDate,
): IsoDate[] {
  if (!r.active) return [];
  const start = r.startDate > from ? r.startDate : from;
  const end = r.endDate && r.endDate < to ? r.endDate : to;
  if (start > end) return [];
  const out: IsoDate[] = [];
  if (r.frequency === 'weekly') {
    for (
      let d = addDaysIso(start, (r.weekday - isoWeekday(start) + 7) % 7);
      d <= end;
      d = addDaysIso(d, 7)
    )
      out.push(d);
    return out;
  }
  const s = fromIsoDate(start);
  for (let y = s.getFullYear(), m = s.getMonth(); ; m++) {
    if (m > 11) {
      m = 0;
      y++;
    }
    const d = dayOfMonthIn(y, m, r.dayOfMonth);
    if (d > end) break;
    if (d >= start) out.push(d);
  }
  return out;
}

export type DueItem = {
  recurring: Recurring;
  date: IsoDate;
  amountMinor: number;
  paid: boolean;
  /** Id de l'opération qui a payé cette échéance. */
  transactionId: string | null;
  /** Échéance notée sur ce paiement : différente de `date` si le jour prévu a changé depuis. */
  paidFor: IsoDate | null;
};

/** Marge à lire autour d'une période pour retrouver un paiement dont le jour prévu a changé. */
export const DUE_MATCH_DAYS = 31;

const sameSpan = (r: Pick<Recurring, 'frequency'>, a: IsoDate, b: IsoDate) =>
  r.frequency === 'monthly'
    ? a.slice(0, 7) === b.slice(0, 7)
    : startOfWeekOn(a, 1) === startOfWeekOn(b, 1);

/**
 * Échéances d'une période, avec « payé » si une opération y est rattachée. Un paiement règle
 * l'échéance de sa date exacte ; si le jour prévu a été changé depuis (loyer du 5 passé au 10), il
 * règle toujours celle de son mois (ou de sa semaine) : un mois payé ne redevient pas une dette.
 */
export function dueItems(
  recurring: readonly Recurring[],
  payments: readonly {
    id: string;
    recurringId: string | null;
    occurrenceDate: string | null;
    kind: string;
  }[],
  from: IsoDate,
  to: IsoDate,
): DueItem[] {
  const byCharge = new Map<string, { id: string; date: IsoDate }[]>();
  for (const p of payments) {
    if (!p.recurringId || !p.occurrenceDate || p.kind !== 'expense') continue;
    const list = byCharge.get(p.recurringId) ?? [];
    list.push({ id: p.id, date: p.occurrenceDate });
    byCharge.set(p.recurringId, list);
  }
  const out: DueItem[] = [];
  for (const r of recurring) {
    const dates = occurrencesBetween(r, from, to);
    const mine = byCharge.get(r.id) ?? [];
    for (const date of dates) {
      const payment =
        mine.find((p) => p.date === date) ??
        mine.find(
          (p) => sameSpan(r, p.date, date) && occurrencesBetween(r, p.date, p.date).length === 0,
        );
      out.push({
        recurring: r,
        date,
        amountMinor: r.amountMinor,
        paid: payment !== undefined,
        transactionId: payment?.id ?? null,
        paidFor: payment?.date ?? null,
      });
    }
  }
  return out.sort(
    (a, b) => a.date.localeCompare(b.date) || a.recurring.name.localeCompare(b.recurring.name),
  );
}

/**
 * « Charges mensuelles » : total des charges fixes actives dans une devise (une charge
 * hebdomadaire compte 52/12 mois). Les autres devises ne sont pas additionnées.
 */
export function monthlyChargesTotal(recurring: readonly Recurring[], currency: string): number {
  return recurring
    .filter((r) => r.kind === 'charge' && r.active && r.currency === currency)
    .reduce(
      (s, r) =>
        s + (r.frequency === 'weekly' ? Math.round((r.amountMinor * 52) / 12) : r.amountMinor),
      0,
    );
}
