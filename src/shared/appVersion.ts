import * as Application from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';

/**
 * Version affichée et jointe aux rapports : « 1.0.0 (42) ». Le numéro de build, géré par EAS, dit
 * quel build exact est en cause. Dans Expo Go, la version native est celle d'Expo Go : on prend
 * alors celle d'app.json, comme quand la version native est absente.
 */
export function appVersion(): string {
  const configured = Constants.expoConfig?.version ?? '?';
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return configured;
  const { nativeApplicationVersion: version, nativeBuildVersion: build } = Application;
  if (!version) return configured;
  // Le serveur accepte 40 caractères au plus.
  return (build ? `${version} (${build})` : version).slice(0, 40);
}
