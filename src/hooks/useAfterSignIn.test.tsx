import { renderHook } from '@testing-library/react-native';

import { createSubject } from '@/modules/academic';
import { setAccountOwner } from '@/modules/identity';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import { useAfterSignIn } from './useAfterSignIn';

let mockDb: Db & { close(): void };
const mockConfirm = jest.fn(async (_title: string, _message: string) => false);
const mockSignOut = jest.fn(async () => undefined);
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => ({ router: { dismissTo: jest.fn() } }));
jest.mock('@/shared/ui', () => ({
  confirmDestructive: (title: string, message: string) => mockConfirm(title, message),
}));
jest.mock('@/modules/identity', () => ({
  ...jest.requireActual('@/modules/identity'),
  hasConsent: () => true,
  signOut: () => mockSignOut(),
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user-b' } } } }) },
  }),
}));

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  mockDb = await createTestDb();
  mockConfirm.mockClear();
});
afterEach(() => mockDb.close());

const message = async () => {
  const { result } = await renderHook(() => useAfterSignIn());
  await result.current();
  return mockConfirm.mock.calls[0]![1];
};

it('autre compte sur ce téléphone : tout est envoyé, dit que ses données restent sur son compte', async () => {
  await setAccountOwner(mockDb, 'user-a');
  expect(await message()).toContain(i18n.t('account.otherConfirmMessage'));
});

it('modifications jamais envoyées : le dit avec leur nombre, sans prétendre qu’elles sont sauvées', async () => {
  await setAccountOwner(mockDb, 'user-a');
  await createSubject(mockDb, { name: 'Maths', colorId: 'blue' } as never);
  const text = await message();
  expect(text).toMatch(/^1 .*perdu pour toujours/);
  expect(text).not.toContain(i18n.t('account.otherConfirmMessage'));
  expect(mockSignOut).toHaveBeenCalled();
});
