import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import appJson from '../../app.json';
import eas from '../../eas.json';

const root = process.cwd();
const keys = { EXPO_PUBLIC_SUPABASE_URL: 'https://x.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'x' };
const OVERLAY = 'android.permission.SYSTEM_ALERT_WINDOW';
let dir: string;

/** Copie d'app.config.js à côté d'un legal.ts de test : la vraie région n'influence rien. */
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'mysky-config-'));
  cpSync(join(root, 'app.config.js'), join(dir, 'app.config.js'));
  mkdirSync(join(dir, 'src/shared'), { recursive: true });
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Évalue la configuration comme EAS, dans un vrai processus Node. */
function load(env: Record<string, string>, region = 'Paris') {
  writeFileSync(
    join(dir, 'src/shared/legal.ts'),
    `export const L = {\n  serverRegion: '${region}',\n};`,
  );
  const code = `const f = require('./app.config.js');
    const c = f({ config: require(${JSON.stringify(join(root, 'app.json'))}).expo });
    process.stdout.write(JSON.stringify({ blocked: c.android.blockedPermissions ?? [],
      build: c.plugins.find((p) => p[0] === 'expo-build-properties')[1].android,
      gradle: Boolean(c.mods?.android?.appBuildGradle) }));`;
  return JSON.parse(
    execFileSync('node', ['-e', code], {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { PATH: process.env.PATH, NODE_ENV: 'test', ...env } as NodeJS.ProcessEnv,
    }),
  );
}

describe('configuration des builds', () => {
  it('production : refusée tant que la région du serveur est vide', () => {
    const production = { EAS_BUILD_PROFILE: 'production', ...keys };
    expect(() => load(production, '')).toThrow(/serverRegion est vide/);
    expect(() => load(production, 'Paris')).not.toThrow();
    // Un build de test reste possible avant le choix de la région.
    expect(() => load({ EAS_BUILD_PROFILE: 'preview', ...keys }, '')).not.toThrow();
  });

  it.each(['preview', 'preview-r8', 'production'])('%s : clés obligatoires', (profile) => {
    expect(() => load({ EAS_BUILD_PROFILE: profile })).toThrow(/EXPO_PUBLIC_SUPABASE_URL/);
  });

  it('permission de superposition : bloquée pour les utilisateurs, gardée en développement', () => {
    for (const profile of ['preview', 'preview-r8', 'production'])
      expect(load({ EAS_BUILD_PROFILE: profile, ...keys }).blocked).toContain(OVERLAY);
    expect(load({ EAS_BUILD_PROFILE: 'development' }).blocked).toEqual([]);
    expect(load({}).blocked).toEqual([]);
  });

  it('R8 : seulement avec MYSKY_R8=1, que seul le profil preview-r8 pose', () => {
    expect(load({}).build.enableMinifyInReleaseBuilds).toBeUndefined();
    const on = load({ MYSKY_R8: '1' });
    expect(on.build).toMatchObject({
      enableMinifyInReleaseBuilds: true,
      enableShrinkResourcesInReleaseBuilds: true,
      minSdkVersion: 26,
    });
    expect(on.gradle).toBe(true);
    const withFlag = Object.entries(eas.build).filter(([, p]) => 'env' in p && p.env.MYSKY_R8);
    expect(withFlag.map(([name]) => name)).toEqual(['preview-r8']);
  });

  it('R8 : s’arrête si le modèle d’Expo ne contient plus le fichier attendu', () => {
    const call = (gradle: string) =>
      execFileSync(
        'node',
        ['-p', `require('./app.config.js').optimizeProguard(${JSON.stringify(gradle)})`],
        { cwd: dir, encoding: 'utf8', stdio: 'pipe' },
      );
    expect(call('getDefaultProguardFile("proguard-android.txt")')).toContain(
      '"proguard-android-optimize.txt"',
    );
    expect(() => call('autre chose')).toThrow(/introuvable/);
  });

  it('Android 16 (API 36), chiffrement déclaré, raisons d’accès aux réglages iOS', () => {
    expect(load({}).build).toMatchObject({ compileSdkVersion: 36, targetSdkVersion: 36 });
    expect(appJson.expo.ios.config.usesNonExemptEncryption).toBe(false);
    expect(appJson.expo.ios.privacyManifests.NSPrivacyAccessedAPITypes).toEqual([
      {
        NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
        NSPrivacyAccessedAPITypeReasons: ['CA92.1', '1C8F.1'],
      },
    ]);
  });

  it('textes des autorisations iOS : mêmes clés en français et en anglais', () => {
    const { fr, en } = appJson.expo.locales;
    expect(Object.keys(en.ios)).toEqual(Object.keys(fr.ios));
    const plugins = JSON.stringify(appJson.expo.plugins);
    for (const text of Object.values(fr.ios)) expect(plugins).toContain(text);
  });

  it('widgets Android : 30 min pour ceux qui dépendent de l’heure, 3 h pour six autres', () => {
    const plugin = appJson.expo.plugins.find((p) => p[0] === 'react-native-android-widget');
    const { widgets } = plugin?.[1] as { widgets: { name: string; updatePeriodMillis: number }[] };
    const slow = widgets.filter((w) => w.updatePeriodMillis === 10800000).map((w) => w.name);
    expect(slow.sort()).toEqual(['Grades', 'MoneyWeek', 'Month', 'Progress', 'QuickAdd', 'Week']);
    const others = widgets.filter((w) => !slow.includes(w.name));
    expect(others.every((w) => w.updatePeriodMillis === 1800000)).toBe(true);
  });
});
