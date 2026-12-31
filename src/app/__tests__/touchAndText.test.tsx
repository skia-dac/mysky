/** Zones de toucher de 48, états visibles sans la couleur, plafonds du texte grossi. */
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { NoteContent } from '@/components/NoteContent';
import { ProgressHeatmap } from '@/components/ProgressHeatmap';
import { SubtaskList } from '@/components/SubtaskList';
import { addSubtask, type Habit, type HabitLog } from '@/modules/productivity';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { minTouchSize, variantMaxFontSizeMultiplier } from '@/shared/theme';
import { createTestDb } from '@/test/memoryDb';

import HabitDetailScreen from '../habits/[id]';
import TodayLayoutScreen from '../today-layout';

let mockDb: Db & { close(): void };
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'h1' }),
  Stack: { Screen: () => null },
}));

const TODAY = '2026-09-23';
const habit: Habit = {
  id: 'h1',
  name: 'Lire',
  position: 0,
  icon: 'check-circle',
  colorId: 'blue',
  frequency: 'daily',
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  timesPerWeek: 1,
  target: 2,
  unit: null,
  reminderTime: null,
  autoStudy: false,
  tracksBody: false,
};
const log = (date: string, status: string, count: number) =>
  ({ id: date, habitId: 'h1', date, status, count }) as unknown as HabitLog;
const mockLogs = [
  log('2026-09-18', 'done', 2),
  log('2026-09-19', 'missed', 0),
  log('2026-09-20', 'excused', 0),
  log('2026-09-21', 'done', 1),
];
const mockHabit = habit;
jest.mock('@/hooks/useHabits', () => ({
  useHabits: () => ({ habits: [mockHabit], logs: mockLogs, loading: false, today: '2026-09-23' }),
}));

beforeAll(async () => {
  await i18n.changeLanguage('fr');
  mockDb = await createTestDb();
});
afterAll(() => mockDb.close());

const size = (node: { props: { style?: unknown } }) =>
  StyleSheet.flatten(node.props.style as never) as Record<string, number>;

it('la zone minimale est de 48', () => expect(minTouchSize).toBe(48));

describe('calendrier d’une habitude', () => {
  it('fait, pas fait, excusé et commencé ont chacun leur icône, pas seulement une couleur', async () => {
    await render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 360, height: 780 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <HabitDetailScreen />
      </SafeAreaProvider>,
    );
    expect(screen.getByTestId('day-2026-09-18-check')).toBeTruthy();
    expect(screen.getByTestId('day-2026-09-19-x')).toBeTruthy();
    expect(screen.getByTestId('day-2026-09-20-slash')).toBeTruthy();
    expect(screen.getByTestId('day-2026-09-21-minus')).toBeTruthy();
    // Aujourd'hui, rien de noté : pas d'icône.
    expect(screen.queryByTestId(new RegExp(`^day-${TODAY}-`))).toBeNull();
    const day = screen.getByRole('button', { name: /· excusé$/ });
    expect(size(day).minHeight).toBeGreaterThanOrEqual(48);
  });
});

it('sous-tâches : monter, descendre et retirer font 48 × 48', async () => {
  await addSubtask(mockDb, 'task', 't1', 'Lire');
  await addSubtask(mockDb, 'task', 't1', 'Résumer');
  await render(<SubtaskList kind="task" workId="t1" />);
  const remove = await screen.findAllByRole('button', { name: i18n.t('subtasks.remove') });
  const all = [
    ...remove,
    screen.getByRole('button', { name: i18n.t('subtasks.up') }),
    screen.getByRole('button', { name: i18n.t('subtasks.down') }),
  ];
  expect(all).toHaveLength(4);
  for (const b of all) expect(size(b)).toMatchObject({ width: 48, height: 48 });
});

it('ordre d’Aujourd’hui : flèches de 48 × 48', async () => {
  await render(<TodayLayoutScreen />);
  const arrows = await screen.findAllByRole('button', { name: i18n.t('subtasks.up') });
  for (const b of arrows) expect(size(b)).toMatchObject({ width: 48, height: 48 });
});

it('case d’une checklist de note : 48 de haut', async () => {
  await render(<NoteContent content={'- [ ] Réviser'} onToggleCheck={jest.fn()} />);
  expect(size(screen.getByRole('checkbox')).minHeight).toBeGreaterThanOrEqual(48);
});

describe('texte grossi', () => {
  it('contenu, sections et étiquettes vont à 200 % ; les grands titres plafonnent plus tôt', () => {
    expect(variantMaxFontSizeMultiplier).toEqual({
      numeral: 1.2,
      display: 1.3,
      title: 1.4,
      headline: 1.4,
      heading: 2,
      body: 2,
      bodyStrong: 2,
      input: 2,
      caption: 2,
      label: 2,
    });
  });

  it('grille de l’année : les étiquettes de 12 pt de haut ne grossissent pas (elles seraient coupées)', async () => {
    await render(<ProgressHeatmap habits={[habit]} logs={mockLogs} today={TODAY} />);
    for (const label of [...screen.getAllByText('L'), ...screen.getAllByText(/^sept/i)])
      expect(label.props.maxFontSizeMultiplier).toBe(1);
  });
});
