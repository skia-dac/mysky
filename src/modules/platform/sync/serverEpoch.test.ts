import type { SupabaseClient } from '@supabase/supabase-js';

import { createSubject, listSubjects, updateSubject } from '@/modules/academic';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { syncOnce } from './engine';
import { followServerEpoch } from './serverEpoch';

const reply = { data: null as unknown, error: null as unknown };
const client = {
  from: () => ({ select: () => ({ limit: async () => reply }) }),
} as unknown as SupabaseClient;
const epoch = (value: string) => Object.assign(reply, { data: [{ epoch: value }], error: null });

describe('serveur remis à une date passée', () => {
  it('annoncé par son époque : le téléphone renvoie ce que le serveur a perdu, une seule fois', async () => {
    const db = await createTestDb();
    const server = new FakeServer();
    const id = await createSubject(db, { name: 'Ancien', colorId: 'blue' } as never);
    epoch('e1');
    await followServerEpoch(db, client);
    await syncOnce(db, server.remote());
    const copy = structuredClone(server.tables);
    await updateSubject(db, id, { name: 'Récent', colorId: 'blue' } as never);
    await syncOnce(db, server.remote());

    server.tables = copy;
    server.applied.clear();
    epoch('e2');
    await followServerEpoch(db, client);
    await syncOnce(db, server.remote());
    expect(server.rows('subjects').map((r) => r.name)).toEqual(['Récent']);
    expect((await listSubjects(db)).map((s) => s.name)).toEqual(['Récent']);

    await followServerEpoch(db, client);
    expect((await syncOnce(db, server.remote())).pushed).toBe(0);
    db.close();
  });

  it('illisible : la synchronisation s’arrête ; table absente (ancien SQL) : elle continue', async () => {
    const db = await createTestDb();
    Object.assign(reply, { data: null, error: { message: 'Network request failed' } });
    await expect(followServerEpoch(db, client)).rejects.toMatchObject({ code: 'network' });
    Object.assign(reply, { data: null, error: { code: 'PGRST205', message: 'x' } });
    await expect(followServerEpoch(db, client)).resolves.toBeUndefined();
    db.close();
  });
});
