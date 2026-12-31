import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';

import { accountsConfigured, env } from '@/shared/config/env';

import { fetchWithTimeout } from './fetchWithTimeout';
import { secureSessionStorage } from './secureStorage';

let client: SupabaseClient | null = null;

/** Clé de la session dans le trousseau (celle que supabase-js utilise par défaut). */
const storageKey = () => `sb-${new URL(env.supabaseUrl!).hostname.split('.')[0]}-auth-token`;

/**
 * Efface la session de ce téléphone sans passer par le réseau. À utiliser quand la déconnexion
 * normale échoue (hors ligne avec un jeton expiré) : supabase-js garderait alors la session.
 */
export async function forgetLocalSession(): Promise<void> {
  if (!accountsConfigured()) return;
  await secureSessionStorage.removeItem(storageKey());
}

/**
 * Client Supabase, créé seulement si le projet est configuré (URL + clé publique).
 * Sans configuration, l'app fonctionne entièrement sans compte.
 */
export function getSupabase(): SupabaseClient | null {
  if (!accountsConfigured()) return null;
  if (client) return client;
  client = createClient(env.supabaseUrl!, env.supabaseAnonKey!, {
    auth: {
      storage: secureSessionStorage,
      storageKey: storageKey(),
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
    },
    global: { fetch: fetchWithTimeout },
  });
  // Rafraîchissement du jeton seulement quand l'app est au premier plan (recommandation Supabase).
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void client?.auth.startAutoRefresh();
    else void client?.auth.stopAutoRefresh();
  });
  return client;
}
