// Fiches des stores (dossier store/) : longueurs des textes et tailles des images.
// `--release` échoue aussi tant que l'icône est celle du modèle d'Expo.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const store = args.find((a) => !a.startsWith('--')) ?? join(root, 'store');
// Empreintes de l'icône fournie par `create-expo-app` (1024 et réduite à 512) : à remplacer.
const EXPO_ICONS = ['119462bb', '213a1931'];
const TEXTS = { 'title.txt': 30, 'short.txt': 80, 'full.txt': 4000 };
const IMAGES = {
  'icon-512.png': { width: 512, height: 512, maxBytes: 1024 * 1024 },
  'feature-1024x500.png': { width: 1024, height: 500, maxBytes: 15 * 1024 * 1024, opaque: true },
};
const problems = [];

function checkImage(name, path, rule) {
  const png = readFileSync(path);
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47)
    return problems.push(`${name} : pas un PNG`);
  const [width, height, colorType] = [png.readUInt32BE(16), png.readUInt32BE(20), png[25]];
  if (width !== rule.width || height !== rule.height)
    problems.push(`${name} : ${width}x${height}, il faut ${rule.width}x${rule.height}`);
  if (png.length > rule.maxBytes) problems.push(`${name} : fichier trop lourd`);
  if (rule.opaque && colorType !== 2)
    problems.push(`${name} : PNG 24 bits sans transparence attendu`);
}

for (const lang of ['fr', 'en']) {
  for (const [file, max] of Object.entries(TEXTS)) {
    const name = `${lang}/${file}`;
    const path = join(store, lang, file);
    const text = existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
    if (!text) problems.push(`${name} : manquant ou vide`);
    else if ([...text].length > max)
      problems.push(`${name} : ${[...text].length} caractères, maximum ${max}`);
  }
  for (const [file, rule] of Object.entries(IMAGES)) {
    const path = join(store, lang, file);
    if (existsSync(path)) checkImage(`${lang}/${file}`, path, rule);
    else problems.push(`${lang}/${file} : manquant`);
  }
}

const isExpoIcon = (path) => {
  if (!existsSync(path)) return false;
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
  return EXPO_ICONS.some((known) => hash.startsWith(known));
};
const icons = [
  join(root, 'assets/icon.png'),
  ...['fr', 'en'].map((l) => join(store, l, 'icon-512.png')),
];
if (icons.some(isExpoIcon)) {
  const message =
    "L'icône (assets/icon.png, store/*/icon-512.png) est encore celle du modèle d'Expo : mets celle de MySky.";
  if (args.includes('--release')) problems.push(message);
  else console.warn(`Attention : ${message}`);
}
for (const p of problems) console.error(p);
if (problems.length === 0) console.log('Fiches des stores : textes et images aux bonnes tailles.');
process.exit(problems.length ? 1 : 0);
