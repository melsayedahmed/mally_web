/**
 * Each wallet's and card's own conversion settings (EGP/USD):
 * - a wallet or card keeps, for a pair, its own buying and selling rates
 *   (both or neither) and its conversion fee (percent of the amount on its
 *   side + an optional fixed fee in its currency); settings are checked,
 *   audited and isolated per account;
 * - a conversion uses the settings of the card (when one side is a card),
 *   else the source, else the destination: its own rate, else the saved rate
 *   in effect on the date, else none (a rate is asked for, never assumed);
 *   the fee is paid by the settings wallet, in its currency, and booked under
 *   «رسوم التحويل»;
 * - a rate or fee chosen for the operation replaces the settings' (a typed
 *   rate, a saved rate, a fee entered, or no fee), and what the user reviewed
 *   must still be what applies;
 * - the transfer keeps the rate and the fee rule it applied: changing the
 *   settings never changes it, and editing its amount works the fee out with
 *   its own recorded rule;
 * - transfers within one currency and imported history never use them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let egp: number;
let usd: number;
let food: number;

const created = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
};
const ok = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
};
const rule = (res: { status: number; body: any }) => ({ status: res.status, rule: res.body?.error?.rule ?? res.body?.error?.code });
const fields = (res: { body: any }) => Object.keys(res.body?.error?.fields ?? {});

const USD_EGP = { baseCurrency: 'USD', quoteCurrency: 'EGP' };
const settle = (walletId: number, ...settings: Record<string, unknown>[]) => ctx.put(`/api/wallets/${walletId}/conversion-settings`, { settings: settings.map((s) => ({ ...USD_EGP, ...s })) });
const transfer = (body: Record<string, unknown>) => ctx.post('/api/transfers', { date: '2026-09-10', fromWalletId: egp, toWalletId: usd, ...body });
const savedRate = (extra: Record<string, unknown> = {}) =>
  created(ctx.post('/api/exchange-rates', { ...USD_EGP, effectiveDate: '2026-09-01', buyRate: '48.40', sellRate: '48.60', midRate: '48.50', ...extra }));
const feeExpenses = async () =>
  (await ctx.rawDb.query<{ wallet_id: number; amount: string; transfer_id: number }>('SELECT wallet_id, amount::text, transfer_id FROM expense_transactions WHERE transfer_id IS NOT NULL ORDER BY id')).rows;

beforeEach(async () => {
  ctx = await createTestContext();
  egp = await createWallet(ctx, 'البنك', '100000.00', '2026-01-01');
  usd = (await created(ctx.post('/api/wallets', { name: 'دولار', type: 'bank', openingBalance: '1000.00', openingDate: '2026-01-01', currency: 'USD' }))).id;
  food = await idOf(ctx, 'expense_categories', 'أكل');
});
afterEach(() => ctx.close());

// ======================================================================= settings

describe('a wallet’s own conversion settings', () => {
  it('rates (both or neither, buy ≤ sell) and a fee (percent + fixed), for a pair with the wallet’s currency', async () => {
    const saved = await ok(settle(egp, { buyRate: '48.9', sellRate: '49.1', feePercent: '1.25', feeFixed: '5' }));
    expect(saved).toEqual([expect.objectContaining({ walletId: egp, ...USD_EGP, buyRate: '48.9', sellRate: '49.1', feePercent: '1.25', feeFixed: '5.00' })]);
    expect((await ctx.get('/api/conversion-settings')).body.data).toEqual(saved);

    // A fee alone (the saved rates apply), or rates alone.
    expect(await ok(settle(usd, { feeFixed: '1' }))).toEqual([expect.objectContaining({ buyRate: null, sellRate: null, feePercent: '0', feeFixed: '1.00' })]);
    expect(await ok(settle(usd, { buyRate: '48', sellRate: '49' }))).toEqual([expect.objectContaining({ buyRate: '48', sellRate: '49', feePercent: '0', feeFixed: '0.00' })]);

    for (const bad of [{ buyRate: '48' }, { buyRate: '50', sellRate: '49' }, { feePercent: '100' }, { feePercent: '-1' }, { feePercent: '1.23456' }, { feeFixed: '-2' }]) {
      const res = await settle(egp, bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    // The market's way (USD/EGP), the wallet's own currency, a currency the account can use.
    expect(rule(await settle(egp, { baseCurrency: 'EGP', quoteCurrency: 'USD', feePercent: '1' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(rule(await settle(egp, { baseCurrency: 'EUR', quoteCurrency: 'USD', feePercent: '1' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(rule(await settle(egp, { baseCurrency: 'USD', quoteCurrency: 'EUR', feePercent: '1' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect((await ctx.put(`/api/wallets/${egp}/conversion-settings`, { settings: [{ ...USD_EGP, feePercent: '1' }, { ...USD_EGP, feePercent: '2' }] })).status).toBe(400);
    expect((await ctx.put('/api/wallets/999999/conversion-settings', { settings: [] })).status).toBe(404);

    // Nothing left in an entry (or none sent) removes it.
    expect(await ok(settle(egp, { buyRate: '', sellRate: '', feePercent: '', feeFixed: '' }))).toEqual([]);
    expect(await ok(ctx.put(`/api/wallets/${usd}/conversion-settings`, { settings: [] }))).toEqual([]);
    expect((await ctx.get('/api/conversion-settings')).body.data).toEqual([]);
  });

  it('a change is audited; saving the same values touches nothing', async () => {
    await ok(settle(egp, { feePercent: '1' }));
    await ok(settle(egp, { feePercent: '1' }));
    await ok(settle(egp, { feePercent: '2' }));
    const audit = (await ctx.rawDb.query<{ action: string; old_fee: string; new_fee: string }>(
      `SELECT action, old_data ->> 'fee_percent' AS old_fee, new_data ->> 'fee_percent' AS new_fee FROM audit_log WHERE table_name = 'wallet_conversion_settings' ORDER BY id`,
    )).rows;
    expect(audit).toEqual([{ action: 'UPDATE', old_fee: '1.0000', new_fee: '2.0000' }]);
  });

  it('another account never sees or changes them', async () => {
    await ok(settle(egp, { feePercent: '1' }));
    const b = await ctx.registerUser('conversion.b@example.com', testPhone());
    expect((await ctx.request('GET', '/api/conversion-settings', undefined, b.cookie)).body.data).toEqual([]);
    expect((await ctx.request('PUT', `/api/wallets/${egp}/conversion-settings`, { settings: [] }, b.cookie)).status).toBe(404);
    expect((await ctx.get('/api/conversion-settings')).body.data).toHaveLength(1);
  });
});

// ======================================================================= transfers

describe('a conversion uses the account’s own settings', () => {
  it('the source’s own selling rate and fee: 1% + 5 EGP on 4,900 EGP → 100 USD', async () => {
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5' }));
    await savedRate();
    const t = await created(transfer({ amount: '4900' }));
    expect(t).toMatchObject({ amount: '4900.00', toAmount: '100.00', exchangeRate: '49', rateSide: 'sell', rateWalletId: egp, exchangeRateId: null, feeAmount: '54.00', feePayer: 'source', applyFee: true });
    expect(t.feeRule).toMatchObject({ enabled: true, method: 'percentage', percent: '1', fixedFee: '5.00', payer: 'source' });
    expect(await balanceOf(ctx, egp)).toBe('95046.00');
    expect(await balanceOf(ctx, usd)).toBe('1100.00');
    expect(await feeExpenses()).toEqual([{ wallet_id: egp, amount: '54.00', transfer_id: t.id }]);
  });

  it('dollars to pounds take the buying rate', async () => {
    await ok(settle(usd, { buyRate: '48.75', sellRate: '49' }));
    const t = await created(transfer({ fromWalletId: usd, toWalletId: egp, amount: '100' }));
    expect(t).toMatchObject({ amount: '100.00', toAmount: '4875.00', exchangeRate: '48.75', rateSide: 'buy', rateWalletId: usd, feeAmount: '0.00', applyFee: false });
  });

  it('no own rate: the saved rate in effect on the date, with the wallet’s fee; no rate at all is asked for', async () => {
    await ok(settle(egp, { feePercent: '0.5' }));
    expect(rule(await transfer({ amount: '4860' }))).toEqual({ status: 422, rule: 'EXCHANGE_RATE_REQUIRED' });
    await savedRate({ effectiveDate: '2026-08-01', buyRate: '47.40', sellRate: '47.60' });
    const current = await savedRate();
    await savedRate({ effectiveDate: '2026-10-01', buyRate: '50', sellRate: '51' });
    const t = await created(transfer({ amount: '4860' }));
    expect(t).toMatchObject({ toAmount: '100.00', exchangeRate: '48.6', rateSide: 'sell', exchangeRateId: current.id, rateWalletId: null, feeAmount: '24.30', feePayer: 'source' });
  });

  it('no settings at all: the saved rate and no fee — exactly as before', async () => {
    const r = await savedRate();
    const t = await created(transfer({ amount: '4860' }));
    expect(t).toMatchObject({ toAmount: '100.00', exchangeRate: '48.6', rateSide: 'sell', exchangeRateId: r.id, rateWalletId: null, feeAmount: '0.00', feePayer: null, applyFee: false });
    expect(await feeExpenses()).toEqual([]);
  });

  it('the destination’s settings when the source has none: its fee in its currency, on the amount it receives', async () => {
    await ok(settle(usd, { buyRate: '48.5', sellRate: '50', feePercent: '0.5', feeFixed: '1' }));
    const t = await created(transfer({ amount: '5000' }));
    // 5,000 ÷ 50 = 100 USD; fee 0.50 + 1 = 1.50 USD paid by the dollar wallet.
    expect(t).toMatchObject({ amount: '5000.00', toAmount: '100.00', exchangeRate: '50', rateWalletId: usd, feeAmount: '1.50', feePayer: 'destination' });
    expect(await balanceOf(ctx, egp)).toBe('95000.00');
    expect(await balanceOf(ctx, usd)).toBe('1098.50');
    expect(await feeExpenses()).toEqual([{ wallet_id: usd, amount: '1.50', transfer_id: t.id }]);
    // A fee as large as what arrives can't be borne by it.
    await ok(settle(usd, { buyRate: '48.5', sellRate: '50', feeFixed: '200' }));
    expect(rule(await transfer({ amount: '5000' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
  });

  it('a choice for the operation replaces the settings’: typed or saved rate, a fee entered, or none', async () => {
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '1' }));
    const r = await savedRate();
    // A typed rate keeps the wallet's fee.
    expect(await created(transfer({ amount: '5000', exchangeRate: '50' }))).toMatchObject({ toAmount: '100.00', rateSide: 'custom', rateWalletId: null, feeAmount: '50.00' });
    // A saved rate's side.
    expect(await created(transfer({ amount: '4860', exchangeRateId: r.id, rateSide: 'sell', exchangeRate: '48.6' }))).toMatchObject({ exchangeRateId: r.id, rateWalletId: null, toAmount: '100.00', feeAmount: '48.60' });
    // The wallet's own rate, chosen by name; the other side of it.
    expect(await created(transfer({ amount: '4880', rateWalletId: egp, rateSide: 'buy', exchangeRate: '48.8' }))).toMatchObject({ rateWalletId: egp, rateSide: 'buy', toAmount: '100.00' });
    // A fee entered (in the source's currency), or none.
    expect(await created(transfer({ amount: '4900', conversionFee: '7.25' }))).toMatchObject({ feeAmount: '7.25', feePayer: 'source', feeRule: null });
    expect(await created(transfer({ amount: '4900', applyFee: false }))).toMatchObject({ feeAmount: '0.00', feePayer: null, applyFee: false });
  });

  it('what the user reviewed must still apply: a rate or a fee changed since is refused', async () => {
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '1' }));
    const reviewed = { amount: '4900', rateWalletId: egp, rateSide: 'sell', exchangeRate: '49', expectedFee: '49' };
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49.2', feePercent: '1' }));
    const rate = await transfer(reviewed);
    expect(rule(rate)).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(fields(rate)).toContain('exchangeRate');
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '2' }));
    const fee = await transfer(reviewed);
    expect(rule(fee)).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(fields(fee)).toContain('expectedFee');
    // A wallet's rate must be one of the transfer's two wallets, and have rates.
    const third = await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
    await ok(settle(third, { buyRate: '1', sellRate: '2' }));
    expect(rule(await transfer({ amount: '100', rateWalletId: third }))).toEqual({ status: 422, rule: 'INVALID_REFERENCE' });
    await ok(settle(usd, { feeFixed: '1' }));
    expect(rule(await transfer({ amount: '100', rateWalletId: usd }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(await balanceOf(ctx, egp)).toBe('100000.00');
  });

  it('within one currency the settings are never used, and conversion fields are refused', async () => {
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5' }));
    const cash = await createWallet(ctx, 'محفظة أخرى', '0.00', '2026-01-01');
    const t = await created(transfer({ toWalletId: cash, amount: '1000' }));
    expect(t).toMatchObject({ amount: '1000.00', toAmount: null, exchangeRate: null, rateWalletId: null, feeAmount: '0.00' });
    expect(rule(await transfer({ toWalletId: cash, amount: '1000', rateWalletId: egp }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(await balanceOf(ctx, cash)).toBe('1000.00');
  });
});

// ======================================================================= history

describe('a recorded conversion keeps what it applied', () => {
  it('changing the settings (or removing them) changes no transfer, fee or balance', async () => {
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5' }));
    const t = await created(transfer({ amount: '4900' }));
    await ok(settle(egp, { buyRate: '55', sellRate: '56', feePercent: '3' }));
    expect((await ctx.get(`/api/transfers/${t.id}`)).body.data).toMatchObject({ exchangeRate: '49', toAmount: '100.00', feeAmount: '54.00', feeRule: { percent: '1', fixedFee: '5.00' } });
    await ok(ctx.put(`/api/wallets/${egp}/conversion-settings`, { settings: [] }));
    expect((await ctx.get(`/api/transfers/${t.id}`)).body.data).toMatchObject({ exchangeRate: '49', rateWalletId: egp, feeAmount: '54.00' });
    expect(await balanceOf(ctx, egp)).toBe('95046.00');
    expect(await balanceOf(ctx, usd)).toBe('1100.00');
  });

  it('an edit keeps the recorded rate and works the fee out with its own recorded rule', async () => {
    await ok(settle(egp, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5' }));
    const t = await created(transfer({ amount: '4900' }));
    await ok(settle(egp, { buyRate: '55', sellRate: '56', feePercent: '3' }));
    const notes = await ok(ctx.patch(`/api/transfers/${t.id}`, { notes: 'سفر' }));
    expect(notes).toMatchObject({ exchangeRate: '49', toAmount: '100.00', feeAmount: '54.00', rateWalletId: egp });
    const bigger = await ok(ctx.patch(`/api/transfers/${t.id}`, { amount: '9800' }));
    expect(bigger).toMatchObject({ exchangeRate: '49', toAmount: '200.00', feeAmount: '103.00', rateWalletId: egp, feeRule: { percent: '1', fixedFee: '5.00' } });
    expect(await feeExpenses()).toEqual([{ wallet_id: egp, amount: '103.00', transfer_id: t.id }]);
    expect(await balanceOf(ctx, egp)).toBe('90097.00');
    // Dropping the fee, then a fee entered.
    expect(await ok(ctx.patch(`/api/transfers/${t.id}`, { applyFee: false }))).toMatchObject({ feeAmount: '0.00', applyFee: false });
    expect(await ok(ctx.patch(`/api/transfers/${t.id}`, { conversionFee: '10' }))).toMatchObject({ feeAmount: '10.00', feePayer: 'source', feeRule: null });
    // Turning the settings' fee on again: the current settings (this is a new choice).
    expect(await ok(ctx.patch(`/api/transfers/${t.id}`, { conversionFee: '0' }))).toMatchObject({ feeAmount: '0.00' });
    expect(await ok(ctx.patch(`/api/transfers/${t.id}`, { applyFee: true }))).toMatchObject({ feeAmount: '294.00', feeRule: { percent: '3' } });
    expect(await balanceOf(ctx, usd)).toBe('1200.00');
  });
});

// ======================================================================= cards

describe('a card’s own conversion settings', () => {
  const TODAY = '2026-10-20';
  const usdCard = () =>
    created(ctx.post(`/api/credit-cards?date=${TODAY}`, { name: 'بطاقة دولار', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01', currency: 'USD' }));
  const repay = (id: number, body: Record<string, unknown>) => ctx.post(`/api/credit-cards/${id}/repayments?date=${TODAY}`, { date: '2026-10-15', ...body });
  const figures = async (id: number) => (await ctx.get(`/api/credit-cards/${id}?date=${TODAY}`)).body.data.figures;

  it('paying a dollar card from pounds: the card’s rate and fee come first, the wallet’s otherwise', async () => {
    const c = await usdCard();
    await created(ctx.post(`/api/credit-cards/${c.id}/purchases?date=${TODAY}`, { date: '2026-10-10', amount: '300', categoryId: food, description: 'تذاكر' }));
    await ok(settle(egp, { buyRate: '48', sellRate: '48.5', feePercent: '1' }));
    await ok(settle(c.walletId, { buyRate: '49', sellRate: '49.5', feePercent: '2' }));

    // 100 USD settled at the card's selling rate: 4,950 EGP leave the wallet; the card's 2% (2 USD) is charged on it.
    const paid = await created(repay(c.id, { fromWalletId: egp, amount: '100' }));
    const t = (await ctx.get(`/api/transfers/${paid.transferId}`)).body.data;
    expect(t).toMatchObject({ amount: '4950.00', toAmount: '100.00', exchangeRate: '49.5', rateWalletId: c.walletId, feeAmount: '2.00', feePayer: 'destination' });
    expect(await balanceOf(ctx, egp)).toBe('95050.00');
    expect(await figures(c.id)).toMatchObject({ outstanding: '202.00' });

    // Without the card's settings, the wallet's: its rate and its 1% in pounds.
    await ok(ctx.put(`/api/wallets/${c.walletId}/conversion-settings`, { settings: [] }));
    const second = await created(repay(c.id, { fromWalletId: egp, amount: '100' }));
    expect((await ctx.get(`/api/transfers/${second.transferId}`)).body.data).toMatchObject({ amount: '4850.00', exchangeRate: '48.5', rateWalletId: egp, feeAmount: '48.50', feePayer: 'source' });
    expect(await balanceOf(ctx, egp)).toBe('90151.50');

    // Reversing gives back exactly what left, fee included.
    const res = await ctx.post(`/api/credit-cards/${c.id}/repayments/${paid.transferId}/reverse?date=${TODAY}`, { reason: 'تجربة' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await balanceOf(ctx, egp)).toBe('95101.50');
    expect(res.body.data.figures).toMatchObject({ outstanding: '200.00' });
  });

  it('a payment made without the fee, or with a rate typed for it', async () => {
    const c = await usdCard();
    await created(ctx.post(`/api/credit-cards/${c.id}/purchases?date=${TODAY}`, { date: '2026-10-10', amount: '300', categoryId: food, description: 'تذاكر' }));
    await ok(settle(c.walletId, { buyRate: '49', sellRate: '49.5', feePercent: '2' }));
    const a = await created(repay(c.id, { fromWalletId: egp, amount: '100', applyFee: false }));
    expect((await ctx.get(`/api/transfers/${a.transferId}`)).body.data).toMatchObject({ amount: '4950.00', feeAmount: '0.00' });
    const b = await created(repay(c.id, { fromWalletId: egp, amount: '100', exchangeRate: '50', rateSide: 'custom' }));
    expect((await ctx.get(`/api/transfers/${b.transferId}`)).body.data).toMatchObject({ amount: '5000.00', rateSide: 'custom', rateWalletId: null, feeAmount: '2.00', feePayer: 'destination' });
    expect(await figures(c.id)).toMatchObject({ outstanding: '102.00' });
  });
});
