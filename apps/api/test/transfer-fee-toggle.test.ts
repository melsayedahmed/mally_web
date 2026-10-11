/**
 * "تطبيق رسوم التحويل": the per-transfer fee choice, through the API.
 *
 * The worked example: a source with 10,000 sends 2,000 under a 1-per-1,000
 * rule (fee 2). With the fee: 2,002 leaves the source (7,998 left), 2,000
 * arrives, and the fee is recorded once as its own expense. Without it: 2,000
 * leaves (8,000 left), no fee and no fee expense, and the wallet's saved rule
 * is untouched. Expense views show the whole operation (2,002) while totals,
 * budgets and reports count only the fee.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let source: number;
let dest: number;

const FEE_RULE = {
  transferFeeEnabled: true,
  transferFeeMethod: 'per_unit',
  transferFeePerUnit: '1',
  transferFeeUnitAmount: '1000',
  transferFeeUnitRounding: 'proportional',
  transferFeeMin: '0.5',
  transferFeeMax: '20',
  transferFeePayer: 'source',
};
const SAVED_RULE = {
  transferFeeEnabled: true,
  transferFeeMethod: 'per_unit',
  transferFeePerUnit: '1.00',
  transferFeeUnitAmount: '1000.00',
  transferFeeUnitRounding: 'proportional',
  transferFeeMin: '0.50',
  transferFeeMax: '20.00',
  transferFeePayer: 'source',
};

beforeEach(async () => {
  ctx = await createTestContext();
  source = await createWallet(ctx, 'المصدر', '10000.00', '2026-01-01');
  dest = await createWallet(ctx, 'المستلمة', '0.00', '2026-01-01');
  expect((await ctx.patch(`/api/wallets/${source}`, FEE_RULE)).status).toBe(200);
});
afterEach(() => ctx.close());

const send = (amount: string, extra: Record<string, unknown> = {}) =>
  ctx.post('/api/transfers', { date: '2026-10-05', amount, fromWalletId: source, toWalletId: dest, ...extra });
const feeRows = async () =>
  (await ctx.rawDb.query<{ amount: string; wallet_id: number; transfer_id: number }>('SELECT amount, wallet_id, transfer_id FROM expense_transactions WHERE transfer_id IS NOT NULL ORDER BY id')).rows;
const transferRows = async () =>
  (await ctx.rawDb.query<{ amount: string; fee_amount: string; fee_payer: string | null; apply_fee: boolean; has_rule: boolean }>(
    'SELECT amount, fee_amount, fee_payer, apply_fee, fee_rule IS NOT NULL AS has_rule FROM wallet_transfers ORDER BY id',
  )).rows;

/**
 * Raw-table reconciliation of every wallet of the user: opening balance plus
 * every movement in the raw tables must equal the balance the API reports.
 */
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

describe('fees applied (the default)', () => {
  it('10,000 − (2,000 + 2) = 7,998; the destination gets 2,000; the fee is recorded once', async () => {
    const res = await send('2000');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amount: '2000.00', feeAmount: '2.00', feePayer: 'source', applyFee: true });
    expect(await balanceOf(ctx, source)).toBe('7998.00');
    expect(await balanceOf(ctx, dest)).toBe('2000.00');
    expect(await feeRows()).toEqual([{ amount: '2.00', wallet_id: source, transfer_id: res.body.data.id }]);
    await reconcile();
  });

  it('an explicit true is the same as leaving it out', async () => {
    expect((await send('2000', { applyFee: true })).body.data).toMatchObject({ feeAmount: '2.00', applyFee: true });
    expect(await balanceOf(ctx, source)).toBe('7998.00');
  });

  it('the expense view shows the operation as 2,002 (2,000 + 2) while every total counts the fee once', async () => {
    await send('2000');
    const list = (await ctx.get('/api/expenses?year=2026&month=10')).body.data;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ amount: '2.00', transferAmount: '2000.00', transferFeePayer: 'source', outgoingTotal: '2002.00', linkedTo: 'transfer', categoryName: 'رسوم التحويل' });
    expect(list.totalAmount).toBe('2.00');

    const report = (await ctx.get('/api/reports/monthly?year=2026&month=10')).body.data;
    expect(report.summary).toMatchObject({ totalIncome: '0.00', totalExpenses: '2.00' });
    expect(report.statistics.highestSpendingCategory).toMatchObject({ name: 'رسوم التحويل', amount: '2.00' });
    expect(report.money.totalWalletBalance).toBe('9998.00');
    expect((await ctx.get('/api/dashboard/overview?year=2026&month=10')).body.data.kpis.monthlyExpenses).toBe('2.00');
  });

  it('the wallet statement shows the transfer with its fee: 2,002 out in total', async () => {
    await send('2000');
    const s = (await ctx.get(`/api/wallets/${source}/statement?year=2026&month=10`)).body.data.statement;
    expect(s.outflow).toBe('2002.00');
    expect(s.closingBalance).toBe('7998.00');
    const out = s.entries.find((e: { kind: string }) => e.kind === 'transfer_out');
    expect(out).toMatchObject({ amount: '2000.00', transferFee: '2.00', transferFeePayer: 'source' });
    expect(s.entries.filter((e: { kind: string }) => e.kind === 'expense')).toHaveLength(1);
  });

  it('a fee figure sent by the client is ignored: the server works the fee out', async () => {
    const res = await send('2000', { feeAmount: '0.00', fee: '0', feePayer: null });
    expect(res.body.data).toMatchObject({ feeAmount: '2.00', applyFee: true });
  });
});

describe('fees skipped for one operation', () => {
  it('10,000 − 2,000 = 8,000; no fee, no fee expense; the saved rule is unchanged', async () => {
    const res = await send('2000', { applyFee: false });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amount: '2000.00', feeAmount: '0.00', feePayer: null, feeRule: null, feeExpenseId: null, applyFee: false });
    expect(await balanceOf(ctx, source)).toBe('8000.00');
    expect(await balanceOf(ctx, dest)).toBe('2000.00');
    expect(await feeRows()).toEqual([]);
    expect((await ctx.get(`/api/wallets/${source}`)).body.data).toMatchObject(SAVED_RULE);
    expect((await ctx.get('/api/expenses?year=2026&month=10')).body.data.total).toBe(0);
    await reconcile();
  });

  it('the next transfer, with the field left out, charges the fee again', async () => {
    await send('2000', { applyFee: false });
    expect((await send('2000')).body.data).toMatchObject({ feeAmount: '2.00', applyFee: true });
    expect(await balanceOf(ctx, source)).toBe('5998.00');
    expect(await feeRows()).toHaveLength(1);
  });

  it('a non-boolean choice is refused', async () => {
    const res = await send('2000', { applyFee: 'no' });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toHaveProperty('applyFee');
  });

  it('the database never holds a fee on a transfer made without it', async () => {
    const { body } = await send('2000', { applyFee: false });
    await expect(ctx.rawDb.query('UPDATE wallet_transfers SET fee_amount = 2, fee_payer = $2 WHERE id = $1', [body.data.id, 'source'])).rejects.toThrow(/chk_wallet_transfers_apply_fee/);
  });
});

describe('fee rules', () => {
  it('a wallet without fees charges nothing either way', async () => {
    await ctx.patch(`/api/wallets/${source}`, { transferFeeEnabled: false });
    expect((await send('2000')).body.data).toMatchObject({ feeAmount: '0.00', applyFee: true, feeExpenseId: null });
    expect(await balanceOf(ctx, source)).toBe('8000.00');
  });

  it.each([
    ['percentage 0.1%', { transferFeeMethod: 'percentage', transferFeePercent: '0.1', transferFeeMin: null, transferFeeMax: null }, '2.00'],
    ['percentage 0.5%, capped at the maximum 5', { transferFeeMethod: 'percentage', transferFeePercent: '0.5', transferFeeMin: null, transferFeeMax: '5' }, '5.00'],
    ['percentage 0.01%, raised to the minimum 1', { transferFeeMethod: 'percentage', transferFeePercent: '0.01', transferFeeMin: '1', transferFeeMax: null }, '1.00'],
    ['fixed 3', { transferFeeMethod: 'fixed', transferFeeFixed: '3', transferFeeMin: null, transferFeeMax: null }, '3.00'],
    ['fixed 1 + 1 per 1,000 counted by started units (2,000.50 → 3 units)', { transferFeeMethod: 'per_unit', transferFeeFixed: '1', transferFeeUnitRounding: 'ceiling', transferFeeMin: null, transferFeeMax: null }, '4.00'],
  ])('%s: the checkbox applies the rule as it is, or nothing', async (_name, rule, fee) => {
    expect((await ctx.patch(`/api/wallets/${source}`, rule)).status).toBe(200);
    const amount = _name.includes('2,000.50') ? '2000.50' : '2000';
    const on = await send(amount);
    expect(on.body.data.feeAmount).toBe(fee);
    const off = await send(amount, { applyFee: false });
    expect(off.body.data.feeAmount).toBe('0.00');
    expect((await feeRows()).map((r) => r.amount)).toEqual([fee]);
  });
});

describe('enough money for amount + fee', () => {
  it('a source paying a fee must hold the whole deduction; without the fee the same transfer goes through', async () => {
    const small = await createWallet(ctx, 'محفظة صغيرة', '2001.00', '2026-01-01');
    await ctx.patch(`/api/wallets/${small}`, FEE_RULE);
    const refused = await ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: small, toWalletId: dest });
    expect(refused.status).toBe(422);
    expect(refused.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(refused.body.error.message).toContain('الرسوم');
    expect(await transferRows()).toEqual([]);
    expect(await feeRows()).toEqual([]);
    const ok = await ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: small, toWalletId: dest, applyFee: false });
    expect(ok.status).toBe(201);
    expect(await balanceOf(ctx, small)).toBe('1.00');
  });

  it('exactly amount + fee is enough', async () => {
    const exact = await createWallet(ctx, 'رصيد مضبوط', '2002.00', '2026-01-01');
    await ctx.patch(`/api/wallets/${exact}`, FEE_RULE);
    expect((await ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: exact, toWalletId: dest })).status).toBe(201);
    expect(await balanceOf(ctx, exact)).toBe('0.00');
  });

  it('an edit that takes more than the wallet holds is refused; correcting other fields never is', async () => {
    const { body } = await send('9000');
    expect(await balanceOf(ctx, source)).toBe('991.00');
    const more = await ctx.patch(`/api/transfers/${body.data.id}`, { amount: '9995' });
    expect(more.status).toBe(422);
    expect(more.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(ctx, source)).toBe('991.00');
    expect((await ctx.patch(`/api/transfers/${body.data.id}`, { amount: '9980' })).status).toBe(200); // 9,980 + 9.98 ≤ 10,000; 9,995 + 10 is not
    // Spend the rest elsewhere: the wallet can no longer cover the transfer, yet its notes can still be corrected.
    await ctx.post('/api/transfers', { date: '2026-10-06', amount: '10', fromWalletId: source, toWalletId: dest, applyFee: false });
    expect((await ctx.patch(`/api/transfers/${body.data.id}`, { notes: 'تصحيح' })).status).toBe(200);
  });
});

describe('retries', () => {
  it('a repeated request id records one transfer and one fee, whatever the retry says', async () => {
    const requestId = randomUUID();
    const first = await send('2000', { requestId });
    const again = await Promise.all([send('2000', { requestId }), send('2000', { requestId, applyFee: false })]);
    expect(again.map((r) => r.body.data.id)).toEqual([first.body.data.id, first.body.data.id]);
    expect(await transferRows()).toEqual([{ amount: '2000.00', fee_amount: '2.00', fee_payer: 'source', apply_fee: true, has_rule: true }]);
    expect(await feeRows()).toHaveLength(1);
    expect(await balanceOf(ctx, source)).toBe('7998.00');
  });
});

describe('edits, deletion and history', () => {
  it('turning the fee off on a transfer removes it and its expense; on again works it out with the current rule', async () => {
    const { body } = await send('2000');
    const off = await ctx.patch(`/api/transfers/${body.data.id}`, { applyFee: false });
    expect(off.body.data).toMatchObject({ applyFee: false, feeAmount: '0.00', feePayer: null, feeExpenseId: null });
    expect(await feeRows()).toEqual([]);
    expect(await balanceOf(ctx, source)).toBe('8000.00');

    await ctx.patch(`/api/wallets/${source}`, { transferFeeMethod: 'fixed', transferFeeFixed: '7', transferFeeMin: null, transferFeeMax: null });
    const on = await ctx.patch(`/api/transfers/${body.data.id}`, { applyFee: true });
    expect(on.body.data).toMatchObject({ applyFee: true, feeAmount: '7.00', feePayer: 'source' });
    expect((await feeRows()).map((r) => r.amount)).toEqual(['7.00']);
    expect(await balanceOf(ctx, source)).toBe('7993.00');
    await reconcile();
  });

  it('a transfer made without the fee stays without it when edited', async () => {
    const { body } = await send('2000', { applyFee: false });
    const edited = await ctx.patch(`/api/transfers/${body.data.id}`, { amount: '3000', notes: 'تعديل' });
    expect(edited.body.data).toMatchObject({ amount: '3000.00', applyFee: false, feeAmount: '0.00' });
    expect(await feeRows()).toEqual([]);
    expect(await balanceOf(ctx, source)).toBe('7000.00');
  });

  it('changing the wallet rule later never changes a recorded fee', async () => {
    const { body } = await send('2000');
    await ctx.patch(`/api/wallets/${source}`, { transferFeeMethod: 'fixed', transferFeeFixed: '50', transferFeeMin: null, transferFeeMax: null });
    await ctx.patch(`/api/wallets/${source}`, { transferFeeEnabled: false });
    expect((await ctx.get(`/api/transfers/${body.data.id}`)).body.data).toMatchObject({ feeAmount: '2.00', applyFee: true });
    expect((await ctx.patch(`/api/transfers/${body.data.id}`, { date: '2026-10-07' })).body.data.feeAmount).toBe('2.00');
    expect((await feeRows()).map((r) => r.amount)).toEqual(['2.00']);
    expect(await balanceOf(ctx, source)).toBe('7998.00');
  });

  it('deleting (reversing) the transfer removes the fee too and restores both wallets', async () => {
    const { body } = await send('2000');
    expect((await ctx.del(`/api/transfers/${body.data.id}`)).status).toBe(204);
    expect(await feeRows()).toEqual([]);
    expect(await balanceOf(ctx, source)).toBe('10000.00');
    expect(await balanceOf(ctx, dest)).toBe('0.00');
    await reconcile();
  });
});

describe('isolation', () => {
  it('another user can neither use these wallets nor change the fee choice of a transfer', async () => {
    const { body } = await send('2000');
    const b = await ctx.registerUser('b.toggle@example.com', testPhone());
    const bWallet = (await ctx.request('GET', '/api/wallets', undefined, b.cookie)).body.data[0].id;
    const use = await ctx.request('POST', '/api/transfers', { date: '2026-10-05', amount: '10', fromWalletId: source, toWalletId: bWallet, applyFee: false }, b.cookie);
    expect(use.status).toBe(422);
    expect((await ctx.request('PATCH', `/api/transfers/${body.data.id}`, { applyFee: false }, b.cookie)).status).toBe(404);
    expect((await ctx.request('GET', '/api/expenses?year=2026&month=10', undefined, b.cookie)).body.data.total).toBe(0);
    expect((await ctx.get(`/api/transfers/${body.data.id}`)).body.data).toMatchObject({ feeAmount: '2.00', applyFee: true });
  });
});
