/**
 * A payment method's own fee («رسوم وسيلة الدفع», 0136): InstaPay on a bank account whose other payments cost nothing.
 * Turned on, it is the fee of an expense, a transfer and an association installment paid with that method, in place
 * of the wallet's rule; turned off (every existing method), the wallet's rule applies exactly as before.
 *
 * InstaPay here: 0.1 %, minimum 0.50, maximum 20 — a 2,000 payment costs 2.00. The bank account itself: no fee.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let food: number;

const INSTAPAY_FEE = { transferFeeEnabled: true, transferFeeMethod: 'percentage', transferFeePercent: '0.1', transferFeeMin: '0.5', transferFeeMax: '20' };

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'حساب البنك', '10000.00', '2026-01-01');
  cash = await createWallet(ctx, 'خزنة البيت', '10000.00', '2026-01-01');
  food = (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id;
});
afterEach(() => ctx.close());

const method = async (extra: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/instruments', { walletId: bank, kind: 'instapay', name: 'إنستاباي', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: number; transferFeeEnabled: boolean; transferFeePercent: string | null };
};
const feeRows = async () =>
  (await ctx.rawDb.query<{ amount: string; wallet_id: number }>('SELECT amount::text, wallet_id FROM expense_transactions WHERE fee_for_expense_id IS NOT NULL ORDER BY id')).rows;

describe('a payment method’s own fee rule', () => {
  it('is kept on the method, off by default; an incomplete rule is refused (on create and when a patch leaves it so)', async () => {
    const plain = await method({ name: 'كارت' });
    expect(plain).toMatchObject({ transferFeeEnabled: false, transferFeeMethod: null });
    const withFee = await method(INSTAPAY_FEE);
    expect(withFee).toMatchObject({ transferFeeEnabled: true, transferFeeMethod: 'percentage', transferFeePercent: '0.1000', transferFeeMin: '0.50', transferFeeMax: '20.00' });
    const incomplete = await ctx.post('/api/instruments', { walletId: bank, kind: 'instapay', name: 'تاني', transferFeeEnabled: true, transferFeeMethod: 'fixed' });
    expect(incomplete.status).toBe(400);
    const patched = await ctx.patch(`/api/instruments/${plain.id}`, { transferFeeEnabled: true, transferFeeMethod: 'per_unit' });
    expect(patched.status).toBe(422);
    expect((await ctx.patch(`/api/instruments/${plain.id}`, { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '3' })).body.data).toMatchObject({ transferFeeEnabled: true, transferFeeFixed: '3.00' });
  });

  it('an association installment paid with InstaPay: 2,000 + its 2.00 fee; the same from the bank without it: no fee', async () => {
    const insta = await method(INSTAPAY_FEE);
    const a = (await ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '2000', installmentsCount: 10, startDate: '2026-10-01' })).body.data.id as number;
    const first = await ctx.post(`/api/associations/${a}/payments`, { date: '2026-10-05', walletId: bank, instrumentId: insta.id });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.data.payments[0]).toMatchObject({ applyFee: true, feeAmount: '2.00', instrumentId: insta.id, instrumentName: 'إنستاباي' });
    expect(await balanceOf(ctx, bank)).toBe('7998.00');
    const second = await ctx.post(`/api/associations/${a}/payments`, { date: '2026-11-05', walletId: bank });
    expect(second.body.data.payments[1]).toMatchObject({ feeAmount: '0.00', instrumentId: null });
    expect(await balanceOf(ctx, bank)).toBe('5998.00');
    // Editing the second to InstaPay works its fee out with InstaPay's rule; removing it again drops the fee.
    const paymentId = second.body.data.payments[1].id as number;
    const edited = await ctx.patch(`/api/associations/${a}/payments/${paymentId}`, { instrumentId: insta.id });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data.payments[1]).toMatchObject({ feeAmount: '2.00', instrumentId: insta.id });
    expect(await balanceOf(ctx, bank)).toBe('5996.00');
    const back = await ctx.patch(`/api/associations/${a}/payments/${paymentId}`, { instrumentId: null });
    expect(back.body.data.payments[1]).toMatchObject({ feeAmount: '0.00', instrumentId: null });
    expect(await balanceOf(ctx, bank)).toBe('5998.00');
    // «بدون رسوم» for one payment still wins.
    const third = await ctx.post(`/api/associations/${a}/payments`, { date: '2026-12-05', walletId: bank, instrumentId: insta.id, applyFee: false });
    expect(third.body.data.payments[2]).toMatchObject({ applyFee: false, feeAmount: '0.00' });
  });

  it('a payment method of another wallet is refused', async () => {
    const insta = await method(INSTAPAY_FEE);
    const a = (await ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '2000', installmentsCount: 10, startDate: '2026-10-01' })).body.data.id as number;
    const res = await ctx.post(`/api/associations/${a}/payments`, { date: '2026-10-05', walletId: cash, instrumentId: insta.id });
    expect(res.status).toBe(422);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
  });

  it('an expense with InstaPay takes its fee (when asked for); with no method, the bank’s (none)', async () => {
    const insta = await method(INSTAPAY_FEE);
    const res = await ctx.post('/api/expenses', { date: '2026-10-05', amount: '2000', walletId: bank, categoryId: food, applyFee: true, instrumentId: insta.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ feeAmount: '2.00', instrumentId: insta.id });
    const plain = await ctx.post('/api/expenses', { date: '2026-10-05', amount: '2000', walletId: bank, categoryId: food, applyFee: true });
    expect(plain.body.data).toMatchObject({ feeAmount: '0.00' });
    // Taking the method off an expense works its fee out again.
    const edited = await ctx.patch(`/api/expenses/${res.body.data.id}`, { instrumentId: null });
    expect(edited.body.data).toMatchObject({ feeAmount: '0.00' });
    expect(await feeRows()).toEqual([]);
  });

  it('a transfer from the bank with InstaPay pays InstaPay’s fee; a method with its rule off leaves the wallet’s', async () => {
    const insta = await method(INSTAPAY_FEE);
    const res = await ctx.post('/api/transfers', { date: '2026-10-05', amount: '2000', fromWalletId: bank, toWalletId: cash, fromInstrumentId: insta.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ feeAmount: '2.00', feePayer: 'source' });
    expect(await balanceOf(ctx, bank)).toBe('7998.00');
    await ctx.patch(`/api/instruments/${insta.id}`, { transferFeeEnabled: false });
    // The rule turned off: the next transfer pays the bank's rule (none); the one already made keeps its fee.
    const next = await ctx.post('/api/transfers', { date: '2026-10-06', amount: '1000', fromWalletId: bank, toWalletId: cash, fromInstrumentId: insta.id });
    expect(next.body.data).toMatchObject({ feeAmount: '0.00' });
    expect(await balanceOf(ctx, bank)).toBe('6998.00');
    expect((await ctx.get(`/api/transfers/${res.body.data.id}`)).body.data).toMatchObject({ feeAmount: '2.00' });
  });
});
