import { z } from 'zod';

import {
  addDaysIso,
  daysBetween,
  isoWeekday,
  startOfWeekOn,
  timeToMinutes,
  type IsoDate,
  type Time,
} from '@/shared/dates';
import { fieldLimits } from '@/shared/fieldLimits';
import { spaceSchema, type SpaceId } from '@/shared/spaces';
import { isoDate, optionalText, requiredText, time } from '@/shared/validation';

import type { PersonalEvent } from './personalEvent';

/**
 * Créneau fixe du planning (travail, sport, activité…) : il revient chaque semaine aux jours
 * choisis, ou une semaine sur deux (rotation A / B). Une fin avant le début = créneau de nuit
 * (il se termine le lendemain).
 */
export const slotRotations = ['every', 'A', 'B'] as const;
export type SlotRotation = (typeof slotRotations)[number];

export const slotInputSchema = z
  .object({
    title: requiredText(fieldLimits.title80.max),
    weekdays: z
      .array(z.number().int().min(1).max(7))
      .min(1, { error: 'validation.pickDay' })
      .transform((d) => [...new Set(d)].sort()),
    startTime: time,
    endTime: time,
    location: optionalText(fieldLimits.location.max),
    note: optionalText(fieldLimits.description500.max),
    rotation: z.enum(slotRotations).default('every'),
    validFrom: isoDate,
    validUntil: isoDate.nullish().transform((v) => v ?? null),
    colorId: z.string().min(1).default('blue'),
    space: spaceSchema.default('work'),
  })
  .superRefine((s, ctx) => {
    if (s.startTime === s.endTime)
      ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'validation.endAfterStart' });
    if (s.validUntil && s.validUntil < s.validFrom)
      ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'validation.untilAfterFrom' });
  });

export type SlotInput = z.input<typeof slotInputSchema>;
/** Un seul jour modifié : null = annulé, sinon déplacé (jour et heures de cette fois). */
export type SlotDayChange = { date: IsoDate; startTime: Time; endTime: Time } | null;
export type Slot = z.output<typeof slotInputSchema> & {
  id: string;
  /** Par jour prévu (clé) ; les autres semaines ne changent pas. */
  changes?: Readonly<Record<IsoDate, SlotDayChange>>;
};

const dayChangesSchema = z.record(
  isoDate,
  z.object({ date: isoDate, startTime: time, endTime: time }).nullable(),
);

export function parseDayChanges(json: string | null | undefined): Record<IsoDate, SlotDayChange> {
  if (!json) return {};
  try {
    return dayChangesSchema.parse(JSON.parse(json));
  } catch {
    return {};
  }
}

/** Le créneau revient-il ce jour-là ? */
export function slotHasDay(s: Slot, day: IsoDate, anchor: IsoDate, weekStart: number): boolean {
  if (!s.weekdays.includes(isoWeekday(day))) return false;
  if (day < s.validFrom || (s.validUntil && day > s.validUntil)) return false;
  return s.rotation === 'every' || rotationOf(day, anchor, weekStart) === s.rotation;
}

/** Créneau de nuit : il finit le lendemain (ex. 22:00 → 06:00). */
export function isOvernight(s: { startTime: Time; endTime: Time }): boolean {
  return timeToMinutes(s.endTime) < timeToMinutes(s.startTime);
}

export function slotMinutes(s: { startTime: Time; endTime: Time }): number {
  const d = timeToMinutes(s.endTime) - timeToMinutes(s.startTime);
  return d > 0 ? d : d + 24 * 60;
}

/**
 * Semaine A ou B. `anchor` = premier jour d'une semaine A (réglage « Cette semaine est… »).
 * Sans réglage, la semaine en cours est A.
 */
export function rotationOf(day: IsoDate, anchor: IsoDate, weekStart: number): 'A' | 'B' {
  const w = startOfWeekOn(day, weekStart);
  // Le milieu de la semaine A, pas son premier jour : changer « la semaine commence le… » ne fait
  // alors jamais passer le repère dans la semaine d'à côté (A et B seraient inversées).
  const a = startOfWeekOn(addDaysIso(anchor, 3), weekStart);
  const weeks = Math.round(daysBetween(a, w) / 7);
  return ((weeks % 2) + 2) % 2 === 0 ? 'A' : 'B';
}

/** Préfixe des identifiants des séances de créneaux (elles ne sont pas enregistrées). */
export const SLOT_EVENT_PREFIX = 'slot:';

export function isSlotEvent(e: Pick<PersonalEvent, 'id'>): boolean {
  return e.id.startsWith(SLOT_EVENT_PREFIX);
}

/** Id du créneau d'une séance (`slot:<id>:<date>`). */
export function slotIdOf(e: Pick<PersonalEvent, 'id'>): string {
  return e.id.slice(SLOT_EVENT_PREFIX.length).split(':')[0] ?? '';
}

/** Jour prévu par le créneau (pas celui où la séance a été déplacée). */
export function slotDayOf(e: Pick<PersonalEvent, 'id'>): IsoDate {
  return e.id.slice(SLOT_EVENT_PREFIX.length).split(':')[1] ?? '';
}

/** Suffixe de la seconde moitié d'une séance de nuit (`slot:<id>:<date>:next`, le lendemain 00:00–fin). */
export const SLOT_NEXT_SUFFIX = ':next';

/** Seconde moitié (lendemain matin) d'une séance de nuit ? */
export function isSlotNextPart(e: Pick<PersonalEvent, 'id'>): boolean {
  return isSlotEvent(e) && e.id.endsWith(SLOT_NEXT_SUFFIX);
}

/**
 * Les séances des créneaux entre `from` et `to`, sous forme d'événements (calculées, jamais
 * enregistrées) : elles apparaissent partout où les rendez-vous apparaissent. Une séance de nuit
 * donne deux événements : le jour où elle commence (jusqu'à 23:59) et le lendemain
 * (`00:00`–fin, id suffixé `:next`).
 */
export function slotOccurrences(
  slots: readonly Slot[],
  from: IsoDate,
  to: IsoDate,
  anchor: IsoDate,
  weekStart: number,
): PersonalEvent[] {
  const out: PersonalEvent[] = [];
  const add = (s: Slot, planned: IsoDate, at: NonNullable<SlotDayChange>) => {
    const overnight = isOvernight(at);
    const base = {
      title: s.title,
      description: s.location,
      reminderAt: null,
      space: s.space,
    };
    const id = `${SLOT_EVENT_PREFIX}${s.id}:${planned}`;
    if (at.date >= from && at.date <= to)
      out.push({
        ...base,
        id,
        date: at.date,
        startTime: at.startTime,
        endTime: overnight ? '23:59' : at.endTime,
      });
    const next = addDaysIso(at.date, 1);
    if (overnight && next >= from && next <= to)
      out.push({
        ...base,
        id: `${id}${SLOT_NEXT_SUFFIX}`,
        date: next,
        startTime: '00:00',
        endTime: at.endTime,
      });
  };
  // On part de la veille : une séance de nuit commencée la veille déborde sur `from`.
  for (let d = addDaysIso(from, -1); d <= to; d = addDaysIso(d, 1))
    for (const s of slots)
      if (s.changes?.[d] === undefined && slotHasDay(s, d, anchor, weekStart))
        add(s, d, { date: d, startTime: s.startTime, endTime: s.endTime });
  // Séances déplacées : le jour prévu peut être hors de la période montrée.
  for (const s of slots)
    for (const [planned, change] of Object.entries(s.changes ?? {}))
      if (change && slotHasDay(s, planned, anchor, weekStart)) add(s, planned, change);
  return out.sort(
    (a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''),
  );
}

/** Copies des rendez-vous d'une semaine vers la suivante (« Copier la semaine dernière »). */
export function copyWeekInputs(
  events: readonly PersonalEvent[],
  lastWeekFrom: IsoDate,
): {
  title: string;
  date: IsoDate;
  startTime: Time | null;
  endTime: Time | null;
  description: string | null;
  space: SpaceId;
}[] {
  const lastWeekTo = addDaysIso(lastWeekFrom, 6);
  const thisWeek = new Set(
    events
      .filter((e) => e.date > lastWeekTo && e.date <= addDaysIso(lastWeekTo, 7))
      .map((e) => `${e.date}|${e.startTime ?? ''}|${e.title}`),
  );
  return events
    .filter((e) => !isSlotEvent(e) && e.date >= lastWeekFrom && e.date <= lastWeekTo)
    .map((e) => ({
      title: e.title,
      date: addDaysIso(e.date, 7),
      startTime: e.startTime,
      endTime: e.endTime,
      description: e.description,
      space: e.space,
    }))
    .filter((e) => !thisWeek.has(`${e.date}|${e.startTime ?? ''}|${e.title}`));
}
