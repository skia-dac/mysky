import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { i18n } from '@/shared/i18n';

import ResetPasswordScreen from '../auth/reset';

let mockParams: { code?: string } = {};
let mockProvider = 'email';
const mockComplete = jest.fn();
const mockUpdate = jest.fn();

jest.mock('expo-router', () => ({
  router: { dismissTo: jest.fn() },
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('@/shared/ui', () => ({ ...jest.requireActual('@/shared/ui'), showInfo: jest.fn() }));
jest.mock('@/modules/identity', () => ({
  ...jest.requireActual('@/modules/identity'),
  completeFromUrl: (...args: unknown[]) => mockComplete(...args),
  updatePassword: (...args: unknown[]) => mockUpdate(...args),
  redirectUrl: (path: string) => `mysky://${path}`,
  useAuth: () => ({
    session: { user: { email: 'awa@example.com', identities: [{ provider: mockProvider }] } },
  }),
}));

const t = (key: string) => i18n.t(key);
const next = 'riz mangue pluie';

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  mockParams = {};
  mockProvider = 'email';
  mockComplete.mockReset();
  mockUpdate.mockReset().mockResolvedValue({ othersSignedOut: true });
});

async function open() {
  await render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <ResetPasswordScreen />
    </SafeAreaProvider>,
  );
  await act(async () => {});
}
async function save() {
  await fireEvent.changeText(screen.getByLabelText(t('auth.newPassword')), next);
  await fireEvent.changeText(screen.getByLabelText(t('auth.confirm')), next);
  await fireEvent.press(screen.getByText(t('auth.savePassword')));
  await act(async () => {});
}
const base = { email: 'awa@example.com', password: next, confirm: next };

describe('nouveau mot de passe', () => {
  it('ouvert depuis le Compte : demande l’ancien', async () => {
    await open();
    await fireEvent.changeText(screen.getByLabelText(t('auth.currentPassword')), 'ancien');
    await save();
    expect(mockUpdate).toHaveBeenCalledWith({ ...base, current: 'ancien' });
  });

  it('après un lien accepté : ne le demande jamais', async () => {
    mockParams = { code: 'abc' };
    mockComplete.mockResolvedValue(true);
    await open();
    expect(screen.queryByLabelText(t('auth.currentPassword'))).toBeNull();
    await save();
    expect(mockUpdate).toHaveBeenCalledWith(base);
  });

  it('compte Google ou Apple seul : rien à demander', async () => {
    mockProvider = 'google';
    await open();
    expect(screen.queryByLabelText(t('auth.currentPassword'))).toBeNull();
  });

  it('code inventé alors qu’une session est ouverte : l’ancien reste demandé', async () => {
    mockParams = { code: 'invente' };
    mockComplete.mockResolvedValue(false);
    await open();
    expect(screen.getByLabelText(t('auth.currentPassword'))).toBeTruthy();
  });
});
