import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SECRETS = {
  MYSKY_DB_URL: 'postgresql://postgres.ref:motsecretbase@db.example.test:5432/postgres',
  MYSKY_SECRET_KEY: 'cle-secrete-serveur',
  MYSKY_BACKUP_PASSPHRASE: 'quatre mots tirés au hasard',
};
const FILES: Record<string, string> = { 'u1/notes/a b.jpg': 'photo', 'u1/profil.png': 'visage' };
let dir: string;
let server: Server;
let url: string;

/** Lance le script avec seulement les variables données (rien de la machine du développeur). */
function run(args: string[], env: Record<string, string>) {
  return new Promise<{ status: number | null; output: string }>((done) => {
    const child = spawn('node', ['scripts/backup.mjs', ...args], {
      env: { PATH: process.env.PATH, NODE_ENV: 'test', ...env } as NodeJS.ProcessEnv,
    });
    let output = '';
    child.stdout.on('data', (d) => (output += String(d)));
    child.stderr.on('data', (d) => (output += String(d)));
    child.on('close', (status) => done({ status, output }));
  });
}
const noSecretIn = (output: string) => {
  for (const secret of ['motsecretbase', SECRETS.MYSKY_SECRET_KEY, 'quatre mots'])
    expect(output).not.toContain(secret);
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mysky-backup-'));
  // Faux pg_dump : échoue sur demande, sinon écrit une ligne si le mot de passe lui parvient.
  writeFileSync(
    join(dir, 'pg_dump'),
    `#!/usr/bin/env node
if (process.env.FAIL) { console.error('password motsecretbase refused'); process.exit(1); }
if (process.argv.join(' ').includes('motsecretbase')) process.exit(3);
if (process.env.PGPASSWORD !== 'motsecretbase') process.exit(2);
console.log('COPY public.tasks');\n`,
    { mode: 0o755 },
  );
  // Faux Storage : un dossier par compte, comme sur le vrai serveur.
  server = createServer((request, response) => {
    if (request.headers.apikey !== SECRETS.MYSKY_SECRET_KEY) return response.writeHead(401).end();
    let body = '';
    request.on('data', (d) => (body += String(d)));
    request.on('end', () => {
      const path = decodeURIComponent(request.url ?? '');
      if (path === '/storage/v1/object/list/mysky-feedback') return response.end('[]');
      if (path === '/storage/v1/object/list/mysky-files') {
        const { prefix } = JSON.parse(body) as { prefix: string };
        const start = prefix ? `${prefix}/` : '';
        const names = new Map<string, string | null>();
        for (const file of Object.keys(FILES).filter((f) => f.startsWith(start))) {
          const [name = '', ...rest] = file.slice(start.length).split('/');
          names.set(name, rest.length ? null : file);
        }
        return response.end(JSON.stringify([...names].map(([name, id]) => ({ name, id }))));
      }
      const content = FILES[path.replace('/storage/v1/object/mysky-files/', '')];
      return content ? response.end(content) : response.writeHead(404).end();
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((closed) => server.close(closed));
  rmSync(dir, { recursive: true, force: true });
});
const all = () => ({ ...SECRETS, MYSKY_SUPABASE_URL: url, PG_DUMP: join(dir, 'pg_dump') });

describe('copie du serveur : refus', () => {
  it.each(['MYSKY_DB_URL', 'MYSKY_SUPABASE_URL', 'MYSKY_SECRET_KEY', 'MYSKY_BACKUP_PASSPHRASE'])(
    'sans %s : rien n’est écrit',
    async (name) => {
      const target = join(dir, `sans-${name}`);
      const { status, output } = await run([target], { ...all(), [name]: '' });
      expect(status).toBe(1);
      expect(output).toContain(name);
      noSecretIn(output);
      expect(existsSync(target)).toBe(false);
    },
  );

  it('dans le dépôt, directement ou par un lien', async () => {
    const link = join(dir, 'lien');
    symlinkSync(process.cwd(), link, 'junction');
    for (const target of ['.', 'copies', join(process.cwd(), 'docs', 'x'), join(link, 'copies')]) {
      const { status, output } = await run([target], all());
      expect(status).toBe(1);
      expect(output).toContain('dans le dépôt');
    }
    expect(existsSync('copies')).toBe(false);
  });

  it('sans dossier, avec une phrase trop courte ou une adresse non chiffrée', async () => {
    expect((await run([], all())).status).toBe(1);
    const target = join(dir, 'non');
    const short = await run([target], { ...all(), MYSKY_BACKUP_PASSPHRASE: 'court' });
    expect(short.output).toContain('16 caractères');
    const http = await run([target], { ...all(), MYSKY_SUPABASE_URL: 'http://exemple.test' });
    expect(http.output).toContain('https://');
    expect(existsSync(target)).toBe(false);
  });

  it('pg_dump ou Storage en échec : copie marquée incomplète, aucun secret affiché', async () => {
    const target = join(dir, 'echec');
    const dump = await run([target], { ...all(), FAIL: '1' });
    expect(dump.status).toBe(1);
    noSecretIn(dump.output);
    const wrongKey = await run([target], { ...all(), MYSKY_SECRET_KEY: 'fausse' });
    expect(wrongKey.output).toContain('401');
    expect(readdirSync(target).every((n) => n.endsWith('-incomplet'))).toBe(true);
  });
});

describe('copie du serveur : aller et retour', () => {
  it('copie la base et les fichiers, chiffrés, puis les rend intacts', async () => {
    const target = join(dir, 'copies');
    const made = await run([target], all());
    expect(made.output).toContain('base et 2 fichiers');
    expect(made.status).toBe(0);
    noSecretIn(made.output);
    const copy = join(target, readdirSync(target)[0]!);
    const stored = readdirSync(copy, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name)).toString('latin1'));
    expect(stored).toHaveLength(4);
    for (const text of stored) expect(text).not.toMatch(/COPY public|photo|visage|profil/);

    const plain = join(dir, 'clair');
    const wrong = await run(['--ouvrir', copy, plain], {
      MYSKY_BACKUP_PASSPHRASE: 'une autre phrase secrète',
    });
    expect(wrong.output).toContain('Phrase secrète fausse');
    const opened = await run(['--ouvrir', copy, plain], all());
    expect(opened.status).toBe(0);
    expect(readFileSync(join(plain, 'database.sql'), 'utf8')).toContain('COPY public.tasks');
    for (const [path, content] of Object.entries(FILES))
      expect(readFileSync(join(plain, 'files/mysky-files', path), 'utf8')).toBe(content);
  });

  it('n’ouvre ni dans le dépôt, ni dans un dossier déjà rempli', async () => {
    const full = join(dir, 'rempli');
    mkdirSync(full);
    writeFileSync(join(full, 'x'), '');
    expect((await run(['--ouvrir', dir, full], all())).output).toContain('doit être vide');
    expect((await run(['--ouvrir', dir, 'docs/clair'], all())).output).toContain('dans le dépôt');
  });
});
