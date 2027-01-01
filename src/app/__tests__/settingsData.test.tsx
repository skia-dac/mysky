import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, type AlertButton } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { setAccountOwner } from '@/modules/identity';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import SettingsScreen from '../settings';

let mockDb: Db & { close(): void };
const signedOut = { enabled: false, loading: false, session: null, userId: null, email: null };
const mockAuth: Record<string, unknown> = signedOut;
const mockShare = jest.fn(async (_db: unknown) => true);
const mockRestore = jest.fn(async () => undefined);

jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true },
    useLocalSearchParams: () => ({}),
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
    useSegments: () => [],
    Stack: { Screen: () => null },
    Link: () => null,
  };
});
jest.mock('@/modules/identity', () => ({
  ...jest.requireActual('@/modules/identity'),
  useAuth: () => mockAuth,
}));
jest.mock('@/modules/platform', () => ({
  ...jest.requireActual('@/modules/platform'),
  hasPermission: async () => true,
  ensurePermission: async () => true,
  listBackups: () => [
    { name: 'a', uri: 'file:///a', size: 2048, createdAt: '2026-11-08T10:00:00Z' },
  ],
  readBackup: async () => ({ createdAt: '2026-11-08T10:00:00.000Z', tables: {} }),
  restoreBackup: () => mockRestore(),
  shareDataExport: (db: unknown) => mockShare(db),
}));
jest.useFakeTimers({ now: new Date(2026, 10, 9, 10, 18) });

beforeAll(async () => {
  await i18n.changeLanguage('fr');
  mockDb = await createTestDb();
});
afterAll(() => mockDb.close());
beforeEach(() => {
  mockShare.mockClear();
  mockRestore.mockClear();
});
afterEach(() => jest.restoreAllMocks());

const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => {});
};
const t = (key: string) => i18n.t(key);

/** Répond à la première boîte avec ce bouton ; garde tous les messages montrés. */
function answer(choice: string) {
  const shown: string[] = [];
  jest.spyOn(Alert, 'alert').mockImplementation((_title, message, buttons?: AlertButton[]) => {
    shown.push(message ?? '');
    buttons?.find((b) => b.text === choice)?.onPress?.();
  });
  return shown;
}

async function open() {
  await render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <GestureHandlerRootView>
        <SettingsScreen />
      </GestureHandlerRootView>
    </SafeAreaProvider>,
  );
  await flush();
}

async function restoreFirstCopy() {
  await open();
  await fireEvent.press(screen.getByRole('button', { name: t('backup.restore') }));
  await flush();
  await fireEvent.press(screen.getByRole('button', { name: /8 nov/ }));
  await act(async () => jest.advanceTimersByTime(2000));
  await flush();
}

describe('Réglages › Mes données', () => {
  it('« Exporter mes données » avertit avant de partager', async () => {
    const shown = answer(t('data.exportConfirm'));
    await open();
    await fireEvent.press(screen.getByRole('button', { name: t('data.export') }));
    await flush();
    expect(shown).toEqual([t('data.exportMessage')]);
    expect(mockShare).toHaveBeenCalledWith(mockDb);
  });

  it('avertissement refusé : rien n’est partagé', async () => {
    answer(t('common.cancel'));
    await open();
    await fireEvent.press(screen.getByRole('button', { name: t('data.export') }));
    await flush();
    expect(mockShare).not.toHaveBeenCalled();
  });

  it('revenir à une copie : téléphone relié à un compte, dit que la copie va aussi sur le compte', async () => {
    await setAccountOwner(mockDb, 'u1');
    const shown = answer(t('backup.restoreConfirm'));
    await restoreFirstCopy();
    expect(shown[0]).toMatch(/reviendra sur ce téléphone et sur ton compte/);
    expect(mockRestore).toHaveBeenCalledTimes(1);
    await setAccountOwner(mockDb, null);
  });

  it('revenir à une copie : sans compte, n’en parle pas', async () => {
    const shown = answer(t('common.cancel'));
    await restoreFirstCopy();
    expect(shown).toHaveLength(1);
    expect(shown[0]).not.toMatch(/compte/);
    expect(mockRestore).not.toHaveBeenCalled();
  });
});
