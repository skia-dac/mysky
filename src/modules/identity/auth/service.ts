import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';

import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { parseInput, ValidationError } from '@/shared/validation';

import {
  authErrorKey,
  emailSchema,
  newPasswordSchema,
  signInSchema,
  signUpSchema,
  type OAuthProvider,
  type NewPasswordInput,
  type SignInInput,
  type SignUpInput,
} from '../domain/auth';
import {
  consentMetadata,
  consentSchema,
  healthSyncMetadata,
  type ConsentInput,
} from '../domain/consent';
import { forgetLocalSession, getSupabase } from './client';

/** Erreur de compte : `message` est directement la clé de traduction à afficher. */
export class AccountError extends AppError {
  constructor(key: string, cause?: unknown) {
    super('validation', key, { cause });
    this.name = 'AccountError';
  }
}

export function accountMessageKey(error: unknown, fallback: (e: unknown) => string): string {
  return error instanceof AccountError ? error.message : fallback(error);
}

function requireClient() {
  const c = getSupabase();
  if (!c) throw new AccountError('auth.error.notConfigured');
  return c;
}

function fail(error: { code?: string; status?: number; name?: string }, where: string): never {
  logger.warn('Erreur de compte', { where, code: error.code ?? error.name ?? 'unknown' });
  throw new AccountError(authErrorKey(error), error);
}

/** Adresse de retour dans l'app après un lien reçu par e-mail ou une connexion Google / Apple. */
export function redirectUrl(path: 'auth/callback' | 'auth/reset'): string {
  return Linking.createURL(path);
}

export async function signIn(input: SignInInput): Promise<void> {
  const v = parseInput(signInSchema, input);
  const { error } = await requireClient().auth.signInWithPassword(v);
  if (error) fail(error, 'signIn');
}

/** Crée le compte. Retourne `needsConfirmation` si Supabase attend la confirmation de l'e-mail. */
export async function signUp(
  input: SignUpInput,
  consent: ConsentInput,
): Promise<{ needsConfirmation: boolean }> {
  // L'accord d'abord : aucune adresse n'est envoyée tant qu'il manque.
  const c = parseInput(consentSchema, consent);
  const v = parseInput(signUpSchema, input);
  const { data, error } = await requireClient().auth.signUp({
    email: v.email,
    password: v.password,
    // Prénom et nom ne partent pas en `user_metadata` : le profil est synchronisé comme le reste
    // (voir workflows/fillProfileFromSignUp, qui lit le formulaire, pas les métadonnées).
    options: {
      emailRedirectTo: redirectUrl('auth/callback'),
      data: consentMetadata(c, new Date()),
    },
  });
  if (error) fail(error, 'signUp');
  // Adresse déjà utilisée : Supabase répond sans erreur mais avec une liste d'identités vide.
  if (data.user && data.user.identities && data.user.identities.length === 0)
    throw new AccountError('auth.error.emailTaken');
  return { needsConfirmation: !data.session };
}

/** Accord donné après coup : compte créé avec Google ou Apple, ou avant cette étape. */
export async function saveConsent(consent: ConsentInput): Promise<void> {
  const c = parseInput(consentSchema, consent);
  const { error } = await requireClient().auth.updateUser({ data: consentMetadata(c, new Date()) });
  if (error) fail(error, 'consent');
}

/** Accord séparé pour copier l'humeur et le poids sur le compte : donné ou retiré. */
export async function setHealthSync(on: boolean): Promise<void> {
  const { error } = await requireClient().auth.updateUser({
    data: healthSyncMetadata(on, new Date()),
  });
  if (error) fail(error, 'healthSync');
}

export async function sendPasswordReset(email: string): Promise<void> {
  const v = parseInput(emailSchema, email);
  const { error } = await requireClient().auth.resetPasswordForEmail(v, {
    redirectTo: redirectUrl('auth/reset'),
  });
  if (error) fail(error, 'resetPassword');
}

/**
 * Change le mot de passe, puis déconnecte les autres appareils. `othersSignedOut` faux : le mot de
 * passe est bien changé, mais il faut réessayer depuis « Déconnecter les autres appareils ».
 */
export async function updatePassword(
  input: NewPasswordInput,
): Promise<{ othersSignedOut: boolean }> {
  const v = parseInput(newPasswordSchema, input);
  const { auth } = requireClient();
  if (v.current !== undefined) {
    // Vérifié ici aussi : le serveur ignore `current_password` tant que son réglage est éteint.
    const { error } = await auth.signInWithPassword({ email: v.email, password: v.current });
    if (error?.code === 'invalid_credentials')
      throw new ValidationError({ current: 'auth.error.currentPasswordWrong' });
    if (error) fail(error, 'currentPassword');
  }
  const { error } = await auth.updateUser({
    password: v.password,
    ...(v.current === undefined ? {} : { current_password: v.current }),
  });
  if (error) fail(error, 'updatePassword');
  const others = await auth.signOut({ scope: 'others' });
  if (others.error) logger.warn('Autres appareils encore connectés', { where: 'updatePassword' });
  return { othersSignedOut: !others.error };
}

/** Ferme les sessions des autres appareils ; celui-ci reste connecté. */
export async function signOutOthers(): Promise<void> {
  const { error } = await requireClient().auth.signOut({ scope: 'others' });
  if (error) fail(error, 'signOutOthers');
}

let lastCode: string | null = null;

/**
 * Termine une connexion à partir de l'adresse de retour (code PKCE ou erreur). Retourne `false` si
 * le code n'a rien prouvé (refusé, mais une session était déjà ouverte).
 */
export async function completeFromUrl(url: string): Promise<boolean> {
  const parsed = Linking.parse(url);
  const params = parsed.queryParams ?? {};
  const code = typeof params.code === 'string' ? params.code : null;
  if (typeof params.error_code === 'string') fail({ code: params.error_code }, 'callback');
  if (!code) throw new AccountError('auth.error.linkExpired');
  const client = requireClient();
  const { error } = await client.auth.exchangeCodeForSession(code);
  if (error) {
    // Le code a peut-être déjà été utilisé (retour reçu deux fois) : la session existe alors déjà.
    const { data } = await client.auth.getSession();
    if (!data.session) fail(error, 'exchangeCode');
    // Retour reçu deux fois : ce code a bien servi, ici même.
    return code === lastCode;
  }
  lastCode = code;
  return true;
}

/** Connexion Google ou Apple dans le navigateur sécurisé du téléphone. `false` si annulée. */
export async function signInWithProvider(provider: OAuthProvider): Promise<boolean> {
  const client = requireClient();
  const redirectTo = redirectUrl('auth/callback');
  const { data, error } = await client.auth.signInWithOAuth({
    provider,
    options: { redirectTo, skipBrowserRedirect: true },
  });
  if (error || !data.url) fail(error ?? {}, 'oauth');
  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type !== 'success') return false;
  await completeFromUrl(result.url);
  return true;
}

let explicitSignOut = false;
const signedOutListeners = new Set<() => void>();

/** Prévenu après chaque déconnexion voulue, même quand supabase-js n'émet aucun événement. */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => void signedOutListeners.delete(listener);
}

const notifySignedOut = () => signedOutListeners.forEach((l) => l());

/**
 * Vrai (une seule fois) si la dernière déconnexion vient d'un `signOut()` de l'app : AuthProvider
 * s'en sert pour distinguer une session expirée (à signaler) d'une déconnexion voulue.
 */
export function takeExplicitSignOut(): boolean {
  const was = explicitSignOut;
  explicitSignOut = false;
  return was;
}

/** Déconnexion de ce téléphone seulement (les autres appareils restent connectés). */
export async function signOut(): Promise<void> {
  const c = getSupabase();
  if (!c) return;
  explicitSignOut = true;
  const { error } = await c.auth.signOut({ scope: 'local' });
  if (error) {
    // Hors ligne avec un jeton expiré, supabase-js rend une erreur AVANT d'effacer la session : le
    // téléphone resterait relié au compte. On l'efface nous-mêmes ; un échec ici remonte.
    logger.warn('Déconnexion incomplète', { where: 'signOut' });
    await forgetLocalSession();
  }
  notifySignedOut();
}

/** Supprime le compte sur le serveur (données et fichiers), via la fonction serveur delete-account. */
export async function deleteRemoteAccount(): Promise<void> {
  const client = requireClient();
  const { error } = await client.functions.invoke('delete-account', { method: 'POST' });
  if (error) {
    logger.error(error, { where: 'deleteRemoteAccount' });
    throw new AccountError(deleteErrorKey(error), error);
  }
}

/**
 * 401 : la session a expiré (il faut se reconnecter, rien n'a été supprimé) ; requête non partie :
 * pas de réseau ; tout le reste : échec de la suppression côté serveur.
 */
function deleteErrorKey(error: { name?: string; context?: unknown }): string {
  const status = (error.context as { status?: unknown } | null | undefined)?.status;
  if (status === 401) return 'auth.sessionExpired';
  if (error.name === 'FunctionsFetchError') return 'errors.network';
  return 'auth.error.deleteFailed';
}
