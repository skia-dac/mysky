// Supabase Edge Function « purge-feedback » (Deno) : efface les captures des retours de plus de 12 mois,
// comme le promet la politique de confidentialité. Les lignes `feedback`, elles, sont effacées par
// `mysky_submit_feedback`. Un fichier ne s'efface pas en SQL : il faut passer par l'API Storage.
// Appelée une fois par jour par Supabase Cron, avec l'en-tête `x-purge-secret` (docs/GUIDE-SUPABASE.md).
import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'mysky-feedback';
const KEEP_MONTHS = 12;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** SUPABASE_SECRET_KEYS est un dictionnaire JSON { nom: clé } ; la clé du projet s'appelle « default ». */
function secretKey(): string | undefined {
  try {
    const keys: unknown = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const key = (keys as { default?: unknown } | null)?.default;
    if (typeof key === 'string' && key) return key;
  } catch {
    // Valeur illisible : on se rabat sur l'ancienne clé.
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const url = Deno.env.get('SUPABASE_URL');
  const key = secretKey();
  const secret = Deno.env.get('PURGE_SECRET');
  if (!url || !key || !secret) return json({ error: 'server_misconfigured' }, 500);
  if (req.headers.get('x-purge-secret') !== secret) return json({ error: 'unauthorized' }, 401);

  const storage = createClient(url, key, { auth: { persistSession: false } }).storage.from(BUCKET);
  const limit = new Date();
  limit.setUTCMonth(limit.getUTCMonth() - KEEP_MONTHS);

  /** Tous les fichiers trop vieux, listés avant d'effacer : la pagination ne saute rien. */
  async function collect(prefix: string, old: string[]): Promise<void> {
    for (let offset = 0; ; offset += 1000) {
      const { data: items, error } = await storage.list(prefix, { limit: 1000, offset });
      if (error) throw error;
      if (!items || items.length === 0) return;
      for (const item of items) {
        const path = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.id === null) await collect(path, old);
        else if (item.created_at && new Date(item.created_at) < limit) old.push(path);
      }
      if (items.length < 1000) return;
    }
  }
  const old: string[] = [];
  try {
    await collect('', old);
    for (let i = 0; i < old.length; i += 500) {
      const { error } = await storage.remove(old.slice(i, i + 500));
      if (error) throw error;
    }
  } catch (_e) {
    return json({ error: 'files_not_deleted' }, 500);
  }
  return json({ ok: true, files: old.length });
});
