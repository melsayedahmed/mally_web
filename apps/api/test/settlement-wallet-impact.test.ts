/**
 * Loans and debts recorded with or without wallet impact: "record only"
 * creates no wallet movement for the principal, while repayments always move
 * their wallet; the choice is fixed at creation; existing records keep their
 * accounting; wallets must belong to the user. Also the leaderboard migration
 * (hidden → anonymous, public by default).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'المحفظة الرئيسية', '20000.00', '2026-01-01');
});
afterEach(() => ctx.close());

const movements = async () => (await ctx.rawDb.query<{ kind: string; amount: string }>('SELECT kind, amount FROM wallet_movements ORDER BY kind')).rows;

describe.each([
  { kind: 'debt', path: '/api/debts', person: 'lenderName', opening: 'debt_received', sign: 1, repaySign: -1 },
  { kind: 'loan', path: '/api/loans', person: 'borrowerName', opening: 'loan_given', sign: -1, repaySign: 1 },
] as const)('$kind', ({ path, person, opening, sign, repaySign }) => {
  const create = (extra: Record<string, unknown>) => ctx.post(path, { date: '2026-09-01', [person]: 'خالد', principal: '10000', ...extra });

  it('record only: no wallet, no wallet transaction, the outstanding amount is tracked', async () => {
    const res = await create({ affectsWallet: false, walletId: wallet });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ affectsWallet: false, walletId: null, walletName: null, remaining: '10000.00', status: 'open' });
    expect(await balanceOf(ctx, wallet)).toBe('20000.00');
    expect(await movements()).toEqual([]);
    const summary = (await ctx.get(`${path}/summary?year=2026&month=9`)).body.data;
    expect(summary.outstanding).toBe('10000.00');
  });

  it('a later repayment moves the chosen wallet and reduces the outstanding amount', async () => {
    const { body } = await create({ affectsWallet: false });
    const r = await ctx.post(`${path}/${body.data.id}/repayments`, { date: '2026-10-01', amount: '2000', walletId: wallet });
    expect(r.status).toBe(201);
    expect(await balanceOf(ctx, wallet)).toBe((20000 + repaySign * 2000).toFixed(2));
    const d = (await ctx.get(`${path}/${body.data.id}`)).body.data;
    expect(d).toMatchObject({ settled: '2000.00', remaining: '8000.00', status: 'open' });
  });

  it('with wallet impact (the default): the principal moves the wallet exactly once', async () => {
    const res = await create({ walletId: wallet });
    expect(res.body.data).toMatchObject({ affectsWallet: true, walletId: wallet });
    expect(await balanceOf(ctx, wallet)).toBe((20000 + sign * 10000).toFixed(2));
    expect(await movements()).toEqual([{ kind: opening, amount: '10000.00' }]);
  });

  it('with wallet impact a wallet is required; without it none is', async () => {
    const res = await create({});
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toHaveProperty('walletId');
    expect((await create({ affectsWallet: false })).status).toBe(201);
  });

  it('editing never changes the accounting treatment', async () => {
    const { body } = await create({ affectsWallet: false });
    const id = body.data.id;
    const gainWallet = await ctx.patch(`${path}/${id}`, { walletId: wallet });
    expect(gainWallet.status).toBe(422);
    expect(gainWallet.body.error.fields).toHaveProperty('walletId');
    const edited = await ctx.patch(`${path}/${id}`, { principal: '12000', notes: 'تعديل', affectsWallet: true });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ affectsWallet: false, walletId: null, principal: '12000.00' });
    expect(await balanceOf(ctx, wallet)).toBe('20000.00');

    // And one created with wallet impact keeps it (its wallet can still be corrected).
    const other = await createWallet(ctx, 'محفظة أخرى', '0.00', '2026-01-01');
    const moved = (await create({ walletId: wallet })).body.data;
    const res = await ctx.patch(`${path}/${moved.id}`, { walletId: other });
    expect(res.body.data).toMatchObject({ affectsWallet: true, walletId: other });
    expect(await balanceOf(ctx, other)).toBe((sign * 10000).toFixed(2));
  });

  it('a record-only entry predating the wallet opening date is allowed (it touches no wallet)', async () => {
    expect((await create({ affectsWallet: false, date: '2025-06-01' })).status).toBe(201);
    expect((await create({ walletId: wallet, date: '2025-06-01' })).status).toBe(422);
  });

  it('deleting a record-only entry with repayments reverses only the repayments', async () => {
    const { body } = await create({ affectsWallet: false });
    await ctx.post(`${path}/${body.data.id}/repayments`, { date: '2026-10-01', amount: '2000', walletId: wallet });
    expect((await ctx.del(`${path}/${body.data.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, wallet)).toBe('20000.00');
  });

  it('another user’s wallet is refused, for the record and for repayments', async () => {
    const b = await ctx.registerUser(`b.${path.slice(5)}@example.com`, testPhone());
    const bWallet = (await ctx.request('GET', '/api/wallets', undefined, b.cookie)).body.data[0].id;
    expect((await create({ walletId: bWallet })).status).toBe(422);
    const { body } = await create({ affectsWallet: false });
    expect((await ctx.post(`${path}/${body.data.id}/repayments`, { date: '2026-10-01', amount: '100', walletId: bWallet })).status).toBe(422);
    expect((await ctx.request('GET', `${path}/${body.data.id}`, undefined, b.cookie)).status).toBe(404);
  });
});

describe('dashboard and reports', () => {
  it('a record-only debt counts in the liabilities, not in any wallet balance', async () => {
    await ctx.post('/api/debts', { date: '2026-09-01', lenderName: 'خالد', principal: '10000', affectsWallet: false });
    const o = (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
    expect(JSON.stringify(o)).toContain('10000.00');
    expect(await balanceOf(ctx, wallet)).toBe('20000.00');
  });
});

describe('existing data', () => {
  it('existing loans and debts keep their wallet impact; hidden leaderboard users become anonymous, others are unchanged', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0030'));
      const users = (
        await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('legacy.s1@example.com'), ('legacy.s2@example.com'), ('legacy.s3@example.com') RETURNING id`)
      ).rows.map((r) => r.id);
      const w = (await db.query<{ id: number }>(`INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'A', 'cash', 100, '2026-01-01') RETURNING id`, [users[0]])).rows[0]!.id;
      await db.query(`INSERT INTO debts (user_id, date, lender_name, wallet_id, principal) VALUES ($1, '2026-02-01', 'X', $2, 500)`, [users[0], w]);
      await db.query(`INSERT INTO loans (user_id, date, borrower_name, wallet_id, principal) VALUES ($1, '2026-02-01', 'Y', $2, 200)`, [users[0], w]);
      const before = (await db.query('SELECT kind, wallet_id, amount FROM wallet_movements ORDER BY kind')).rows;
      for (const [u, v] of [[users[0], 'hidden'], [users[1], 'anonymous'], [users[2], 'public']] as const) {
        await db.query('INSERT INTO gamification_profiles (user_id, leaderboard_visibility, total_xp) VALUES ($1, $2, 42)', [u, v]);
      }
      // Up to 0031 (0032 later shows everyone by name — tested in gamification.test.ts).
      await runMigrations(db, migrations.filter((m) => m.id < '0032'));
      expect((await db.query('SELECT kind, wallet_id, amount FROM wallet_movements ORDER BY kind')).rows).toEqual(before);
      expect((await db.query('SELECT affects_wallet FROM debts UNION ALL SELECT affects_wallet FROM loans')).rows).toEqual([{ affects_wallet: true }, { affects_wallet: true }]);
      expect((await db.query('SELECT leaderboard_visibility AS v, total_xp FROM gamification_profiles ORDER BY user_id')).rows).toEqual([
        { v: 'anonymous', total_xp: 42 },
        { v: 'anonymous', total_xp: 42 },
        { v: 'public', total_xp: 42 },
      ]);
      // New profiles show the name by default; "hidden" can no longer be stored.
      const fresh = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('fresh.s@example.com') RETURNING id`)).rows[0]!.id;
      await db.query('INSERT INTO gamification_profiles (user_id) VALUES ($1)', [fresh]);
      expect((await db.query('SELECT leaderboard_visibility FROM gamification_profiles WHERE user_id = $1', [fresh])).rows[0]).toEqual({ leaderboard_visibility: 'public' });
      await expect(db.query(`UPDATE gamification_profiles SET leaderboard_visibility = 'hidden' WHERE user_id = $1`, [fresh])).rejects.toThrow();
    } finally {
      await db.close();
    }
  });
});
