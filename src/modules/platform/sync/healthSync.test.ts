import type { SupabaseClient } from '@supabase/supabase-js';

import {
  createCheckpoint,
  createHabit,
  deleteMoodLog,
  getMoodLog,
  listCheckpoints,
  saveMoodLog,
  updateCheckpoint,
} from '@/modules/productivity';
import type { Db } from '@/shared/db';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { conflictCount, pendingCount, syncOnce, type Mutation, type RemoteApi } from './engine';
import {
  applyHealthChoice,
  finishHealthRemoval,
  followHealthChoice,
  healthOnlyHereCount,
  healthRemovalPending,
  isHealthSyncOn,
} from './healthSync';

const DAY = '2026-09-24';

describe('humeur et poids : accord séparé', () => {
  let server: FakeServer;
  let sent: Mutation[];
  let remote: RemoteApi;
  let a: Db & { close(): void };
  let b: Db & { close(): void };

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date('2026-09-24T08:00:00.000Z') });
    server = new FakeServer();
    sent = [];
    const real = server.remote();
    remote = {
      push: (m) => {
        sent.push(...m);
        return real.push(m);
      },
      pull: (...args) => real.pull(...args),
    };
    a = await createTestDb();
    b = await createTestDb();
  });
  afterEach(() => {
    a.close();
    b.close();
    jest.useRealTimers();
  });

  const at = (time: string) => jest.setSystemTime(new Date(`2026-09-24T${time}:00.000Z`));
  /** Comme runner.ts : choix du compte, échange, puis vidage du serveur s'il le faut. */
  const sync = async (db: Db, choice?: boolean) => {
    await applyHealthChoice(db, choice);
    await syncOnce(db, remote);
    await finishHealthRemoval(db, remote);
  };
  const point = (habitId: string, weightKg: number | null, date = DAY) => ({
    habitId,
    date,
    weightKg,
    photoPath: null,
    note: 'jambe lourde',
  });
  async function fill(db: Db) {
    const habitId = await createHabit(db, { name: 'Sport', tracksBody: true });
    const checkpointId = await createCheckpoint(db, point(habitId, 72.5));
    await saveMoodLog(db, { date: DAY, mood: 2, energy: 3, note: 'fatigué' });
    return { habitId, checkpointId };
  }
  const weights = async (db: Db, habitId: string) =>
    (await listCheckpoints(db, habitId)).map((c) => [c.weightKg, c.note]);

  it('éteint par défaut : rien de santé ne part, et rien n’est annoncé « à envoyer »', async () => {
    const { habitId } = await fill(a);
    await sync(a);
    expect(sent.map((m) => m.entity).sort()).toEqual(['habit_checkpoints', 'habits']);
    const json = JSON.stringify([sent, server.rows('habit_checkpoints')]);
    expect(json).not.toMatch(/weight_kg|72\.5|jambe|fatigué/);
    expect(await pendingCount(a)).toBe(0);
    expect(await healthOnlyHereCount(a)).toBe(2);
    expect(await weights(a, habitId)).toEqual([[72.5, 'jambe lourde']]);
    expect(await getMoodLog(a, DAY)).toMatchObject({ mood: 2 });
  });

  it('éteint : une modification faite sur un autre téléphone n’efface pas le poids', async () => {
    const { habitId, checkpointId } = await fill(a);
    await sync(a);
    await sync(b);
    at('09:00');
    await updateCheckpoint(b, checkpointId, point(habitId, 80, '2026-09-23'));
    await sync(b);
    await sync(a);
    expect(await listCheckpoints(a, habitId)).toMatchObject([
      { date: '2026-09-23', weightKg: 72.5, note: 'jambe lourde' },
    ]);

    // Même chose quand les deux ont modifié la ligne (réponse « conflit »), et sans faux conflit.
    at('10:00');
    await updateCheckpoint(a, checkpointId, point(habitId, 71, '2026-09-23'));
    at('11:00');
    await updateCheckpoint(b, checkpointId, point(habitId, 80, '2026-09-22'));
    await sync(b);
    await sync(a);
    expect(await listCheckpoints(a, habitId)).toMatchObject([{ date: '2026-09-22', weightKg: 71 }]);
    expect(await conflictCount(a)).toBe(0);
    expect(JSON.stringify(sent)).not.toMatch(/weight_kg/);
  });

  it('accord donné : ce qui attendait part, et arrive sur l’autre téléphone', async () => {
    const { habitId } = await fill(a);
    await sync(a);
    await sync(b);
    await applyHealthChoice(a, true);
    expect(await pendingCount(a)).toBe(2);
    await sync(a, true);
    expect(await pendingCount(a)).toBe(0);
    expect(await healthOnlyHereCount(a)).toBe(0);
    await sync(b, true);
    expect(await weights(b, habitId)).toEqual([[72.5, 'jambe lourde']]);
    expect(await getMoodLog(b, DAY)).toMatchObject({ mood: 2, note: 'fatigué' });
    expect((await conflictCount(a)) + (await conflictCount(b))).toBe(0);
  });

  it('accord retiré : serveur vidé, téléphones intacts ; redonné : tout revient', async () => {
    const { habitId } = await fill(a);
    await sync(a, true);
    await sync(b, true);

    await sync(a, false);
    expect(await healthRemovalPending(a)).toBe(false);
    expect(
      JSON.stringify([server.rows('mood_logs'), server.rows('habit_checkpoints')]),
    ).not.toMatch(/72\.5|jambe|fatigué|"mood":2/);
    expect(server.rows('mood_logs')).toMatchObject([{ date: '', mood: 0, energy: 0, note: null }]);
    // Le second téléphone apprend le retrait à sa synchro suivante : ses valeurs restent.
    await sync(b, false);
    await sync(a, false);
    for (const db of [a, b]) {
      expect(await weights(db, habitId)).toEqual([[72.5, 'jambe lourde']]);
      expect(await getMoodLog(db, DAY)).toMatchObject({ mood: 2 });
      expect(await healthOnlyHereCount(db)).toBe(2);
      expect(await pendingCount(db)).toBe(0);
    }

    // Modifié et supprimé pendant que c'est éteint, puis accord redonné.
    at('12:00');
    await saveMoodLog(a, { date: DAY, mood: 5, energy: 5, note: null });
    await sync(a, true);
    await sync(b, true);
    await sync(a, true);
    expect(server.rows('mood_logs')).toMatchObject([{ date: DAY, mood: 5, deleted_at: null }]);
    expect(await getMoodLog(b, DAY)).toMatchObject({ mood: 5 });
    expect(server.rows('habit_checkpoints')).toMatchObject([{ weight_kg: 72.5 }]);
    expect(await conflictCount(a)).toBe(0);
  });

  it('un téléphone qui n’a pas encore vu le retrait ne perd rien en lisant le serveur vidé', async () => {
    const { habitId } = await fill(a);
    await sync(a, true);
    await sync(b, true);
    await sync(a, false);
    await syncOnce(b, remote);
    expect(await weights(b, habitId)).toEqual([[72.5, 'jambe lourde']]);
    expect(await getMoodLog(b, DAY)).toMatchObject({ mood: 2 });
  });

  it('humeur supprimée pendant que c’est éteint : pas recréée ailleurs une fois rallumé', async () => {
    await fill(a);
    await sync(a, true);
    await sync(a, false);
    const mood = await getMoodLog(a, DAY);
    await deleteMoodLog(a, mood!.id);
    await sync(a, true);
    await sync(b, true);
    expect(await getMoodLog(b, DAY)).toBeNull();
    expect(await pendingCount(a)).toBe(0);
  });

  it('vidage interrompu : repris à la synchro suivante, sans bloquer le reste', async () => {
    await fill(a);
    await sync(a, true);
    await applyHealthChoice(a, false);
    server.loseNextResponse = true;
    await expect(finishHealthRemoval(a, remote)).rejects.toThrow('network lost');
    expect(await healthRemovalPending(a)).toBe(true);
    await sync(a, false);
    expect(await healthRemovalPending(a)).toBe(false);
  });

  it('choix du compte illisible : rien n’est synchronisé ; jamais demandé : non, sans rien vider', async () => {
    const client = (reply: unknown) =>
      ({ auth: { getUser: async () => reply } }) as unknown as SupabaseClient;
    await expect(
      followHealthChoice(
        a,
        client({ data: { user: null }, error: { name: 'AuthRetryableFetchError' } }),
      ),
    ).rejects.toMatchObject({ code: 'network' });
    await followHealthChoice(a, client({ data: { user: { user_metadata: {} } }, error: null }));
    expect(await isHealthSyncOn(a)).toBe(false);
    expect(await healthRemovalPending(a)).toBe(false);
    await followHealthChoice(
      a,
      client({ data: { user: { user_metadata: { health_sync: true } } }, error: null }),
    );
    expect(await isHealthSyncOn(a)).toBe(true);
  });
});
