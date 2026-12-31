import { act, render } from '@testing-library/react-native';

import { notifyChange } from '@/shared/db';

import { runSync } from './runner';
import { setSyncStatus } from './status';
import { SyncGate } from './SyncGate';

const mockDb = {};
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/modules/identity', () => ({
  ...jest.requireActual('@/modules/identity'),
  useAuth: () => ({ userId: 'u1' }),
}));
jest.mock('./runner', () => ({ runSync: jest.fn(), cancelSyncRetry: jest.fn() }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  setSyncStatus({ state: 'idle', lastError: null });
  jest.useRealTimers();
});

it('synchronise après une modification, sauf si le serveur attend une action de l’utilisateur', async () => {
  const change = async () => {
    await act(async () => {
      notifyChange(['notes']);
      jest.advanceTimersByTime(5000);
    });
  };
  await render(<SyncGate ready />);
  expect(runSync).toHaveBeenCalledTimes(1);
  await change();
  expect(runSync).toHaveBeenCalledTimes(2);
  for (const state of ['updateRequired', 'consentRequired'] as const) {
    setSyncStatus({ state });
    await change();
    expect(runSync).toHaveBeenCalledTimes(2);
  }
});
