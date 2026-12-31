import {
  cancelOccurrence,
  createCourse,
  createSubject,
  listCourseExceptions,
  listSubjects,
  updateSubject,
} from '@/modules/academic';
import { saveProfile, setSyncCursor } from '@/modules/identity';
import { createNote, deleteNote, listNotes, updateNote } from '@/modules/productivity';
import { migrate, migrations, type Db } from '@/shared/db';
import { FakeServer } from '@/test/fakeServer';
import { createTestDb } from '@/test/memoryDb';

import { canRestore, ignoreConflict, listConflicts, restoreConflict } from './conflicts';
import { conflictCount, pendingCount, repairStuckRows, syncOnce } from './engine';
import { resendEverything } from './resend';

const subject = { name: 'Maths', colorId: 'blue' };

describe('synchronisation', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-24T08:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('envoie les données d’un téléphone et les retrouve sur un autre', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await createNote(a, { title: 'Chapitre 1', content: 'Dérivées', subjectId: id });
    expect(await pendingCount(a)).toBe(2);

    const ra = await syncOnce(a, server.remote());
    expect(ra.pushed).toBe(2);
    expect(await pendingCount(a)).toBe(0);
    expect(server.rows('subjects')[0]).toMatchObject({ id, name: 'Maths', version: 1 });
    const local = await a.getFirstAsync<{ sync_status: string; version: number }>(
      'SELECT sync_status, version FROM subjects WHERE id = ?',
      [id],
    );
    expect(local).toEqual({ sync_status: 'synced', version: 1 });

    const rb = await syncOnce(b, server.remote());
    expect(rb.pulled).toBe(2);
    expect((await listSubjects(b)).map((s) => s.name)).toEqual(['Maths']);
    expect((await listNotes(b)).map((n) => n.title)).toEqual(['Chapitre 1']);
    // Rien n'est renvoyé par B : ce qu'il a reçu n'est pas une modification locale.
    expect(await pendingCount(b)).toBe(0);
    a.close();
    b.close();
  });

  it('fait suivre les modifications et les suppressions', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    const note = await createNote(a, { title: 'À supprimer', content: '' });
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());

    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Mathématiques' });
    await deleteNote(b, note);
    await syncOnce(b, server.remote());
    await syncOnce(a, server.remote());
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['Mathématiques']);
    expect(await listNotes(a)).toEqual([]);
    expect(server.rows('subjects')[0]?.version).toBe(2);
    a.close();
    b.close();
  });

  it('conflit : la modification la plus récente gagne, l’autre est gardée de côté', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());

    // A modifie à 9 h (hors ligne), B à 10 h ; B synchronise d'abord.
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Version A' });
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Version B' });
    await syncOnce(b, server.remote());

    const ra = await syncOnce(a, server.remote());
    expect(ra.conflicts).toBe(1);
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['Version B']);
    expect(await conflictCount(a)).toBe(1);
    const kept = await a.getFirstAsync<{ local_payload: string }>(
      'SELECT local_payload FROM sync_conflicts',
      [],
    );
    expect(JSON.parse(kept!.local_payload).name).toBe('Version A');
    expect(await pendingCount(a)).toBe(0);
    a.close();
    b.close();
  });

  it('conflit : si la modification locale est plus récente, elle est renvoyée et gagne', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());

    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Version B' });
    await syncOnce(b, server.remote());
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Version A' });

    const ra = await syncOnce(a, server.remote());
    // La version de B, écrasée, est gardée de côté : rien n'est perdu en silence.
    expect(ra.conflicts).toBe(1);
    const [c] = await listConflicts(a);
    expect(c).toMatchObject({ keptLocal: true, local: { name: 'Version B' } });
    expect(server.rows('subjects')[0]).toMatchObject({ name: 'Version A', version: 3 });
    await syncOnce(b, server.remote());
    expect((await listSubjects(b)).map((s) => s.name)).toEqual(['Version A']);
    a.close();
    b.close();
  });

  it('création d’un élément déjà sur le serveur (ex. sauvegarde restaurée) : la plus récente gagne', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());

    // B « recrée » la même matière (même id) à 9 h, comme après une restauration de sauvegarde.
    const later = '2026-09-24T09:00:00.000Z';
    await b.runAsync(
      `UPDATE subjects SET name = ?, updated_at = ?, version = 0, sync_status = 'pending_create' WHERE id = ?`,
      ['Depuis sauvegarde', later, id],
    );
    await b.runAsync(
      `INSERT INTO sync_outbox (mutation_id, entity, entity_id, operation, payload, base_version, created_at)
       VALUES ('m-b', 'subjects', ?, 'create', '{}', NULL, ?)`,
      [id, later],
    );

    const rb = await syncOnce(b, server.remote());
    expect(rb.conflicts).toBe(0);
    expect(server.rows('subjects')).toHaveLength(1);
    expect(server.rows('subjects')[0]).toMatchObject({ name: 'Depuis sauvegarde', version: 2 });
    await syncOnce(a, server.remote());
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['Depuis sauvegarde']);

    // Et si la copie du serveur est la plus récente, elle gagne et B garde la sienne de côté.
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Version serveur' });
    await syncOnce(a, server.remote());
    await b.runAsync(
      `UPDATE subjects SET name = ?, updated_at = ?, version = 0, sync_status = 'pending_create' WHERE id = ?`,
      ['Ancienne copie', later, id],
    );
    await b.runAsync(
      `INSERT INTO sync_outbox (mutation_id, entity, entity_id, operation, payload, base_version, created_at)
       VALUES ('m-b2', 'subjects', ?, 'create', '{}', NULL, ?)`,
      [id, later],
    );
    const rb2 = await syncOnce(b, server.remote());
    expect(rb2.conflicts).toBe(1);
    expect((await listSubjects(b)).map((s) => s.name)).toEqual(['Version serveur']);
    expect(await pendingCount(b)).toBe(0);
    a.close();
    b.close();
  });

  it('une réponse perdue ne crée ni doublon ni faux conflit', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const id = await createSubject(a, subject);
    server.loseNextResponse = true;
    await expect(syncOnce(a, server.remote())).rejects.toThrow('network lost');
    expect(await pendingCount(a)).toBe(1);
    const r = await syncOnce(a, server.remote());
    expect(r.conflicts).toBe(0);
    expect(server.rows('subjects')).toHaveLength(1);
    expect(await pendingCount(a)).toBe(0);

    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Renommée' });
    server.loseNextResponse = true;
    await expect(syncOnce(a, server.remote())).rejects.toThrow();
    const r2 = await syncOnce(a, server.remote());
    expect(r2.conflicts).toBe(0);
    expect(server.rows('subjects')[0]).toMatchObject({ name: 'Renommée' });
    a.close();
  });

  it('ne remplace pas une modification locale pas encore envoyée', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Serveur' });
    await syncOnce(a, server.remote());
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Local B' });
    // B reçoit sans avoir encore envoyé : sa version locale reste, puis gagne à l'envoi (plus récente).
    await syncOnce(b, server.remote());
    expect((await listSubjects(b)).map((s) => s.name)).toEqual(['Local B']);
    expect(server.rows('subjects')[0]?.name).toBe('Local B');
    a.close();
    b.close();
  });

  it('une modification refusée par le serveur est mise de côté et ne bloque ni les autres ni la réception', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const fromB = await createSubject(b, { name: 'Physique', colorId: 'red' });
    await syncOnce(b, server.remote());

    const bad = await createSubject(a, { name: 'Invalide', colorId: 'blue' });
    const good = await createSubject(a, subject);
    server.rejectIds.add(bad);
    const ra = await syncOnce(a, server.remote());
    expect(ra.rejected).toBe(1);
    expect(ra.pushed).toBe(1);
    expect(ra.pulled).toBe(1);
    expect(
      server
        .rows('subjects')
        .map((r) => r.id)
        .sort(),
    ).toEqual([fromB, good].sort());
    // Sortie de la file, gardée de côté avec la raison ; la réception a bien eu lieu.
    expect(await pendingCount(a)).toBe(0);
    expect(await conflictCount(a)).toBe(1);
    const kept = await a.getFirstAsync<{ entity_id: string; server_payload: string }>(
      'SELECT entity_id, server_payload FROM sync_conflicts',
      [],
    );
    expect(kept?.entity_id).toBe(bad);
    expect(JSON.parse(kept!.server_payload)).toEqual({ reason: 'not-null violation' });
    expect((await listSubjects(a)).map((s) => s.name).sort()).toEqual([
      'Invalide',
      'Maths',
      'Physique',
    ]);
    a.close();
    b.close();
  });

  it('après un refus, la ligne redevient synchronisée et reçoit la modification d’un autre téléphone', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());

    // A modifie, le serveur refuse : plus rien dans la file, la ligne n'est plus « à envoyer ».
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Refusée' });
    server.rejectIds.add(id);
    expect((await syncOnce(a, server.remote())).rejected).toBe(1);
    server.rejectIds.delete(id);
    const after = await a.getFirstAsync<{ sync_status: string; version: number }>(
      'SELECT sync_status, version FROM subjects WHERE id = ?',
      [id],
    );
    expect(after).toEqual({ sync_status: 'synced', version: 1 });
    expect(await pendingCount(a)).toBe(0);

    // B modifie la même matière : A la reçoit (avant, la ligne restait figée en pending_update).
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Depuis B' });
    await syncOnce(b, server.remote());
    const r = await syncOnce(a, server.remote());
    expect(r.skipped).toBe(0);
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['Depuis B']);
    a.close();
    b.close();
  });

  it('ignorer un refus remet à « synchronisée » une ligne restée en attente sans rien dans la file', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());
    // Ligne figée par une ancienne version de l'app : pending_update, file vide, refus gardé.
    await a.runAsync(
      "UPDATE subjects SET sync_status = 'pending_update', name = 'Figée' WHERE id = ?",
      [id],
    );
    await a.runAsync(
      `INSERT INTO sync_conflicts (id, entity, entity_id, local_payload, server_payload, created_at)
       VALUES ('c', 'subjects', ?, ?, ?, 'x')`,
      [id, JSON.stringify({ id, name: 'Figée' }), JSON.stringify({ reason: 'check violation' })],
    );
    const [conflict] = await listConflicts(a);
    expect(conflict).toMatchObject({ rejection: 'invalidValue' });
    expect(canRestore(conflict!)).toBe(false);
    // « Restaurer » ne renvoie pas la même modification refusée.
    await expect(restoreConflict(a, 'c')).rejects.toMatchObject({
      messageKey: 'conflicts.rejectedCannotRestore',
    });
    expect(await pendingCount(a)).toBe(0);

    await ignoreConflict(a, 'c');
    const row = await a.getFirstAsync<{ sync_status: string }>(
      'SELECT sync_status FROM subjects WHERE id = ?',
      [id],
    );
    expect(row?.sync_status).toBe('synced');
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Depuis B' });
    await syncOnce(b, server.remote());
    await syncOnce(a, server.remote());
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['Depuis B']);
    a.close();
    b.close();
  });

  it('réception par pages : deux lignes au même horodatage réparties sur deux pages ne sont pas perdues', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    await createSubject(a, { name: 'Un', colorId: 'blue' });
    await syncOnce(a, server.remote());
    // Trois matières écrites au même instant sur le serveur.
    server.fixedStamp = '2030-06-01T00:00:00.000Z';
    for (const name of ['Deux', 'Trois', 'Quatre'])
      await createSubject(a, { name, colorId: 'blue' });
    await syncOnce(a, server.remote());
    server.fixedStamp = null;

    const rb = await syncOnce(b, server.remote(), { pageSize: 2 });
    expect(rb.pulled).toBe(4);
    expect((await listSubjects(b)).map((s) => s.name).sort()).toEqual([
      'Deux',
      'Quatre',
      'Trois',
      'Un',
    ]);
    // Une nouvelle passe relit avec une marge sans rien réappliquer ni compter deux fois.
    const rb2 = await syncOnce(b, server.remote(), { pageSize: 2 });
    expect(rb2.pulled).toBe(0);
    a.close();
    b.close();
  });

  it('exception créée sur deux appareils pour la même séance : une seule ligne vivante partout', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const subjectId = await createSubject(a, subject);
    const seriesId = await createCourse(a, {
      subjectId,
      courseType: 'lecture',
      recurrence: 'weekly',
      weekday: 1,
      startDate: '2026-09-07',
      endDate: '2026-12-14',
      startTime: '08:00',
      endTime: '10:00',
    });
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());

    // Chacun annule la même séance hors ligne, puis les deux synchronisent jusqu'à convergence.
    await cancelOccurrence(a, seriesId, '2026-09-21');
    await cancelOccurrence(b, seriesId, '2026-09-21');
    for (let round = 0; round < 3; round++) {
      await syncOnce(a, server.remote());
      await syncOnce(b, server.remote());
    }
    const aliveA = await listCourseExceptions(a);
    const aliveB = await listCourseExceptions(b);
    expect(aliveA).toHaveLength(1);
    expect(aliveB.map((e) => e.id)).toEqual(aliveA.map((e) => e.id));
    expect(server.rows('course_exceptions').filter((r) => !r.deleted_at)).toHaveLength(1);
    expect(await pendingCount(a)).toBe(0);
    expect(await pendingCount(b)).toBe(0);
    a.close();
    b.close();
  });
});

describe('app fermée au milieu d’une synchronisation', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-24T08:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  /** Une base qui « meurt » à la première écriture correspondante : plus rien ne répond ensuite. */
  function dyingAt(db: Db, pattern: RegExp): Db {
    let dead = false;
    const alive = () => {
      if (dead) throw new Error('app fermée');
    };
    const wrap = (inner: Db): Db => ({
      ...inner,
      execAsync: async (source) => {
        alive();
        return inner.execAsync(source);
      },
      runAsync: async (source, params) => {
        dead ||= pattern.test(source);
        alive();
        return inner.runAsync(source, params);
      },
      withExclusiveTransactionAsync: (task) =>
        inner.withExclusiveTransactionAsync((txn) => task(wrap(txn))),
    });
    return wrap(db);
  }

  const state = (db: Db) =>
    db.getFirstAsync<{ name: string; version: number; sync_status: string }>(
      'SELECT name, version, sync_status FROM subjects',
      [],
    );

  it('pendant le marquage « synchronisé » : la file reste entière, puis tout se rattrape', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await expect(
      syncOnce(dyingAt(a, /SET version = \?, sync_status/), server.remote()),
    ).rejects.toThrow('app fermée');
    expect(await pendingCount(a)).toBe(1);

    await syncOnce(a, server.remote());
    expect(await state(a)).toEqual({ name: 'Maths', version: 1, sync_status: 'synced' });

    await syncOnce(b, server.remote());
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Vu sur B' });
    await syncOnce(b, server.remote());
    await syncOnce(a, server.remote());
    expect((await state(a))?.name).toBe('Vu sur B');
    expect(await conflictCount(a)).toBe(0);
    a.close();
    b.close();
  });

  it('pendant la réécriture de la file : la modification la plus récente part quand même', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: 'Modif B' });
    await syncOnce(b, server.remote());
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: 'Dernière modif A' });

    await expect(syncOnce(dyingAt(a, /INSERT INTO sync_outbox/), server.remote())).rejects.toThrow(
      'app fermée',
    );
    expect(await pendingCount(a)).toBe(1);

    await syncOnce(a, server.remote());
    expect(server.rows('subjects')[0]!.name).toBe('Dernière modif A');
    expect(await pendingCount(a)).toBe(0);
    a.close();
    b.close();
  });

  it.each(['pending_create', 'pending_update'])(
    'ligne déjà bloquée par une ancienne version (%s, file vide) : réparée et envoyée',
    async (status) => {
      const server = new FakeServer();
      const a = await createTestDb();
      const id = await createSubject(a, subject);
      await syncOnce(a, server.remote());
      jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
      await updateSubject(a, id, { ...subject, name: 'Jamais envoyée' });
      await a.runAsync('DELETE FROM sync_outbox', []);
      await a.runAsync('UPDATE subjects SET sync_status = ?', [status]);

      await syncOnce(a, server.remote());
      expect(server.rows('subjects')[0]!.name).toBe('Jamais envoyée');
      expect((await state(a))?.sync_status).toBe('synced');
      expect(await repairStuckRows(a)).toBe(0);
      a.close();
    },
  );

  it('suppression bloquée : renvoyée au serveur ; base saine : rien n’est remis dans la file', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const note = await createNote(a, { title: 'À supprimer', content: '' });
    expect(await repairStuckRows(a)).toBe(0);
    await syncOnce(a, server.remote());
    await deleteNote(a, note);
    await a.runAsync('DELETE FROM sync_outbox', []);

    await syncOnce(a, server.remote());
    expect(server.rows('notes')[0]!.deleted_at).toBeTruthy();
    a.close();
  });

  it('élément impossible à appliquer (parent pas encore reçu) : la réception continue', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    // Les clés étrangères ne sont pas vérifiées dans une transaction (comme sur le téléphone) :
    // ce déclencheur refuse la note tant que sa matière manque.
    await a.execAsync(`CREATE TRIGGER parent_requis BEFORE UPDATE ON notes
      WHEN NEW.subject_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM subjects WHERE id = NEW.subject_id)
      BEGIN SELECT RAISE(ABORT, 'parent absent'); END`);
    const note = await createNote(a, { title: 'Note', content: '' });
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());
    await updateNote(a, note, { title: 'Modif A', content: '' });
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    const parent = await createSubject(b, subject);
    await updateNote(b, note, { title: 'Modif B', content: '', subjectId: parent });
    await syncOnce(b, server.remote());

    await syncOnce(a, server.remote());
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['Maths']);
    expect(await pendingCount(a)).toBe(1);
    await syncOnce(a, server.remote());
    expect((await listNotes(a)).map((n) => n.title)).toEqual(['Modif B']);
    expect(await pendingCount(a)).toBe(0);
    expect(await conflictCount(a)).toBe(1);
    error.mockRestore();
    a.close();
    b.close();
  });
});

describe('serveur et app de versions différentes', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-24T08:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it.each(['subjects', 'subjects.room'])(
    'serveur qui ne connaît pas « %s » : la file reste, le reste passe, puis tout part',
    async (unknown) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const server = new FakeServer();
      const b = await createTestDb();
      await createNote(b, { title: 'De B', content: '' });
      await syncOnce(b, server.remote());

      const a = await createTestDb();
      const id = await createSubject(a, subject);
      await createNote(a, { title: 'De A', content: '' });
      server.unknown.add(unknown);
      const remote = server.remote();
      const push = jest.spyOn(remote, 'push');
      const r = await syncOnce(a, remote);
      expect(r).toMatchObject({ unsupported: 1, pushed: 1, pulled: 1, rejected: 0 });
      expect(push).toHaveBeenCalledTimes(1);
      expect(await pendingCount(a)).toBe(1);
      expect(await conflictCount(a)).toBe(0);

      server.unknown.clear();
      expect(await syncOnce(a, server.remote())).toMatchObject({ unsupported: 0, pushed: 1 });
      expect(await pendingCount(a)).toBe(0);
      expect(server.rows('subjects').map((s) => s.id)).toEqual([id]);
      warn.mockRestore();
      a.close();
      b.close();
    },
  );

  it('colonne ajoutée par une mise à jour : la valeur déjà sur le compte arrive, une seule relecture', async () => {
    const server = new FakeServer();
    const b = await createTestDb();
    await saveProfile(b, { firstName: 'Ada', lastName: '' });
    await b.runAsync('UPDATE profiles SET preferences = \'{"a":1}\'', []);
    await syncOnce(b, server.remote());

    // Téléphone resté à la version 20 : il reçoit le profil sans la colonne `preferences` (21).
    const a = await createTestDb(20);
    const row = server.rows('profiles')[0]!;
    await a.runAsync(
      `INSERT INTO profiles (id, created_at, updated_at, version, sync_status, first_name, last_name)
       VALUES (?, ?, ?, 1, 'synced', 'Ada', '')`,
      [String(row.id), String(row.created_at), String(row.updated_at)],
    );
    await setSyncCursor(a, 'profiles', String(row.server_updated_at));
    await migrate(a, migrations);

    // Première relecture coupée avant la fin : elle reprend à la synchronisation suivante.
    const cut = server.remote();
    const pull = cut.pull;
    cut.pull = async (table, ...rest) => {
      if (table === 'profiles') throw new Error('network lost');
      return pull(table, ...rest);
    };
    await expect(syncOnce(a, cut)).rejects.toThrow();
    expect((await syncOnce(a, server.remote())).pulled).toBe(1);
    const got = await a.getFirstAsync<{ preferences: string }>(
      'SELECT preferences FROM profiles',
      [],
    );
    expect(got?.preferences).toBe('{"a":1}');
    const again = server.remote();
    const spy = jest.spyOn(again, 'pull');
    expect((await syncOnce(a, again)).pulled).toBe(0);
    expect(spy).toHaveBeenCalledWith(
      'profiles',
      expect.objectContaining({ since: row.server_updated_at }),
      expect.anything(),
    );
    a.close();
    b.close();
  });
});

describe('téléphone dont l’horloge avance', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-24T08:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  async function twoPhones(server: FakeServer) {
    const ahead = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(ahead, subject);
    await syncOnce(ahead, server.remote());
    await syncOnce(b, server.remote());
    return { ahead, b, id };
  }

  it('trois ans d’avance : une modification faite plus tard ailleurs gagne', async () => {
    const server = new FakeServer();
    const { ahead, b, id } = await twoPhones(server);
    jest.setSystemTime(new Date('2029-09-24T09:00:00.000Z'));
    await updateSubject(ahead, id, { ...subject, name: 'Horloge en avance' });
    server.now = '2026-09-24T09:00:00.000Z';
    await syncOnce(ahead, server.remote());

    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    server.now = '2026-09-24T10:00:00.000Z';
    await updateSubject(b, id, { ...subject, name: 'Plus tard' });
    await syncOnce(b, server.remote());
    expect(server.rows('subjects')[0]!.name).toBe('Plus tard');
    await syncOnce(ahead, server.remote());
    expect((await listSubjects(ahead)).map((s) => s.name)).toEqual(['Plus tard']);
    ahead.close();
    b.close();
  });

  it('pas encore envoyée : son heure réelle compte, qu’elle soit avant ou après l’autre', async () => {
    for (const [realHour, winner] of [
      ['09', 'Version B'],
      ['11', 'Horloge en avance'],
    ] as const) {
      jest.setSystemTime(new Date('2026-09-24T08:00:00.000Z'));
      const server = new FakeServer();
      const { ahead, b, id } = await twoPhones(server);
      jest.setSystemTime(new Date(`2029-09-24T${realHour}:00:00.000Z`));
      await updateSubject(ahead, id, { ...subject, name: 'Horloge en avance' });
      jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
      await updateSubject(b, id, { ...subject, name: 'Version B' });
      await syncOnce(b, server.remote());
      // 2029 vaut 2026 : trois ans tout juste d'avance.
      server.now = '2026-09-24T12:00:00.000Z';
      jest.setSystemTime(new Date('2029-09-24T12:00:00.000Z'));
      await syncOnce(ahead, server.remote());
      expect((await listSubjects(ahead)).map((s) => s.name)).toEqual([winner]);
      ahead.close();
      b.close();
    }
  });

  it.each([true, false])(
    'l’heure de la modification est ramenée à celle du serveur (fusion par champ : %s)',
    async (merge) => {
      const server = new FakeServer();
      const { ahead, b, id } = await twoPhones(server);
      server.now = '2026-09-24T10:00:00.000Z';
      jest.setSystemTime(new Date('2026-09-24T10:01:00.000Z'));
      await updateSubject(b, id, { ...subject, name: 'Version B' });
      await syncOnce(b, server.remote());
      jest.setSystemTime(new Date('2029-09-24T09:00:00.000Z'));
      await updateSubject(ahead, id, { ...subject, name: 'Horloge en avance' });
      if (!merge) await ahead.runAsync('UPDATE sync_outbox SET base_payload = NULL', []);
      expect((await syncOnce(ahead, server.remote())).conflicts).toBe(1);
      expect((await listSubjects(ahead)).map((s) => s.name)).toEqual(['Version B']);
      ahead.close();
      b.close();
    },
  );
});

describe('serveur remis à une date passée', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-24T08:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('tout est renvoyé : la ligne la plus récente gagne, même à numéro de version égal', async () => {
    const server = new FakeServer();
    const a = await createTestDb();
    const b = await createTestDb();
    const id = await createSubject(a, subject);
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());
    const dump = structuredClone(server.tables);

    // Après la copie du serveur : A modifie à 9 h (version 2), B à 10 h (version 3) et crée une note.
    jest.setSystemTime(new Date('2026-09-24T09:00:00.000Z'));
    await updateSubject(a, id, { ...subject, name: '9 h' });
    await syncOnce(a, server.remote());
    await syncOnce(b, server.remote());
    jest.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    await updateSubject(b, id, { ...subject, name: '10 h' });
    const note = await createNote(b, { title: 'Après la copie', content: '' });
    await syncOnce(b, server.remote());
    await b.runAsync("INSERT INTO sync_files VALUES ('attachments/n/a.pdf', 'x')", []);

    server.tables = dump;
    server.applied.clear();
    await resendEverything(b);
    expect(await b.getAllAsync('SELECT * FROM sync_files', [])).toEqual([]);
    await syncOnce(b, server.remote());
    expect((await listSubjects(b)).map((s) => s.name)).toEqual(['10 h']);
    expect(server.rows('subjects')[0]).toMatchObject({ name: '10 h', version: 2 });
    expect(server.rows('notes').map((n) => n.id)).toEqual([note]);

    // A connaît la version 2 d'avant (9 h) : elle ne doit pas écraser la version 2 d'aujourd'hui.
    await resendEverything(a);
    await syncOnce(a, server.remote());
    expect(server.rows('subjects')[0]!.name).toBe('10 h');
    expect((await listSubjects(a)).map((s) => s.name)).toEqual(['10 h']);
    expect(await pendingCount(a)).toBe(0);
    a.close();
    b.close();
  });
});
