// Vérifie mysky_push avec deux connexions simultanées sur un VRAI Postgres (PGlite n'en a qu'une).
// Lance `psql` : les variables habituelles (PGHOST, PGPORT, PGUSER…) désignent un Postgres d'essai,
// avec un super-utilisateur. Une base temporaire est créée puis supprimée. Jamais sur la production.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

import { A, supabaseStub } from './supabase-stub.mjs';

const file = new URL('../supabase/migrations/20260924000000_mysky.sql', import.meta.url);
const sql = readFileSync(process.env.SERVER_SQL ?? file, 'utf8');
const DB = `mysky_test_${process.pid}`;

const psql = (database, input) =>
  new Promise((resolve, reject) => {
    const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-d', database];
    const child = spawn('psql', args);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out: out.trim(), err }));
    child.stdin.end(input);
  });
const must = async (database, input) => {
  const r = await psql(database, input);
  if (r.code !== 0) throw new Error(r.err);
  return r.out;
};

let failures = 0;
const check = (label, ok, extra) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ' ' + JSON.stringify(extra)}`);
  if (!ok) failures++;
};

const user = `set role authenticated; set request.jwt.claim.sub = '${A}';`;
const push = (...mutations) =>
  `select 'R' || public.mysky_push($json$${JSON.stringify(mutations)}$json$::jsonb)::text;`;
const results = (r) => {
  const line = r.out.split('\n').find((l) => l.startsWith('R['));
  return line ? JSON.parse(line.slice(1)) : null;
};
const row = (name) => ({
  name,
  color_id: 'blue',
  created_at: '2026-09-24T08:00:00.000Z',
  updated_at: '2026-09-24T08:00:00.000Z',
});
const mutation = (id, entity_id, operation, base_version, payload) => ({
  mutation_id: id,
  entity: 'subjects',
  entity_id,
  operation,
  base_version,
  payload,
});
/** Le premier garde sa transaction ouverte 1,5 s ; le second arrive pendant ce temps. */
const together = async (first, second) => {
  const a = psql(DB, `${user} begin; ${push(first)} select pg_sleep(1.5); commit;`);
  await wait(500);
  const b = psql(DB, `${user} ${push(second)}`);
  return [results(await a)?.[0], results(await b)?.[0]];
};

await must('postgres', `create database ${DB}`);
try {
  await must(DB, supabaseStub);
  await must(DB, sql);
  await must(DB, sql);
  check('le fichier s’exécute deux fois de suite', true);

  await must(
    DB,
    `${user} ${push(mutation('m0', 's1', 'create', null, row('Base')), mutation('m1', 's2', 'create', null, row('Autre')))}`,
  );

  let [a, b] = await together(
    mutation('a1', 's1', 'update', 1, { name: 'Téléphone A' }),
    mutation('b1', 's1', 'update', 1, { name: 'Téléphone B' }),
  );
  check(
    'deux téléphones sur la même version : le second reçoit un conflit avec la ligne du premier',
    a?.status === 'applied' && b?.status === 'conflict' && b.server?.name === 'Téléphone A',
    [a, b],
  );
  const kept = await must(
    DB,
    "select name || ' v' || version from public.subjects where id = 's1'",
  );
  check('la modification du premier est gardée', kept === 'Téléphone A v2', kept);

  [a, b] = await together(
    mutation('a2', 's3', 'create', null, row('A')),
    mutation('b2', 's3', 'create', null, row('B')),
  );
  check(
    'deux créations simultanées du même élément : conflit, pas rejected',
    a?.status === 'applied' && b?.status === 'conflict',
    [a, b],
  );

  const same = mutation('same', 's4', 'create', null, row('Une fois'));
  [a, b] = await together(same, same);
  check(
    'même modification envoyée deux fois en même temps : appliquée une fois',
    a?.status === 'applied' && b?.status === 'applied' && a.version === 1 && b.version === 1,
    [a, b],
  );

  // Interblocage provoqué : l'autre session tient s2 puis demande s1, l'envoi fait l'inverse.
  // L'envoi est choisi comme victime (son délai de détection expire le premier).
  const other = psql(
    DB,
    `set deadlock_timeout = '20s'; begin;
     update public.subjects set name = name where id = 's2'; select pg_sleep(1);
     update public.subjects set name = name where id = 's1'; commit;`,
  );
  await wait(400);
  const victim = await psql(
    DB,
    `set deadlock_timeout = '2s'; ${user} ${push(
      mutation('dl1', 's1', 'update', 2, { name: 'Interblocage' }),
      mutation('dl2', 's2', 'update', 1, { name: 'Interblocage' }),
    )}`,
  );
  await other;
  check(
    'panne passagère (interblocage) : tout l’appel échoue, aucune modification « rejected »',
    victim.code !== 0 && /40P01/.test(victim.err) && results(victim) === null,
    victim,
  );
  const n = await must(DB, "select count(*) from public.subjects where name = 'Interblocage'");
  check('rien n’est écrit à moitié', n === '0', n);
} finally {
  await psql('postgres', `drop database if exists ${DB} with (force)`);
}
if (failures > 0) {
  console.error(`${failures} échec(s)`);
  process.exit(1);
}
console.log('Envois simultanés vérifiés.');
