import { z } from 'zod';

import { fieldLimits, PASSWORD_MAX, PASSWORD_MIN } from '@/shared/fieldLimits';
import { optionalText } from '@/shared/validation';

import { isEasyPassword } from './commonPasswords';

export { PASSWORD_MIN };

/**
 * Règles du compte : e-mail valide ; nouveau mot de passe d'au moins 10 caractères, sans type de
 * caractère imposé, et pas trop facile à deviner.
 */
export const emailSchema = z
  .string({ error: 'validation.required' })
  .trim()
  .toLowerCase()
  .min(1, { error: 'validation.required' })
  .max(254, { error: 'validation.tooLong' })
  .pipe(z.email({ error: 'auth.error.emailInvalid' }));

export const passwordSchema = z
  .string({ error: 'validation.required' })
  .min(PASSWORD_MIN, { error: 'auth.error.passwordShort' })
  .max(PASSWORD_MAX, { error: 'validation.tooLong' });

type NewPassword = { email: string; password: string; confirm: string };

function checkNewPassword(v: NewPassword, ctx: z.core.$RefinementCtx<NewPassword>) {
  if (isEasyPassword(v.password, v.email))
    ctx.addIssue({ code: 'custom', path: ['password'], message: 'auth.error.passwordWeak' });
  if (v.password !== v.confirm)
    ctx.addIssue({ code: 'custom', path: ['confirm'], message: 'auth.error.passwordMismatch' });
}

export const signInSchema = z.object({
  email: emailSchema,
  password: z
    .string({ error: 'validation.required' })
    .min(1, { error: 'validation.required' })
    .max(PASSWORD_MAX, { error: 'validation.tooLong' }),
});

export const signUpSchema = z
  .object({
    firstName: optionalText(fieldLimits.firstName.max),
    lastName: optionalText(fieldLimits.lastName.max),
    email: emailSchema,
    password: passwordSchema,
    confirm: z.string().max(PASSWORD_MAX, { error: 'validation.tooLong' }),
  })
  .superRefine(checkNewPassword);

export const newPasswordSchema = z
  .object({
    /** Adresse du compte : sert seulement à refuser un mot de passe tiré d'elle. */
    email: z.string().default(''),
    /** Absent après un lien « mot de passe oublié », ou sans mot de passe actuel (Google, Apple). */
    current: z
      .string()
      .min(1, { error: 'validation.required' })
      .max(PASSWORD_MAX, { error: 'validation.tooLong' })
      .optional(),
    password: passwordSchema,
    confirm: z.string().max(PASSWORD_MAX, { error: 'validation.tooLong' }),
  })
  .superRefine(checkNewPassword);

export type SignInInput = z.input<typeof signInSchema>;
export type SignUpInput = z.input<typeof signUpSchema>;
export type NewPasswordInput = z.input<typeof newPasswordSchema>;

/** Le compte a-t-il un mot de passe (identité « e-mail ») ? Google ou Apple seul : non. */
export function hasPassword(
  user:
    | { identities?: { provider: string }[]; app_metadata?: { providers?: unknown } }
    | null
    | undefined,
): boolean {
  if (user?.identities) return user.identities.some((i) => i.provider === 'email');
  const providers = user?.app_metadata?.providers;
  return Array.isArray(providers) && providers.includes('email');
}

export type OAuthProvider = 'google' | 'apple';

/**
 * Traduit une erreur Supabase Auth en clé de message compréhensible (jamais le message technique).
 * `code` suit https://supabase.com/docs/guides/auth/debugging/error-codes
 */
export function authErrorKey(
  error: { code?: string; status?: number; name?: string } | null | undefined,
): string {
  if (!error) return 'errors.generic';
  if (error.name === 'AuthRetryableFetchError' || error.status === 0) return 'errors.network';
  switch (error.code) {
    case 'invalid_credentials':
      return 'auth.error.invalidCredentials';
    case 'email_not_confirmed':
      return 'auth.error.emailNotConfirmed';
    case 'user_already_exists':
    case 'email_exists':
      return 'auth.error.emailTaken';
    case 'weak_password':
      return 'auth.error.passwordWeak';
    case 'email_address_invalid':
      return 'auth.error.emailInvalid';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'auth.error.tooMany';
    case 'same_password':
      return 'auth.error.samePassword';
    case 'flow_state_expired':
    case 'flow_state_not_found':
    case 'bad_code_verifier':
    case 'otp_expired':
      return 'auth.error.linkExpired';
    default:
      return 'errors.generic';
  }
}
