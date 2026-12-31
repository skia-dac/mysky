import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (dir: string) =>
  spawnSync('node', ['scripts/check-16kb.mjs', dir], { encoding: 'utf8' });

/** Fichier ELF 64 bits minimal : un segment chargé par alignement donné. */
function elf(...aligns: number[]): Buffer {
  const b = Buffer.alloc(64 + 56 * aligns.length);
  b.writeUInt32BE(0x7f454c46, 0);
  b[4] = 2;
  b[5] = 1;
  b.writeBigUInt64LE(64n, 0x20);
  b.writeUInt16LE(56, 0x36);
  b.writeUInt16LE(aligns.length, 0x38);
  aligns.forEach((align, i) => {
    b.writeUInt32LE(1, 64 + i * 56);
    b.writeBigUInt64LE(BigInt(align), 64 + i * 56 + 0x30);
  });
  return b;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mysky-so-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function lib(abi: string, name: string, content: Buffer) {
  mkdirSync(join(dir, 'base/lib', abi), { recursive: true });
  writeFileSync(join(dir, 'base/lib', abi, name), content);
}

describe('pages mémoire de 16 Ko', () => {
  it('accepte 16 Ko et plus, ignore les bibliothèques 32 bits', () => {
    lib('arm64-v8a', 'a.so', elf(16384, 65536));
    lib('x86_64', 'b.so', elf(16384));
    lib('armeabi-v7a', 'c.so', Buffer.from('32 bits'));
    expect(run(dir)).toMatchObject({ status: 0, stdout: expect.stringContaining('2 biblio') });
  });

  it('refuse un seul segment à 4 Ko, et un fichier illisible', () => {
    lib('arm64-v8a', 'ok.so', elf(16384));
    lib('arm64-v8a', 'vieux.so', elf(16384, 4096));
    lib('x86_64', 'abime.so', Buffer.from('rien'));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('vieux.so');
    expect(result.stderr).toContain('abime.so');
    expect(result.stderr).not.toContain('ok.so');
  });

  it('refuse un dossier sans bibliothèque : ce n’est pas une réussite', () => {
    expect(run(dir).status).toBe(1);
    expect(run(join(dir, 'absent')).status).toBe(2);
  });

  const libsql = 'node_modules/expo-sqlite/android/libsql';
  (existsSync(libsql) ? it : it.skip)('refuse libSQL, livré à 4 Ko par expo-sqlite', () => {
    expect(run(libsql).status).toBe(1);
  });
});
