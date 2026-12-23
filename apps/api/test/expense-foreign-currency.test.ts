/**
 * «الشراء كان بعملة تانية» (0142): an expense paid in another currency than its wallet's. The wallet loses the
 * conversion of what was paid at the bank's rate (worked out by the server, half-up to the piastre, whatever
 * amount the client sent); what was paid, its currency and the rate are kept with it. Never the wallet's own
 * currency; an edit can change them, drop them, or drop them by typing a new amount in the wallet's currency.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let egp: number;
let food: number;

beforeEach(async () => {
  ctx = await createTestContext();
  egp = await createWallet(ctx, 'البنك', '10000.00', '2026-01-01');
  food = await idOf(ctx, 'expense_categories', 'أكل');
});
afterEach(() => ctx.close());

const rule = (res: { status: number; body: any }) => ({ status: res.status, rule: res.body?.error?.rule ?? res.body?.error?.code });
const buy = (extra: Record<string, unknown>) => ctx.post('/api/expenses', { date: '2026-09-10', amount: '1.00', walletId: egp, categoryId: food, ...extra });

describe('an expense paid in another currency', () => {
  it('takes the conversion from the wallet and keeps what was paid and the rate', async () => {
    const res = await buy({ foreign: { amount: '20', currency: 'usd', rate: '54.000' } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // The client's 1.00 is ignored: 20 × 54.
    expect(res.body.data).toMatchObject({ amount: '1080.00', currency: 'EGP', originalAmount: '20.00', originalCurrency: 'USD', originalRate: '54' });
    expect(await balanceOf(ctx, egp)).toBe('8920.00');
    // Half-up to the piastre: 22.80 × 54.125 = 1234.05.
    expect((await buy({ foreign: { amount: '22.80', currency: 'USD', rate: '54.125' } })).body.data.amount).toBe('1234.05');
    // It reads back the same, in the list too.
    const list = (await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.items;
    expect(list.find((e: any) => e.id === res.body.data.id)).toMatchObject({ originalAmount: '20.00', originalCurrency: 'USD', originalRate: '54' });
  });

  it('an ordinary expense has none of it', async () => {
    const res = await buy({ amount: '50.00' });
    expect(res.body.data).toMatchObject({ amount: '50.00', originalAmount: null, originalCurrency: null, originalRate: null });
  });

  it('never in the wallet’s own currency, never without a valid rate', async () => {
    expect(rule(await buy({ foreign: { amount: '20', currency: 'EGP', rate: '1' } }))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
    expect((await buy({ foreign: { amount: '20', currency: 'USD', rate: '0' } })).status).toBe(400);
    expect((await buy({ foreign: { amount: '20', currency: 'USD' } })).status).toBe(400);
    expect(await balanceOf(ctx, egp)).toBe('10000.00');
  });

  it('an edit works it out again, drops it with null, or drops it when a new amount is typed', async () => {
    const id = (await buy({ foreign: { amount: '20', currency: 'USD', rate: '54' } })).body.data.id;
    // A new rate (and amount): worked out again.
    let e = (await ctx.patch(`/api/expenses/${id}`, { foreign: { amount: '25', currency: 'USD', rate: '50' } })).body.data;
    expect(e).toMatchObject({ amount: '1250.00', originalAmount: '25.00', originalRate: '50' });
    // Another field alone keeps it.
    e = (await ctx.patch(`/api/expenses/${id}`, { notes: 'اشتراك' })).body.data;
    expect(e).toMatchObject({ amount: '1250.00', originalAmount: '25.00' });
    // The same amount sent back keeps it too.
    e = (await ctx.patch(`/api/expenses/${id}`, { amount: '1250.00' })).body.data;
    expect(e.originalAmount).toBe('25.00');
    // A new amount, in the wallet's currency: dropped.
    e = (await ctx.patch(`/api/expenses/${id}`, { amount: '1300.00' })).body.data;
    expect(e).toMatchObject({ amount: '1300.00', originalAmount: null, originalCurrency: null, originalRate: null });
    // Back to another currency, then null: dropped, the amount kept.
    await ctx.patch(`/api/expenses/${id}`, { foreign: { amount: '10', currency: 'USD', rate: '50' } });
    e = (await ctx.patch(`/api/expenses/${id}`, { foreign: null })).body.data;
    expect(e).toMatchObject({ amount: '500.00', originalAmount: null });
    expect(await balanceOf(ctx, egp)).toBe('9500.00');
  });
});

describe('a card purchase paid in another currency', () => {
  const TODAY = '2026-10-20';
  const card = async (limit = '5000') =>
    (await ctx.post(`/api/credit-cards?date=${TODAY}`, { name: 'HDB', creditLimit: limit, repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' })).body.data;
  const purchase = (id: number, extra: Record<string, unknown>) =>
    ctx.post(`/api/credit-cards/${id}/purchases?date=${TODAY}`, { date: '2026-10-10', amount: '1.00', categoryId: food, description: 'اشتراك', ...extra });

  it('charges the card the conversion and keeps what was paid', async () => {
    const c = await card();
    const res = await purchase(c.id, { foreign: { amount: '20', currency: 'USD', rate: '54' } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const e = (await ctx.get(`/api/expenses/${res.body.data.expenseId}`)).body.data;
    expect(e).toMatchObject({ amount: '1080.00', currency: 'EGP', originalAmount: '20.00', originalCurrency: 'USD', originalRate: '54' });
    expect((await ctx.get(`/api/credit-cards/${c.id}?date=${TODAY}`)).body.data.figures.limitUsed).toBe('1080.00');
  });

  it('checks the limit with the conversion, not the amount typed', async () => {
    const c = (await ctx.post(`/api/credit-cards?date=${TODAY}`, { name: 'صغيرة', creditLimit: '500', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01', overLimitPolicy: 'block' })).body.data;
    expect(rule(await purchase(c.id, { foreign: { amount: '20', currency: 'USD', rate: '54' } }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(rule(await purchase(c.id, { foreign: { amount: '20', currency: 'EGP', rate: '1' } }))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
  });
});

