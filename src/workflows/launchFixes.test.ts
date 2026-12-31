import {
  createCourse,
  createSubject,
  createTimetable,
  listCourseSeries,
  updateSubject,
  updateTimetable,
} from '@/modules/academic';
import {
  createRecurring,
  getMoneyPrefs,
  listTransactions,
  payDue,
  recordDuePayouts,
  setMoneyPrefs,
  unpayDue,
  updateRecurring,
  type RecurringInput,
} from '@/modules/finance';
import { getActiveSpaces, reconcileSettings, setActiveSpaces } from '@/modules/identity';
import { conflictCount, syncOnce } from '@/modules/platform';
import {
  closeExpiredStudySessions,
  completionRate,
  createHabit,
  createNote,
  createWorkItem,
  getNote,
  getWorkItem,
  listHabitLogs,
  listHabits,
  listNotes,
  listStudySessions,
  saveNoteContent,
  setHabitDone,
  startStudySession,
  studyTotals,
  updateWorkItem,
  weeklyReview,
} from '@/modules/productivity';
import { loadMoney } from '@/projections';
import type { Db } from '@/shared/db';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { endCourseSeriesEverywhere, splitSeriesEverywhere } from './deleteCourse';

/** Les problèmes graves de la revue du 31 décembre 2026 : un test par promesse faite à l'utilisateur. */
const at = (iso: string) => jest.setSystemTime(new Date(iso));
let a: Db & { close(): void };
let b: Db & { close(): void };
let server: FakeServer;
const syncAll = async () => {
  for (const d of [a, b, a, b]) await syncOnce(d, server.remote());
};

beforeEach(async () => {
  jest.useFakeTimers({ now: new Date('2026-12-05T08:00:00.000Z') });
  a = await createTestDb();
  b = await createTestDb();
  server = new FakeServer();
});
afterEach(() => {
  a.close();
  b.close();
  jest.useRealTimers();
});

const rent: RecurringInput = {
  kind: 'charge',
  name: 'Loyer',
  amountMinor: 35000,
  currency: 'XAF',
  frequency: 'monthly',
  dayOfMonth: 5,
  startDate: '2026-09-01',
};

describe('argent', () => {
  it('deux téléphones notent le même tour et le même loyer : comptés une fois', async () => {
    const tontine = await createRecurring(a, {
      ...rent,
      kind: 'tontine',
      name: 'Njangi',
      payoutDate: '2026-12-05',
      payoutMinor: 120000,
    });
    const loyer = await createRecurring(a, rent);
    await syncAll();
    expect(await recordDuePayouts(a, '2026-12-05')).toBe(1);
    expect(await recordDuePayouts(b, '2026-12-05')).toBe(1);
    await payDue(a, loyer, '2026-12-05');
    await payDue(b, loyer, '2026-12-05');
    await syncAll();
    for (const d of [a, b]) {
      const o = (await loadMoney(d, 0, '2026-12-05')).overview;
      expect([o.income, o.expense]).toEqual([120000, 35000]);
      expect(await conflictCount(d)).toBe(0);
    }
    expect(tontine).toBeTruthy();
  });

  it('payer, annuler, repayer : une seule opération, qui revient', async () => {
    const id = await createRecurring(a, rent);
    await payDue(a, id, '2026-12-05');
    await syncAll();
    await unpayDue(a, id, '2026-12-05');
    await syncAll();
    expect(await listTransactions(b)).toHaveLength(0);
    await payDue(a, id, '2026-12-05', '2026-12-06', 40000);
    await syncAll();
    expect((await listTransactions(b)).map((t) => [t.date, t.amountMinor])).toEqual([
      ['2026-12-06', 40000],
    ]);
  });

  it('changer le jour (ou le rythme) d’une charge ne recrée pas de dettes déjà payées', async () => {
    const id = await createRecurring(a, rent);
    for (const m of ['09', '10', '11', '12']) await payDue(a, id, `2026-${m}-05`);
    await updateRecurring(a, id, { ...rent, dayOfMonth: 10 });
    const o = (await loadMoney(a, 0, '2026-12-20')).overview;
    expect(o.unpaidTotal).toBe(0);
    // Décocher retrouve bien le vrai paiement, noté sous l'ancienne date.
    expect(o.due.map((d) => [d.date, d.paidFor])).toEqual([['2026-12-10', '2026-12-05']]);
    await updateRecurring(a, id, { ...rent, frequency: 'weekly', weekday: 1 });
    expect(
      (await loadMoney(a, 0, '2026-12-06')).overview.due.every((d) => d.date > '2026-12-05'),
    ).toBe(true);
  });

  it('payée le mois suivant : payée dans son mois, sans double', async () => {
    const id = await createRecurring(a, { ...rent, startDate: '2026-11-01' });
    await payDue(a, id, '2026-11-05', '2026-12-02');
    const nov = (await loadMoney(a, -1, '2026-12-05')).overview;
    expect([nov.unpaidTotal, nov.due[0]?.paid]).toEqual([0, true]);
  });
});

describe('synchronisation', () => {
  it('champs différents modifiés sur deux téléphones : les deux sont gardés', async () => {
    const id = await createWorkItem(a, 'task', {
      priority: 'normal',
      status: 'todo',
      title: 'Loyer',
      dueDate: '2026-12-10',
    } as never);
    await syncAll();
    const onB = (await getWorkItem(b, 'task', id))!;
    at('2026-12-05T09:00:00.000Z');
    await updateWorkItem(b, 'task', id, { ...onB, dueDate: '2026-12-06' } as never);
    await syncOnce(b, server.remote());
    at('2026-12-05T10:00:00.000Z');
    const onA = (await getWorkItem(a, 'task', id))!;
    await updateWorkItem(a, 'task', id, { ...onA, title: 'Payer le loyer' } as never);
    await syncAll();
    for (const d of [a, b]) {
      expect(await getWorkItem(d, 'task', id)).toMatchObject({
        title: 'Payer le loyer',
        dueDate: '2026-12-06',
      });
      expect(await conflictCount(d)).toBe(0);
    }
  });

  it('horloge reculée entre deux saisies : la dernière saisie part', async () => {
    const id = await createSubject(a, { name: 'V0', colorId: 'blue' } as never);
    await syncAll();
    at('2026-12-05T12:00:00.000Z');
    await updateSubject(a, id, { name: 'V1', colorId: 'blue' } as never);
    at('2026-12-05T10:00:00.000Z');
    await updateSubject(a, id, { name: 'V2', colorId: 'blue' } as never);
    await syncAll();
    expect(server.rows('subjects')[0]!.name).toBe('V2');
  });

  it('note ouverte pendant qu’elle change ailleurs : l’autre version est gardée en copie', async () => {
    const id = await createNote(a, { title: 'Courses', content: 'pain' });
    await saveNoteContent(a, id, 'Courses', 'pain, lait, riz');
    const copied = await saveNoteContent(
      a,
      id,
      'Courses',
      'pain x',
      { title: 'Courses', content: 'pain' },
      ' (autre version)',
    );
    expect(copied).toBe(true);
    expect((await getNote(a, id))?.content).toBe('pain x');
    expect((await listNotes(a)).map((n) => [n.title, n.content]).sort()).toEqual([
      ['Courses (autre version)', 'pain, lait, riz'],
      ['Courses', 'pain x'],
    ]);
  });
});

describe('réglages du compte', () => {
  const run = async (d: Db) => {
    await syncOnce(d, server.remote());
    if (await reconcileSettings(d)) await syncOnce(d, server.remote());
  };
  it('suivent sur un nouveau téléphone, puis dans les deux sens', async () => {
    await setActiveSpaces(a, ['study', 'personal']);
    const prefs = await getMoneyPrefs(a);
    await setMoneyPrefs(a, { ...prefs, currency: 'EUR' });
    await run(a);
    // Nouveau téléphone : « Études » coché d'avance à l'accueil.
    await setActiveSpaces(b, ['study']);
    await run(b);
    expect((await getMoneyPrefs(b)).currency).toBe('EUR');
    expect([...(await getActiveSpaces(b))].sort()).toEqual(['personal', 'study']);
    await setMoneyPrefs(b, { ...prefs, currency: 'USD' });
    await run(b);
    await run(a);
    expect((await getMoneyPrefs(a)).currency).toBe('USD');
    // Stable : rien à renvoyer sans changement.
    expect(await reconcileSettings(a)).toBe(false);
    expect(await reconcileSettings(b)).toBe(false);
  });
});

describe('études et habitudes', () => {
  it('minuteur oublié : 25 minutes, pas deux jours', async () => {
    at('2026-12-05T10:00:00.000Z');
    await startStudySession(a, {
      subjectId: null,
      startedAt: '2026-12-05T10:00:00.000Z',
      plannedMinutes: 25,
      kind: 'focus',
    });
    const total = async (now: string) =>
      studyTotals(
        await listStudySessions(a, '2026-12-01', '2026-12-31'),
        '2026-12-01',
        '2026-12-31',
        new Date(now),
      ).totalMinutes;
    expect(await total('2026-12-05T10:10:00.000Z')).toBe(10);
    expect(await total('2026-12-07T10:00:00.000Z')).toBe(25);
    expect(await closeExpiredStudySessions(a, new Date('2026-12-07T10:00:00.000Z'))).toBe(1);
    expect(await closeExpiredStudySessions(a, new Date('2026-12-07T10:00:00.000Z'))).toBe(0);
  });

  it('nouvelle habitude : rien n’est raté avant sa création', async () => {
    const id = await createHabit(a, { name: 'Lire' } as never);
    await setHabitDone(a, id, '2026-12-05', true);
    const [h] = await listHabits(a);
    const logs = await listHabitLogs(a, '2026-01-01', '2026-12-31');
    expect(completionRate(h!, logs, '2026-11-06', '2026-12-05', '2026-12-05')).toBe(1);
    expect(weeklyReview([h!], logs, '2026-11-23', '2026-12-05')[0]).toMatchObject({
      expected: 0,
      misses: [],
    });
  });

  const course = (subjectId: string, timetableId: string | null) =>
    ({
      subjectId,
      timetableId,
      courseType: 'lecture',
      recurrence: 'weekly',
      weekday: 1,
      startDate: '2026-09-01',
      endDate: '2027-01-31',
      startTime: '08:00',
      endTime: '10:00',
    }) as never;

  it('semestre prolongé : ses cours suivent, un cours aux dates propres non', async () => {
    const s = await createSubject(a, { name: 'Maths', colorId: 'blue' } as never);
    const tt = {
      name: 'S1',
      kind: 'courses' as const,
      validFrom: '2026-09-01',
      validUntil: '2027-01-31',
    };
    const id = await createTimetable(a, tt);
    await createCourse(a, course(s, id));
    await createCourse(a, { ...(course(s, id) as object), endDate: '2026-10-31' } as never);
    await updateTimetable(a, id, { ...tt, validUntil: '2027-02-28' });
    expect((await listCourseSeries(a)).map((c) => c.validUntil).sort()).toEqual([
      '2026-10-31',
      '2027-02-28',
    ]);
  });

  it('série coupée : agir sur l’ancienne est refusé au lieu de ne rien faire', async () => {
    const s = await createSubject(a, { name: 'Maths', colorId: 'blue' } as never);
    const id = await createCourse(a, course(s, null));
    const next = await splitSeriesEverywhere(a, id, '2026-10-05', {
      ...(course(s, null) as object),
      room: 'C1',
    } as never);
    expect(next).not.toBe(id);
    await expect(endCourseSeriesEverywhere(a, id, '2026-10-05')).rejects.toMatchObject({
      code: 'notFound',
    });
    await endCourseSeriesEverywhere(a, next, '2026-10-05');
    expect((await listCourseSeries(a)).map((c) => c.validUntil)).toEqual(['2026-10-04']);
  });
});
