import { act, render, screen } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { useToday } from './useNow';

const Day = () => <Text>{useToday()}</Text>;
const listeners = new Set<(s: AppStateStatus) => void>();

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 8, 23, 23, 59, 30) });
  listeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) } as ReturnType<
      typeof AppState.addEventListener
    >;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('le jour change à minuit, puis au retour de l’app', async () => {
  await render(<Day />);
  expect(screen.getByText('2026-09-23')).toBeTruthy();
  await act(async () => void jest.advanceTimersByTime(31_000));
  expect(screen.getByText('2026-09-24')).toBeTruthy();
  // Téléphone en veille deux jours : les minuteurs n'ont pas avancé.
  jest.setSystemTime(new Date(2026, 8, 26, 8, 0));
  await act(async () => listeners.forEach((l) => l('active')));
  expect(screen.getByText('2026-09-26')).toBeTruthy();
});
