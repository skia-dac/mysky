import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (...args: string[]) =>
  spawnSync('node', ['scripts/check-store.mjs', ...args], { encoding: 'utf8' });

it('fiches des stores : longueurs et tailles d’image respectées', () => {
  expect(run()).toMatchObject({ status: 0 });
});

it('refuse un texte trop long, une image de mauvaise taille et un fichier absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mysky-store-'));
  try {
    cpSync('store', dir, { recursive: true });
    writeFileSync(join(dir, 'fr/short.txt'), 'é'.repeat(81));
    cpSync('store/en/icon-512.png', join(dir, 'en/feature-1024x500.png'));
    rmSync(join(dir, 'en/full.txt'));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('fr/short.txt : 81 caractères, maximum 80');
    expect(result.stderr).toContain('en/feature-1024x500.png : 512x512, il faut 1024x500');
    expect(result.stderr).toContain('en/full.txt : manquant');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
