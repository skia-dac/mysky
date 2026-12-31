// Copie chiffrée du serveur : la base (comptes et données) ET les fichiers (Storage).
// Mode d'emploi, variables et restauration : docs/EXPLOITATION.md, partie 4.
//   node scripts/backup.mjs <dossier hors du dépôt>
//   node scripts/backup.mjs --ouvrir <copie> <dossier vide hors du dépôt>
// Les secrets viennent seulement de l'environnement, et ne sont jamais affichés. Rien n'est écrit
// en clair pendant la copie ; --ouvrir écrit les données en clair, pour une restauration.
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const BUCKETS = ['mysky-files', 'mysky-feedback'];
const TABLES = ['public.*', 'auth.users', 'auth.identities'];
const MAGIC = Buffer.from('MYSKY1');
const PAGE = 1000;

/** Arrêt prévu : le message est affiché tel quel, il ne contient jamais de secret. */
class Refusal extends Error {}

function env(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Refusal(`Variable ${name} manquante (docs/EXPLOITATION.md, partie 4).`);
  return value;
}

/** Chemin réel, liens suivis, même si la fin du chemin n'existe pas encore. */
function realPath(path) {
  if (existsSync(path)) return realpathSync(path);
  return join(realPath(dirname(path)), basename(path));
}

const inside = (parent, path) => {
  const rel = relative(parent, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

function outsideRepo(path) {
  const real = realPath(resolve(path));
  if (inside(REPO, real))
    throw new Refusal('Ce dossier est dans le dépôt : les données pourraient être publiées.');
  return real;
}

const keys = new Map();
function keyFor(passphrase, salt) {
  const id = salt.toString('hex');
  if (!keys.has(id)) keys.set(id, scryptSync(passphrase, salt, 32));
  return keys.get(id);
}

/** AES-256-GCM : MAGIC | sel (16) | iv (12) | sceau (16) | données. */
function encrypt(data, passphrase, salt) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

function decrypt(file, passphrase) {
  const data = readFileSync(file);
  if (!data.subarray(0, 6).equals(MAGIC))
    throw new Refusal('Ce fichier n’est pas une copie MySky.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    keyFor(passphrase, data.subarray(6, 22)),
    data.subarray(22, 34),
  );
  decipher.setAuthTag(data.subarray(34, 50));
  try {
    return Buffer.concat([decipher.update(data.subarray(50)), decipher.final()]);
  } catch {
    throw new Refusal('Phrase secrète fausse, ou copie abîmée.');
  }
}

/** Vide la base dans la mémoire. Les accès passent par l'environnement, pas par la commande. */
function dumpDatabase(connection) {
  let url;
  try {
    url = new URL(connection);
  } catch {
    throw new Refusal('MYSKY_DB_URL illisible (attendu : postgresql://…).');
  }
  const run = spawnSync(
    process.env.PG_DUMP || 'pg_dump',
    [
      '--data-only',
      '--no-owner',
      '--no-privileges',
      '--encoding=UTF8',
      ...TABLES.map((t) => `--table=${t}`),
    ],
    {
      maxBuffer: 1024 ** 3,
      env: {
        ...process.env,
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: url.pathname.slice(1) || 'postgres',
        PGSSLMODE: 'require',
      },
    },
  );
  if (run.error?.code === 'ENOENT')
    throw new Refusal('pg_dump introuvable : installe les outils PostgreSQL, ou donne PG_DUMP.');
  // Le message de pg_dump peut nommer le serveur ou l'utilisateur : on donne seulement le code.
  if (run.error || run.status !== 0)
    throw new Refusal(
      `pg_dump a échoué (code ${run.status ?? run.error?.code}). Vérifie l’adresse, le mot de passe et la version de pg_dump.`,
    );
  if (run.stdout.length === 0) throw new Refusal('pg_dump n’a rien renvoyé.');
  return run.stdout;
}

function storageClient(base, key) {
  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Refusal('MYSKY_SUPABASE_URL illisible.');
  }
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1')
    throw new Refusal('MYSKY_SUPABASE_URL doit commencer par https://.');
  const call = async (path, init) => {
    const response = await fetch(new URL(`/storage/v1/${path}`, url), {
      ...init,
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    }).catch(() => null);
    if (!response?.ok)
      throw new Refusal(`Storage ne répond pas correctement (${response?.status ?? 'réseau'}).`);
    return response;
  };
  /** Tous les fichiers d'un bucket, dossier par dossier. */
  const list = async (bucket, prefix = '') => {
    const paths = [];
    for (let offset = 0; ; offset += PAGE) {
      const response = await call(`object/list/${bucket}`, {
        method: 'POST',
        body: JSON.stringify({
          prefix,
          limit: PAGE,
          offset,
          sortBy: { column: 'name', order: 'asc' },
        }),
      });
      const entries = await response.json();
      for (const { id, name } of entries) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (id === null) paths.push(...(await list(bucket, path)));
        else paths.push(path);
      }
      if (entries.length < PAGE) return paths;
    }
  };
  const download = async (bucket, path) => {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    return Buffer.from(await (await call(`object/${bucket}/${encoded}`)).arrayBuffer());
  };
  return { list, download };
}

async function backup(target) {
  const root = outsideRepo(target);
  const connection = env('MYSKY_DB_URL');
  const storage = storageClient(env('MYSKY_SUPABASE_URL'), env('MYSKY_SECRET_KEY'));
  const passphrase = env('MYSKY_BACKUP_PASSPHRASE');
  if (passphrase.length < 16)
    throw new Refusal('MYSKY_BACKUP_PASSPHRASE : 16 caractères au moins (quatre mots au hasard).');

  const name = `mysky-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`;
  // Le nom définitif n'est donné qu'à la fin : une copie coupée reste marquée « incomplet ».
  const work = join(root, `${name}-incomplet`);
  mkdirSync(join(work, 'files'), { recursive: true, mode: 0o700 });
  const salt = randomBytes(16);
  const write = (path, data) =>
    writeFileSync(join(work, path), encrypt(data, passphrase, salt), { mode: 0o600 });

  write('database.sql.enc', dumpDatabase(connection));
  const files = [];
  for (const bucket of BUCKETS)
    for (const path of await storage.list(bucket)) {
      const file = `${createHash('sha256').update(`${bucket}/${path}`).digest('hex')}.enc`;
      write(join('files', file), await storage.download(bucket, path));
      files.push({ bucket, path, file });
    }
  write('manifest.json.enc', Buffer.from(JSON.stringify(files)));
  renameSync(work, join(root, name));
  console.log(`Copie terminée : ${name} (base et ${files.length} fichiers, chiffrés).`);
}

function open(copy, target) {
  const root = outsideRepo(target);
  const passphrase = env('MYSKY_BACKUP_PASSPHRASE');
  if (existsSync(root) && readdirSync(root).length > 0)
    throw new Refusal('Le dossier de sortie doit être vide.');
  if (!existsSync(join(copy, 'manifest.json.enc')))
    throw new Refusal('Copie introuvable ou incomplète (manifest.json.enc absent).');
  const files = JSON.parse(decrypt(join(copy, 'manifest.json.enc'), passphrase).toString('utf8'));
  const write = (path, data) => {
    const full = resolve(root, path);
    if (!inside(root, full)) throw new Refusal('La copie contient un nom de fichier dangereux.');
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    writeFileSync(full, data, { mode: 0o600 });
  };
  write('database.sql', decrypt(join(copy, 'database.sql.enc'), passphrase));
  for (const { bucket, path, file } of files)
    write(join('files', bucket, path), decrypt(join(copy, 'files', basename(file)), passphrase));
  console.log(`Copie ouverte EN CLAIR (base et ${files.length} fichiers) : efface-la après usage.`);
}

const args = process.argv.slice(2);
try {
  if (args[0] === '--ouvrir' && args.length === 3) open(args[1], args[2]);
  else if (args.length === 1 && !args[0].startsWith('-')) await backup(args[0]);
  else
    throw new Refusal(
      'Usage : node scripts/backup.mjs <dossier>, ou --ouvrir <copie> <dossier vide>.',
    );
} catch (e) {
  // Une erreur imprévue peut contenir une adresse ou une clé : on n'affiche que son type.
  console.error(e instanceof Refusal ? e.message : `Arrêt : ${e?.code ?? e?.name}.`);
  process.exitCode = 1;
}
