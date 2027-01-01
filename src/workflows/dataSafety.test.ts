import { listSubjects } from '@/modules/academic';
import {
  createGoal,
  createLoan,
  createRecurring,
  createTransaction,
  deleteTransaction,
  getMoneyPrefs,
  listRecurring,
  listTransactions,
  payDue,
  recordDuePayouts,
  setMoneyPrefs,
  updateRecurring,
  updateTransaction,
} from '@/modules/finance';
import { getAccountOwner, setAccountOwner } from '@/modules/identity';
import { runSync } from '@/modules/platform';
import { loadMoney } from '@/projections';
import { createTestDb } from '@/test/memoryDb';

import { replaceLocalDataWithAccount } from './account';

/** Client Supabase dont chaque lecture attend `release()`. */
const mockGate = { waiting: [] as (() => void)[], rows: [] as unknown[] };
jest.mock('@/modules/identity', () => ({
  ...jest.requireActual('@/modules/identity'),
  getSupabase: () => ({
    auth: { getUser: async () => ({ data: { user: { user_metadata: {} } }, error: null }) },
    rpc: async () => ({ data: [], error: null }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'limit', 'or', 'gte']) q[m] = () => q;
      q.then = (resolve: (v: unknown) => void) => {
        if (table !== 'subjects') return resolve({ data: [], error: null });
        mockGate.waiting.push(() => resolve({ data: mockGate.rows, error: null }));
      };
      return q;
    },
    storage: { from: () => ({}) },
  }),
}));

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeEach(async () => {
  db = await createTestDb();
});
afterEach(() => db.close());

const XAF = 'XAF';

describe('effacer ou changer de compte pendant une synchronisation', () => {
  it('la réponse arrivée après l’effacement ne ramène pas l’ancien compte', async () => {
    await setAccountOwner(db, 'user-a');
    mockGate.rows = [
      {
        id: 's-a',
        name: 'Ancien compte',
        color_id: 'blue',
        created_at: 'x',
        updated_at: 'x',
        deleted_at: null,
        version: 1,
        server_updated_at: '2026-12-01T00:00:00Z',
      },
    ];
    const old = runSync(db, 'user-a');
    while (mockGate.waiting.length === 0) await new Promise((r) => setImmediate(r));
    await replaceLocalDataWithAccount(db, 'user-b');
    mockGate.waiting.forEach((go) => go());
    expect(await old).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(await listSubjects(db)).toEqual([]);
    expect(await getAccountOwner(db)).toBe('user-b');
  });
});

describe('argent', () => {
  const saving = (kind: 'saving' | 'saving_back', amountMinor: number, goalId: string) =>
    createTransaction(db, { kind, amountMinor, currency: XAF, date: '2026-12-01', goalId });

  it('objectif : on ne reprend pas plus que ce qui est de côté, même en modifiant ou en supprimant', async () => {
    const goal = await createGoal(db, { name: 'Vélo', targetMinor: 50000, currency: XAF });
    const put = await saving('saving', 10000, goal);
    await expect(saving('saving_back', 10001, goal)).rejects.toMatchObject({
      fields: { amountMinor: 'money.takeBackTooMuch' },
    });
    await saving('saving_back', 8000, goal);
    const [first] = (await listTransactions(db)).filter((t) => t.id === put);
    await expect(
      updateTransaction(db, put, { ...first!, amountMinor: 5000 }),
    ).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(deleteTransaction(db, put)).rejects.toMatchObject({ name: 'ValidationError' });
    await saving('saving_back', 2000, goal);
    expect((await loadMoney(db, 0, '2026-12-20')).overview.goals[0]!.savedMinor).toBe(0);
  });

  it('prêt : le premier mouvement ne peut plus passer sous ce qui est déjà remboursé', async () => {
    const loan = await createLoan(
      db,
      { direction: 'lent', person: 'K' },
      { amountMinor: 10000, currency: XAF, date: '2026-12-01' },
    );
    await createTransaction(db, {
      kind: 'lend_back',
      amountMinor: 8000,
      currency: XAF,
      date: '2026-12-02',
      loanId: loan,
    });
    const lend = (await listTransactions(db)).find((t) => t.kind === 'lend')!;
    await expect(
      updateTransaction(db, lend.id, { ...lend, amountMinor: 7000 }),
    ).rejects.toMatchObject({ fields: { amountMinor: 'money.repayTooMuch' } });
    await updateTransaction(db, lend.id, { ...lend, amountMinor: 9000 });
  });

  const tontine = {
    kind: 'tontine' as const,
    name: 'Njangi',
    amountMinor: 5000,
    currency: XAF,
    frequency: 'weekly' as const,
    weekday: 6,
    startDate: '2026-11-01',
    payoutDate: '2026-12-05',
    payoutMinor: 60000,
  };
  const received = async () =>
    (await listTransactions(db)).filter((t) => t.kind === 'income').map((t) => t.date);

  it('tour de tontine : date corrigée ou reportée, jamais compté deux fois ; nouveau tour, compté', async () => {
    const id = await createRecurring(db, tontine);
    await recordDuePayouts(db, '2026-12-08');
    const today = '2026-12-08';
    await updateRecurring(db, id, { ...tontine, payoutDate: '2026-12-06' }, { today });
    await recordDuePayouts(db, today);
    expect(await received()).toEqual(['2026-12-06']);
    // Reporté à plus tard : l'argent n'est pas encore là.
    await updateRecurring(
      db,
      id,
      { ...tontine, payoutDate: '2026-12-12' },
      { today, samePayout: true },
    );
    expect(await received()).toEqual([]);
    await recordDuePayouts(db, '2026-12-12');
    expect(await received()).toEqual(['2026-12-12']);
    await updateRecurring(
      db,
      id,
      { ...tontine, payoutDate: '2027-03-06' },
      { today: '2026-12-13', samePayout: false },
    );
    expect((await listRecurring(db))[0]?.payoutRecorded).toBe(false);
    await recordDuePayouts(db, '2027-03-06');
    expect((await received()).sort()).toEqual(['2026-12-12', '2027-03-06']);
  });

  it('budget à la semaine : un loyer impayé reste à payer pendant trois mois', async () => {
    const prefs = await getMoneyPrefs(db);
    await setMoneyPrefs(db, { ...prefs, period: { kind: 'week', startWeekday: 1 } });
    const rent = await createRecurring(db, {
      kind: 'charge',
      name: 'Loyer',
      amountMinor: 35000,
      currency: XAF,
      frequency: 'monthly',
      dayOfMonth: 5,
      startDate: '2026-10-01',
      endDate: '2026-10-31',
    });
    const unpaid = async () => (await loadMoney(db, 0, '2026-12-01')).overview.unpaidTotal;
    expect(await unpaid()).toBe(35000);
    await payDue(db, rent, '2026-10-05', '2026-12-01');
    expect(await unpaid()).toBe(0);
  });

  it('objectif dans une autre devise : son épargne reste visible', async () => {
    const goal = await createGoal(db, { name: 'Voyage', targetMinor: 50000, currency: 'EUR' });
    await createTransaction(db, {
      kind: 'saving',
      amountMinor: 20000,
      currency: 'EUR',
      date: '2026-12-01',
      goalId: goal,
    });
    const o = (await loadMoney(db, 0, '2026-12-20')).overview;
    expect(o.currency).toBe(XAF);
    expect(o.goals[0]!.savedMinor).toBe(20000);
  });
});
