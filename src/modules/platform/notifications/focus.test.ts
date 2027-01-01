import { defaultNotificationPreferences } from '@/modules/identity';
import type { TodayData } from '@/projections';

import { planReminders } from './plan';

const now = new Date(2026, 8, 23, 8, 0); // mercredi 23 sept. 2026, 08:00
const data: TodayData = {
  series: [
    {
      id: 'c1',
      subjectId: 'mkt',
      timetableId: null,
      title: null,
      teacher: null,
      room: 'B12',
      courseType: 'lecture',
      recurrence: 'weekly',
      weekday: 3,
      validFrom: '2026-09-01',
      validUntil: '2026-12-20',
      startTime: '09:00',
      endTime: '11:00',
      description: null,
      reminderMinutes: null,
    },
  ],
  exams: [],
  events: [],
  work: [
    {
      id: 'w1',
      kind: 'task',
      title: 'Pendant le cours',
      description: null,
      subjectId: null,
      dueDate: '2026-09-23',
      dueTime: null,
      priority: 'normal',
      status: 'todo',
      completedAt: null,
      reminderAt: new Date(2026, 8, 23, 10, 0).toISOString(),
      repeat: 'none',
      estimatedMinutes: null,
      space: 'personal',
    },
    {
      id: 'w2',
      kind: 'task',
      title: 'Pendant la révision',
      description: null,
      subjectId: null,
      dueDate: '2026-09-23',
      dueTime: null,
      priority: 'normal',
      status: 'todo',
      completedAt: null,
      reminderAt: new Date(2026, 8, 23, 8, 10).toISOString(),
      repeat: 'none',
      estimatedMinutes: null,
      space: 'personal',
    },
  ],
  studySession: {
    id: 'st1',
    subjectId: null,
    startedAt: new Date(2026, 8, 23, 7, 55).toISOString(),
    endedAt: null,
    plannedMinutes: 25,
    kind: 'focus',
  },
};
const names = { subjectName: () => 'Marketing' };

describe('mode focus', () => {
  it('sans focus, tous les rappels sont gardés, plus la fin de session', () => {
    const plan = planReminders(
      data,
      { ...defaultNotificationPreferences, focusDuringCourses: false, focusDuringStudy: false },
      now,
      names,
    );
    const ids = plan.map((r) => r.id);
    expect(ids).toContain('work:task:w1');
    expect(ids).toContain('work:task:w2');
    expect(ids).toContain('study:st1');
    expect(plan.find((r) => r.id === 'study:st1')?.fireAt).toEqual(new Date(2026, 8, 23, 8, 20));
  });

  it('pendant un cours : le rappel attend la fin du cours', () => {
    const plan = planReminders(
      data,
      { ...defaultNotificationPreferences, focusDuringCourses: true, focusDuringStudy: false },
      now,
      names,
    );
    const ids = plan.map((r) => r.id);
    expect(plan.find((r) => r.id === 'work:task:w1')?.fireAt).toEqual(new Date(2026, 8, 23, 11, 0));
    expect(plan.find((r) => r.id === 'work:task:w2')?.fireAt).toEqual(new Date(2026, 8, 23, 8, 10));
    expect(ids).toContain('end:c1:2026-09-23');
  });

  it('pendant une session de révision : le rappel attend la fin de la session', () => {
    const plan = planReminders(
      data,
      { ...defaultNotificationPreferences, focusDuringCourses: false, focusDuringStudy: true },
      now,
      names,
    );
    const ids = plan.map((r) => r.id);
    expect(plan.find((r) => r.id === 'work:task:w2')?.fireAt).toEqual(new Date(2026, 8, 23, 8, 20));
    expect(plan.find((r) => r.id === 'work:task:w1')?.fireAt).toEqual(new Date(2026, 8, 23, 10, 0));
    expect(ids).toContain('study:st1');
  });

  it('cours juste après le focus : annoncé 5 minutes avant, jamais perdu', () => {
    const second = { ...data.series[0]!, id: 'c2', startTime: '11:00', endTime: '12:00' };
    const plan = planReminders(
      {
        ...data,
        series: [...data.series, second],
        // Révision jusqu'à 9 h : le rappel du cours de 9 h (8 h 45) tombe dedans.
        studySession: { ...data.studySession!, plannedMinutes: 65 },
      },
      { ...defaultNotificationPreferences, focusDuringCourses: true, focusDuringStudy: true },
      now,
      names,
    );
    const of = (id: string) => plan.find((r) => r.id === id);
    expect(of('course:c1:2026-09-23')?.fireAt).toEqual(new Date(2026, 8, 23, 8, 55));
    expect(of('course:c2:2026-09-23')).toMatchObject({
      fireAt: new Date(2026, 8, 23, 10, 55),
      body: { params: { minutes: 5 } },
    });
  });
});
