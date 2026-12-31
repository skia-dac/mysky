import { readAppSetting, settingTable, write, writeAppSetting, type Db } from '@/shared/db';

/**
 * Réglages qui suivent le compte : sans eux, un nouveau téléphone remet FCFA, le budget au 1er du
 * mois, les espaces de départ et les semaines A / B, et l'argent ou le planning paraissent perdus.
 * Les réglages propres à un téléphone (langue, apparence, verrouillage) n'en font pas partie.
 */
export const SYNCED_SETTINGS = [
  'spaces',
  'money_prefs',
  'rotation_anchor',
  'week_start',
  'notifications',
  'work_week_hours',
  'today_layout',
] as const;
type Key = (typeof SYNCED_SETTINGS)[number];
type Settings = Partial<Record<Key, unknown>>;

/** Dernière version commune au téléphone et au compte (dit qui a changé quoi depuis). */
const SNAPSHOT = 'synced_settings';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function clean(value: unknown): Settings {
  if (!value || typeof value !== 'object') return {};
  const v = value as Record<string, unknown>;
  return Object.fromEntries(
    SYNCED_SETTINGS.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]),
  );
}

async function localSettings(db: Db): Promise<Settings> {
  const out: Settings = {};
  for (const k of SYNCED_SETTINGS) {
    const v = await readAppSetting(db, k);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Espaces : on ne cache jamais ce que l'un des deux côtés utilisait déjà. */
function union(a: unknown, b: unknown): unknown {
  if (!Array.isArray(a) || !Array.isArray(b)) return b ?? a;
  return [...new Set<unknown>([...b, ...a])];
}

/**
 * Accorde les réglages du téléphone et ceux du compte (colonne `preferences` du profil), réglage par
 * réglage. À appeler après une réception. Première fois sur ce téléphone : le compte gagne.
 * Ensuite : ce qui a changé ici part vers le compte, ce qui a changé ailleurs arrive ici (changé
 * des deux côtés : le téléphone gagne). Retourne `true` si le profil est à renvoyer.
 */
export async function reconcileSettings(db: Db): Promise<boolean> {
  const row = await db.getFirstAsync<{ id: string; preferences: string | null }>(
    `SELECT id, preferences FROM profiles WHERE deleted_at IS NULL
      ORDER BY CASE WHEN sync_status = 'synced' THEN 0 ELSE 1 END, updated_at DESC, created_at
      LIMIT 1`,
    [],
  );
  let remote: Settings = {};
  try {
    remote = clean(row?.preferences ? JSON.parse(row.preferences) : null);
  } catch {
    // Illisible : traité comme absent, le téléphone renverra les siens.
  }
  const saved = await readAppSetting(db, SNAPSHOT);
  const first = saved === undefined;
  const base = clean(saved);
  const local = await localSettings(db);

  const next: Settings = { ...remote };
  for (const k of SYNCED_SETTINGS) {
    if (local[k] === undefined) continue;
    if (remote[k] === undefined) next[k] = local[k];
    else if (first) next[k] = k === 'spaces' ? union(local[k], remote[k]) : remote[k];
    else if (!same(local[k], base[k])) next[k] = local[k];
  }
  for (const k of SYNCED_SETTINGS)
    if (next[k] !== undefined && !same(next[k], local[k])) await writeAppSetting(db, k, next[k]);
  if (first || !same(clean(next), base)) await writeAppSetting(db, SNAPSHOT, clean(next), true);

  const changed = SYNCED_SETTINGS.some((k) => !same(next[k], remote[k]));
  if (!changed) return false;
  const preferences = JSON.stringify(clean(next));
  await write(db, async (w) => {
    if (row) await w.update('profiles', row.id, { preferences });
    else await w.insert('profiles', { first_name: '', last_name: '', preferences });
  });
  return true;
}

/** Réglages à écouter pour lancer une synchronisation quand l'un d'eux change. */
export const SYNCED_SETTING_TABLES = SYNCED_SETTINGS.map(settingTable);
