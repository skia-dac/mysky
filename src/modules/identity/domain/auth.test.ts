import { hasPassword, newPasswordSchema, signUpSchema } from './auth';

const issues = (password: string, email = 'awa.ndi@example.com') => {
  const r = signUpSchema.safeParse({ email, password, confirm: password });
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('nouveau mot de passe', () => {
  it('9 caractères refusés, 10 acceptés, sans type de caractère imposé', () => {
    expect(issues('zkfuvbnrt')).toContain('auth.error.passwordShort');
    expect(issues('zkfuvbnrtq')).toEqual([]);
    expect(issues('riz mangue pluie tambour')).toEqual([]);
    expect(issues('7391846205')).toEqual([]);
  });

  it.each([
    'motdepasse123',
    'MotDePasse!!',
    'azertyuiop',
    'password2027',
    '1234567890',
    '9876543210',
    'aaaaaaaaaaaa',
    '1212121212',
    'mysky123456',
    'awa.ndi2027',
  ])('trop facile : %s', (p) => {
    expect(issues(p)).toEqual(['auth.error.passwordWeak']);
  });

  it('un mot courant ou un nom dans une vraie phrase reste permis', () => {
    expect(issues('bonjour tambour mangue')).toEqual([]);
    expect(issues('awa.ndi aime la pluie')).toEqual([]);
  });

  it('changement : l’ancien mot de passe vide est refusé, absent il ne l’est pas', () => {
    const next = { password: 'riz mangue pluie', confirm: 'riz mangue pluie' };
    expect(newPasswordSchema.safeParse(next).success).toBe(true);
    expect(newPasswordSchema.safeParse({ ...next, current: '' }).success).toBe(false);
  });
});

it('hasPassword : identité e-mail seulement', () => {
  expect(hasPassword({ identities: [{ provider: 'google' }, { provider: 'email' }] })).toBe(true);
  expect(hasPassword({ identities: [{ provider: 'apple' }] })).toBe(false);
  expect(hasPassword({ app_metadata: { providers: ['email'] } })).toBe(true);
  expect(hasPassword(null)).toBe(false);
});
