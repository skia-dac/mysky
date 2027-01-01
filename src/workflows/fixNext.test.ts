import {
  cancelOccurrence,
  createCourse,
  createExam,
  createOffPeriod,
  createSubject,
  listCourseExceptions,
  listCourseSeries,
  listOffPeriods,
  occurrencesInRange,
  overrideOccurrence,
  updateCourse,
  updateExam,
} from '@/modules/academic';
import {
  completionRate,
  createHabit,
  createRevisionBlock,
  createSlot,
  createWorkItem,
  deleteRevisionBlocks,
  doneInWeek,
  getHabit,
  getSlot,
  getWorkItem,
  isDone,
  listHabitLogs,
  listLateRevisions,
  listRevisionBlocks,
  listSlots,
  listWorkItems,
  rescheduleWorkItem,
  rescheduleWorkItems,
  restoreWorkDates,
  rotationOf,
  setHabitDone,
  setHabitMissed,
  setSlotDay,
  setWorkStatus,
  slotOccurrences,
  streak,
  updateHabit,
  weeklyReview,
} from '@/modules/productivity';
import { buildDayLine, buildToday, loadAgenda, planRevisions, weekStats } from '@/projections';
import { addDaysIso, atTime, toTime } from '@/shared/dates';
import type { Db } from '@/shared/db';
import { createTestDb } from '@/test/memoryDb';

import { splitSeriesEverywhere } from './deleteCourse';
import { subjectUsage } from './deleteSubject';
import { moveCalendarItem } from './moveItem';

/** Deuxième liste de la revue du 31 décembre 2026 (« Fix next ») : un test par promesse. */
const at = (local: string) => jest.setSystemTime(new Date(local));
let db: Db & { close(): void };
beforeEach(async () => {
  jest.useFakeTimers({ now: new Date('2026-09-23T10:00:00'), advanceTimers: true });
  db = await createTestDb();
});
afterEach(() => {
  db.close();
  jest.useRealTimers();
});

describe('cours', () => {
  const base = {
    courseType: 'lecture' as const,
    recurrence: 'weekly' as const,
    weekday: 1,
    startDate: '2026-09-07',
    endDate: '2026-12-14',
    startTime: '08:00',
    endTime: '10:00',
    room: 'B12',
  };
  const seed = async (patch = {}) => {
    const subjectId = await createSubject(db, { name: 'Maths', colorId: 'violet' });
    const input = { ...base, subjectId, ...patch };
    return { input, id: await createCourse(db, input as never) };
  };
  const view = async (from: string, to: string) =>
    occurrencesInRange(await listCourseSeries(db), from, to, {
      exceptions: await listCourseExceptions(db),
      offPeriods: await listOffPeriods(db),
    });
  const lines = async (from: string, to: string) =>
    (await view(from, to)).map((o) => `${o.date} ${o.startTime}-${o.endTime} ${o.status}`);

  it('heures de la série changées : jamais une fin avant le début', async () => {
    const { input, id } = await seed();
    await overrideOccurrence(db, { seriesId: id, date: '2026-09-21', newEndTime: '11:00' });
    await updateCourse(db, id, { ...input, startTime: '14:00', endTime: '16:00' } as never);
    expect(await lines('2026-09-21', '2026-09-21')).toEqual(['2026-09-21 14:00-16:00 modified']);
  });

  it('jour de la semaine changé : une séance annulée le reste (toute la série, ou les suivantes)', async () => {
    const { input, id } = await seed();
    await cancelOccurrence(db, id, '2026-09-21');
    await cancelOccurrence(db, id, '2026-10-12');
    await updateCourse(db, id, { ...input, weekday: 2 } as never);
    expect(await lines('2026-09-21', '2026-09-27')).toEqual(['2026-09-22 08:00-10:00 cancelled']);
    await splitSeriesEverywhere(db, id, '2026-10-06', { ...input, weekday: 4 } as never);
    expect(await lines('2026-10-12', '2026-10-18')).toEqual(['2026-10-15 08:00-10:00 cancelled']);
  });

  it('cours unique glissé dans le calendrier : il se modifie ensuite normalement', async () => {
    const { input, id } = await seed({
      recurrence: 'none',
      startDate: '2026-09-21',
      endDate: null,
    });
    const [occurrence] = await view('2026-09-21', '2026-09-21');
    await moveCalendarItem(db, { kind: 'course', occurrence } as never, {
      date: '2026-09-23',
      startTime: '14:00',
      endTime: '16:00',
    });
    expect((await listCourseSeries(db))[0]).toMatchObject({
      validFrom: '2026-09-23',
      startTime: '14:00',
    });
    await updateCourse(db, id, {
      ...input,
      startDate: '2026-09-25',
      startTime: '09:00',
      endTime: '11:00',
    } as never);
    expect(await lines('2026-09-01', '2026-09-30')).toEqual(['2026-09-25 09:00-11:00 normal']);
  });

  it('cours unique pendant des vacances : visible ; cours de la semaine : masqué', async () => {
    await createOffPeriod(db, {
      name: 'V',
      kind: 'holiday',
      startDate: '2026-10-24',
      endDate: '2026-11-02',
      suspendCourses: true,
    });
    await seed();
    await seed({ recurrence: 'none', startDate: '2026-10-28', endDate: null });
    expect(await lines('2026-10-24', '2026-11-02')).toEqual(['2026-10-28 08:00-10:00 normal']);
  });
});

describe('révisions, matières, série', () => {
  it('examen avancé : les révisions prévues après lui sont trouvées et supprimables', async () => {
    const subjectId = await createSubject(db, { name: 'Maths', colorId: 'blue' });
    const exam = { subjectId, date: '2026-10-20', reminderDays: [] };
    const examId = await createExam(db, exam);
    for (const date of ['2026-10-10', '2026-10-12', '2026-10-18'])
      await createRevisionBlock(db, {
        subjectId,
        examId,
        date,
        startTime: '18:00',
        endTime: '19:00',
      });
    await updateExam(db, examId, { ...exam, date: '2026-10-12' });
    const late = await listLateRevisions(db, examId, '2026-10-12');
    expect(late).toHaveLength(2);
    await deleteRevisionBlocks(db, late);
    expect((await listRevisionBlocks(db)).map((b) => b.date)).toEqual(['2026-10-10']);
  });

  it('une matière qui n’a que des révisions n’est pas « sans contenu »', async () => {
    const subjectId = await createSubject(db, { name: 'Maths', colorId: 'blue' });
    await createRevisionBlock(db, {
      subjectId,
      date: '2026-10-01',
      startTime: '18:00',
      endTime: '19:00',
    });
    expect(await subjectUsage(db, subjectId)).toMatchObject({ revisions: 1 });
  });

  it('plan : les séances qui ne trouvent pas de place vont aux soirs libres, pas toutes au dernier', () => {
    const data = { series: [], exams: [], work: [], events: [] };
    const options = {
      examDate: '2026-10-05',
      today: '2026-09-28',
      sessions: 5,
      minutes: 60,
      daysBefore: 7,
      windowStart: '17:00',
      windowEnd: '21:00',
    };
    const [first, second] = planRevisions(data, options).blocks;
    const busy = (date: string) => ({
      id: date,
      title: 'x',
      date,
      startTime: '16:30',
      endTime: '21:30',
      description: null,
      reminderAt: null,
      space: 'personal' as const,
    });
    const plan = planRevisions(
      { ...data, events: [busy(first!.date), busy(second!.date)] },
      options,
    );
    expect(plan.missing).toBe(0);
    expect(new Set(plan.blocks.map((b) => b.date)).size).toBe(5);
  });

  it('série de jours actifs : ne baisse pas au changement de mois', async () => {
    for (let i = 0; i < 150; i++) {
      const day = addDaysIso('2026-07-05', i);
      await db.runAsync(
        `INSERT INTO tasks (id, title, due_date, priority, status, completed_at, created_at, updated_at)
         VALUES (?, 'x', ?, 'normal', 'done', ?, ?, ?)`,
        [`t${i}`, day, new Date(`${day}T10:00:00`).toISOString(), day, day],
      );
    }
    const streakOn = async (day: string) => {
      at(`${day}T12:00:00`);
      return weekStats(await loadAgenda(db), [], addDaysIso(day, -3), new Date()).streakDays;
    };
    expect(await streakOn('2026-11-30')).toBe(149);
    expect(await streakOn('2026-12-01')).toBe(150);
  });
});

describe('tâches', () => {
  const task = (patch: object) =>
    createWorkItem(db, 'task', {
      title: 'Loyer',
      priority: 'normal',
      status: 'todo',
      ...patch,
    } as never);
  const open = async () =>
    (await listWorkItems(db, 'task')).filter((w) => w.status !== 'done').map((w) => w.dueDate);

  it('tous les mois le 31 : 28 en février, puis de nouveau 31 en mars', async () => {
    at('2027-01-31T10:00:00');
    let id: string | null = await task({ dueDate: '2027-01-31', repeat: 'monthly' });
    const dates: unknown[] = [];
    for (const day of ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']) {
      at(`${day}T10:00:00`);
      id = await setWorkStatus(db, 'task', id!, 'done');
      dates.push((await open())[0]);
    }
    expect(dates).toEqual(['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  });

  it('tâche quotidienne terminée en retard : la suivante est pour aujourd’hui', async () => {
    const id = await task({ dueDate: '2026-09-15', repeat: 'daily' });
    await setWorkStatus(db, 'task', id, 'done');
    expect(await open()).toEqual(['2026-09-23']);
  });

  it('avancée dans la journée : le rappel reste avant l’échéance, et « Annuler » le remet', async () => {
    const reminderAt = atTime('2026-09-30', '14:30').toISOString();
    const id = await task({ dueDate: '2026-09-30', dueTime: '15:00', reminderAt });
    await rescheduleWorkItem(db, 'task', id, '2026-09-30', '09:00');
    const moved = await getWorkItem(db, 'task', id);
    expect(toTime(new Date(moved!.reminderAt!))).toBe('08:30');
    await rescheduleWorkItem(db, 'task', id, '2026-09-30', '15:00');
    const before = await rescheduleWorkItems(db, [{ kind: 'task', id }], '2026-10-02');
    await restoreWorkDates(db, before);
    expect((await getWorkItem(db, 'task', id))?.reminderAt).toBe(moved!.reminderAt);
  });
});

describe('habitudes', () => {
  const T = '2026-09-23';
  const logs = () => listHabitLogs(db, '2026-01-01', '2026-12-31');
  const habit = async (patch: object) => {
    const id = await createHabit(db, { name: 'Sport', ...patch } as never);
    await db.runAsync("UPDATE habits SET created_at = '2026-08-01T08:00:00.000Z' WHERE id = ?", [
      id,
    ]);
    return (await getHabit(db, id))!;
  };

  it('objectif ou fréquence changés : les jours passés gardent leurs règles', async () => {
    const h = await habit({ name: 'Eau', target: 6 });
    for (let d = 13; d <= 22; d++) await setHabitDone(db, h.id, `2026-09-${d}`, true);
    await updateHabit(db, h.id, { ...h, target: 8 });
    const after = (await getHabit(db, h.id))!;
    expect(streak(after, await logs(), T)).toBe(10);
    expect(completionRate(after, await logs(), '2026-09-13', T, T)).toBe(1);
    // Aujourd'hui, c'est le nouvel objectif.
    await db.runAsync(
      `INSERT INTO habit_logs (id, created_at, updated_at, habit_id, date, count, status) VALUES ('l', 'x', 'x', ?, ?, 6, 'done')`,
      [h.id, T],
    );
    expect(
      isDone(
        after,
        (await logs()).find((l) => l.date === T),
      ),
    ).toBe(false);
    // Un jour passé coché après coup prend l'objectif de ce jour-là.
    await setHabitDone(db, h.id, '2026-09-10', true);
    expect((await logs()).find((l) => l.date === '2026-09-10')?.count).toBe(6);

    await updateHabit(db, h.id, { ...after, frequency: 'weekly', timesPerWeek: 4 });
    const twice = (await getHabit(db, h.id))!;
    expect(twice.history).toHaveLength(1);
    expect(doneInWeek(twice, await logs(), '2026-09-14')).toBe(7);
  });

  it('semaine de maladie : ne casse pas une série « 3 fois par semaine », ni le bilan', async () => {
    const h = await habit({ frequency: 'weekly', timesPerWeek: 3 });
    for (const d of ['08-31', '09-01', '09-02', '09-07', '09-08', '09-09'])
      await setHabitDone(db, h.id, `2026-${d}`, true);
    for (let d = 14; d <= 20; d++)
      await setHabitMissed(db, h.id, `2026-09-${d}`, 'excused', 'sick');
    expect(streak(h, await logs(), T)).toBe(2);
    expect(weeklyReview([h], await logs(), '2026-09-14', T)[0]).toMatchObject({
      expected: 0,
      respected: true,
    });
  });

  it('suivi du corps : se coupe même avec l’icône « activité »', async () => {
    const h = await habit({ icon: 'activity', tracksBody: true });
    await updateHabit(db, h.id, { ...h, tracksBody: false });
    expect((await getHabit(db, h.id))?.tracksBody).toBe(false);
  });
});

describe('créneaux et journée', () => {
  it('changer le premier jour de la semaine n’inverse pas les semaines A et B', () => {
    for (const [anchor, was] of [
      ['2026-09-21', 1],
      ['2026-09-20', 7],
    ] as const)
      for (const day of ['2026-09-23', '2026-09-30', '2026-12-29'])
        for (const start of [1, 7])
          expect(rotationOf(day, anchor, start)).toBe(rotationOf(day, anchor, was));
  });

  it('un seul jour annulé, déplacé (même de nuit) ou remis ; les autres ne bougent pas', async () => {
    const id = await createSlot(db, {
      title: 'Nuit',
      weekdays: [1, 4],
      startTime: '22:00',
      endTime: '06:00',
      validFrom: '2026-09-01',
    });
    const shown = async () =>
      slotOccurrences(await listSlots(db), '2026-09-28', '2026-10-04', '2026-09-21', 1).map(
        (e) => `${e.date} ${e.startTime}-${e.endTime}`,
      );
    const usual = await shown();
    await setSlotDay(db, id, '2026-09-28', null);
    expect(await shown()).toEqual(['2026-10-01 22:00-23:59', '2026-10-02 00:00-06:00']);
    await setSlotDay(db, id, '2026-09-28', undefined);
    expect(await shown()).toEqual(usual);

    const [event] = slotOccurrences(
      await listSlots(db),
      '2026-09-28',
      '2026-10-04',
      '2026-09-21',
      1,
    );
    await moveCalendarItem(db, { kind: 'event', event } as never, {
      date: '2026-09-29',
      startTime: '20:00',
      endTime: '21:59',
    });
    expect(await shown()).toEqual([
      '2026-09-29 20:00-23:59',
      '2026-09-30 00:00-04:00',
      '2026-10-01 22:00-23:59',
      '2026-10-02 00:00-06:00',
    ]);
    expect((await getSlot(db, id))?.startTime).toBe('22:00');
  });

  it('l’examen du jour est dans « Ta journée », à son heure ou en haut sans heure', async () => {
    const subjectId = await createSubject(db, { name: 'Maths', colorId: 'blue' });
    await createExam(db, {
      subjectId,
      date: '2026-09-23',
      time: '14:00',
      durationMinutes: 120,
      reminderDays: [],
    });
    await createExam(db, { subjectId, date: '2026-09-23', time: null, reminderDays: [] });
    const now = new Date();
    const line = buildDayLine(buildToday(await loadAgenda(db), now), [], now);
    expect(line.entries.map((e) => [e.kind, e.start, e.end])).toEqual([['exam', '14:00', '16:00']]);
    expect(line.allDay.map((e) => e.kind)).toEqual(['exam']);
  });
});
