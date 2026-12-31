import type { SQLiteDatabase } from 'expo-sqlite';

import { createSubject, listSubjects } from '@/modules/academic';
import { migrate, migrations } from '@/shared/db';
import { asDb } from '@/shared/db/compat';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { createSnapshot, restoreSnapshot } from '../backup/snapshot';
import { syncOnce } from './engine';

const subject = { name: 'Maths', colorId: 'blue' };

/**
 * Base occupée : les deux premiers essais de chaque transaction échouent, à la validation (tout est
 * annulé). Le corps est donc rejoué : ses compteurs ne doivent pas s'additionner.
 */
async function busyDb(upTo?: number) {
  const inner = await createTestDb(upTo);
  let failures = 0;
  const begin = inner.withExclusiveTransactionAsync.bind(inner);
  const raw = {
    ...inner,
    withExclusiveTransactionAsync: (task: Parameters<typeof begin>[0]) =>
      begin(async (txn) => {
        await task(txn);
        if (failures++ % 3 < 2) throw new Error('Error code 5: database is locked');
      }),
  };
  return {
    db: asDb(raw as unknown as SQLiteDatabase),
    attempts: () => failures,
    close: inner.close,
  };
}

describe('base occupée : toutes les transactions réessaient', () => {
  it('écriture et restauration', async () => {
    const { db, attempts, close } = await busyDb();
    await createSubject(db, subject);
    expect(attempts()).toBe(3);
    expect(await listSubjects(db)).toHaveLength(1);

    await restoreSnapshot(db, await createSnapshot(db));
    // Écriture, lecture de la copie, restauration : trois transactions, trois essais chacune.
    expect(attempts()).toBe(9);
    expect(await listSubjects(db)).toHaveLength(1);
    close();
  });

  it('migration', async () => {
    const { db, attempts, close } = await busyDb(migrations.length - 1);
    expect(await migrate(db, migrations)).toBe(migrations.length);
    expect(attempts()).toBe(3);
    close();
  });

  it('réception : chaque ligne n’est comptée qu’une fois', async () => {
    const server = new FakeServer();
    const other = await createTestDb();
    await createSubject(other, subject);
    await syncOnce(other, server.remote());
    const { db, close } = await busyDb();
    expect((await syncOnce(db, server.remote())).pulled).toBe(1);
    expect(await listSubjects(db)).toHaveLength(1);
    close();
    other.close();
  });

  it('une autre erreur n’est pas réessayée ; la base reste le même objet', async () => {
    const inner = await createTestDb();
    const run = jest.fn(async () => {
      throw new Error('disk I/O error');
    });
    const raw = { ...inner, withExclusiveTransactionAsync: run } as unknown as SQLiteDatabase;
    const db = asDb(raw);
    expect(asDb(raw)).toBe(db);
    await expect(db.withExclusiveTransactionAsync(async () => undefined)).rejects.toThrow('disk');
    expect(run).toHaveBeenCalledTimes(1);
    inner.close();
  });
});
