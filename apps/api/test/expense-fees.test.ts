/**
 * "تطبيق رسوم العملية": fees on expenses paid from a wallet with a fee rule.
 *
 * The worked example: a wallet with 10,000 and a 1-per-1,000 rule pays a
 * 2,000 expense. With the fee: the expense stays 2,000 in its own category,
 * the 2 fee is its own linked expense ("رسوم التحويل"), and 2,002 leaves the
 * wallet. Without it: 2,000 leaves, no fee row, the wallet's rule untouched.
 * Spending counts the expense and the fee once each (2,002 in total).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;
let plain: number;
let food: number;

const FEE_RULE = {
  transferFeeEnabled: true,
  transferFeeMethod: 'per_unit',
  transferFeePerUnit: '1',
  transferFeeUnitAmount: '1000',
  transferFeeMin: '0.5',
  transferFeeMax: '20',
};

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'إنستاباي - رسوم', '10000.00', '2026-01-01');
  plain = await createWallet(ctx, 'كاش - بدون رسوم', '10000.00', '2026-01-01');
  expect((await ctx.patch(`/api/wallets/${wallet}`, FEE_RULE)).status).toBe(200);
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const spend = (amount: string, extra: Record<string, unknown> = {}) =>
  ctx.post('/api/expenses', { date: '2026-10-05', amount, walletId: wallet, categoryId: food, description: 'مشتريات', ...extra });
const feeRows = async () =>
  (await ctx.rawDb.query<{ amount: string; wallet_id: number; fee_for_expense_id: number; category: string; date: string }>(
    `SELECT e.amount, e.wallet_id, e.fee_for_expense_id, c.name AS category, e.date::text FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id
      WHERE e.fee_for_expense_id IS NOT NULL ORDER BY e.id`,
  )).rows;

/** Opening balance + raw-table movements = the balance the API reports, for every wallet. */
async function reconcile(): Promise<void> {
  const { rows } = await ctx.db.query<{ id: number; raw: string }>(`
    SELECT w.id, (w.opening_balance
      + coalesce((SELECT sum(amount) FROM income_transactions WHERE wallet_id = w.id), 0)
      - coalesce((SELECT sum(amount) FROM expense_transactions WHERE wallet_id = w.id), 0)
      + coalesce((SELECT sum(amount) FROM wallet_transfers WHERE to_wallet_id = w.id), 0)
      - coalesce((SELECT sum(amount) FROM wallet_transfers WHERE from_wallet_id = w.id), 0))::numeric(14,2)::text AS raw
    FROM wallets w ORDER BY w.id`);
  for (const r of rows) expect(await balanceOf(ctx, r.id)).toBe(r.raw);
}

describe('fee applied', () => {
  it('2,000 + fee 2: the wallet loses 2,002; the expense keeps its amount; the fee is one linked row', async () => {
    const res = await spend('2000', { applyFee: true });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amount: '2000.00', categoryId: food, applyFee: true, feeAmount: '2.00', feeExpenseId: expect.any(Number), linkedTo: null });
    expect(res.body.data.feeRule).toMatchObject({ method: 'per_unit', payer: 'source' });
    expect(await balanceOf(ctx, wallet)).toBe('7998.00');
    expect(await feeRows()).toEqual([{ amount: '2.00', wallet_id: wallet, fee_for_expense_id: res.body.data.id, category: 'رسوم التحويل', date: '2026-10-05' }]);
    await reconcile();
  });

  it('spending counts the expense and the fee once each: lists, reports, categories, dashboard', async () => {
    const { body } = await spend('2000', { applyFee: true });
    const list = (await ctx.get('/api/expenses?year=2026&month=10')).body.data;
    expect(list.total).toBe(2);
    expect(list.totalAmount).toBe('2002.00');
    const fee = list.items.find((e: { linkedTo: string | null }) => e.linkedTo === 'expense_fee');
    expect(fee).toMatchObject({ amount: '2.00', parentAmount: '2000.00', feeForExpenseId: body.data.id, categoryName: 'رسوم التحويل' });

    const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    expect(report.summary.totalExpenses).toBe('2002.00');
    expect(report.statistics.highestSpendingCategory).toMatchObject({ name: 'أكل', amount: '2000.00' });
    expect((await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data.kpis.monthlyExpenses).toBe('2002.00');
  });

  it('the wallet statement shows the expense with its fee: 2,002 out', async () => {
    await spend('2000', { applyFee: true });
    const s = (await ctx.get(`/api/wallets/${wallet}/statement?year=2026&month=10`)).body.data.statement;
    expect(s.outflow).toBe('2002.00');
    expect(s.closingBalance).toBe('7998.00');
    const rows = s.entries.filter((e: { kind: string }) => e.kind === 'expense');
    expect(rows.map((e: { amount: string; expenseFee: string | null }) => [e.amount, e.expenseFee])).toEqual([
      ['2000.00', '2.00'],
      ['2.00', null],
    ]);
  });

  it('a fee figure sent by the client is ignored', async () => {
    const res = await spend('2000', { applyFee: true, feeAmount: '0.00', fee: '0' });
    expect(res.body.data.feeAmount).toBe('2.00');
  });

  it.each([
    ['percentage 0.5%, capped at 5', { transferFeeMethod: 'percentage', transferFeePercent: '0.5', transferFeeMin: null, transferFeeMax: '5' }, '5.00'],
    ['percentage 0.01%, raised to the minimum 1', { transferFeeMethod: 'percentage', transferFeePercent: '0.01', transferFeeMin: '1', transferFeeMax: null }, '1.00'],
    ['fixed 3', { transferFeeMethod: 'fixed', transferFeeFixed: '3', transferFeeMin: null, transferFeeMax: null }, '3.00'],
  ])('%s', async (_name, rule, fee) => {
    await ctx.patch(`/api/wallets/${wallet}`, rule);
    expect((await spend('2000', { applyFee: true })).body.data.feeAmount).toBe(fee);
  });

  it('a wallet whose rule says the destination pays still charges the expense\'s own wallet', async () => {
    await ctx.patch(`/api/wallets/${wallet}`, { transferFeePayer: 'destination' });
    const res = await spend('2000', { applyFee: true });
    expect(res.body.data).toMatchObject({ feeAmount: '2.00' });
    expect(await balanceOf(ctx, wallet)).toBe('7998.00');
  });
});

describe('fee skipped or not set', () => {
  it('unchecked: 2,000 leaves, no fee row, the saved rule is unchanged', async () => {
    const res = await spend('2000', { applyFee: false });
    expect(res.body.data).toMatchObject({ amount: '2000.00', applyFee: false, feeAmount: '0.00', feeRule: null, feeExpenseId: null });
    expect(await balanceOf(ctx, wallet)).toBe('8000.00');
    expect(await feeRows()).toEqual([]);
    expect((await ctx.get(`/api/wallets/${wallet}`)).body.data).toMatchObject({ transferFeeEnabled: true, transferFeeMethod: 'per_unit', transferFeePerUnit: '1.00', transferFeeMin: '0.50', transferFeeMax: '20.00' });
    // The next expense with the fee asked for is charged again.
    expect((await spend('1000', { applyFee: true })).body.data.feeAmount).toBe('1.00');
  });

  it('not asked for (imports, recurring, cards… send nothing): no fee, as before', async () => {
    expect((await spend('2000')).body.data).toMatchObject({ applyFee: false, feeAmount: '0.00' });
    expect(await feeRows()).toEqual([]);
  });

  it('a wallet without a fee rule charges nothing even when asked', async () => {
    const res = await spend('2000', { walletId: plain, applyFee: true });
    expect(res.body.data).toMatchObject({ feeAmount: '0.00', feeExpenseId: null });
    expect(await balanceOf(ctx, plain)).toBe('8000.00');
  });

  it('a non-boolean choice is refused', async () => {
    const res = await spend('2000', { applyFee: 'yes' });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toHaveProperty('applyFee');
  });

  it('the database never holds a fee on an expense made without it', async () => {
    const { body } = await spend('2000', { applyFee: false });
    await expect(ctx.rawDb.query(`UPDATE expense_transactions SET fee_amount = 2, fee_rule = '{}' WHERE id = $1`, [body.data.id])).rejects.toThrow(/chk_expense_transactions_fee/);
  });
});

describe('editing', () => {
  it('switching wallets: to one without fees removes the fee; back to the fee wallet charges it again', async () => {
    const { body } = await spend('2000', { applyFee: true });
    const moved = await ctx.patch(`/api/expenses/${body.data.id}`, { walletId: plain });
    expect(moved.body.data).toMatchObject({ walletId: plain, feeAmount: '0.00', feeExpenseId: null });
    expect(await balanceOf(ctx, wallet)).toBe('10000.00');
    expect(await balanceOf(ctx, plain)).toBe('8000.00');
    const back = await ctx.patch(`/api/expenses/${body.data.id}`, { walletId: wallet });
    expect(back.body.data).toMatchObject({ walletId: wallet, feeAmount: '2.00' });
    expect((await feeRows()).map((r) => [r.amount, r.wallet_id])).toEqual([['2.00', wallet]]);
    await reconcile();
  });

  it('the choice can be switched off and on; on works it out with the wallet\'s current rule', async () => {
    const { body } = await spend('2000', { applyFee: true });
    expect((await ctx.patch(`/api/expenses/${body.data.id}`, { applyFee: false })).body.data).toMatchObject({ applyFee: false, feeAmount: '0.00', feeExpenseId: null });
    expect(await balanceOf(ctx, wallet)).toBe('8000.00');
    await ctx.patch(`/api/wallets/${wallet}`, { transferFeeMethod: 'fixed', transferFeeFixed: '7', transferFeeMin: null, transferFeeMax: null });
    expect((await ctx.patch(`/api/expenses/${body.data.id}`, { applyFee: true })).body.data).toMatchObject({ applyFee: true, feeAmount: '7.00' });
    expect(await balanceOf(ctx, wallet)).toBe('7993.00');
  });

  it('a new amount refigures the fee; other edits keep the recorded fee even after the rule changed', async () => {
    const { body } = await spend('2000', { applyFee: true });
    await ctx.patch(`/api/wallets/${wallet}`, { transferFeeMethod: 'fixed', transferFeeFixed: '50', transferFeeMin: null, transferFeeMax: null });
    const notes = await ctx.patch(`/api/expenses/${body.data.id}`, { notes: 'تعديل', date: '2026-10-07' });
    expect(notes.body.data.feeAmount).toBe('2.00');
    expect((await feeRows()).map((r) => [r.amount, r.date])).toEqual([['2.00', '2026-10-07']]);
    const amount = await ctx.patch(`/api/expenses/${body.data.id}`, { amount: '3000' });
    expect(amount.body.data.feeAmount).toBe('50.00');
    expect(await balanceOf(ctx, wallet)).toBe('6950.00');
  });

  it('the fee row cannot be edited or deleted alone; deleting the expense removes its fee', async () => {
    const { body } = await spend('2000', { applyFee: true });
    const feeId = body.data.feeExpenseId;
    const edit = await ctx.patch(`/api/expenses/${feeId}`, { amount: '0.10' });
    expect(edit.status).toBe(422);
    expect(edit.body.error.rule).toBe('LINKED_RECORD');
    expect((await ctx.del(`/api/expenses/${feeId}`)).status).toBe(422);
    expect((await ctx.del(`/api/expenses/${body.data.id}`)).status).toBe(204);
    expect(await feeRows()).toEqual([]);
    expect(await balanceOf(ctx, wallet)).toBe('10000.00');
    await reconcile();
  });
});

describe('retries', () => {
  it('a repeated request id records one expense and one fee', async () => {
    const requestId = randomUUID();
    const first = await spend('2000', { applyFee: true, requestId });
    const again = await Promise.all([spend('2000', { applyFee: true, requestId }), spend('2000', { applyFee: false, requestId })]);
    expect(again.map((r) => r.body.data.id)).toEqual([first.body.data.id, first.body.data.id]);
    expect((await ctx.get('/api/expenses?year=2026&month=10')).body.data.total).toBe(2);
    expect(await feeRows()).toHaveLength(1);
    expect(await balanceOf(ctx, wallet)).toBe('7998.00');
  });

  it('concurrent first requests with one id still create a single expense', async () => {
    const requestId = randomUUID();
    const results = await Promise.all([spend('2000', { applyFee: true, requestId }), spend('2000', { applyFee: true, requestId }), spend('2000', { applyFee: true, requestId })]);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await feeRows()).toHaveLength(1);
  });
});

describe('isolation', () => {
  it('another user sees neither the expense nor its fee and cannot change the choice', async () => {
    const { body } = await spend('2000', { applyFee: true });
    const b = await ctx.registerUser('b.expfee@example.com', testPhone());
    expect((await ctx.request('GET', `/api/expenses/${body.data.id}`, undefined, b.cookie)).status).toBe(404);
    expect((await ctx.request('PATCH', `/api/expenses/${body.data.id}`, { applyFee: false }, b.cookie)).status).toBe(404);
    expect((await ctx.request('GET', '/api/expenses?year=2026&month=10', undefined, b.cookie)).body.data.total).toBe(0);
    const bCat = (await ctx.request('GET', '/api/categories', undefined, b.cookie)).body.data[0].id;
    const use = await ctx.request('POST', '/api/expenses', { date: '2026-10-05', amount: '10', walletId: wallet, categoryId: bCat, applyFee: true }, b.cookie);
    expect(use.status).toBe(422);
    expect(await balanceOf(ctx, wallet)).toBe('7998.00');
  });
});

describe('existing data', () => {
  it('the migration leaves every expense without a fee and unchanged', async () => {
    const db = await openDatabase();
    try {
      await runMigrations(db, migrations.filter((m) => m.id < '0036'));
      const user = (await db.query<{ id: number }>(`INSERT INTO users (email) VALUES ('legacy.expfee@example.com') RETURNING id`)).rows[0]!.id;
      const w = (await db.query<{ id: number }>(`INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'A', 'cash', 100, '2026-01-01') RETURNING id`, [user])).rows[0]!.id;
      const c = (await db.query<{ id: number }>(`SELECT id FROM expense_categories WHERE user_id IS NULL OR user_id = $1 LIMIT 1`, [user])).rows[0]?.id
        ?? (await db.query<{ id: number }>(`INSERT INTO expense_categories (user_id, name, kind) VALUES ($1, 'أكل', 'other') RETURNING id`, [user])).rows[0]!.id;
      await db.query(`INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id) VALUES ($1, '2026-02-01', 40, $2, $3)`, [user, w, c]);
      await runMigrations(db);
      expect((await db.query('SELECT amount, apply_fee, fee_amount, fee_rule, fee_for_expense_id, request_id FROM expense_transactions')).rows).toEqual([
        { amount: '40.00', apply_fee: false, fee_amount: '0.00', fee_rule: null, fee_for_expense_id: null, request_id: null },
      ]);
    } finally {
      await db.close();
    }
  });
});
