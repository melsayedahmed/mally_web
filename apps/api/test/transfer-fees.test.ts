/**
 * Wallet transfer fees through the API: a wallet's own fee rule is applied
 * to transfers made from it; the fee is recorded with the transfer and as a
 * linked expense of the paying wallet, atomically; retries don't charge
 * twice; edits refigure the fee only when the amount or source changes;
 * existing wallets and transfers are unchanged; one user's settings stay theirs.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let instapay: number;
let bank: number;

const INSTAPAY_FEE = {
  transferFeeEnabled: true,
  transferFeeMethod: 'per_unit',
  transferFeePerUnit: '1',
  transferFeeUnitAmount: '1000',
  transferFeeMin: '0.5',
  transferFeeMax: '20',
};

beforeEach(async () => {
  ctx = await createTestContext();
  instapay = await createWallet(ctx, 'إنستاباي - اختبار', '100000.00', '2026-01-01');
  bank = await createWallet(ctx, 'البنك', '0.00', '2026-01-01');
  expect((await ctx.patch(`/api/wallets/${instapay}`, INSTAPAY_FEE)).status).toBe(200);
});
afterEach(() => ctx.close());

const transfer = (amount: string, extra: Record<string, unknown> = {}) =>
  ctx.post('/api/transfers', { date: '2026-10-05', amount, fromWalletId: instapay, toWalletId: bank, ...extra });
const feeExpenses = async () =>
  (await ctx.rawDb.query<{ amount: string; wallet_id: number; transfer_id: number; category: string; is_system: boolean }>(
    `SELECT e.amount, e.wallet_id, e.transfer_id, c.name AS category, c.is_system FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id WHERE e.transfer_id IS NOT NULL ORDER BY e.id`,
  )).rows;

describe('wallet fee settings', () => {
  it('are stored on the wallet; a wallet starts with fees disabled', async () => {
    const w = (await ctx.get(`/api/wallets/${instapay}`)).body.data;
    expect(w).toMatchObject({ transferFeeEnabled: true, transferFeeMethod: 'per_unit', transferFeePerUnit: '1.00', transferFeeUnitAmount: '1000.00', transferFeeMin: '0.50', transferFeeMax: '20.00', transferFeeUnitRounding: 'proportional', transferFeePayer: 'source' });
    expect((await ctx.get(`/api/wallets/${bank}`)).body.data).toMatchObject({ transferFeeEnabled: false, transferFeeMethod: null });
  });

  it('an incomplete rule is refused, also when it comes from merging a patch', async () => {
    const res = await ctx.patch(`/api/wallets/${bank}`, { transferFeeEnabled: true, transferFeeMethod: 'percentage' });
    expect(res.status).toBe(422);
    expect(res.body.error.fields).toHaveProperty('transferFeePercent');
    expect((await ctx.patch(`/api/wallets/${instapay}`, { transferFeeMin: '25' })).body.error.fields).toHaveProperty('transferFeeMax');
  });
});

describe('a transfer from a wallet with fees', () => {
  it.each([
    ['100', '0.50'],
    ['1000', '1.00'],
    ['5000', '5.00'],
    ['30000', '20.00'],
  ])('%s: fee %s; the source pays amount + fee, the destination gets the amount', async (amount, fee) => {
    const res = await transfer(amount);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amount: `${amount}.00`, feeAmount: fee, feePayer: 'source' });
    expect(res.body.data.feeRule).toMatchObject({ method: 'per_unit', minFee: '0.50', maxFee: '20.00' });
    expect(await balanceOf(ctx, instapay)).toBe((100000 - Number(amount) - Number(fee)).toFixed(2));
    expect(await balanceOf(ctx, bank)).toBe(`${amount}.00`);
    expect(await feeExpenses()).toEqual([{ amount: fee, wallet_id: instapay, transfer_id: res.body.data.id, category: 'رسوم التحويل', is_system: true }]);
    expect(res.body.data.feeExpenseId).toEqual(expect.any(Number));
  });

  it('a wallet with fees disabled behaves as before: no fee, no expense', async () => {
    const res = await ctx.post('/api/transfers', { date: '2026-10-05', amount: '1000', fromWalletId: bank, toWalletId: instapay });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ feeAmount: '0.00', feePayer: null, feeRule: null, feeExpenseId: null });
    expect(await feeExpenses()).toEqual([]);
  });

  it('ceiling units: 1,100 counts as two units', async () => {
    await ctx.patch(`/api/wallets/${instapay}`, { transferFeeUnitRounding: 'ceiling' });
    expect((await transfer('1100')).body.data.feeAmount).toBe('2.00');
  });

  it('fixed and percentage fees', async () => {
    await ctx.patch(`/api/wallets/${instapay}`, { transferFeeMethod: 'fixed', transferFeeFixed: '3', transferFeeMin: null, transferFeeMax: null });
    expect((await transfer('700')).body.data.feeAmount).toBe('3.00');
    await ctx.patch(`/api/wallets/${instapay}`, { transferFeeMethod: 'percentage', transferFeePercent: '0.5', transferFeeFixed: null });
    expect((await transfer('700')).body.data.feeAmount).toBe('3.50');
  });

  it('a destination-paid fee: the source sends the amount, the destination nets amount − fee', async () => {
    await ctx.patch(`/api/wallets/${instapay}`, { transferFeePayer: 'destination' });
    const res = await transfer('1000');
    expect(res.body.data).toMatchObject({ feeAmount: '1.00', feePayer: 'destination' });
    expect(await balanceOf(ctx, instapay)).toBe('99000.00');
    expect(await balanceOf(ctx, bank)).toBe('999.00');
    expect((await feeExpenses())[0]).toMatchObject({ wallet_id: bank });
  });

  it('the fee counts as an expense in the month; the transfer itself does not', async () => {
    await transfer('1000');
    await transfer('30000');
    const r = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    expect(r.summary).toMatchObject({ totalIncome: '0.00', totalExpenses: '21.00' });
    const o = (await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data;
    expect(o.kpis.monthlyExpenses).toBe('21.00');
  });
});

describe('retries', () => {
  it('the same request id returns the first transfer and charges nothing again', async () => {
    const requestId = randomUUID();
    const first = await transfer('1000', { requestId });
    const again = await transfer('1000', { requestId });
    const both = await Promise.all([transfer('1000', { requestId }), transfer('1000', { requestId })]);
    expect([again, ...both].map((r) => r.body.data.id)).toEqual([first.body.data.id, first.body.data.id, first.body.data.id]);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM wallet_transfers')).rows[0]).toEqual({ n: 1 });
    expect(await feeExpenses()).toHaveLength(1);
    expect(await balanceOf(ctx, instapay)).toBe('98999.00');
  });

  it('concurrent first requests with one id still create a single transfer', async () => {
    const requestId = randomUUID();
    const results = await Promise.all([transfer('5000', { requestId }), transfer('5000', { requestId }), transfer('5000', { requestId })]);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await feeExpenses()).toHaveLength(1);
    expect(await balanceOf(ctx, instapay)).toBe('94995.00');
  });

  it('different request ids are different transfers', async () => {
    await transfer('1000', { requestId: randomUUID() });
    await transfer('1000', { requestId: randomUUID() });
    expect(await feeExpenses()).toHaveLength(2);
  });
});

describe('editing and deleting', () => {
  it('a new amount refigures the fee and its expense; other edits keep the recorded fee', async () => {
    const { body } = await transfer('1000');
    const id = body.data.id;
    // A later change of the wallet's settings does not touch recorded fees.
    await ctx.patch(`/api/wallets/${instapay}`, { transferFeeMethod: 'fixed', transferFeeFixed: '9', transferFeeMin: null, transferFeeMax: null });
    expect((await ctx.patch(`/api/transfers/${id}`, { notes: 'تعديل', date: '2026-10-06' })).body.data.feeAmount).toBe('1.00');
    expect((await ctx.rawDb.query('SELECT date::text, amount FROM expense_transactions WHERE transfer_id = $1', [id])).rows).toEqual([{ date: '2026-10-06', amount: '1.00' }]);
    const edited = await ctx.patch(`/api/transfers/${id}`, { amount: '2000' });
    expect(edited.body.data).toMatchObject({ amount: '2000.00', feeAmount: '9.00' });
    expect((await feeExpenses()).map((e) => e.amount)).toEqual(['9.00']);
    expect(await balanceOf(ctx, instapay)).toBe('97991.00');
  });

  it('a new source without fees removes the fee expense', async () => {
    const other = await createWallet(ctx, 'كاش - اختبار', '5000.00', '2026-01-01');
    const { body } = await transfer('1000');
    const res = await ctx.patch(`/api/transfers/${body.data.id}`, { fromWalletId: other });
    expect(res.body.data).toMatchObject({ feeAmount: '0.00', feeExpenseId: null });
    expect(await feeExpenses()).toEqual([]);
    expect(await balanceOf(ctx, instapay)).toBe('100000.00');
  });

  it('deleting the transfer deletes its fee; the fee expense cannot be edited or deleted alone', async () => {
    const { body } = await transfer('1000');
    const expenseId = body.data.feeExpenseId;
    const locked = await ctx.patch(`/api/expenses/${expenseId}`, { amount: '0.10' });
    expect(locked.status).toBe(422);
    expect(locked.body.error.rule).toBe('LINKED_RECORD');
    expect((await ctx.del(`/api/expenses/${expenseId}`)).status).toBe(422);
    expect((await ctx.get(`/api/expenses/${expenseId}`)).body.data.linkedTo).toBe('transfer');
    expect((await ctx.del(`/api/transfers/${body.data.id}`)).status).toBe(204);
    expect(await feeExpenses()).toEqual([]);
    expect(await balanceOf(ctx, instapay)).toBe('100000.00');
  });
});

describe('atomicity', () => {
  it('a failure after the transfer row rolls everything back', async () => {
    // Make the fee expense insert fail after the transfer row was written.
    await ctx.rawDb.query(`ALTER TABLE expense_transactions ADD CONSTRAINT tmp_no_fee CHECK (transfer_id IS NULL)`);
    try {
      expect((await transfer('1000')).status).toBeGreaterThanOrEqual(400);
    } finally {
      await ctx.rawDb.query('ALTER TABLE expense_transactions DROP CONSTRAINT tmp_no_fee');
    }
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM wallet_transfers')).rows[0]).toEqual({ n: 0 });
    expect(await balanceOf(ctx, instapay)).toBe('100000.00');
  });
});

describe('isolation', () => {
  it('another user sees neither the fee settings nor a transfer, and cannot use the wallet', async () => {
    const b = await ctx.registerUser('b.fees@example.com', testPhone());
    expect((await ctx.request('GET', `/api/wallets/${instapay}`, undefined, b.cookie)).status).toBe(404);
    expect((await ctx.request('PATCH', `/api/wallets/${instapay}`, { transferFeeEnabled: false }, b.cookie)).status).toBe(404);
    const bWallet = (await ctx.request('GET', '/api/wallets', undefined, b.cookie)).body.data[0].id;
    const res = await ctx.request('POST', '/api/transfers', { date: '2026-10-05', amount: '10', fromWalletId: instapay, toWalletId: bWallet }, b.cookie);
    expect(res.status).toBe(422);
    expect((await ctx.get(`/api/wallets/${instapay}`)).body.data.transferFeeEnabled).toBe(true);
  });
});

describe('existing data', () => {
  it('the migration leaves wallets without fees and transfers as they were', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0029'));
      const user = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('legacy.fee@example.com') RETURNING id`)).rows[0]!.id;
      const [a, b] = (
        await db.query<{ id: number }>(
          `INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'A', 'cash', 100, '2026-01-01'), ($1, 'B', 'cash', 0, '2026-01-01') RETURNING id`,
          [user],
        )
      ).rows.map((r) => r.id);
      await db.query(`INSERT INTO wallet_transfers (user_id, date, amount, from_wallet_id, to_wallet_id) VALUES ($1, '2026-02-01', 40, $2, $3)`, [user, a, b]);
      await runMigrations(db);
      expect((await db.query('SELECT transfer_fee_enabled, transfer_fee_method FROM wallets ORDER BY id')).rows).toEqual([
        { transfer_fee_enabled: false, transfer_fee_method: null },
        { transfer_fee_enabled: false, transfer_fee_method: null },
      ]);
      expect((await db.query('SELECT amount, fee_amount, fee_payer FROM wallet_transfers')).rows).toEqual([{ amount: '40.00', fee_amount: '0.00', fee_payer: null }]);
      expect((await db.query('SELECT count(*)::int AS n FROM expense_transactions')).rows[0]).toEqual({ n: 0 });
    } finally {
      await db.close();
    }
  });
});
