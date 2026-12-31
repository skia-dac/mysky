import { createSubject, listSubjects } from '@/modules/academic';
import { getLastBackupAt } from '@/modules/identity';
import { isDatabaseDamaged, isDatabaseSound, type Db } from '@/shared/db';
import { AppError, userMessageKey } from '@/shared/errors';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import { autoBackupIfDue, BACKUPS_KEPT, listBackups, writeBackup } from './files';

jest.mock('expo-file-system', () => jest.requireActual('@/test/mocks/fileSystem'));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

const fs = jest.requireMock<typeof import('@/test/mocks/fileSystem')>('expo-file-system');
const day = (n: number) => new Date(Date.UTC(2026, 10, n, 10));

let db: Db & { close(): void };
let error: jest.SpyInstance;
beforeEach(async () => {
  fs.__files.clear();
  fs.__fail.clear();
  error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db = await createTestDb();
  await createSubject(db, { name: 'Maths', colorId: 'blue' });
});
afterEach(() => {
  jest.restoreAllMocks();
  error.mockRestore();
  db.close();
});

const fill = async () => {
  for (let n = 1; n <= BACKUPS_KEPT; n++) await writeBackup(db, day(n));
  return listBackups().map((b) => b.name);
};

/** La même base, dont le contrôle répond comme un fichier abîmé. */
const damaged = (): Db => ({
  ...db,
  getFirstAsync: async <T>(sql: string, params: (string | number | null)[]) =>
    sql.startsWith('PRAGMA quick_check')
      ? ({ quick_check: '*** in database main *** Page 3: btreeInitPage() returns error' } as T)
      : db.getFirstAsync<T>(sql, params),
});

describe('écriture de la copie quotidienne', () => {
  it('garde les 7 dernières et ne laisse pas de fichier inachevé', async () => {
    await fill();
    await writeBackup(db, day(8));
    const names = listBackups().map((b) => b.name);
    expect(names).toHaveLength(BACKUPS_KEPT);
    expect(names[0]).toContain('2026-11-08');
    expect(names.at(-1)).toContain('2026-11-02');
    expect([...fs.__files.keys()].some((k) => k.endsWith('.tmp'))).toBe(false);
    expect(listBackups()[0]!.createdAt).toBe('2026-11-08T10:00:00Z');
  });

  it('écriture impossible : les 7 anciennes copies restent, la date ne change pas', async () => {
    const before = await fill();
    const last = await getLastBackupAt(db);
    fs.__fail.add('file:///doc/backups/mysky.tmp');
    await expect(writeBackup(db, day(8))).rejects.toThrow('backup write failed');
    expect(listBackups().map((b) => b.name)).toEqual(before);
    expect(await getLastBackupAt(db)).toBe(last);
  });

  it.each([
    ['tronqué', (text: string) => text.slice(0, -20)],
    [
      'auquel il manque une ligne',
      (text: string) => text.replace(/"subjects":\[.*?\]/, '"subjects":[]'),
    ],
  ])(
    'fichier %s à la relecture : jamais gardé, les anciennes copies restent',
    async (_l, spoil) => {
      const before = await fill();
      const write = fs.File.prototype.write;
      jest.spyOn(fs.File.prototype, 'write').mockImplementation(function (
        this: InstanceType<typeof fs.File>,
        text: string,
      ) {
        write.call(this, spoil(text));
      });
      await expect(writeBackup(db, day(8))).rejects.toThrow('backup write failed');
      expect(listBackups().map((b) => b.name)).toEqual(before);
    },
  );

  it('base abîmée : rien n’est écrit ni supprimé, avec un message clair', async () => {
    const before = await fill();
    const e = await autoBackupIfDue(damaged(), new Date('2030-01-01')).catch((x: unknown) => x);
    expect(userMessageKey(e)).toBe('backup.damaged');
    expect(i18n.exists('backup.damaged')).toBe(true);
    expect(listBackups().map((b) => b.name)).toEqual(before);
  });
});

describe('base abîmée ou non', () => {
  it('contrôle rapide', async () => {
    expect(await isDatabaseSound(db)).toBe(true);
    expect(await isDatabaseSound(damaged())).toBe(false);
    const failing = (message: string) => ({
      getFirstAsync: async () => {
        throw new Error(message);
      },
    });
    expect(await isDatabaseSound(failing('database disk image is malformed'))).toBe(false);
    await expect(isDatabaseSound(failing('database is locked'))).rejects.toThrow('locked');
    expect(await listSubjects(db)).toHaveLength(1);
  });

  it('seule une vraie corruption compte, même enveloppée', () => {
    const native = new Error(
      "Calling the 'execAsync' function has failed\n→ Caused by: Error code 26: file is not a database",
    );
    expect(isDatabaseDamaged(native)).toBe(true);
    expect(isDatabaseDamaged(new AppError('unknown', 'x', { cause: native }))).toBe(true);
    for (const message of [
      'Base locale en version 99, app en version 20.',
      'database is locked',
      'database or disk is full',
      'malformed JSON',
      'no such column: x',
    ])
      expect(isDatabaseDamaged(new AppError('unknown', message))).toBe(false);
    expect(isDatabaseDamaged(undefined)).toBe(false);
  });
});
