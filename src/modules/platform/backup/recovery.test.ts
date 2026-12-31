import { createSubject, listSubjects } from '@/modules/academic';
import type { Db } from '@/shared/db';
import { createTestDb } from '@/test/memoryDb';

import { writeBackup } from './files';
import { deleteDamagedDatabases, recoverDatabase, setDamagedDatabaseAside } from './recovery';

jest.mock('expo-file-system', () => jest.requireActual('@/test/mocks/fileSystem'));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
let mockFresh: Db & { closeAsync: jest.Mock };
const mockOpen = jest.fn(async () => mockFresh);
jest.mock('@/shared/db', () => ({
  ...jest.requireActual('@/shared/db'),
  openDatabase: () => mockOpen(),
}));

const fs = jest.requireMock<typeof import('@/test/mocks/fileSystem')>('expo-file-system');
const live = 'file:///doc/SQLite/mysky.db';
const putDatabase = () => {
  fs.__files.set(live, 'db');
  fs.__files.set(`${live}-wal`, 'wal');
  fs.__files.set(`${live}-shm`, 'shm');
};
const paths = () => [...fs.__files.keys()].filter((k) => !k.includes('/backups/')).sort();

beforeEach(async () => {
  fs.__files.clear();
  fs.__fail.clear();
  mockOpen.mockClear();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockFresh = { ...(await createTestDb()), closeAsync: jest.fn(async () => undefined) };
  putDatabase();
});
afterEach(() => jest.restoreAllMocks());

describe('réparer une base abîmée', () => {
  it('déplace .db, -wal et -shm ensemble, sans rien effacer', () => {
    setDamagedDatabaseAside(new Date('2026-11-08T10:00:00.000Z'));
    const dir = 'file:///doc/damaged/2026-11-08T10-00-00.000Z/mysky.db';
    expect(paths()).toEqual([dir, `${dir}-shm`, `${dir}-wal`]);
    deleteDamagedDatabases();
    expect(paths()).toEqual([]);
  });

  it('un déplacement impossible remet tout en place et n’ouvre pas de base neuve', async () => {
    fs.__fail.add(live);
    await expect(recoverDatabase()).rejects.toThrow();
    expect(paths()).toEqual([live, `${live}-shm`, `${live}-wal`]);
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('remet la copie lisible la plus récente, puis ferme la base', async () => {
    const old = await createTestDb();
    await createSubject(old, { name: 'Maths', colorId: 'blue' });
    await writeBackup(old, new Date('2026-11-07T10:00:00.000Z'));
    old.close();
    fs.__files.set('file:///doc/backups/mysky-2026-11-08T10-00-00.json', '{"tronq');

    expect(await recoverDatabase()).toBe('2026-11-07T10:00:00Z');
    expect((await listSubjects(mockFresh)).map((s) => s.name)).toEqual(['Maths']);
    expect(mockFresh.closeAsync).toHaveBeenCalledTimes(1);
  });

  it('sans copie : base neuve et vide', async () => {
    expect(await recoverDatabase()).toBeNull();
    expect(await listSubjects(mockFresh)).toEqual([]);
    expect(mockFresh.closeAsync).toHaveBeenCalledTimes(1);
  });
});
