// Vérifie que le schéma serveur (supabase/migrations) s'exécute sur un vrai Postgres (PGlite)
// et que mysky_push et la sécurité par ligne se comportent comme prévu.
// Deux appels simultanés : scripts/verify-server-concurrency.mjs (vrai Postgres, deux connexions).
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

import { A, ADULT, B, supabaseStub } from './supabase-stub.mjs';

const sql = readFileSync(
  new URL('../supabase/migrations/20260924000000_mysky.sql', import.meta.url),
  'utf8',
);
const db = new PGlite();
await db.exec(supabaseStub);
await db.exec(sql);

let failures = 0;
const check = (label, ok, extra) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ' ' + JSON.stringify(extra)}`);
  if (!ok) failures++;
};

// Projet créé avec une version plus ancienne du fichier : le relancer ajoute ce qui manque
// (colonne, clé composée de sync_mutations, limite de taille du bucket).
await db.exec('alter table public.tasks drop column estimated_minutes;');
// Ancien projet : l'échéance des tâches et devoirs était obligatoire (avant « Sans date »).
await db.exec('alter table public.tasks alter column due_date set not null;');
await db.exec('alter table public.assignments alter column due_date set not null;');
await db.exec(`
  alter table public.sync_mutations drop constraint sync_mutations_pkey;
  alter table public.sync_mutations drop column created_at;
  alter table public.sync_mutations add primary key (mutation_id);
  update storage.buckets set file_size_limit = null;
  drop function public.mysky_push(jsonb, integer);
  create function public.mysky_push(p_mutations jsonb) returns jsonb language sql as 'select p_mutations';
`);
await db.exec(sql);
const overloads = await db.query(
  `select pg_get_function_identity_arguments(oid) as args from pg_proc where proname = 'mysky_push'`,
);
check(
  'une seule fonction mysky_push après mise à jour d’un ancien projet',
  overloads.rows.length === 1 && overloads.rows[0].args === 'p_mutations jsonb, p_protocol integer',
  overloads.rows,
);
const pkey = await db.query(
  `select a.attname from pg_constraint c join unnest(c.conkey) as k(n) on true
   join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n
   where c.conrelid = 'public.sync_mutations'::regclass and c.contype = 'p' order by a.attname`,
);
check(
  'sync_mutations : clé (user_id, mutation_id) rétablie',
  pkey.rows.map((r) => r.attname).join(',') === 'mutation_id,user_id',
  pkey.rows,
);
const bucket = (
  await db.query("select public, file_size_limit from storage.buckets where id = 'mysky-files'")
).rows[0];
check(
  'bucket privé limité à 25 Mo',
  bucket?.public === false && Number(bucket?.file_size_limit) === 26214400,
  bucket,
);
const upgraded = await db.query(
  `select 1 from information_schema.columns
   where table_schema = 'public' and table_name = 'tasks' and column_name = 'estimated_minutes'`,
);
check('relancer le fichier met à jour un projet existant', upgraded.rows.length === 1);
const dueNullable = await db.query(
  `select table_name, is_nullable from information_schema.columns
   where table_schema = 'public' and table_name in ('tasks', 'assignments')
     and column_name = 'due_date' order by table_name`,
);
check(
  'relancer le fichier rend l’échéance facultative (tâches « sans date »)',
  dueNullable.rows.length === 2 && dueNullable.rows.every((row) => row.is_nullable === 'YES'),
  dueNullable.rows,
);
async function as(user, fn) {
  await db.exec(
    `set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false);`,
  );
  try {
    return await fn();
  } finally {
    await db.exec('reset role;');
  }
}
const push = (user, mutations) =>
  as(
    user,
    async () =>
      (await db.query('select public.mysky_push($1::jsonb) as r', [JSON.stringify(mutations)]))
        .rows[0].r,
  );

const refusal = async (fn) => {
  try {
    await fn();
    return null;
  } catch (e) {
    return String(e.message);
  }
};

const create = {
  mutation_id: 'm1',
  entity: 'subjects',
  entity_id: 's1',
  operation: 'create',
  base_version: null,
  payload: {
    id: 's1',
    name: 'Maths',
    color_id: 'blue',
    created_at: '2026-09-24T08:00:00.000Z',
    updated_at: '2026-09-24T08:00:00.000Z',
  },
};
let r = await push(A, [create]);
check('create appliqué en version 1', r[0].status === 'applied' && r[0].version === 1, r);
r = await push(A, [
  {
    mutation_id: 'm-nodate',
    entity: 'tasks',
    entity_id: 't-nodate',
    operation: 'create',
    base_version: null,
    payload: {
      id: 't-nodate',
      title: 'Lire un livre',
      due_date: null,
      priority: 'normal',
      status: 'todo',
      created_at: '2026-09-24T08:00:00.000Z',
      updated_at: '2026-09-24T08:00:00.000Z',
    },
  },
]);
check('tâche sans date acceptée', r[0].status === 'applied', r);
r = await push(A, [create]);
check(
  'même modification renvoyée : comptée une fois',
  r[0].status === 'applied' && r[0].version === 1,
  r,
);

r = await push(A, [
  { ...create, mutation_id: 'm1bis', payload: { ...create.payload, name: 'Copie' } },
]);
check(
  'create d’une ligne déjà présente → conflit avec la ligne du serveur',
  r[0].status === 'conflict' && r[0].server?.name === 'Maths' && r[0].server?.version === 1,
  r,
);

r = await push(A, [
  {
    mutation_id: 'm2',
    entity: 'subjects',
    entity_id: 's1',
    operation: 'update',
    base_version: 1,
    payload: { name: 'Mathématiques', updated_at: '2026-09-24T09:00:00.000Z' },
  },
]);
check(
  'update avec la bonne version → version 2',
  r[0].status === 'applied' && r[0].version === 2,
  r,
);

r = await push(A, [
  {
    mutation_id: 'm3',
    entity: 'subjects',
    entity_id: 's1',
    operation: 'update',
    base_version: 1,
    payload: { name: 'Autre', updated_at: '2026-09-24T09:30:00.000Z' },
  },
]);
check(
  'update avec une version ancienne → conflit avec la ligne du serveur',
  r[0].status === 'conflict' &&
    r[0].server.name === 'Mathématiques' &&
    r[0].server.version === 2 &&
    !('user_id' in r[0].server),
  r,
);

r = await push(A, [
  {
    mutation_id: 'm4',
    entity: 'subjects',
    entity_id: 'nope',
    operation: 'update',
    base_version: 1,
    payload: { name: 'x' },
  },
]);
check('update d’une ligne absente → missing', r[0].status === 'missing', r);

r = await push(A, [
  {
    mutation_id: 'm5',
    entity: 'subjects',
    entity_id: 's1',
    operation: 'delete',
    base_version: 2,
    payload: { deleted_at: '2026-09-24T10:00:00.000Z', updated_at: '2026-09-24T10:00:00.000Z' },
  },
]);
check('suppression logique → version 3', r[0].status === 'applied' && r[0].version === 3, r);

// Colonne ou table inconnue du serveur (app plus récente que le SQL) : jamais « applied » en
// silence, jamais « rejected » (le téléphone viderait sa file) ; les autres modifications passent.
const before = (await db.query("select name, version from public.subjects where id = 's1'"))
  .rows[0];
r = await push(A, [
  {
    mutation_id: 'u1',
    entity: 'subjects',
    entity_id: 's1',
    operation: 'update',
    base_version: 3,
    payload: { name: 'Perdu ?', inconnue: 1 },
  },
  { mutation_id: 'u2', entity: 'table_future', entity_id: 'x', operation: 'create', payload: {} },
  {
    ...create,
    mutation_id: 'u3',
    entity_id: 's-u3',
    payload: { ...create.payload, id: 's-u3', version: 1, sync_status: 'pending_create' },
  },
]);
check(
  'colonne inconnue → unsupported avec le détail',
  r[0].status === 'unsupported' && /subjects\.inconnue/.test(r[0].error ?? ''),
  r,
);
check(
  'table inconnue → unsupported avec le détail',
  r[1].status === 'unsupported' && /table_future/.test(r[1].error ?? ''),
  r,
);
check('la modification suivante est appliquée', r[2].status === 'applied', r);
const after = (await db.query("select name, version from public.subjects where id = 's1'")).rows[0];
check(
  'colonne inconnue : la ligne n’est pas touchée',
  JSON.stringify(before) === JSON.stringify(after),
  after,
);
await db.exec('alter table public.subjects add column inconnue bigint');
r = await push(A, [
  {
    mutation_id: 'u1',
    entity: 'subjects',
    entity_id: 's-u3',
    operation: 'update',
    base_version: 1,
    payload: { inconnue: 1 },
  },
]);
check('SQL mis à jour : la même modification passe', r[0].status === 'applied', r);
await db.exec(
  "alter table public.subjects drop column inconnue; delete from public.subjects where id = 's-u3'",
);

// Horloge du téléphone en avance : la date enregistrée ne dépasse pas l'heure du serveur.
const dated = async (id, updated_at) => {
  await push(A, [
    {
      ...create,
      mutation_id: `d-${id}`,
      entity_id: id,
      payload: { ...create.payload, id, updated_at },
    },
  ]);
  const row = (await db.query('select updated_at from public.subjects where id = $1', [id]))
    .rows[0];
  return row?.updated_at;
};
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const capped = await dated('s-futur', '2099-01-01T00:00:00.000Z');
check(
  'date trop loin dans le futur ramenée à l’heure du serveur, même format',
  ISO.test(capped ?? '') && Math.abs(Date.parse(capped) - Date.now()) < 60_000,
  capped,
);
const soon = new Date(Date.now() + 120_000).toISOString();
check('petite avance (2 min) gardée telle quelle', (await dated('s-soon', soon)) === soon);
r = await push(A, [{ ...create, mutation_id: 'd-conflit', entity_id: 's-soon' }]);
check(
  'conflit : renvoie aussi l’heure du serveur',
  r[0].status === 'conflict' &&
    ISO.test(r[0].server_now ?? '') &&
    Math.abs(Date.parse(r[0].server_now) - Date.now()) < 60_000,
  r,
);
await db.exec("delete from public.subjects where id in ('s-futur', 's-soon')");

const rowsA = await as(
  A,
  async () => (await db.query('select id, name, deleted_at, version from public.subjects')).rows,
);
check('A voit sa ligne', rowsA.length === 1 && rowsA[0].deleted_at !== null, rowsA);
const rowsB = await as(B, async () => (await db.query('select id from public.subjects')).rows);
check('B ne voit pas les lignes de A (RLS)', rowsB.length === 0, rowsB);
for (const stmt of [
  "insert into public.subjects (id, name, color_id, created_at, updated_at) values ('direct', 'x', 'blue', 'now', 'now')",
  "update public.subjects set name = 'x'",
  'delete from public.subjects',
  "insert into public.sync_mutations (mutation_id, entity, entity_id, result_version) values ('x', 'subjects', 's1', 1)",
]) {
  let denied = false;
  try {
    await as(B, () => db.query(stmt));
  } catch (e) {
    denied = /permission denied/i.test(String(e.message));
  }
  check(`écriture directe refusée : ${stmt.slice(0, 40)}…`, denied);
}

r = await push(B, [
  {
    mutation_id: 'b1',
    entity: 'subjects',
    entity_id: 's1',
    operation: 'update',
    base_version: 3,
    payload: { name: 'piratage' },
  },
]);
check('B ne peut pas modifier la ligne de A', r[0].status === 'missing', r);
r = await push(B, [
  {
    mutation_id: 'm1',
    entity: 'subjects',
    entity_id: 's1',
    operation: 'create',
    base_version: null,
    payload: { ...create.payload, name: 'usurpation' },
  },
]);
check(
  'B réutilisant un identifiant de modification de A ne rejoue pas la sienne',
  r[0].status === 'conflict' || r[0].status === 'rejected',
  r,
);
const unchanged = await as(
  A,
  async () => (await db.query("select name, version from public.subjects where id = 's1'")).rows[0],
);
check(
  'la ligne de A est intacte',
  unchanged?.name === 'Mathématiques' && unchanged?.version === 3,
  unchanged,
);

// Purge des identifiants de modification de plus de 30 jours (au début de chaque envoi).
await db.exec(
  `update public.sync_mutations set created_at = now() - interval '31 days' where mutation_id = 'm1'`,
);
r = await push(A, [create]);
check(
  'identifiant purgé après 30 jours : la modification est réexaminée (ligne présente → conflit)',
  r[0].status === 'conflict',
  r,
);

r = await push(B, [
  {
    mutation_id: 'b2',
    entity: 'sync_mutations',
    entity_id: 'x',
    operation: 'create',
    payload: {},
  },
]);
check('table non autorisée → unsupported, rien n’est écrit', r[0].status === 'unsupported', r);

// Une modification invalide est rejetée seule : celles qui l'entourent sont appliquées.
r = await push(A, [
  {
    mutation_id: 'r1',
    entity: 'subjects',
    entity_id: 's-ok1',
    operation: 'create',
    base_version: null,
    payload: { ...create.payload, id: 's-ok1', name: 'Avant' },
  },
  {
    mutation_id: 'r2',
    entity: 'subjects',
    entity_id: 's-bad',
    operation: 'create',
    base_version: null,
    payload: { ...create.payload, id: 's-bad', name: null },
  },
  {
    mutation_id: 'r3',
    entity: 'subjects',
    entity_id: 's-ok2',
    operation: 'create',
    base_version: null,
    payload: { ...create.payload, id: 's-ok2', name: 'Après' },
  },
]);
check(
  'not null violé → rejected avec la raison, les autres appliquées',
  r.length === 3 &&
    r[0].status === 'applied' &&
    r[1].status === 'rejected' &&
    /null/i.test(r[1].reason ?? '') &&
    r[2].status === 'applied',
  r,
);
const afterReject = await as(
  A,
  async () =>
    (
      await db.query(
        "select id from public.subjects where id in ('s-ok1', 's-bad', 's-ok2') order by id",
      )
    ).rows,
);
check(
  'la ligne rejetée est absente, les deux autres présentes',
  afterReject.map((x) => x.id).join(',') === 's-ok1,s-ok2',
  afterReject,
);
r = await push(A, [
  {
    mutation_id: 'r2',
    entity: 'subjects',
    entity_id: 's-bad',
    operation: 'create',
    base_version: null,
    payload: { ...create.payload, id: 's-bad', name: 'Corrigée' },
  },
]);
check(
  'une modification rejetée n’est pas mémorisée : renvoyée corrigée, elle passe',
  r[0].status === 'applied',
  r,
);

let refused = false;
try {
  await db.exec('set role anon;');
  await db.query("select public.mysky_push('[]'::jsonb)");
} catch {
  refused = true;
} finally {
  await db.exec('reset role;');
}
check('utilisateur non connecté refusé', refused);

// Verrou par compte : PGlite n'a qu'une connexion, on vérifie qu'il est bien pris.
const locks = await as(A, async () => {
  await db.exec("begin; select public.mysky_push('[]'::jsonb)");
  const n = (await db.query("select count(*)::int as n from pg_locks where locktype = 'advisory'"))
    .rows[0].n;
  await db.exec('commit');
  return n;
});
check('mysky_push prend un verrou par compte', locks === 1, locks);

// Erreurs de tout l'appel : code stable, rien n'est écrit, le téléphone garde sa file.
const pushCode = async (user, mutations, protocol) => {
  try {
    await as(user, () =>
      db.query('select public.mysky_push($1::jsonb, $2)', [JSON.stringify(mutations), protocol]),
    );
    return null;
  } catch (e) {
    return e.code;
  }
};
check('protocole 1 accepté', (await pushCode(A, [], 1)) === null);
await db.exec(
  sql.replace('v_min_protocol constant integer := 1;', 'v_min_protocol constant integer := 2;'),
);
check('version minimale relevée : MSK26', (await pushCode(A, [], 1)) === 'MSK26');
check('version minimale relevée : protocole 2 accepté', (await pushCode(A, [], 2)) === null);
await db.exec(sql);

const many = (n) =>
  Array.from({ length: n }, (_, i) => ({
    mutation_id: `many-${i}`,
    entity: 'subjects',
    entity_id: `absent-${i}`,
    operation: 'update',
    base_version: 1,
    payload: {},
  }));
check('500 modifications par appel acceptées', (await pushCode(A, many(500), 1)) === null);
check('501 modifications refusées en bloc', (await pushCode(A, many(501), 1)) === '22023');

const setMeta = (user, meta) =>
  db.query('update auth.users set raw_user_meta_data = $2::jsonb where id = $1', [
    user,
    meta === null ? null : JSON.stringify(meta),
  ]);
const upload = (user, name, size = null) =>
  refusal(() =>
    as(user, () =>
      db.query(
        "insert into storage.objects (bucket_id, name, metadata) values ('mysky-files', $1, $2::jsonb)",
        [name, size === null ? null : JSON.stringify({ size })],
      ),
    ),
  );
await upload(B, `${B}/avant.jpg`, 10);
for (const [label, meta, ok] of [
  ['aucun accord', null, false],
  ['version absente', { age_group: 'adult' }, false],
  ['version en texte', { ...ADULT, consent_version: '1' }, false],
  ['version trop ancienne', { ...ADULT, consent_version: 0 }, false],
  ['âge absent', { consent_version: 1 }, false],
  ['mineur sans parent', { consent_version: 1, age_group: 'minor', guardian_name: null }, false],
  ['mineur, parent vide', { consent_version: 1, age_group: 'minor', guardian_name: '  a ' }, false],
  ['mineur avec parent', { consent_version: 1, age_group: 'minor', guardian_name: 'Awa' }, true],
  ['adulte', ADULT, true],
]) {
  await setMeta(B, meta);
  const code = await pushCode(B, [], 1);
  check(
    `accord (${label}) : envoi ${ok ? 'accepté' : 'refusé, MSK27'}`,
    code === (ok ? null : 'MSK27'),
    code,
  );
  const file = await upload(B, `${B}/${label}.jpg`, 1);
  check(
    `accord (${label}) : fichier ${ok ? 'accepté' : 'refusé'}`,
    ok ? file === null : /row-level security/i.test(file ?? ''),
    file,
  );
}
await setMeta(B, null);
const fileNames = async () =>
  (await as(B, () => db.query("select name from storage.objects where bucket_id = 'mysky-files'")))
    .rows.length;
check('sans accord : ses fichiers restent lisibles', (await fileNames()) === 3);
await as(B, () => db.exec("delete from storage.objects where bucket_id = 'mysky-files'"));
check('sans accord : ses fichiers restent supprimables', (await fileNames()) === 0);
await setMeta(B, ADULT);

// 100 Mo par compte.
const MB = 1024 * 1024;
check('fichier chez un autre compte refusé', (await upload(B, `${A}/x.jpg`, 1)) !== null);
for (let i = 0; i < 4; i++) await upload(B, `${B}/gros-${i}.pdf`, 25 * MB);
check('100 Mo : quatre fichiers de 25 Mo acceptés', (await fileNames()) === 4);
const full = await upload(B, `${B}/de-trop.pdf`, 1);
check('100 Mo atteints : le suivant est refusé', /row-level security/i.test(full ?? ''), full);
const replace = await refusal(() =>
  as(B, () =>
    db.query('update storage.objects set metadata = \'{"size": 5}\' where name = $1', [
      `${B}/gros-0.pdf`,
    ]),
  ),
);
check(
  '100 Mo atteints : renvoyer un fichier déjà présent reste possible',
  replace === null,
  replace,
);
check(
  'le compte d’un autre n’est pas touché par cette limite',
  (await upload(A, `${A}/a.jpg`, 1)) === null,
);
await db.exec("delete from storage.objects where bucket_id = 'mysky-files'");

const definers = await db.query(
  `select proname, proconfig from pg_proc where prosecdef and proname like 'mysky%'`,
);
check(
  'fonctions « security definer » : search_path vide partout',
  definers.rows.length === 5 && definers.rows.every((f) => f.proconfig?.[0] === 'search_path=""'),
  definers.rows,
);

const cursor = await as(
  A,
  async () => (await db.query('select server_updated_at from public.subjects')).rows[0],
);
check(
  'server_updated_at posé par le serveur',
  cursor && cursor.server_updated_at instanceof Date,
  cursor,
);

// ─── Retours des utilisateurs (« Donner mon avis ») : écriture seule, hors synchronisation ───
async function asAnon(fn) {
  await db.exec("set role anon; select set_config('request.jwt.claim.sub', '', false);");
  try {
    return await fn();
  } finally {
    await db.exec('reset role;');
  }
}
const feedback = (extra = {}) => ({
  device_ref: 'device-ref-anon-1',
  kind: 'bug',
  area: 'tasks',
  message: 'Le bouton Terminer ne répond pas.',
  blocking: true,
  app_version: '1.0.0',
  os: 'iOS 18.1',
  locale: 'fr',
  ...extra,
});
const submitAs = (user, p) => {
  const run = async () =>
    (await db.query('select public.mysky_submit_feedback($1::jsonb) as id', [JSON.stringify(p)]))
      .rows[0].id;
  return user ? as(user, run) : asAnon(run);
};

const anonId = await submitAs(null, feedback());
const anonRow = (
  await db.query('select user_id, device_ref, kind, blocking from public.feedback where id = $1', [
    anonId,
  ])
).rows[0];
check(
  'retour : un visiteur sans compte peut envoyer (user_id null)',
  anonRow?.user_id === null && anonRow?.device_ref === 'device-ref-anon-1' && anonRow?.blocking,
  anonRow,
);
for (const [who, run] of [
  ['anon', (q) => asAnon(() => db.query(q))],
  ['authenticated', (q) => as(A, () => db.query(q))],
]) {
  const denied = await refusal(() => run('select id from public.feedback'));
  check(
    `retour : ${who} ne peut pas lire les retours`,
    /permission denied/i.test(denied ?? ''),
    denied,
  );
  const insert = await refusal(() =>
    run("insert into public.feedback (kind, message) values ('bug', 'écriture directe ici')"),
  );
  check(
    `retour : ${who} ne peut pas écrire directement`,
    /permission denied/i.test(insert ?? ''),
    insert,
  );
}

const fbA = await submitAs(A, feedback({ user_id: B, device_ref: null, kind: 'idea' }));
const rowA = (await db.query('select user_id, blocking from public.feedback where id = $1', [fbA]))
  .rows[0];
check(
  'retour : user_id posé par le serveur (auth.uid()), pas par le téléphone',
  rowA?.user_id === A && rowA?.blocking === false,
  rowA,
);

const short = await refusal(() => submitAs(null, feedback({ message: 'court' })));
check('retour : message trop court refusé', short !== null, short);
const long = await refusal(() => submitAs(null, feedback({ message: 'x'.repeat(2001) })));
check('retour : message trop long refusé', long !== null, long);
const badKind = await refusal(() => submitAs(null, feedback({ kind: 'spam' })));
check('retour : type inconnu refusé', badKind !== null, badKind);
const badMail = await refusal(() => submitAs(null, feedback({ contact_email: 'pas-un-mail' })));
check('retour : e-mail de contact invalide refusé', badMail !== null, badMail);
const noRef = await refusal(() => submitAs(null, feedback({ device_ref: null })));
check('retour : sans compte, device_ref obligatoire', noRef !== null, noRef);

const fixedId = '33333333-3333-4333-8333-333333333333';
await submitAs(null, feedback({ id: fixedId, device_ref: 'device-ref-replay' }));
await submitAs(null, feedback({ id: fixedId, device_ref: 'device-ref-replay' }));
const replayed = (
  await db.query('select count(*)::int as n from public.feedback where id = $1', [fixedId])
).rows[0].n;
check('retour : renvoyé après une réponse perdue, enregistré une fois', replayed === 1, replayed);

let limitError = null;
for (let i = 0; i < 6; i++) {
  limitError = await refusal(() => submitAs(null, feedback({ device_ref: 'device-ref-limit' })));
  if (i < 5 && limitError) break;
}
const limited = (
  await db.query(
    "select count(*)::int as n from public.feedback where device_ref = 'device-ref-limit'",
  )
).rows[0].n;
check(
  'retour : 5 par heure au plus (le 6e est refusé)',
  limited === 5 && /rate_limited/.test(limitError ?? ''),
  { limited, limitError },
);
for (let i = 0; i < 4; i++) await submitAs(A, feedback({ device_ref: null }));
const limitA = await refusal(() => submitAs(A, feedback({ device_ref: 'device-ref-other' })));
check(
  'retour : la limite suit le compte, même avec un autre device_ref',
  /rate_limited/.test(limitA ?? ''),
  limitA,
);

const shotOk = `${B}/44444444-4444-4444-8444-444444444444.jpg`;
const fbShot = await submitAs(B, feedback({ device_ref: null, screenshot_path: shotOk }));
const fbSpoof = await submitAs(
  B,
  feedback({ device_ref: null, screenshot_path: `${A}/55555555-5555-4555-8555-555555555555.jpg` }),
);
const fbAnonShot = await submitAs(
  null,
  feedback({ device_ref: 'device-ref-shot', screenshot_path: shotOk }),
);
const shots = (
  await db.query('select id, screenshot_path from public.feedback where id = any($1::uuid[])', [
    [fbShot, fbSpoof, fbAnonShot],
  ])
).rows;
const shotOf = (id) => shots.find((r) => r.id === id)?.screenshot_path ?? null;
check(
  'retour : capture gardée seulement dans le dossier du compte (ni sans compte, ni chez un autre)',
  shotOf(fbShot) === shotOk && shotOf(fbSpoof) === null && shotOf(fbAnonShot) === null,
  shots,
);

const fbBucket = (
  await db.query(
    "select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'mysky-feedback'",
  )
).rows[0];
check(
  'bucket des captures : privé, 5 Mo, images seulement',
  fbBucket?.public === false &&
    Number(fbBucket?.file_size_limit) === 5242880 &&
    fbBucket.allowed_mime_types.every((t) => t.startsWith('image/')),
  fbBucket,
);
const ownUpload = await refusal(() =>
  as(B, () =>
    db.query("insert into storage.objects (bucket_id, name) values ('mysky-feedback', $1)", [
      shotOk,
    ]),
  ),
);
check('bucket des captures : dépôt dans son dossier accepté', ownUpload === null, ownUpload);
const otherUpload = await refusal(() =>
  as(B, () =>
    db.query("insert into storage.objects (bucket_id, name) values ('mysky-feedback', $1)", [
      `${A}/x.jpg`,
    ]),
  ),
);
check(
  'bucket des captures : dépôt chez un autre refusé',
  /row-level security/i.test(otherUpload ?? ''),
  otherUpload,
);
const readBack = await as(
  B,
  async () =>
    (await db.query("select name from storage.objects where bucket_id = 'mysky-feedback'")).rows,
);
check(
  'bucket des captures : aucune lecture, même de sa propre capture',
  readBack.length === 0,
  readBack,
);

await db.query('update public.feedback set screenshot_path = $2 where id = $1', [
  fbA,
  `${A}/capture.jpg`,
]);
await db.exec(`delete from auth.users where id = '${A}'`);
const left = (await db.query('select count(*)::int as n from public.subjects')).rows[0].n;
check('supprimer le compte supprime ses lignes', left === 0, left);
const kept = (
  await db.query('select user_id, screenshot_path from public.feedback where id = $1', [fbA])
).rows[0];
check('supprimer le compte garde ses retours, sans lien au compte', kept?.user_id === null, kept);
check(
  'supprimer le compte efface le chemin de la capture (il contient l’id du compte)',
  kept?.screenshot_path === null,
  kept,
);

await db.exec(
  `update public.feedback set created_at = now() - interval '13 months' where id = '${fbA}'`,
);
await submitAs(null, feedback({ device_ref: 'device-ref-purge' }));
const purged = (await db.query('select 1 from public.feedback where id = $1', [fbA])).rows.length;
check('retour : effacé après 12 mois', purged === 0, purged);

// ─── Rapports d'erreur ───
const report = (n) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  name: 'TypeError',
  place: 'sync',
  fatal: true,
  stack: 'save index.bundle:1:2',
  app_version: '1.0.0',
  os: 'android 35',
  happened_at: '2026-12-31T10:00:00Z',
});
const sendErrors = (ref, reports) =>
  asAnon(
    async () =>
      (
        await db.query('select public.mysky_report_errors($1::jsonb) as n', [
          JSON.stringify({ ref, reports }),
        ])
      ).rows[0].n,
  );
const errorCount = async () =>
  (await db.query('select count(*)::int as n from public.error_reports')).rows[0].n;
await sendErrors('ref-erreurs-1', [report(1), { ...report(2), id: 'pas-un-uuid' }, report(3)]);
check('erreurs : un rapport mal formé est ignoré, les autres passent', (await errorCount()) === 2);
await sendErrors('ref-erreurs-1', [report(1)]);
check('erreurs : un rapport renvoyé est enregistré une fois', (await errorCount()) === 2);
for (let i = 0; i < 5; i++)
  await sendErrors(
    'ref-erreurs-2',
    Array.from({ length: 30 }, (_, k) => report(100 + i * 30 + k)),
  );
check('erreurs : 20 par envoi et 60 par jour au plus', (await errorCount()) === 62);
const errDenied = await refusal(() => asAnon(() => db.query('select * from public.error_reports')));
check('erreurs : anon ne peut pas lire', /permission denied/i.test(errDenied ?? ''), errDenied);
const errDeniedUser = await refusal(() =>
  as(B, () => db.query('select * from public.error_reports')),
);
check(
  'erreurs : authenticated ne peut pas lire',
  /permission denied/i.test(errDeniedUser ?? ''),
  errDeniedUser,
);
await db.exec("update public.error_reports set created_at = now() - interval '91 days'");
await sendErrors('ref-erreurs-3', [report(900)]);
check('erreurs : effacées après 90 jours', (await errorCount()) === 1);

// Accord « humeur et poids » retiré : l'app vide les valeurs (healthSync.ts), le serveur doit l'accepter.
await setMeta(B, ADULT);
const day = '2026-09-24T08:00:00.000Z';
r = await push(B, [
  {
    mutation_id: 'mood-1',
    entity: 'mood_logs',
    entity_id: 'mood-1',
    operation: 'create',
    base_version: null,
    payload: {
      date: '2026-09-24',
      mood: 2,
      energy: 3,
      note: 'x',
      created_at: day,
      updated_at: day,
    },
  },
]);
const moodVersion = r[0].version;
r = await push(B, [
  {
    mutation_id: 'mood-2',
    entity: 'mood_logs',
    entity_id: 'mood-1',
    operation: 'update',
    base_version: moodVersion,
    payload: { date: '', mood: 0, energy: 0, note: null, deleted_at: day },
  },
]);
const mood = (await db.query("select * from public.mood_logs where id = 'mood-1'")).rows[0];
check(
  'accord santé retiré : la ligne est vidée sur le serveur',
  r[0].status === 'applied' && mood.date === '' && Number(mood.mood) === 0 && mood.note === null,
  { r, mood },
);

const readEpoch = async () =>
  (await as(A, () => db.query('select epoch from public.mysky_server'))).rows.map((x) => x.epoch);
const epochs = await readEpoch();
check('époque du serveur : une ligne, lisible une fois connecté', epochs.length === 1, epochs);
check(
  'époque : un utilisateur ne peut pas la changer',
  /permission denied/i.test(
    (await refusal(() =>
      as(A, () => db.query('update public.mysky_server set epoch = gen_random_uuid()')),
    )) ?? '',
  ),
);
await db.exec(sql);
check('époque : inchangée quand on relance le fichier', (await readEpoch())[0] === epochs[0]);

await db.close();
if (failures > 0) {
  console.error(`${failures} échec(s)`);
  process.exit(1);
}
console.log('Schéma serveur vérifié.');
