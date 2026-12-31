import { createSubject } from '@/modules/academic';
import { getAccountOwner, setAccountOwner } from '@/modules/identity';
import { pendingCount, syncOnce, type SyncStatus } from '@/modules/platform';
import { addAttachment, createNote } from '@/modules/productivity';
import type { Db } from '@/shared/db';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { unsyncedCount } from './account';
import { backupNow, type BackupNowDeps } from './backupNow';

const USER = 'user-1';

/** Fichiers présents sur le téléphone. */
const mockOnPhone = new Set<string>();
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc', cache: 'cache' },
  File: class {
    exists: boolean;
    constructor(_root: string, path: string) {
      this.exists = mockOnPhone.has(path);
    }
  },
  Directory: class {},
}));

/** Comme `runSync` : lance la vraie synchronisation sur un faux serveur, ou échoue hors ligne. */
function fakeDeps(server: FakeServer, offline = false): BackupNowDeps & { calls: number } {
  let state: SyncStatus = { state: 'idle', lastError: null };
  const deps = {
    calls: 0,
    run: async (db: Db) => {
      deps.calls++;
      if (offline) {
        state = { state: 'offline', lastError: 'errors.network' };
        return null;
      }
      const report = await syncOnce(db, server.remote());
      state = { state: 'idle', lastError: null };
      return report;
    },
    status: () => state,
  };
  return deps;
}

describe('« Sauvegarder maintenant » (avec un compte)', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-11-08T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('envoie tout sur le compte et dit quand', async () => {
    const db = await createTestDb();
    const server = new FakeServer();
    await setAccountOwner(db, USER);
    await createSubject(db, { name: 'Maths', colorId: 'blue' });
    expect(await pendingCount(db)).toBe(1);

    const result = await backupNow(db, USER, fakeDeps(server));
    expect(result).toEqual({ kind: 'saved', at: '2026-11-08T10:00:00.000Z', pending: 0, files: 0 });
    expect(server.rows('subjects').map((r) => r.name)).toEqual(['Maths']);
    db.close();
  });

  it('relie d’abord au compte des données encore sans propriétaire', async () => {
    const db = await createTestDb();
    await createSubject(db, { name: 'Maths', colorId: 'blue' });
    const result = await backupNow(db, USER, fakeDeps(new FakeServer()));
    expect(result.kind).toBe('saved');
    expect(await getAccountOwner(db)).toBe(USER);
    db.close();
  });

  it('hors ligne : le dit, sans erreur, et garde les modifications en attente', async () => {
    const db = await createTestDb();
    await setAccountOwner(db, USER);
    await createSubject(db, { name: 'Maths', colorId: 'blue' });
    const result = await backupNow(db, USER, fakeDeps(new FakeServer(), true));
    expect(result).toEqual({ kind: 'offline' });
    expect(await pendingCount(db)).toBe(1);
    db.close();
  });

  it('une autre erreur est signalée comme telle', async () => {
    const db = await createTestDb();
    await setAccountOwner(db, USER);
    const deps: BackupNowDeps = {
      run: async () => null,
      status: () => ({ state: 'error', lastError: 'sync.error' }),
    };
    expect(await backupNow(db, USER, deps)).toEqual({ kind: 'error' });
    db.close();
  });

  it('un fichier pas envoyé : il est compté, ce n’est pas « tout sauvegardé »', async () => {
    const db = await createTestDb();
    await setAccountOwner(db, USER);
    const note = await createNote(db, { title: 'Cours', content: '' });
    await addAttachment(db, note, {
      kind: 'file',
      name: 'poly.pdf',
      mimeType: null,
      size: null,
      localPath: 'attachments/n/poly.pdf',
    });
    mockOnPhone.add('attachments/n/poly.pdf');
    const result = await backupNow(db, USER, fakeDeps(new FakeServer()));
    expect(result).toMatchObject({ kind: 'saved', pending: 0, files: 1 });
    // Effacer le téléphone perdrait ce fichier : il compte comme « pas envoyé ».
    expect(await unsyncedCount(db)).toBe(1);
    await db.runAsync("INSERT INTO sync_files VALUES ('attachments/n/poly.pdf', 'x')", []);
    expect(await unsyncedCount(db)).toBe(0);
    mockOnPhone.clear();
    db.close();
  });

  it.each(['updateRequired', 'consentRequired'] as const)(
    'refus du serveur (%s) : le dit, au lieu d’une erreur vague',
    async (state) => {
      const db = await createTestDb();
      const deps: BackupNowDeps = {
        run: async () => null,
        status: () => ({ state, lastError: `sync.${state}` }),
      };
      expect(await backupNow(db, USER, deps)).toEqual({ kind: state });
      db.close();
    },
  );

  it('n’envoie jamais les données d’un autre compte', async () => {
    const db = await createTestDb();
    await setAccountOwner(db, 'someone-else');
    const deps = fakeDeps(new FakeServer());
    expect(await backupNow(db, USER, deps)).toEqual({ kind: 'otherAccount' });
    expect(deps.calls).toBe(0);
    db.close();
  });
});
