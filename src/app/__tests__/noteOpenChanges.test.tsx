import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { createNote, getNote, listNotes } from '@/modules/productivity';
import { notifyChange } from '@/shared/db/changes';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import NoteScreen from '../notes/[id]';

let mockDb: Db & { close(): void };
let mockParams: Record<string, string> = { id: 'new' };
const mockFail = { read: 0, save: 0 };
let mockPicked: unknown = null;
const mockToast = jest.fn();

jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true },
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
    useSegments: () => [],
    // Les boutons de l'en-tête (« Modifier ») sont rendus avec l'écran.
    Stack: {
      Screen: ({ options }: { options?: { headerRight?: () => React.ReactNode } }) =>
        options?.headerRight ? options.headerRight() : null,
    },
    Link: ({ children }: { children: React.ReactNode }) =>
      React.createElement(React.Fragment, null, children),
  };
});
jest.mock('@/modules/platform', () => ({
  ...jest.requireActual('@/modules/platform'),
  pickImage: async () => mockPicked,
  hasPermission: async () => true,
  ensurePermission: async () => true,
}));
// Lecture et enregistrement qu'on peut faire échouer N fois.
jest.mock('@/modules/productivity', () => {
  const actual = jest.requireActual('@/modules/productivity');
  return {
    ...actual,
    getNote: (db: unknown, id: string) => {
      if (mockFail.read > 0) {
        mockFail.read--;
        return Promise.reject(new Error('disk'));
      }
      return actual.getNote(db, id);
    },
    saveNoteContent: (db: unknown, id: string, title: string, content: string) => {
      if (mockFail.save > 0) {
        mockFail.save--;
        return Promise.reject(new Error('disk'));
      }
      return actual.saveNoteContent(db, id, title, content);
    },
  };
});
jest.mock('@/shared/ui', () => ({
  ...jest.requireActual('@/shared/ui'),
  showToast: (...args: unknown[]) => mockToast(...args),
}));
jest.useFakeTimers({ now: new Date(2026, 8, 23, 10, 18) });

beforeAll(async () => {
  await i18n.changeLanguage('fr');
  mockDb = await createTestDb();
});
afterAll(() => mockDb.close());
beforeEach(async () => {
  mockFail.read = 0;
  mockFail.save = 0;
  mockToast.mockClear();
  jest.mocked(router.back).mockClear();
  await mockDb.runAsync('DELETE FROM attachments', []);
  await mockDb.runAsync('DELETE FROM notes', []);
  await mockDb.runAsync('DELETE FROM sync_outbox', []);
});
afterEach(() => jest.restoreAllMocks());

const flush = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};
const wait = (ms: number) =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });

async function show(params: Record<string, string>) {
  mockParams = params;
  const view = await render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <NoteScreen />
    </SafeAreaProvider>,
  );
  await flush();
  return view;
}

const OLD = '2026-01-01T00:00:00.000Z';
/** Une note déjà synchronisée, modifiée pour la dernière fois le 1er janvier. */
async function syncedNote(title: string, content: string) {
  const id = await createNote(mockDb, { title, content });
  await mockDb.runAsync("UPDATE notes SET updated_at = ?, sync_status = 'synced' WHERE id = ?", [
    OLD,
    id,
  ]);
  await mockDb.runAsync('DELETE FROM sync_outbox', []);
  return id;
}

it('image d’abord (choix annulé), puis texte : la note est enregistrée, sans note vide', async () => {
  const v = await show({ id: 'new' });
  await fireEvent.press(screen.getByLabelText('Image'));
  await flush();
  await fireEvent.changeText(
    screen.getAllByLabelText(i18n.t('notes.titlePlaceholder'))[0]!,
    'Cours de droit',
  );
  await fireEvent.changeText(
    screen.getAllByLabelText(i18n.t('notes.contentPlaceholder')).at(-1)!,
    'Texte important',
  );
  await wait(1000);
  await flush();
  await v.unmount();
  await flush();
  const all = await listNotes(mockDb);
  expect(all.map((n) => [n.title, n.content])).toEqual([['Cours de droit', 'Texte important']]);
});
it('note modifiée ailleurs pendant qu’elle est ouverte : la nouvelle version s’affiche et reste', async () => {
  const id = await syncedNote('Courses', '- [ ] pain');
  const v = await show({ id });
  await mockDb.runAsync(
    "UPDATE notes SET content='- [ ] pain\n- [ ] lait\n- [ ] riz', version=version+1, updated_at='2026-09-23T09:00:00.000Z' WHERE id=?",
    [id],
  );
  await act(async () => notifyChange(['notes']));
  await flush();
  await fireEvent.press(screen.getAllByRole('checkbox')[0]!);
  await wait(1000);
  await flush();
  expect((await getNote(mockDb, id))!.content).toContain('lait');
  await v.unmount();
});
