import * as Application from 'expo-application';
import Constants from 'expo-constants';

import appJson from '../../app.json';
import pkg from '../../package.json';
import { appVersion } from './appVersion';

jest.mock('expo-application', () => ({ __esModule: true }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.0.0' } },
  ExecutionEnvironment: { StoreClient: 'storeClient' },
}));
const mockNative = Application as unknown as Record<string, string | null>;
const mockConstants = Constants as unknown as { executionEnvironment: string };

beforeEach(() => {
  mockNative.nativeApplicationVersion = '1.2.0';
  mockNative.nativeBuildVersion = '42';
  mockConstants.executionEnvironment = 'bare';
});

describe('version de l’app', () => {
  it('donne la version et le build installés', () => {
    expect(appVersion()).toBe('1.2.0 (42)');
  });

  it('sans valeurs natives : la version d’app.json', () => {
    mockNative.nativeBuildVersion = null;
    expect(appVersion()).toBe('1.2.0');
    mockNative.nativeApplicationVersion = null;
    expect(appVersion()).toBe('1.0.0');
  });

  it('dans Expo Go : jamais la version d’Expo Go', () => {
    mockConstants.executionEnvironment = 'storeClient';
    expect(appVersion()).toBe('1.0.0');
  });

  it('reste dans la limite du serveur (40 caractères)', () => {
    mockNative.nativeBuildVersion = '9'.repeat(60);
    expect(appVersion()).toHaveLength(40);
  });

  it('app.json et package.json annoncent la même version', () => {
    expect(appJson.expo.version).toBe(pkg.version);
  });
});
