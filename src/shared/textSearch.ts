/**
 * Recherche de texte : une seule règle pour toute l'app, sans tenir compte des accents ni des
 * majuscules (« economie » trouve « Économie »). SQLite ne sait pas le faire seul : LIKE ignore la
 * casse des lettres sans accent seulement. Le texte saisi et la colonne sont donc simplifiés pareil.
 */

/** Lettres accentuées ramenées à leur base (français et langues voisines). */
const BASE: Record<string, string> = {
  a: 'àâäáãåÀÂÄÁÃÅ',
  c: 'çÇ',
  e: 'éèêëÉÈÊË',
  i: 'îïíìÎÏÍÌ',
  n: 'ñÑ',
  o: 'ôöóòõÔÖÓÒÕ',
  u: 'ùûüúÙÛÜÚ',
  y: 'ÿýŸÝ',
  ae: 'æÆ',
  oe: 'œŒ',
  // Apostrophe typographique, et accents écrits à part (texte collé depuis un Mac).
  "'": '’',
  '': '\u0300\u0301\u0302\u0303\u0308\u0327',
};
const PAIRS = Object.entries(BASE).flatMap(([base, letters]) =>
  [...letters].map((letter) => [letter, base] as const),
);
const LETTERS = new Map<string, string>(PAIRS);

/** Texte comparable : sans accents ni majuscules. */
export function foldText(text: string): string {
  return [...text]
    .map((c) => LETTERS.get(c) ?? c)
    .join('')
    .toLowerCase();
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Expression SQL : la colonne, sans accents (LIKE ignore déjà la casse du reste). */
const foldSql = (column: string) =>
  PAIRS.reduce(
    (sql, [letter, base]) => `replace(${sql}, ${quote(letter)}, ${quote(base)})`,
    column,
  );

/** Motif LIKE d'une saisie ; les jokers tapés par l'utilisateur sont ignorés. */
export function likePattern(query: string): string {
  return `%${foldText(query.trim().replace(/[%_\\]/g, ''))}%`;
}

/** Condition « une des colonnes contient la saisie », et ses paramètres. */
export function textMatch(columns: readonly string[], query: string) {
  const pattern = likePattern(query);
  return {
    sql: `(${columns.map((c) => `${foldSql(c)} LIKE ?`).join(' OR ')})`,
    params: columns.map(() => pattern),
  };
}
