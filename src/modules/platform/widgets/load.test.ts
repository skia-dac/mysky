import { Platform } from 'react-native';

import { createTransaction } from '@/modules/finance';
import { setActiveSpaces } from '@/modules/identity';
import type { Db } from '@/shared/db';
import { i18n } from '@/shared/i18n';
import { createTestDb } from '@/test/memoryDb';

import { installedWidgets } from './android/widgetNative';
import { loadWidgetTimeline } from './load';
import { anyWidgetInstalled } from './sync';

jest.mock('./android/widgetNative', () => ({
  installedWidgets: jest.fn(async (names: string[]) => names),
  requestWidgetUpdate: jest.fn(),
}));

let db: Db & { close(): void };
beforeEach(async () => {
  await i18n.changeLanguage('fr');
  db = await createTestDb();
});
afterEach(() => db.close());

it('argent : « dépensé aujourd’hui » repart de zéro après minuit', async () => {
  await setActiveSpaces(db, ['personal']);
  await createTransaction(db, {
    kind: 'expense',
    amountMinor: 1250,
    currency: 'XAF',
    date: '2026-09-23',
    categoryId: null,
    note: '',
  });
  const entries = await loadWidgetTimeline(db, 'light', new Date(2026, 8, 23, 20, 0));
  expect(entries.map((e) => e.date.getDate())).toEqual([23, 24, 25, 26, 27, 28, 29, 30]);
  const spent = (i: number) => entries[i]!.props.money.todaySpent.replace(/\D/g, '');
  expect(spent(0)).toBe('1250');
  expect(spent(1)).toBe('0');
});

it('espace Perso coupé : aucun montant', async () => {
  await setActiveSpaces(db, ['study']);
  const [first] = await loadWidgetTimeline(db, 'light', new Date(2026, 8, 23, 20, 0));
  expect(first?.props.money.ready).toBe(false);
});

it('Android sans widget posé : rien à recalculer', async () => {
  const before = Platform.OS;
  Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  try {
    jest.mocked(installedWidgets).mockResolvedValueOnce([]);
    expect(await anyWidgetInstalled()).toBe(false);
    jest.mocked(installedWidgets).mockResolvedValueOnce(['Today' as never]);
    expect(await anyWidgetInstalled()).toBe(true);
  } finally {
    Object.defineProperty(Platform, 'OS', { value: before, configurable: true });
  }
});
