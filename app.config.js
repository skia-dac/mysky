// Complète app.json. Sur les serveurs d'EAS, un build destiné à des utilisateurs s'arrête si les
// clés publiques de Supabase manquent : sans elles, l'app serait publiée sans comptes ni sauvegarde.
// `.env.local` n'est pas envoyé à EAS : voir docs/GUIDE-SUPABASE.md, étape 9.
const NEEDS_ACCOUNTS = ['preview', 'production'];

module.exports = ({ config }) => {
  if (NEEDS_ACCOUNTS.includes(process.env.EAS_BUILD_PROFILE)) {
    const missing = [];
    if (!process.env.EXPO_PUBLIC_SUPABASE_URL) missing.push('EXPO_PUBLIC_SUPABASE_URL');
    if (
      !process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY &&
      !process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
    )
      missing.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
    if (missing.length > 0)
      throw new Error(
        `Build arrêté : ${missing.join(' et ')} manquant dans EAS (docs/GUIDE-SUPABASE.md, étape 9).`,
      );
  }
  return config;
};
