/**
 * Association installment payments and the paying wallet's fees (InstaPay, a wallet's transfer fee…).
 *
 * The worked example: a 2,000 installment paid from an InstaPay wallet (0.1 %, min 0.5, max 20) holding 10,000.
 * The installment counts 2,000 (its expense under «جمعيات»), the 2.00 fee is its own expense under «رسوم التحويل»,
 * and 2,002 leaves the wallet. The fee is worked out by the server from the wallet's rule — the client only says
 * whether to apply it — and a retried payment never charges it twice.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let instapay: number;
let fixedFee: number;
let cash: number;

const INSTAPAY = { transferFeeEnabled: true, transferFeeMethod: 'percentage', transferFeePercent: '0.1', transferFeeMin: '0.5', transferFeeMax: '20' };
const FIXED = { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '5' };

beforeEach(async () => {
  ctx = await createTestContext();
  instapay = await createWallet(ctx, 'إنستاباي - جمعية', '10000.00', '2026-01-01');
  fixedFee = await createWallet(ctx, 'محفظة برسوم ثابتة', '10000.00', '2026-01-01');
  cash = await createWallet(ctx, 'كاش - جمعية', '10000.00', '2026-01-01');
  expect((await ctx.patch(`/api/wallets/${instapay}`, INSTAPAY)).status).toBe(200);
  expect((await ctx.patch(`/api/wallets/${fixedFee}`, FIXED)).status).toBe(200);
});
afterEach(() => ctx.close());

const create = async () => {
  const res = await ctx.post('/api/associations', { name: 'جمعية الشغل', installmentAmount: '2000', installmentsCount: 10, startDate: '2026-10-01' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as number;
};
const pay = (id: number, walletId: number, extra: Record<string, unknown> = {}) => ctx.post(`/api/associations/${id}/payments`, { date: '2026-10-05', walletId, ...extra });
const rows = async () =>
  (
    await ctx.rawDb.query<{ amount: string; wallet_id: number; fee_for_expense_id: number | null; category: string; date: string; fee_amount: string; apply_fee: boolean }>(
      `SELECT e.amount::text, e.wallet_id, e.fee_for_expense_id, c.name AS category, e.date::text, e.fee_amount::text, e.apply_fee
         FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id ORDER BY e.id`,
    )
  ).rows;
const feeRows = async () => (await rows()).filter((r) => r.fee_for_expense_id !== null);

describe('the paying wallet’s fee', () => {
  it('InstaPay (percentage): the installment counts 2,000, the 2.00 fee is its own expense, 2,002 leaves the wallet', async () => {
    const id = await create();
    const res = await pay(id, instapay);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const a = res.body.data;
    expect(a).toMatchObject({ currentInstallment: 1, paidAmount: '2000.00', remainingAmount: '18000.00' });
    expect(a.payments[0]).toMatchObject({ amount: '2000.00', applyFee: true, feeAmount: '2.00' });
    const [installment, fee] = await rows();
    expect(installment).toMatchObject({ amount: '2000.00', category: 'جمعيات', fee_amount: '2.00', apply_fee: true, fee_for_expense_id: null });
    expect(fee).toMatchObject({ amount: '2.00', category: 'رسوم التحويل', wallet_id: instapay, date: '2026-10-05' });
    expect(await balanceOf(ctx, instapay)).toBe('7998.00');
  });

  it('a fixed fee wallet charges its own fee; a fee-free wallet charges none', async () => {
    const id = await create();
    expect((await pay(id, fixedFee)).body.data.payments[0]).toMatchObject({ feeAmount: '5.00' });
    expect(await balanceOf(ctx, fixedFee)).toBe('7995.00');
    const b = (await pay(id, cash)).body.data;
    expect(b.payments[1]).toMatchObject({ feeAmount: '0.00' });
    expect(await balanceOf(ctx, cash)).toBe('8000.00');
    expect((await feeRows()).map((r) => r.amount)).toEqual(['5.00']);
  });

  it('the minimum applies to a small partial payment (0.1 % of 300 = 0.30 → 0.50)', async () => {
    const id = await create();
    const a = (await pay(id, instapay, { amount: '300' })).body.data;
    expect(a.payments[0]).toMatchObject({ amount: '300.00', feeAmount: '0.50' });
    expect(a.nextInstallment).toMatchObject({ paidAmount: '300.00', remainingAmount: '1700.00' });
    expect(await balanceOf(ctx, instapay)).toBe('9699.50');
  });

  it('applyFee false records the payment without the fee and leaves the wallet’s rule alone', async () => {
    const id = await create();
    const a = (await pay(id, instapay, { applyFee: false })).body.data;
    expect(a.payments[0]).toMatchObject({ applyFee: false, feeAmount: '0.00' });
    expect(await feeRows()).toEqual([]);
    expect(await balanceOf(ctx, instapay)).toBe('8000.00');
    const w = (await ctx.get('/api/wallets')).body.data.find((x: { id: number }) => x.id === instapay);
    expect(w).toMatchObject({ transferFeeEnabled: true, transferFeeMethod: 'percentage' });
  });
});

describe('the server decides the amount', () => {
  it('fee or total figures sent by the client are ignored: the fee comes from the wallet’s rule', async () => {
    const id = await create();
    const res = await pay(id, instapay, { feeAmount: '0', fee: '0', total: '2000', feeRule: { method: 'fixed', fixed: '0' } });
    expect(res.status).toBe(201);
    expect(res.body.data.payments[0]).toMatchObject({ amount: '2000.00', feeAmount: '2.00' });
    expect(await balanceOf(ctx, instapay)).toBe('7998.00');
  });

  it('an amount above what is left of the installment is still refused (the fee is never part of the installment)', async () => {
    const id = await create();
    const res = await pay(id, instapay, { amount: '2002' });
    expect(res.status).toBe(422);
    expect(await rows()).toEqual([]);
  });

  it('the wallet must hold the installment AND the fee: 2,001 cannot pay 2,000 + 2.00, nothing is recorded', async () => {
    const poor = await createWallet(ctx, 'إنستاباي ٢', '2001.00', '2026-01-01');
    expect((await ctx.patch(`/api/wallets/${poor}`, INSTAPAY)).status).toBe(200);
    const id = await create();
    const res = await pay(id, poor);
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(await rows()).toEqual([]);
    expect(await balanceOf(ctx, poor)).toBe('2001.00');
  });
});

describe('never twice', () => {
  it('a retried payment (same requestId) records one payment, one fee row, and charges the wallet once', async () => {
    const id = await create();
    const requestId = randomUUID();
    expect((await pay(id, instapay, { requestId })).status).toBe(201);
    expect((await pay(id, instapay, { requestId })).status).toBe(201);
    const [r1, r2] = await Promise.all([pay(id, instapay, { requestId }), pay(id, instapay, { requestId })]);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect((await ctx.get(`/api/associations/${id}`)).body.data.recordedPaymentsCount).toBe(1);
    expect((await feeRows()).map((r) => r.amount)).toEqual(['2.00']);
    expect(await balanceOf(ctx, instapay)).toBe('7998.00');
  });

  it('editing the notes or the date keeps the one recorded fee (its row follows the date)', async () => {
    const id = await create();
    const p = (await pay(id, instapay)).body.data.payments[0];
    const res = await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { notes: 'ملاحظة', date: '2026-10-07' });
    expect(res.status).toBe(200);
    expect(res.body.data.payments[0]).toMatchObject({ feeAmount: '2.00', date: '2026-10-07' });
    expect(await feeRows()).toEqual([expect.objectContaining({ amount: '2.00', date: '2026-10-07' })]);
    expect(await balanceOf(ctx, instapay)).toBe('7998.00');
  });
});

describe('edit, delete and reverse', () => {
  it('moving a payment to a fee-free wallet removes the fee; moving it back works it out again', async () => {
    const id = await create();
    const p = (await pay(id, instapay)).body.data.payments[0];
    let a = (await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { walletId: cash })).body.data;
    expect(a.payments[0]).toMatchObject({ walletId: cash, feeAmount: '0.00' });
    expect(await feeRows()).toEqual([]);
    expect(await balanceOf(ctx, instapay)).toBe('10000.00');
    expect(await balanceOf(ctx, cash)).toBe('8000.00');

    a = (await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { walletId: fixedFee })).body.data;
    expect(a.payments[0]).toMatchObject({ walletId: fixedFee, feeAmount: '5.00' });
    expect(await feeRows()).toEqual([expect.objectContaining({ amount: '5.00', wallet_id: fixedFee })]);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
    expect(await balanceOf(ctx, fixedFee)).toBe('7995.00');
  });

  it('turning the fee off and on again on the same wallet', async () => {
    const id = await create();
    const p = (await pay(id, instapay)).body.data.payments[0];
    expect((await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { applyFee: false })).body.data.payments[0]).toMatchObject({ feeAmount: '0.00', applyFee: false });
    expect(await balanceOf(ctx, instapay)).toBe('8000.00');
    expect((await ctx.patch(`/api/associations/${id}/payments/${p.id}`, { applyFee: true })).body.data.payments[0]).toMatchObject({ feeAmount: '2.00', applyFee: true });
    expect(await balanceOf(ctx, instapay)).toBe('7998.00');
    expect(await feeRows()).toHaveLength(1);
  });

  it('deleting the payment returns the installment and the fee to the wallet', async () => {
    const id = await create();
    const p = (await pay(id, instapay)).body.data.payments[0];
    expect((await ctx.del(`/api/associations/${id}/payments/${p.id}`)).status).toBe(200);
    expect(await rows()).toEqual([]);
    expect(await balanceOf(ctx, instapay)).toBe('10000.00');
  });

  it('reversing the payment returns the installment and the fee; the history keeps the payment', async () => {
    const id = await create();
    const p = (await pay(id, instapay)).body.data.payments[0];
    const res = await ctx.post(`/api/associations/${id}/payments/${p.id}/reverse`, { reason: 'خطأ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.payments[0]).toMatchObject({ reversedAt: expect.any(String), feeAmount: '0.00' });
    expect(await rows()).toEqual([]);
    expect(await balanceOf(ctx, instapay)).toBe('10000.00');
  });

  it('the fee row is managed with the payment: it cannot be edited or deleted from the expenses screen', async () => {
    const id = await create();
    await pay(id, instapay);
    const [fee] = await feeRows();
    const feeId = (await ctx.rawDb.query<{ id: number }>('SELECT id FROM expense_transactions WHERE fee_for_expense_id IS NOT NULL')).rows[0]!.id;
    expect(fee).toBeTruthy();
    expect((await ctx.patch(`/api/expenses/${feeId}`, { amount: '1' })).status).toBe(422);
    expect((await ctx.del(`/api/expenses/${feeId}`)).status).toBe(422);
  });
});

describe('isolation', () => {
  it('another user can neither pay someone else’s association nor pay from someone else’s wallet', async () => {
    const id = await create();
    const b = await ctx.registerUser('assoc.fee.b@example.com', testPhone());
    const bWallet = (await ctx.request('POST', '/api/wallets', { name: 'محفظتي', type: 'cash', openingBalance: '10000', openingDate: '2026-01-01' }, b.cookie)).body.data.id;
    expect((await ctx.request('POST', `/api/associations/${id}/payments`, { date: '2026-10-05', walletId: bWallet }, b.cookie)).status).toBe(404);
    const bAssoc = (await ctx.request('POST', '/api/associations', { name: 'جمعيتي', installmentAmount: '2000', installmentsCount: 10, startDate: '2026-10-01' }, b.cookie)).body.data.id;
    // Someone else's wallet is not one of B's wallets: refused like any unknown wallet, nothing is charged.
    const foreign = await ctx.request('POST', `/api/associations/${bAssoc}/payments`, { date: '2026-10-05', walletId: instapay }, b.cookie);
    expect(foreign.status).toBe(422);
    expect(JSON.stringify(foreign.body.error)).toContain('المحفظة');
    expect(await balanceOf(ctx, instapay)).toBe('10000.00');
    expect(await rows()).toEqual([]);
  });
});
