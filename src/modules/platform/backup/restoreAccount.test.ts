import { createSubject } from '@/modules/academic';
import { setAccountOwner } from '@/modules/identity';
import {
  createNote,
  createWorkItem,
  deleteNote,
  getNote,
  listNotes,
  saveNoteContent,
} from '@/modules/productivity';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { conflictCount, pendingCount, syncOnce } from '../sync/engine';
import { restoreBackup } from './files';
import { createSnapshot } from './snapshot';

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeEach(async () => {
  db = await createTestDb();
});
afterEach(() => db.close());

describe('« Revenir à une copie » quand on a un compte', () => {
  it('une note supprimée ou modifiée par erreur revient, sur tous les téléphones, et y reste', async () => {
    const other = await createTestDb();
    const server = new FakeServer();
    await setAccountOwner(db, 'u');
    const gone = await createNote(db, { title: 'Supprimée', content: 'important' });
    const edited = await createNote(db, { title: 'Modifiée', content: 'long texte' });
    const same = await createSubject(db, { name: 'Maths', colorId: 'blue' } as never);
    await syncOnce(db, server.remote());
    const copy = await createSnapshot(db);

    await deleteNote(db, gone);
    await saveNoteContent(db, edited, 'Modifiée', '');
    const added = await createNote(db, { title: 'Depuis', content: 'x' });
    await syncOnce(db, server.remote());
    await syncOnce(other, server.remote());

    await restoreBackup(db, copy);
    // Compté tout de suite : effacer le téléphone hors ligne préviendrait. La matière n'a pas bougé.
    expect(await pendingCount(db)).toBe(2);
    await syncOnce(db, server.remote());
    await syncOnce(other, server.remote());
    await syncOnce(db, server.remote());
    for (const d of [db, other]) {
      expect((await getNote(d, gone))?.content).toBe('important');
      expect((await getNote(d, edited))?.content).toBe('long texte');
      expect((await getNote(d, added))?.content).toBe('x');
      expect(await conflictCount(d)).toBe(0);
    }
    expect(server.rows('subjects').find((r) => r.id === same)?.version).toBe(1);
    other.close();
  });

  it('sans compte : la copie remplace tout, comme avant', async () => {
    await createNote(db, { title: 'Avant', content: '' });
    const copy = await createSnapshot(db);
    await createNote(db, { title: 'Après', content: '' });
    await createWorkItem(db, 'task', { title: 'T', priority: 'normal', status: 'todo' } as never);
    await restoreBackup(db, copy);
    expect((await listNotes(db)).map((n) => n.title)).toEqual(['Avant']);
  });
});
