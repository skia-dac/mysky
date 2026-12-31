import { z } from 'zod';

import { fieldLimits } from '@/shared/fieldLimits';

/**
 * Accord donné à la création du compte (loi camerounaise n° 2024/017, art. 9) : un mineur de moins
 * de 18 ans ne peut consentir qu'avec l'accord d'un parent ou de son représentant légal.
 * L'app ne demande ni date de naissance ni pièce d'identité : seulement ce qui est utile.
 */
export const ADULT_AGE = 18;
export const ageGroups = ['adult', 'minor'] as const;
export type AgeGroup = (typeof ageGroups)[number];

export const consentSchema = z
  .object({
    ageGroup: z.enum(ageGroups, { error: 'consent.ageRequired' }),
    guardianName: z.string().trim().max(fieldLimits.person.max, { error: 'validation.tooLong' }),
    guardianAgrees: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.ageGroup !== 'minor') return;
    if (v.guardianName.length < 2)
      ctx.addIssue({ code: 'custom', path: ['guardianName'], message: 'validation.required' });
    if (!v.guardianAgrees)
      ctx.addIssue({
        code: 'custom',
        path: ['guardianAgrees'],
        message: 'consent.guardianRequired',
      });
  });

export type ConsentInput = {
  ageGroup: AgeGroup | null;
  guardianName: string;
  guardianAgrees: boolean;
};
export const emptyConsent: ConsentInput = {
  ageGroup: null,
  guardianName: '',
  guardianAgrees: false,
};

/** Version du texte accepté : à augmenter si la politique change au point de redemander l'accord. */
export const CONSENT_VERSION = 1;

/** Ce qui est gardé avec le compte. Le nom du parent n'est gardé que pour un mineur. */
export function consentMetadata(input: z.output<typeof consentSchema>, now: Date) {
  return {
    consent_version: CONSENT_VERSION,
    consent_at: now.toISOString(),
    age_group: input.ageGroup,
    guardian_name: input.ageGroup === 'minor' ? input.guardianName : null,
  };
}

/** Le compte a-t-il un accord valable ? Sans lui, aucune donnée n'est envoyée au serveur. */
export function hasConsent(metadata: Record<string, unknown> | null | undefined): boolean {
  if (!metadata || typeof metadata.consent_version !== 'number') return false;
  if (metadata.consent_version < CONSENT_VERSION) return false;
  if (metadata.age_group === 'adult') return true;
  return (
    metadata.age_group === 'minor' &&
    typeof metadata.guardian_name === 'string' &&
    metadata.guardian_name.trim().length >= 2
  );
}
