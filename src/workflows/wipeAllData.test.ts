import { createSubject, listSubjects } from '@/modules/academic';
import { createTestDb } from '@/test/memoryDb';

import { wipeAllData } from './wipeAllData';

jest.mock('expo-file-system', () => jest.requireActual('@/test/mocks/fileSystem'));
jest.mock('expo-notifications', () => ({
  cancelAllScheduledNotificationsAsync: jest.fn(async () => undefined),
}));

const fs = jest.requireMock<typeof import('@/test/mocks/fileSystem')>('expo-file-system');

it('« Supprimer toutes mes données » efface aussi le cache, les copies et la base abîmée', async () => {
  const db = await createTestDb();
  await createSubject(db, { name: 'Maths', colorId: 'blue' });
  for (const path of [
    'cache/mysky-export-2027-01-01.json',
    'cache/DocumentPicker/a/cv.pdf',
    'cache/divers.bin',
    'doc/backups/mysky-2026-11-08T10-00-00.json',
    'doc/backups/mysky.tmp',
    'doc/damaged/2026-11-08/mysky.db',
    'doc/damaged/2026-11-08/mysky.db-wal',
    'doc/attachments/n1/photo.jpg',
  ])
    fs.__files.set(`file:///${path}`, 'x');

  await wipeAllData(db);
  expect(await listSubjects(db)).toEqual([]);
  expect([...fs.__files.keys()]).toEqual([]);
  db.close();
});
