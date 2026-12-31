// Pages mémoire de 16 Ko : chaque bibliothèque 64 bits de l'app doit être alignée à 16384 au moins
// (à partir du 1er février 2027, Google Play refuse les mises à jour qui ne le sont pas).
// Usage : décompresse le .aab (c'est un zip), puis
//   node scripts/check-16kb.mjs <dossier décompressé>
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const PAGE = 16384;
const ABIS = ['arm64-v8a', 'x86_64'];
const PT_LOAD = 1;

/** Plus petit alignement des segments chargés d'un fichier ELF 64 bits. */
function loadAlignment(buffer) {
  const elf64 = buffer.length >= 64 && buffer.readUInt32BE(0) === 0x7f454c46 && buffer[4] === 2;
  if (!elf64 || buffer[5] !== 1) throw new Error('fichier ELF 64 bits illisible');
  const table = Number(buffer.readBigUInt64LE(0x20));
  const entry = buffer.readUInt16LE(0x36);
  const aligns = [];
  for (let i = 0; i < buffer.readUInt16LE(0x38); i++) {
    const at = table + i * entry;
    if (buffer.readUInt32LE(at) === PT_LOAD) aligns.push(Number(buffer.readBigUInt64LE(at + 0x30)));
  }
  if (aligns.length === 0) throw new Error('aucun segment chargé');
  return Math.min(...aligns);
}

const root = process.argv[2];
if (!root || !statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.error('Usage : node scripts/check-16kb.mjs <dossier du bundle décompressé>');
  process.exit(2);
}
const libraries = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name.endsWith('.so'))
  .map((f) => join(f.parentPath ?? f.path, f.name))
  .filter((p) => p.split(/[\\/]/).some((part) => ABIS.includes(part)));

if (libraries.length === 0) {
  console.error(`Aucune bibliothèque .so sous ${ABIS.join(' ou ')} : est-ce le bon dossier ?`);
  process.exit(1);
}
let bad = 0;
for (const path of libraries) {
  let problem = null;
  try {
    const align = loadAlignment(readFileSync(path));
    if (align < PAGE) problem = `alignement ${align}, il faut ${PAGE}`;
  } catch (e) {
    problem = e.message;
  }
  if (!problem) continue;
  bad++;
  console.error(`NON  ${relative(root, path)} : ${problem}`);
}
console.log(`${libraries.length} bibliothèques 64 bits vérifiées, ${bad} à corriger.`);
process.exit(bad ? 1 : 0);
