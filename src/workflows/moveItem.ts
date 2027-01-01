import {
  getCourseException,
  isDayOff,
  listOffPeriods,
  moveSingleCourse,
  overrideOccurrence,
} from '@/modules/academic';
import {
  getPersonalEvent,
  getSlot,
  isSlotEvent,
  moveRevisionBlock,
  rescheduleWorkItem,
  setSlotDay,
  slotDayOf,
  slotIdOf,
  slotMinutes,
  updatePersonalEvent,
} from '@/modules/productivity';
import type { CalendarItem, MoveTarget } from '@/projections';
import { atTime, minutesToTime, timeToMinutes } from '@/shared/dates';
import type { Db } from '@/shared/db';
import { AppError } from '@/shared/errors';

/**
 * Déplacement par glisser-déposer dans la vue heures :
 * - cours : seule cette séance change (exception « modifiée », jour et heures) ; un jour de
 *   vacances « suspendu » est refusé, la séance y serait invisible ;
 * - tâche / devoir : nouvelle échéance (l'heure limite = la fin du bloc), le rappel suit ;
 * - créneau fixe : seule la séance de ce jour change ;
 * - révision, événement : nouveau jour et nouvelles heures, le rappel de l'événement suit.
 */
export async function moveCalendarItem(db: Db, item: CalendarItem, to: MoveTarget): Promise<void> {
  switch (item.kind) {
    case 'course': {
      const o = item.occurrence;
      if (await moveSingleCourse(db, o.seriesId, to)) return;
      const suspending = (await listOffPeriods(db)).filter((p) => p.suspendCourses);
      if (isDayOff(suspending, to.date)) {
        throw new AppError('validation', 'move to a suspended day off', {
          messageKey: 'calendar.moveOnDayOff',
        });
      }
      const current = await getCourseException(db, o.seriesId, o.originalDate);
      const kept = current?.kind === 'modified' ? current : null;
      await overrideOccurrence(db, {
        seriesId: o.seriesId,
        date: o.originalDate,
        newDate: to.date,
        newStartTime: to.startTime,
        newEndTime: to.endTime,
        newRoom: kept?.newRoom ?? null,
        newTeacher: kept?.newTeacher ?? null,
        newTitle: kept?.newTitle ?? null,
        note: kept?.note ?? null,
      });
      return;
    }
    case 'work':
      await rescheduleWorkItem(db, item.item.kind, item.item.id, to.date, to.endTime);
      return;
    case 'revision':
      await moveRevisionBlock(db, item.block.id, to);
      return;
    case 'event': {
      if (isSlotEvent(item.event)) {
        // Créneau fixe : seule cette séance bouge, avec sa durée entière (même de nuit).
        const slotId = slotIdOf(item.event);
        const planned = slotDayOf(item.event);
        const slot = await getSlot(db, slotId);
        if (!slot) return;
        const minutes = slotMinutes(slot.changes?.[planned] ?? slot);
        const end = (timeToMinutes(to.startTime) + minutes) % (24 * 60);
        await setSlotDay(db, slotId, planned, {
          date: to.date,
          startTime: to.startTime,
          endTime: minutesToTime(end),
        });
        return;
      }
      const e = await getPersonalEvent(db, item.event.id);
      if (!e) return;
      const shift =
        atTime(to.date, to.startTime).getTime() -
        atTime(e.date, e.startTime ?? to.startTime).getTime();
      const reminder = e.reminderAt ? new Date(new Date(e.reminderAt).getTime() + shift) : null;
      await updatePersonalEvent(db, e.id, {
        ...e,
        date: to.date,
        startTime: to.startTime,
        endTime: e.endTime ? to.endTime : null,
        // Rendez-vous avancé : un rappel qui tomberait dans le passé ne sonnerait jamais, il part.
        reminderAt: reminder && reminder.getTime() > Date.now() ? reminder.toISOString() : null,
      });
      return;
    }
    default:
      return;
  }
}
