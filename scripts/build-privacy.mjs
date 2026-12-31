// Politique de confidentialité : un seul texte, celui de l'app (src/shared/i18n/locales/*.json).
// `npm run privacy:build` le recopie dans docs/PRIVACY_POLICY.md et docs/privacy/index.html.
// `--check` ne modifie rien et échoue si l'un des deux n'est plus à jour (lancé par les tests).
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const legal = read('src/shared/legal.ts');
const field = (name) => new RegExp(`${name}: '((?:[^'\\\\]|\\\\.)*)'`).exec(legal)?.[1] ?? '';
const SECTIONS = [
  ...read('src/app/privacy.tsx')
    .split('const SECTIONS = [')[1]
    .split(']')[0]
    .matchAll(/'(\w+)'/g),
].map((m) => m[1]);

const LANGS = {
  fr: { heading: 'Français', contents: 'Sommaire' },
  en: { heading: 'English', contents: 'Contents' },
};
const texts = Object.fromEntries(
  Object.keys(LANGS).map((l) => [l, JSON.parse(read(`src/shared/i18n/locales/${l}.json`)).privacy]),
);
const values = {
  publisher: field('publisher'),
  email: field('contactEmail'),
  region: field('serverRegion'),
};
const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Remplace {{publisher}}, {{email}}, {{region}} ; une valeur vide reste visible « à compléter ». */
function fill(text, lang, wrap = (v) => v) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) =>
    wrap(values[k] || texts[lang].toFill, k, !values[k]),
  );
}
const htmlValue = (v, key, missing) =>
  missing
    ? `<mark class="fill">${escapeHtml(v)}</mark>`
    : key === 'email'
      ? `<span class="mail">${escapeHtml(v)}</span>`
      : escapeHtml(v);

function bodyHtml(body, lang) {
  return body
    .split('\n\n')
    .map((para) => {
      const lines = para.split('\n').map((l) => fill(escapeHtml(l), lang, htmlValue));
      return lines.every((l) => l.startsWith('• '))
        ? `<ul>${lines.map((l) => `<li>${l.slice(2)}</li>`).join('')}</ul>`
        : lines.map((l) => `<p>${l}</p>`).join('\n');
    })
    .join('\n');
}

function markdown() {
  const file = read('docs/PRIVACY_POLICY.md');
  const start = file.indexOf('## Français');
  const end = file.indexOf('## Réponses pour les stores');
  if (start < 0 || end < 0) throw new Error('docs/PRIVACY_POLICY.md : repères introuvables');
  const parts = Object.entries(LANGS).map(([lang, { heading }]) => {
    const t = texts[lang];
    const sections = SECTIONS.map(
      (k) => `### ${t[k].title}\n\n${fill(t[k].body, lang).replace(/^• /gm, '- ')}\n`,
    );
    return `## ${heading}\n\n_${t.updated}_\n\n${t.intro}\n\n${sections.join('\n')}`;
  });
  return `${file.slice(0, start)}${parts.join('\n')}\n${file.slice(end)}`;
}

function page() {
  let html = read('docs/privacy/index.html');
  const swap = (pattern, value) => {
    if (!pattern.test(html)) throw new Error(`docs/privacy/index.html : repère ${pattern}`);
    html = html.replace(pattern, (_, a, b) => `${a}${value}${b}`);
  };
  for (const [lang] of Object.entries(LANGS)) {
    const t = texts[lang];
    const inArticle = `<article lang="${lang}"[\\s\\S]*?`;
    swap(new RegExp(`(${inArticle}<p class="date">)[^<]*(</p>)`), escapeHtml(t.updated));
    swap(new RegExp(`(${inArticle}<p class="intro">)[^<]*(</p>)`), escapeHtml(t.intro));
    swap(
      new RegExp(`(${inArticle}<ol>)[\\s\\S]*?(</ol>)`),
      SECTIONS.map((k) => `<li><a href="#${lang}-${k}">${escapeHtml(t[k].title)}</a></li>`).join(
        '',
      ),
    );
    swap(
      new RegExp(`(${inArticle}<div class="sections">)[\\s\\S]*?(</div></article>)`),
      SECTIONS.map(
        (k) =>
          `<section id="${lang}-${k}"><h2>${escapeHtml(t[k].title)}</h2>${bodyHtml(t[k].body, lang)}</section>`,
      ).join(''),
    );
  }
  return html;
}

const outputs = { 'docs/PRIVACY_POLICY.md': markdown(), 'docs/privacy/index.html': page() };
if (process.argv.includes('--check')) {
  const stale = Object.keys(outputs).filter((p) => read(p) !== outputs[p]);
  if (stale.length) {
    console.error(`À mettre à jour (npm run privacy:build) : ${stale.join(', ')}`);
    process.exit(1);
  }
} else {
  for (const [p, text] of Object.entries(outputs)) writeFileSync(new URL(p, root), text);
}
if (!values.region) {
  if (process.argv.includes('--release')) {
    console.error('Région du serveur vide : remplis serverRegion dans src/shared/legal.ts.');
    process.exit(1);
  }
  console.warn('Attention : région du serveur vide (src/shared/legal.ts, serverRegion).');
}
