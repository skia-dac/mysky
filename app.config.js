// Complète app.json. Sur les serveurs d'EAS, un build destiné à des utilisateurs s'arrête si les
// clés publiques de Supabase manquent : sans elles, l'app serait publiée sans comptes ni sauvegarde.
// `.env.local` n'est pas envoyé à EAS : voir docs/GUIDE-SUPABASE.md, étape 9.
/* global __dirname */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { withAppBuildGradle } = require('expo/config-plugins');

const FOR_USERS = ['preview', 'preview-r8', 'production'];

/** Région du serveur écrite dans src/shared/legal.ts (affichée dans la politique). */
function serverRegion() {
  const legal = readFileSync(join(__dirname, 'src/shared/legal.ts'), 'utf8');
  return /serverRegion:\s*(['"`])(.*?)\1/.exec(legal)?.[2].trim() ?? '';
}

/** Le modèle d'Expo utilise `proguard-android.txt`, qui coupe l'optimisation (`-dontoptimize`). */
function optimizeProguard(gradle) {
  if (!gradle.includes('"proguard-android.txt"'))
    throw new Error('MYSKY_R8 : "proguard-android.txt" introuvable dans app/build.gradle.');
  return gradle.replaceAll('"proguard-android.txt"', '"proguard-android-optimize.txt"');
}

/** R8 (obfuscation, optimisation, ressources). Facultatif tant qu'il n'est pas testé sur téléphone. */
function withR8(config) {
  const plugins = config.plugins.map((plugin) => {
    if (!Array.isArray(plugin) || plugin[0] !== 'expo-build-properties') return plugin;
    const [name, props] = plugin;
    const android = {
      ...props.android,
      enableMinifyInReleaseBuilds: true,
      enableShrinkResourcesInReleaseBuilds: true,
    };
    return [name, { ...props, android }];
  });
  return withAppBuildGradle({ ...config, plugins }, (mod) => {
    mod.modResults.contents = optimizeProguard(mod.modResults.contents);
    return mod;
  });
}

module.exports = ({ config }) => {
  const profile = process.env.EAS_BUILD_PROFILE;
  if (FOR_USERS.includes(profile)) {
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
    // Permission de superposition ajoutée par le modèle d'Expo : utile au développement seulement.
    config = {
      ...config,
      android: {
        ...config.android,
        blockedPermissions: [
          ...(config.android?.blockedPermissions ?? []),
          'android.permission.SYSTEM_ALERT_WINDOW',
        ],
      },
    };
  }
  // Sans région, la politique publiée dirait « [à compléter] ».
  if (profile === 'production' && !serverRegion())
    throw new Error('Build arrêté : serverRegion est vide dans src/shared/legal.ts.');
  return process.env.MYSKY_R8 === '1' ? withR8(config) : config;
};
module.exports.optimizeProguard = optimizeProguard;
