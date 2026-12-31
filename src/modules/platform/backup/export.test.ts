import * as Sharing from 'expo-sharing';

import { createSubject } from '@/modules/academic';
import { setAccountOwner, setSyncCursor } from '@/modules/identity';
import { createNote } from '@/modules/productivity';
import { createTestDb } from '@/test/memoryDb';

import { createDataExport, EXPORT_TABLES, shareDataExport } from './export';
import { BACKUP_TABLES, LOCAL_ONLY_TABLES, parseSnapshot } from './snapshot';

jest.mock('expo-file-system', () => jest.requireActual('@/test/mocks/fileSystem'));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

const fs = jest.requireMock<typeof import('@/test/mocks/fileSystem')>('expo-file-system');
beforeEach(() => fs.__files.clear());

async function filledDb() {
  const db = await createTestDb();
  const subjectId = await createSubject(db, { name: 'Maths', colorId: 'blue' });
  await createNote(db, { title: 'Chapitre 1', content: 'Dérivées', subjectId });
  await createNote(db, { title: 'Chapitre 2', content: '' });
  await setAccountOwner(db, 'compte-secret');
  await setSyncCursor(db, 'notes', '2030-01-01T00:00:00.000Z');
  return db;
}

describe('exporter mes données', () => {
  it('toutes les tables saisies, aucune table de réglages ni de synchronisation', async () => {
    const db = await filledDb();
    const { data } = await createDataExport(db);
    const excluded = [...BACKUP_TABLES, ...LOCAL_ONLY_TABLES].filter((t) => !(t in data));
    expect(excluded.sort()).toEqual([
      'app_settings',
      'sync_conflicts',
      'sync_files',
      'sync_outbox',
    ]);
    db.close();
  });

  it('chaque ligne est présente, sans état de synchronisation ni compte', async () => {
    const db = await filledDb();
    const out = await createDataExport(db);
    for (const table of EXPORT_TABLES) {
      const row = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`, []);
      expect([table, out.data[table]!.length]).toEqual([table, row!.n]);
    }
    expect(out.data.notes!.map((n) => n.title).sort()).toEqual(['Chapitre 1', 'Chapitre 2']);
    expect(JSON.stringify(out)).not.toMatch(/compte-secret|sync_/);
    db.close();
  });

  it('partage un fichier du cache, lisible, que MySky refuse comme sauvegarde', async () => {
    const db = await filledDb();
    expect(await shareDataExport(db, new Date(2027, 0, 1, 12))).toBe(true);
    const uri = 'file:///cache/mysky-export-2027-01-01.json';
    expect(jest.mocked(Sharing.shareAsync).mock.calls[0]![0]).toBe(uri);
    const text = fs.__files.get(uri)!;
    expect(text).toContain('\n');
    await expect(parseSnapshot(db, text)).rejects.toThrow('backupUnreadable');
    db.close();
  });

  it('partage indisponible : aucun fichier écrit', async () => {
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(false);
    const db = await filledDb();
    expect(await shareDataExport(db)).toBe(false);
    expect(fs.__files.size).toBe(0);
    db.close();
  });
});
