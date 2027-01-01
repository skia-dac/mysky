import { act, render, screen } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AppState, type AppStateStatus } from 'react-native';

import { setAppLockEnabled } from '@/modules/identity';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import { LockGate } from './LockGate';

let mockDb: Db & { close(): void };
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-local-authentication', () => ({ authenticateAsync: jest.fn() }));

const listeners = new Set<(s: AppStateStatus) => void>();
const go = (s: AppStateStatus) => act(async () => listeners.forEach((l) => l(s)));
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => {});
};

beforeEach(async () => {
  jest.useFakeTimers();
  await i18n.changeLanguage('fr');
  mockDb = await createTestDb();
  listeners.clear();
  jest.mocked(LocalAuthentication.authenticateAsync).mockResolvedValue({ success: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) } as ReturnType<
      typeof AppState.addEventListener
    >;
  });
});
afterEach(() => {
  mockDb.close();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const cover = () => screen.queryByTestId('privacy-cover', { includeHiddenElements: true });

describe('cache de confidentialité', () => {
  it('verrou activé : recouvre l’app dès qu’elle n’est plus au premier plan, part au retour', async () => {
    await setAppLockEnabled(mockDb, true);
    await render(<LockGate />);
    await flush();
    expect(cover()).toBeNull();
    await go('inactive');
    expect(cover()).toBeTruthy();
    await go('background');
    expect(cover()).toBeTruthy();
    await go('active');
    expect(cover()).toBeNull();
  });

  it('retour après 30 s : écran verrouillé, plus le cache', async () => {
    await setAppLockEnabled(mockDb, true);
    await render(<LockGate />);
    await flush();
    jest.mocked(LocalAuthentication.authenticateAsync).mockResolvedValue({
      success: false,
      error: 'user_cancel',
    });
    await go('background');
    jest.advanceTimersByTime(31_000);
    await go('active');
    expect(cover()).toBeNull();
    expect(screen.getByText(i18n.t('lock.title'))).toBeTruthy();
  });

  it('verrou désactivé : aucun cache', async () => {
    await render(<LockGate />);
    await flush();
    await go('background');
    expect(cover()).toBeNull();
  });
});

it('iPhone : l’écran verrouillé est dans la fenêtre du dessus, pas dans un Modal', async () => {
  await setAppLockEnabled(mockDb, true);
  // Déverrouillage refusé : l'écran reste.
  jest.mocked(LocalAuthentication.authenticateAsync).mockResolvedValue({
    success: false,
    error: 'user_cancel',
  });
  await render(<LockGate />);
  await flush();
  await go('background');
  jest.advanceTimersByTime(60_000);
  await go('active');
  await flush();
  const tree = JSON.stringify(screen.toJSON());
  expect(screen.getByTestId('lock-screen')).toBeTruthy();
  expect(tree).not.toContain('"Modal"');
  expect(tree).toContain('FullWindowOverlay');
});
