import { getSupabase } from './client';
import { secureSessionStorage } from './secureStorage';
import { onSignedOut, signOut } from './service';

jest.mock('@/shared/config/env', () => ({
  env: { supabaseUrl: 'https://projet.supabase.co', supabaseAnonKey: 'cle' },
  accountsConfigured: () => true,
}));
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'x',
  getItemAsync: async (k: string) => mockStore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void mockStore.set(k, v),
  deleteItemAsync: async (k: string) => void mockStore.delete(k),
}));

const KEY = 'sb-projet-auth-token';
jest.setTimeout(90_000);

/** Vraie bibliothèque Supabase, sans réseau : le cas « téléphone effacé hors ligne ». */
it('hors ligne avec un jeton expiré : la session est bien effacée et l’app prévenue', async () => {
  const fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new TypeError('Network request failed'));
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) - 600;
  await secureSessionStorage.setItem(
    KEY,
    JSON.stringify({
      access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'u', exp })}.c2ln`,
      refresh_token: 'r',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: exp,
      user: { id: 'u', email: 'a@b.cm' },
    }),
  );
  const told = jest.fn();
  onSignedOut(told);
  await getSupabase()!.auth.stopAutoRefresh();
  await signOut();
  expect(await secureSessionStorage.getItem(KEY)).toBeNull();
  expect(told).toHaveBeenCalledTimes(1);
  fetchMock.mockRestore();
});
