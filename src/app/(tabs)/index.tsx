import { router } from 'expo-router';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { CourseRow, EventRow, ExamRow, RevisionRow, WorkRow } from '@/components/AgendaRows';
import { usePostpone } from '@/components/PostponeSheet';
import { HeaderButton, SearchButton } from '@/components/SearchButton';
import { HabitDaySheet } from '@/components/HabitDaySheet';
import { HabitRow } from '@/components/HabitRow';
import { TodayMoneyCard } from '@/components/money/TodayMoneyCard';
import { ProfileButton } from '@/components/ProfileButton';
import { QuickAddMenu } from '@/components/QuickAddMenu';
import { AccountReminderCard } from '@/components/today/AccountReminderCard';
import { DayLineCard } from '@/components/today/DayLineCard';
import { NextCourseCard } from '@/components/today/NextCourseCard';
import { NoticeCard } from '@/components/today/NoticeCard';
import { TodayGlance } from '@/components/today/TodayGlance';
import { TodayWelcome } from '@/components/today/TodayWelcome';
import { useProfile } from '@/hooks/useProfile';
import { useWeekStart } from '@/hooks/useWeekStart';
import {
  getNotificationPreferences,
  getTodayLayout,
  normalizeTodayLayout,
  type TodaySectionId,
} from '@/modules/identity';
import { isScheduledOn, logOn, subtaskCounts, type Habit } from '@/modules/productivity';
import { useSubjects } from '@/hooks/useSubjects';
import { buildDayLine, buildToday, capList, TODAY_TODO_LIMIT, useAgendaData } from '@/projections';
import { timeToMinutes } from '@/shared/dates';
import { settingTable, useLiveQuery } from '@/shared/db';
import { useSpaces } from '@/shared/SpacesContext';
import { formatLongDate } from '@/shared/format';
import { useNow } from '@/shared/useNow';
import {
  AppText,
  Card,
  EmptyState,
  FAB_CLEARANCE,
  loadStateOf,
  RiseIn,
  Screen,
  SectionHeader,
  StateView,
  TextButton,
} from '@/shared/ui';

export default function TodayScreen() {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const agenda = useAgendaData();
  const { subjects, byId, loading } = useSubjects();
  const { profile } = useProfile();
  const greeting = profile?.firstName
    ? t('today.greetingName', { name: profile.firstName })
    : t('today.greeting');
  const spaces = useSpaces();
  // Les données sont déjà limitées aux espaces actifs ; il n'y a pas de filtre par espace ici.
  const data = agenda.data;
  const view = useMemo(() => (data ? buildToday(data, now) : null), [data, now]);

  const todo = capList(view ? [...view.overdue, ...view.dueToday] : [], TODAY_TODO_LIMIT);
  const openTodo = () => router.navigate('/(tabs)/tasks?view=todo');
  const weekStart = useWeekStart();
  const [habitSheet, setHabitSheet] = useState<Habit | null>(null);
  const habits = (data?.habits ?? []).filter((h) => view && isScheduledOn(h, view.today));
  const habitLogs = data?.habitLogs ?? [];
  const counts = useLiveQuery(subtaskCounts, ['work_subtasks'], []);
  const layoutQuery = useLiveQuery(getTodayLayout, [settingTable('today_layout')], []);
  const layout = layoutQuery.data ?? normalizeTodayLayout(null);
  const notif = useLiveQuery(getNotificationPreferences, [settingTable('notifications')], []);
  const postpone = usePostpone();
  // Le soir (à partir de 2 h avant l'heure du bilan), une carte propose de préparer demain.
  const reviewTime = notif.data?.eveningReviewTime ?? '20:30';
  const eveningCard =
    now.getHours() * 60 + now.getMinutes() >= timeToMinutes(reviewTime) - 120 &&
    now.getHours() >= 16;

  const revisions = view ? (data?.revisionBlocks ?? []).filter((b) => b.date === view.today) : [];

  const line = useMemo(
    () => (view ? buildDayLine(view, data?.revisionBlocks ?? [], now) : null),
    [view, data?.revisionBlocks, now],
  );
  const study = spaces.has('study');
  const personal = spaces.has('personal');
  const agendaState = loadStateOf(agenda);
  // Pro / Perso sans Études, rien encore noté : une première action guidée.
  const firstStep =
    !study &&
    !!data &&
    data.work.length === 0 &&
    data.events.length === 0 &&
    (data.habits?.length ?? 0) === 0;

  // Tout premier lancement avec Études : rien du tout encore. Un seul bloc d'accueil (première
  // matière, ou une tâche) au lieu de quatre ou cinq états vides empilés.
  const studyWelcome =
    study &&
    !loading &&
    subjects.length === 0 &&
    !!data &&
    data.series.length === 0 &&
    data.exams.length === 0 &&
    data.work.length === 0 &&
    data.events.length === 0 &&
    (data.habits?.length ?? 0) === 0;
  const welcome = firstStep || studyWelcome;

  const sections: Record<TodaySectionId, ReactNode> = view
    ? {
        glance:
          agenda.data && view ? (
            <RiseIn>
              <TodayGlance
                todoListShown={!layout.hidden.includes('todo')}
                view={view}
                data={agenda.data}
                habits={habits}
                habitLogs={agenda.data.habitLogs ?? []}
                subjects={byId}
              />
            </RiseIn>
          ) : null,
        day: line ? (
          <RiseIn>
            <DayLineCard line={line} next={view.next} now={now} subjects={byId} />
          </RiseIn>
        ) : null,
        next: !study ? null : view.next ? (
          <RiseIn>
            <NextCourseCard
              key={`${view.next.occurrence.seriesId}-${view.next.occurrence.originalDate}`}
              next={view.next}
              subjectName={byId.get(view.next.occurrence.subjectId)?.name ?? ''}
            />
          </RiseIn>
        ) : (
          <EmptyState
            icon="sun"
            title={view.courses.length > 0 ? t('today.coursesDone') : t('today.emptyCourses')}
            message={
              view.courses.length > 0 || view.dayOff ? undefined : t('today.emptyCoursesHint')
            }
          />
        ),
        money: personal ? (
          <RiseIn>
            <TodayMoneyCard />
          </RiseIn>
        ) : null,
        courses:
          study && view.courses.length > 0 ? (
            <>
              <RiseIn>
                <SectionHeader title={t('today.coursesTitle')} />
              </RiseIn>
              <Card>
                {view.courses.map((o) => (
                  <RiseIn row key={`${o.seriesId}-${o.date}`}>
                    <CourseRow occurrence={o} subjects={byId} />
                  </RiseIn>
                ))}
              </Card>
            </>
          ) : null,
        revision:
          study && revisions.length > 0 ? (
            <>
              <RiseIn>
                <SectionHeader title={t('today.revisionTitle')} />
              </RiseIn>
              <Card>
                {revisions.map((b) => (
                  <RiseIn row key={b.id}>
                    <RevisionRow block={b} subjects={byId} />
                  </RiseIn>
                ))}
              </Card>
            </>
          ) : null,
        habits: !personal ? null : (
          <>
            <RiseIn>
              <SectionHeader
                title={t('habits.todayTitle')}
                action={{ label: t('common.seeAll'), onPress: () => router.push('/habits') }}
              />
            </RiseIn>
            {habits.length > 0 ? (
              <Card>
                {habits.map((h) => (
                  <RiseIn row key={h.id}>
                    <HabitRow
                      habit={h}
                      logs={habitLogs}
                      day={view.today}
                      today={view.today}
                      weekStart={weekStart}
                      onMore={setHabitSheet}
                    />
                  </RiseIn>
                ))}
              </Card>
            ) : (
              <NoticeCard
                icon="target"
                title={t('habits.startTitle')}
                hint={t('habits.startHint')}
                onPress={() => router.push('/habits')}
              />
            )}
          </>
        ),
        todo: (
          <>
            <RiseIn>
              <SectionHeader
                title={t('today.todoTitle')}
                action={{ label: t('common.seeAll'), onPress: openTodo }}
              />
            </RiseIn>
            {todo.total > 0 ? (
              <Card>
                {todo.shown.map((w) => (
                  <RiseIn row key={`${w.kind}-${w.id}`}>
                    <WorkRow
                      item={w}
                      subjects={byId}
                      now={now}
                      showDate={w.dueDate !== view.today}
                      onPostpone={postpone.open}
                      progress={counts.data?.get(`${w.kind}:${w.id}`)}
                    />
                  </RiseIn>
                ))}
                {todo.total > todo.shown.length ? (
                  <TextButton
                    label={t('today.todoSeeAll', { count: todo.total })}
                    onPress={openTodo}
                  />
                ) : null}
              </Card>
            ) : (
              <RiseIn>
                <AppText color="muted">{t('today.nothingTodo')}</AppText>
              </RiseIn>
            )}
          </>
        ),
        events:
          view.events.length > 0 ? (
            <>
              <RiseIn>
                <SectionHeader title={t('today.eventsTitle')} />
              </RiseIn>
              <Card>
                {view.events.map((e) => (
                  <RiseIn row key={e.id}>
                    <EventRow event={e} />
                  </RiseIn>
                ))}
              </Card>
            </>
          ) : null,
        exams: !study ? null : (
          <>
            <RiseIn>
              <SectionHeader title={t('today.examsTitle')} />
            </RiseIn>
            {view.upcomingExams.length > 0 ? (
              <Card>
                {view.upcomingExams.map(({ exam }) => (
                  <RiseIn row key={exam.id}>
                    <ExamRow exam={exam} subjects={byId} now={now} />
                  </RiseIn>
                ))}
              </Card>
            ) : (
              <RiseIn>
                <AppText color="muted">{t('today.noExams')}</AppText>
              </RiseIn>
            )}
          </>
        ),
      }
    : {
        glance: null,
        day: null,
        next: null,
        money: null,
        courses: null,
        revision: null,
        habits: null,
        todo: null,
        events: null,
        exams: null,
      };

  // Bloc d'accueil affiché : les sections encore vides (cours, à faire, examens, habitudes) se
  // taisent ; elles reviennent dès le premier élément.
  const shownSections: Record<TodaySectionId, ReactNode> = welcome
    ? { ...sections, next: null, todo: null, exams: null, habits: null }
    : sections;

  return (
    <View style={{ flex: 1 }}>
      <Screen
        stagger
        title={greeting}
        subtitle={formatLongDate(now, i18n.language)}
        actions={
          <>
            <SearchButton />
            <HeaderButton icon="bell" label={t('notifications.title')} href="/notifications" />
            <ProfileButton />
          </>
        }
      >
        <TodayWelcome
          kind={studyWelcome ? 'study' : firstStep ? 'firstStep' : null}
          noSubject={study && !loading && subjects.length === 0}
          today={view?.today}
        />

        {agendaState !== 'ready' ? (
          <StateView state={agendaState} rows={4} onRetry={agenda.retry} />
        ) : null}

        {agenda.data?.studySession ? (
          <NoticeCard
            icon="clock"
            title={t('study.bannerTitle')}
            hint={t('study.bannerHint')}
            onPress={() => router.push('/study')}
          />
        ) : null}

        {view?.dayOff ? (
          <NoticeCard
            icon="sun"
            tone="warning"
            title={t('today.dayOff', { name: view.dayOff.name })}
          />
        ) : null}

        <AccountReminderCard />

        {view && eveningCard ? (
          <NoticeCard
            icon="moon"
            title={t('review.cardTitle')}
            hint={t('review.cardHint')}
            onPress={() => router.push('/review')}
            chevron
          />
        ) : null}

        {view
          ? layout.order
              .filter((id) => !layout.hidden.includes(id))
              .map((id) => <Fragment key={id}>{shownSections[id]}</Fragment>)
          : null}

        {view ? (
          <RiseIn>
            <TextButton
              label={t('todayLayout.customize')}
              onPress={() => router.push('/today-layout')}
            />
          </RiseIn>
        ) : null}
        <View style={{ height: FAB_CLEARANCE }} />
      </Screen>
      <HabitDaySheet
        visible={habitSheet !== null && !!view}
        habit={habitSheet}
        date={view?.today ?? null}
        log={habitSheet && view ? logOn(habitLogs, habitSheet.id, view.today) : undefined}
        onClose={() => setHabitSheet(null)}
      />
      <QuickAddMenu
        note={
          view?.next
            ? {
                subjectId: view.next.occurrence.subjectId,
                courseSeriesId: view.next.occurrence.seriesId,
                courseDate: view.next.occurrence.originalDate,
              }
            : undefined
        }
      />
      {postpone.sheet}
    </View>
  );
}
