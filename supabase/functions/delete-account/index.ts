// Supabase Edge Function « delete-account » (Deno) : supprime le compte de l'utilisateur connecté.
// - Vérifie le jeton de l'utilisateur (on ne supprime que SON compte).
// - Efface ses fichiers (pièces jointes, photo, captures de ses retours), puis son compte : ses lignes partent en cascade (user_id → auth.users).
// La clé secrète est lue côté serveur (variables fournies par Supabase), jamais dans l'app : la nouvelle
// clé (`sb_secret_…`) si le projet en a une, sinon l'ancienne (service_role).
import { createClient } from 'npm:@supabase/supabase-js@2';

/** Tous les buckets où un compte a un dossier `<id>/` : à compléter si un bucket est ajouté. */
const BUCKETS = ['mysky-files', 'mysky-feedback'];
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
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
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const key = secretKey();
  if (!url || !key) return json({ error: 'server_misconfigured' }, 500);

  const admin = createClient(url, key, { auth: { persistSession: false } });
  // Le jeton est vérifié par Supabase Auth : on ne supprime que le compte à qui il appartient.
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return json({ error: 'unauthorized' }, 401);
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return json({ error: 'unauthorized' }, 401);
  const userId = data.user.id;

  // Fichiers : liste récursive du dossier de l'utilisateur, puis suppression par lots.
  async function collect(bucket: string, prefix: string, paths: string[]): Promise<void> {
    for (let offset = 0; ; offset += 1000) {
      const { data: items, error: listError } = await admin.storage
        .from(bucket)
        .list(prefix, { limit: 1000, offset });
      if (listError) throw listError;
      if (!items || items.length === 0) return;
      for (const item of items) {
        const path = `${prefix}/${item.name}`;
        if (item.id === null) await collect(bucket, path, paths);
        else paths.push(path);
      }
      if (items.length < 1000) return;
    }
  }
  let files = 0;
  try {
    for (const bucket of BUCKETS) {
      const paths: string[] = [];
      await collect(bucket, userId, paths);
      for (let i = 0; i < paths.length; i += 500) {
        const { error: removeError } = await admin.storage
          .from(bucket)
          .remove(paths.slice(i, i + 500));
        if (removeError) throw removeError;
      }
      files += paths.length;
    }
  } catch (_e) {
    return json({ error: 'files_not_deleted' }, 500);
  }

  const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
  if (deleteError) return json({ error: 'account_not_deleted' }, 500);
  return json({ ok: true, files });
});
