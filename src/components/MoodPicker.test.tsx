import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { listMoodLogs } from '@/modules/productivity';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import { MoodPicker } from './MoodPicker';

let mockDb: Db & { close(): void };
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  mockDb = await createTestDb();
});
afterEach(() => mockDb.close());

it('à minuit : la note tapée reste à son jour, le nouveau jour repart de zéro', async () => {
  const view = await render(<MoodPicker date="2026-09-23" />);
  await flush();
  const radios = () => screen.getAllByRole('radio');
  await fireEvent.press(radios()[3]!);
  await fireEvent.press(radios()[7]!);
  await flush();
  await fireEvent.changeText(screen.getByLabelText(i18n.t('mood.note')), 'fatigué');
  await view.rerender(<MoodPicker date="2026-09-24" />);
  await flush();
  const logs = await listMoodLogs(mockDb, '2026-09-20', '2026-09-30');
  expect(logs).toMatchObject([{ date: '2026-09-23', mood: 4, energy: 3, note: 'fatigué' }]);
  expect(radios().filter((r) => r.props.accessibilityState.selected)).toHaveLength(0);
});
