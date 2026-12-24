/**
 * Several currencies in one account (EGP and USD):
 * - every wallet and card keeps its own currency, balance and records; a
 *   wallet's currency is fixed once it has a record; amounts of different
 *   currencies are never added together;
 * - income and expenses are in their wallet's currency; card purchases,
 *   limits and payments in the card's;
 * - a transfer between two currencies needs a rate (typed, or a side of a
 *   saved rate) — never assumed — and keeps both amounts, the rate and the
 *   pair; editing or adding a saved rate never changes a recorded transfer;
 * - exchange rates are the user's own, kept as a history (audited, isolated
 *   per account, one in use can't be deleted);
 * - reports show each currency on its own by default (the account's), and
 *   one consolidated currency only at rates the request gives, each row
 *   converted (half-up, 2 decimals) — budgets stay in the account's currency;
 * - the features kept in the account's currency (loans, gold, recurring
 *   transfers, installment payments) use only wallets of the right currency;
 * - imports check the currency and the rate of each row;
 * - an account in one currency sees exactly what it saw before, and
 *   migration 0090 changes no balance, amount or record.
 */
import { formatPairRates } from '@pfm/shared';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { TEST_PASSWORD, type TestContext, balanceOf, count, createTestContext, createWallet, idOf, openTestDatabase, testPhone, schemaBefore } from './helpers';

let ctx: TestContext;
let egp: number;
let usd: number;
let food: number;
let fuel: number;
let salary: number;

const created = async (res: Promise<{ status: number; body: any }>) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
};
const usdWallet = (name = 'دولار', openingBalance = '1000.00', extra: Record<string, unknown> = {}) =>
  created(ctx.post('/api/wallets', { name, type: 'cash', openingBalance, openingDate: '2026-01-01', currency: 'USD', ...extra }));

beforeEach(async () => {
  ctx = await createTestContext();
  egp = await createWallet(ctx, 'البنك', '100000.00', '2026-01-01');
  usd = (await usdWallet()).id;
  food = await idOf(ctx, 'expense_categories', 'أكل');
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
});
afterEach(() => ctx.close());

const income = (amount: string, date: string, walletId: number) => ctx.post('/api/income', { date, amount, walletId, incomeSourceId: salary });
const expense = (amount: string, date: string, walletId: number, categoryId = food) => ctx.post('/api/expenses', { date, amount, walletId, categoryId });
const transfer = (body: Record<string, unknown>) => ctx.post('/api/transfers', { date: '2026-09-10', fromWalletId: egp, toWalletId: usd, ...body });
const rule = (res: { status: number; body: any }) => ({ status: res.status, rule: res.body?.error?.rule ?? res.body?.error?.code });
const rateEntry = (extra: Record<string, unknown> = {}) =>
  created(ctx.post('/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2026-09-01', buyRate: '48.40', sellRate: '48.60', midRate: '48.50', notes: 'البنك الأهلي', ...extra }));

// ======================================================================= wallets

describe('wallets keep their own currency', () => {
  it('a wallet is in the account’s currency unless another supported one is chosen', async () => {
    expect((await ctx.get('/api/currencies')).body.data).toEqual({ account: 'EGP', available: ['EGP', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'QAR'], inUse: ['EGP', 'USD'] });
    expect((await ctx.get(`/api/wallets/${egp}`)).body.data.currency).toBe('EGP');
    expect((await ctx.get(`/api/wallets/${usd}`)).body.data).toMatchObject({ currency: 'USD', openingBalance: '1000.00' });
    // A code is upper-cased; one the account can't use is refused.
    expect((await ctx.post('/api/wallets', { name: 'دولار 2', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'usd' })).body.data.currency).toBe('USD');
    expect(rule(await ctx.post('/api/wallets', { name: 'ين', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'JPY' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect((await ctx.post('/api/wallets', { name: 'خطأ', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'US' })).status).toBe(400);
  });

  it('its currency can change only while it has no record — the service and the database both refuse', async () => {
    const w = (await usdWallet('جديدة', '0.00')).id;
    expect((await ctx.patch(`/api/wallets/${w}`, { currency: 'EGP' })).body.data.currency).toBe('EGP');
    expect((await ctx.patch(`/api/wallets/${w}`, { currency: 'USD' })).body.data.currency).toBe('USD');
    expect((await expense('5', '2026-09-01', w)).status).toBe(201);
    const res = await ctx.patch(`/api/wallets/${w}`, { currency: 'EGP' });
    expect(rule(res)).toEqual({ status: 422, rule: 'INVALID_STATE' });
    expect(res.body.error.fields).toHaveProperty('currency');
    await expect(ctx.rawDb.query(`UPDATE wallets SET currency = 'EGP' WHERE id = $1`, [w])).rejects.toThrow(/currency cannot change/);
    expect((await ctx.get(`/api/wallets/${w}`)).body.data).toMatchObject({ currency: 'USD' });
    expect(await balanceOf(ctx, w)).toBe('-5.00');
  });

  it('income and expenses are in their wallet’s currency; lists total each currency on its own', async () => {
    await created(income('10000', '2026-09-01', egp));
    await created(income('500', '2026-09-02', usd));
    await created(expense('2000', '2026-09-05', egp));
    const coffee = await created(expense('30.50', '2026-09-06', usd));
    expect(coffee).toMatchObject({ amount: '30.50', currency: 'USD' });
    expect(await balanceOf(ctx, egp)).toBe('108000.00');
    expect(await balanceOf(ctx, usd)).toBe('1469.50');

    const list = (await ctx.get('/api/expenses?year=2026&month=9')).body.data;
    expect(list.total).toBe(2);
    expect(list.totals).toEqual([
      { currency: 'EGP', amount: '2000.00', count: 1 },
      { currency: 'USD', amount: '30.50', count: 1 },
    ]);
    expect(list.totalAmount).toBe('2000.00');
    expect(list.items.map((i: { amount: string; currency: string }) => [i.amount, i.currency]).sort()).toEqual([
      ['2000.00', 'EGP'],
      ['30.50', 'USD'],
    ]);
    const inc = (await ctx.get('/api/income?year=2026&month=9')).body.data;
    expect(inc.totals).toEqual([
      { currency: 'EGP', amount: '10000.00', count: 1 },
      { currency: 'USD', amount: '500.00', count: 1 },
    ]);
    // An edit keeps the record in its currency: it can move to another wallet of that currency only.
    const egp2 = await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
    expect(rule(await ctx.patch(`/api/expenses/${coffee.id}`, { walletId: egp2 }))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
    expect((await ctx.patch(`/api/expenses/${coffee.id}`, { amount: '31' })).body.data).toMatchObject({ amount: '31.00', currency: 'USD' });
  });

  it('income, expense and transfer lists filter by currency; a conversion is under both of its currencies', async () => {
    await created(income('10000', '2026-09-01', egp));
    await created(income('500', '2026-09-02', usd));
    await created(expense('2000', '2026-09-05', egp));
    await created(expense('30.50', '2026-09-06', usd));
    const egp2 = await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
    await created(transfer({ amount: '1500', toWalletId: egp2 }));
    await created(transfer({ amount: '4850', exchangeRate: '48.50' }));

    const usdExpenses = (await ctx.get('/api/expenses?year=2026&month=9&currency=usd')).body.data;
    expect(usdExpenses.items.map((i: { amount: string; currency: string }) => [i.amount, i.currency])).toEqual([['30.50', 'USD']]);
    expect(usdExpenses.totals).toEqual([{ currency: 'USD', amount: '30.50', count: 1 }]);
    const egpIncome = (await ctx.get('/api/income?year=2026&month=9&currency=EGP')).body.data;
    expect(egpIncome.totals).toEqual([{ currency: 'EGP', amount: '10000.00', count: 1 }]);
    // Within EGP: both transfers; in USD: only the conversion (totalled in its source's currency).
    expect((await ctx.get('/api/transfers?year=2026&month=9&currency=EGP')).body.data.total).toBe(2);
    const usdTransfers = (await ctx.get('/api/transfers?year=2026&month=9&currency=USD')).body.data;
    expect(usdTransfers.items.map((t: { fromCurrency: string; toCurrency: string }) => [t.fromCurrency, t.toCurrency])).toEqual([['EGP', 'USD']]);
    // With the wallet filter too; a currency nobody uses lists nothing; a malformed code is refused.
    expect((await ctx.get(`/api/expenses?year=2026&month=9&currency=EGP&walletId=${usd}`)).body.data.total).toBe(0);
    expect((await ctx.get('/api/expenses?year=2026&month=9&currency=EUR')).body.data.total).toBe(0);
    expect((await ctx.get('/api/expenses?year=2026&month=9&currency=US')).status).toBe(400);
    // Balances stay each in their own currency.
    expect(await balanceOf(ctx, egp)).toBe('101650.00');
    expect(await balanceOf(ctx, usd)).toBe('1569.50');
  });
});

// ======================================================================= transfers

describe('transfers', () => {
  it('within one currency: exactly as before; conversion fields are refused', async () => {
    const egp2 = await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
    const t = await created(transfer({ amount: '1500', toWalletId: egp2 }));
    expect(t).toMatchObject({ amount: '1500.00', fromCurrency: 'EGP', toCurrency: 'EGP', toAmount: null, exchangeRate: null, rateBase: null, rateQuote: null, rateSide: null, exchangeRateId: null });
    expect(await balanceOf(ctx, egp)).toBe('98500.00');
    expect(await balanceOf(ctx, egp2)).toBe('1500.00');
    expect(rule(await transfer({ amount: '10', toWalletId: egp2, exchangeRate: '48.5' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(rule(await transfer({ amount: '10', toWalletId: egp2, toAmount: '10' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(await count(ctx, 'wallet_transfers')).toBe(1);
  });

  it('between two currencies: the rate is required, never assumed', async () => {
    const res = await transfer({ amount: '4850' });
    expect(rule(res)).toEqual({ status: 422, rule: 'EXCHANGE_RATE_REQUIRED' });
    expect(res.body.error.message).toContain('1 USD = ? EGP');
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
    expect(await balanceOf(ctx, egp)).toBe('100000.00');
    expect(await balanceOf(ctx, usd)).toBe('1000.00');
  });

  it('a typed rate: the source loses its amount, the destination gains the converted one; both sides are one transfer', async () => {
    const t = await created(transfer({ amount: '4850', exchangeRate: '48.50' }));
    expect(t).toMatchObject({ amount: '4850.00', fromCurrency: 'EGP', toCurrency: 'USD', toAmount: '100.00', exchangeRate: '48.5', rateBase: 'USD', rateQuote: 'EGP', rateSide: 'custom', exchangeRateId: null, feeAmount: '0.00', applyFee: false });
    expect(await balanceOf(ctx, egp)).toBe('95150.00');
    expect(await balanceOf(ctx, usd)).toBe('1100.00');
    expect(await count(ctx, 'wallet_transfers')).toBe(1);
    // The other way: USD → EGP multiplies.
    const back = await created(transfer({ amount: '10', fromWalletId: usd, toWalletId: egp, exchangeRate: '48.4' }));
    expect(back).toMatchObject({ amount: '10.00', toAmount: '484.00', rateBase: 'USD', rateQuote: 'EGP' });
    // Each wallet's statement shows the other side and the rate.
    const st = (await ctx.get(`/api/wallets/${usd}/statement?year=2026&month=9`)).body.data;
    const line = st.statement.entries.find((l: { kind: string; sourceId: number }) => l.kind === 'transfer_in' && l.sourceId === t.id);
    expect(line).toMatchObject({ amount: '100.00', conversion: { amount: '4850.00', currency: 'EGP', rate: '48.5', rateBase: 'USD', rateQuote: 'EGP' } });
    // Transfer totals are per source currency.
    const list = (await ctx.get('/api/transfers?year=2026&month=9')).body.data;
    expect(list.totals).toEqual([
      { currency: 'EGP', amount: '4850.00', count: 1 },
      { currency: 'USD', amount: '10.00', count: 1 },
    ]);
  });

  it('a received amount given with the rate must agree with it (half-up, 2 decimals)', async () => {
    // 1,000 ÷ 48.5 = 20.6185… → 20.62
    expect((await created(transfer({ amount: '1000', exchangeRate: '48.5', toAmount: '20.62' }))).toAmount).toBe('20.62');
    const res = await transfer({ amount: '1000', exchangeRate: '48.5', toAmount: '20.60' });
    expect(rule(res)).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect(res.body.error.fields).toHaveProperty('toAmount');
    // Too small to convert to a cent.
    expect(rule(await transfer({ amount: '0.10', exchangeRate: '48.5' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
  });

  it('a saved rate: the side used must be its value; correcting the rate later never changes the transfer', async () => {
    const r = await rateEntry();
    expect(r).toMatchObject({ baseCurrency: 'USD', quoteCurrency: 'EGP', buyRate: '48.4', sellRate: '48.6', midRate: '48.5', usageCount: 0 });
    // Buying dollars: the bank's selling rate.
    const t = await created(transfer({ amount: '4860', exchangeRateId: r.id, rateSide: 'sell', exchangeRate: '48.60' }));
    expect(t).toMatchObject({ toAmount: '100.00', exchangeRate: '48.6', rateSide: 'sell', exchangeRateId: r.id });
    expect(rule(await transfer({ amount: '4860', exchangeRateId: r.id, rateSide: 'sell', exchangeRate: '48.5' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    // A saved rate of another pair is refused.
    expect(rule(await transfer({ amount: '4860', exchangeRateId: 999999, rateSide: 'sell', exchangeRate: '48.6' }))).toEqual({ status: 422, rule: 'INVALID_REFERENCE' });

    // The rate is corrected afterwards: the transfer keeps what it recorded, and so do the balances.
    expect((await ctx.patch(`/api/exchange-rates/${r.id}`, { sellRate: '49' })).body.data).toMatchObject({ sellRate: '49', usageCount: 1 });
    expect((await ctx.get(`/api/transfers/${t.id}`)).body.data).toMatchObject({ amount: '4860.00', toAmount: '100.00', exchangeRate: '48.6', exchangeRateId: r.id });
    expect(await balanceOf(ctx, usd)).toBe('1100.00');
    // Editing the transfer: its notes keep everything; its amount is converted at the recorded rate, not the corrected one.
    expect((await ctx.patch(`/api/transfers/${t.id}`, { notes: 'تحويل للسفر' })).body.data).toMatchObject({ amount: '4860.00', toAmount: '100.00', exchangeRate: '48.6' });
    expect((await ctx.patch(`/api/transfers/${t.id}`, { amount: '9720' })).body.data).toMatchObject({ amount: '9720.00', toAmount: '200.00', exchangeRate: '48.6', exchangeRateId: r.id });
    expect(await balanceOf(ctx, usd)).toBe('1200.00');
    expect(await balanceOf(ctx, egp)).toBe('90280.00');
    // A new rate is taken only when given.
    expect((await ctx.patch(`/api/transfers/${t.id}`, { exchangeRate: '48' })).body.data).toMatchObject({ amount: '9720.00', toAmount: '202.50', exchangeRate: '48', rateSide: 'custom', exchangeRateId: null });
    // Back to one currency: the conversion is gone, the fee rule applies again.
    const egp2 = await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
    expect((await ctx.patch(`/api/transfers/${t.id}`, { toWalletId: egp2 })).body.data).toMatchObject({ toCurrency: 'EGP', toAmount: null, exchangeRate: null, rateSide: null });
    expect(await balanceOf(ctx, egp2)).toBe('9720.00');
    expect(await balanceOf(ctx, usd)).toBe('1000.00');
  });

  it('a conversion fee is in the source’s currency, an expense under «رسوم التحويل»; the wallet fee rule is not applied', async () => {
    await ctx.patch(`/api/wallets/${egp}`, { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '5' });
    const t = await created(transfer({ amount: '4850', exchangeRate: '48.5', conversionFee: '25' }));
    // apply_fee records that this transfer has a fee: the one entered with it, not the wallet's rule.
    expect(t).toMatchObject({ toAmount: '100.00', feeAmount: '25.00', feePayer: 'source', feeRule: null, applyFee: true });
    expect(await balanceOf(ctx, egp)).toBe('95125.00');
    expect(await balanceOf(ctx, usd)).toBe('1100.00');
    const fees = (await ctx.db.query<{ amount: string; wallet_id: number; name: string }>(
      `SELECT e.amount::text, e.wallet_id, c.name FROM expense_transactions e JOIN expense_categories c ON c.id = e.category_id WHERE e.transfer_id = $1`,
      [t.id],
    )).rows;
    expect(fees).toEqual([{ amount: '25.00', wallet_id: egp, name: 'رسوم التحويل' }]);
    // Deleting the transfer takes its fee with it.
    expect((await ctx.del(`/api/transfers/${t.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, egp)).toBe('100000.00');
    expect(await balanceOf(ctx, usd)).toBe('1000.00');
  });
});

// ======================================================================= exchange rates

describe('exchange rates: the user’s own, kept as a history', () => {
  it('pairs are written the market’s way; buy ≤ sell; two different supported currencies', async () => {
    expect(rule(await ctx.post('/api/exchange-rates', { baseCurrency: 'EGP', quoteCurrency: 'USD', effectiveDate: '2026-09-01', buyRate: '0.02', sellRate: '0.021' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect((await ctx.post('/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2026-09-01', buyRate: '49', sellRate: '48' })).status).toBe(400);
    expect((await ctx.post('/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'USD', effectiveDate: '2026-09-01', buyRate: '1', sellRate: '1' })).status).toBe(400);
    expect(rule(await ctx.post('/api/exchange-rates', { baseCurrency: 'JPY', quoteCurrency: 'EGP', effectiveDate: '2026-09-01', buyRate: '52', sellRate: '53' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    expect((await ctx.post('/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2026-09-01', buyRate: '48.1234567', sellRate: '49' })).status).toBe(400);
  });

  it('every entry stays in the history; a correction is audited; one a transfer applied can’t be deleted', async () => {
    const sept = await rateEntry();
    const oct = await rateEntry({ effectiveDate: '2026-10-01', buyRate: '49.10', sellRate: '49.30', midRate: null });
    expect((await ctx.get('/api/exchange-rates')).body.data.map((e: { id: number; effectiveDate: string }) => [e.id, e.effectiveDate])).toEqual([
      [oct.id, '2026-10-01'],
      [sept.id, '2026-09-01'],
    ]);
    expect(oct.midRate).toBeNull();

    await ctx.patch(`/api/exchange-rates/${sept.id}`, { buyRate: '48.45', notes: 'تصحيح' });
    const audit = (await ctx.rawDb.query<{ action: string; old_buy: string; new_buy: string }>(
      `SELECT action, old_data ->> 'buy_rate' AS old_buy, new_data ->> 'buy_rate' AS new_buy FROM audit_log WHERE table_name = 'exchange_rates' AND row_id = $1`,
      [sept.id],
    )).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'UPDATE' });
    expect(Number(audit[0]!.old_buy)).toBe(48.4);
    expect(Number(audit[0]!.new_buy)).toBe(48.45);
    // A correction can't make buy > sell.
    expect(rule(await ctx.patch(`/api/exchange-rates/${sept.id}`, { buyRate: '50' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });

    await created(transfer({ amount: '4860', exchangeRateId: sept.id, rateSide: 'sell', exchangeRate: '48.6' }));
    expect(rule(await ctx.del(`/api/exchange-rates/${sept.id}`))).toEqual({ status: 422, rule: 'IN_USE' });
    expect((await ctx.del(`/api/exchange-rates/${oct.id}`)).status).toBe(204);
    expect((await ctx.get('/api/exchange-rates')).body.data.map((e: { id: number; usageCount: number }) => [e.id, e.usageCount])).toEqual([[sept.id, 1]]);
  });

  it('another account never sees or changes them', async () => {
    const r = await rateEntry();
    const b = await ctx.registerUser('rates.b@example.com', testPhone());
    expect((await ctx.request('GET', '/api/exchange-rates', undefined, b.cookie)).body.data).toEqual([]);
    expect((await ctx.request('PATCH', `/api/exchange-rates/${r.id}`, { buyRate: '1' }, b.cookie)).status).toBe(404);
    expect((await ctx.request('DELETE', `/api/exchange-rates/${r.id}`, undefined, b.cookie)).status).toBe(404);
    // Nor applies them to its own transfers.
    const bEgp = (await ctx.request('POST', '/api/wallets', { name: 'ب', type: 'cash', openingBalance: '10000', openingDate: '2026-01-01' }, b.cookie)).body.data.id;
    const bUsd = (await ctx.request('POST', '/api/wallets', { name: 'ب$', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'USD' }, b.cookie)).body.data.id;
    const res = await ctx.request('POST', '/api/transfers', { date: '2026-09-10', amount: '4860', fromWalletId: bEgp, toWalletId: bUsd, exchangeRateId: r.id, rateSide: 'sell', exchangeRate: '48.6' }, b.cookie);
    expect(res.status).toBe(422);
    expect((await ctx.get('/api/exchange-rates')).body.data[0]).toMatchObject({ id: r.id, buyRate: '48.4', usageCount: 0 });
  });
});

// ======================================================================= credit cards

const TODAY = '2026-10-20';
const usdCard = (extra: Record<string, unknown> = {}) =>
  created(ctx.post(`/api/credit-cards?date=${TODAY}`, { name: 'بطاقة دولار', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01', currency: 'USD', ...extra }));
const cardOf = async (id: number) => (await ctx.get(`/api/credit-cards/${id}?date=${TODAY}`)).body.data;
const buy = (id: number, amount: string, date = '2026-10-10') => ctx.post(`/api/credit-cards/${id}/purchases?date=${TODAY}`, { date, amount, categoryId: food, description: 'اشتراك' });
const repay = (id: number, body: Record<string, unknown>) => ctx.post(`/api/credit-cards/${id}/repayments?date=${TODAY}`, { date: '2026-10-15', ...body });

describe('credit cards in their own currency', () => {
  it('limit, purchases, payments and available credit are all in the card’s currency', async () => {
    const c = await usdCard();
    expect(c).toMatchObject({ currency: 'USD', creditLimit: '1000.00' });
    expect((await ctx.get(`/api/wallets/${c.walletId}`)).body.data.currency).toBe('USD');
    await created(buy(c.id, '200'));
    expect((await cardOf(c.id)).figures).toMatchObject({ outstanding: '200.00', available: '800.00' });
    // The card's limit is in dollars: 900 more is too much.
    expect(rule(await buy(c.id, '900'))).toEqual({ status: 422, rule: 'INVALID_INPUT' });

    // Paying from a dollar wallet: no conversion.
    const same = (await created(repay(c.id, { fromWalletId: usd, amount: '50' }))).transferId;
    expect(await balanceOf(ctx, usd)).toBe('950.00');
    expect(rule(await repay(c.id, { fromWalletId: usd, amount: '10', sourceAmount: '10' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });

    // Paying from a pound wallet: the rate is required…
    expect(rule(await repay(c.id, { fromWalletId: egp, amount: '100' }))).toEqual({ status: 422, rule: 'EXCHANGE_RATE_REQUIRED' });
    // …and what leaves the wallet must agree with it.
    expect(rule(await repay(c.id, { fromWalletId: egp, amount: '100', exchangeRate: '48.5', sourceAmount: '4852' }))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
    const converted = (await created(repay(c.id, { fromWalletId: egp, amount: '100', exchangeRate: '48.5' }))).transferId;
    expect(await balanceOf(ctx, egp)).toBe('95150.00');
    const after = await cardOf(c.id);
    expect(after.figures).toMatchObject({ outstanding: '50.00', available: '950.00' });
    const credits = new Map(after.credits.map((x: { sourceId: number }) => [x.sourceId, x]));
    expect(credits.get(same)).toMatchObject({ amount: '50.00', conversion: null });
    expect(credits.get(converted)).toMatchObject({ amount: '100.00', conversion: { amount: '4850.00', currency: 'EGP', rate: '48.5', rateBase: 'USD', rateQuote: 'EGP' } });
  });

  it('reversing a payment from another currency gives the wallet back exactly what left it; the history keeps both sides', async () => {
    const c = await usdCard();
    await created(buy(c.id, '200'));
    const t = (await created(repay(c.id, { fromWalletId: egp, amount: '100', exchangeRate: '48.5', conversionFee: '15' }))).transferId;
    expect(await balanceOf(ctx, egp)).toBe('95135.00');
    const res = await ctx.post(`/api/credit-cards/${c.id}/repayments/${t}/reverse?date=${TODAY}`, { reason: 'سُجّل بالخطأ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.figures).toMatchObject({ outstanding: '200.00', available: '800.00' });
    expect(await balanceOf(ctx, egp)).toBe('100000.00');
    expect(res.body.data.reversedPayments).toEqual([
      expect.objectContaining({ transferId: t, amount: '100.00', feeAmount: '15.00', reason: 'سُجّل بالخطأ', conversion: { amount: '4850.00', currency: 'EGP', rate: '48.5', rateBase: 'USD', rateQuote: 'EGP' } }),
    ]);
  });

  it('cards of different currencies are totalled apart; a card’s currency is fixed once it has a record', async () => {
    const d = await usdCard();
    const e = await created(ctx.post(`/api/credit-cards?date=${TODAY}`, { name: 'بطاقة جنيه', creditLimit: '30000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }));
    expect(e.currency).toBe('EGP');
    await created(buy(d.id, '300'));
    await created(buy(e.id, '5000'));
    const o = (await ctx.get(`/api/credit-cards?date=${TODAY}`)).body.data;
    expect(o.totalsByCurrency.map((x: { currency: string; limit: string; outstanding: string; available: string; cards: number }) => [x.currency, x.limit, x.outstanding, x.available, x.cards])).toEqual([
      ['EGP', '30000.00', '5000.00', '25000.00', 1],
      ['USD', '1000.00', '300.00', '700.00', 1],
    ]);
    expect(o.totals).toMatchObject({ limit: '30000.00', outstanding: '5000.00' });

    const settings = { name: 'بطاقة دولار', creditLimit: '1000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' };
    expect(rule(await ctx.put(`/api/credit-cards/${d.id}?date=${TODAY}`, { ...settings, currency: 'EGP' }))).toEqual({ status: 422, rule: 'INVALID_STATE' });
    expect((await ctx.put(`/api/credit-cards/${d.id}?date=${TODAY}`, { ...settings, creditLimit: '1500', currency: 'USD' })).body.data).toMatchObject({ currency: 'USD', creditLimit: '1500.00' });
    // The card's wallet changes only with its card.
    expect(rule(await ctx.patch(`/api/wallets/${d.walletId}`, { currency: 'EGP' }))).toEqual({ status: 422, rule: 'LINKED_RECORD' });
    // A card with no record yet can still change.
    const f = await usdCard({ name: 'بطاقة فارغة' });
    expect((await ctx.put(`/api/credit-cards/${f.id}?date=${TODAY}`, { ...settings, name: 'بطاقة فارغة', currency: 'EGP' })).body.data.currency).toBe('EGP');
  });

  it('installment plans are in the card’s currency and are paid from a wallet of that currency', async () => {
    const c = await usdCard();
    const plan = (
      await created(
        ctx.post(`/api/credit-cards/${c.id}/installments?date=2026-10-15`, { description: 'لابتوب', amount: '600', date: '2026-10-10', categoryId: food, count: 3, firstDueDate: '2026-11-10', method: 'interest_free' }),
      )
    ).plan;
    expect(plan.currency).toBe('USD');
    const pay = (fromWalletId: number) => ctx.post(`/api/credit-cards/installments/${plan.id}/pay?date=${TODAY}`, { fromWalletId, date: TODAY, amount: '200' });
    expect(rule(await pay(egp))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
    expect(await balanceOf(ctx, egp)).toBe('100000.00');
    expect((await pay(usd)).status).toBe(201);
    expect(await balanceOf(ctx, usd)).toBe('800.00');
    // Totals per currency: the account's first (nothing in pounds here), never added together.
    const totals = (await ctx.get(`/api/credit-cards/installments?date=${TODAY}`)).body.data.totalsByCurrency;
    expect(totals.map((x: { currency: string; remaining: string; activePlans: number }) => [x.currency, x.remaining, x.activePlans])).toEqual([
      ['EGP', '0.00', 0],
      ['USD', '400.00', 1],
    ]);
  });
});

// ======================================================================= features in the account's currency

describe('features kept in the account’s currency use only its wallets', () => {
  it('loans, gold and recurring transfers refuse a dollar wallet; income and expense schedules take any wallet', async () => {
    expect(rule(await ctx.post('/api/loans', { date: '2026-09-01', borrowerName: 'أحمد', walletId: usd, principal: '100' }))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
    expect((await ctx.post('/api/loans', { date: '2026-09-01', borrowerName: 'أحمد', walletId: egp, principal: '100' })).status).toBe(201);
    expect(rule(await ctx.post('/api/gold', { date: '2026-09-10', weightGrams: '1', purchasePrice: '100', goldPricePerGram: '100', walletId: usd }))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
    expect(await balanceOf(ctx, usd)).toBe('1000.00');

    // A start in the future (a schedule may not start in the past), whenever the test runs.
    const schedule = { name: 'ادخار', amount: '100', frequency: 'monthly', startDate: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) };
    expect(rule(await ctx.post('/api/recurring-transactions', { ...schedule, kind: 'transfer', walletId: egp, toWalletId: usd }))).toEqual({ status: 422, rule: 'CURRENCY_MISMATCH' });
    const usd2 = (await usdWallet('دولار 2', '0.00')).id;
    expect((await ctx.post('/api/recurring-transactions', { ...schedule, kind: 'transfer', walletId: usd, toWalletId: usd2 })).status).toBe(201);
    const netflix = await created(ctx.post('/api/recurring-transactions', { ...schedule, name: 'Netflix', kind: 'expense', walletId: usd, categoryId: food, amount: '10' }));
    expect(netflix).toMatchObject({ amount: '10.00', currency: 'USD' });
  });
});

// ======================================================================= reports

describe('reports: each currency on its own; consolidated only at a chosen rate', () => {
  beforeEach(async () => {
    await created(income('10000', '2026-09-01', egp));
    await created(expense('2000', '2026-09-05', egp));
    await created(income('500', '2026-09-02', usd));
    await created(expense('100', '2026-09-06', usd));
    await created(expense('10.01', '2026-09-07', usd, fuel));
  });
  const q = (view: { currency?: string; rates?: string } = {}) =>
    `year=2026&month=9${view.currency ? `&currency=${view.currency}` : ''}${view.rates ? `&rates=${encodeURIComponent(view.rates)}` : ''}`;
  const monthly = async (view?: { currency?: string; rates?: string }) => (await ctx.get(`/api/reports/monthly?${q(view)}`)).body.data;
  const AT_48_5 = formatPairRates([{ base: 'USD', quote: 'EGP', rate: '48.5' }]);

  it('default: the account’s currency only — the other currency is never added', async () => {
    const r = await monthly();
    expect(r.summary).toMatchObject({ totalIncome: '10000.00', totalExpenses: '2000.00', net: '8000.00' });
    expect(r.money.totalWalletBalance).toBe('108000.00');
    expect(r.view).toEqual({ currency: 'EGP', rates: null, currencies: ['EGP', 'USD'], account: 'EGP' });
  });

  it('one other currency: only its own amounts; the account-currency features are not in it', async () => {
    await created(ctx.post('/api/loans', { date: '2026-09-01', borrowerName: 'أحمد', walletId: egp, principal: '700' }));
    const r = await monthly({ currency: 'USD' });
    expect(r.summary).toMatchObject({ totalIncome: '500.00', totalExpenses: '110.01', net: '389.99' });
    expect(r.money.totalWalletBalance).toBe('1389.99');
    expect(r.loans.outstanding).toBe('0.00');
    expect((await monthly()).loans.outstanding).toBe('700.00');
  });

  it('consolidated: every row converted at the chosen rate (half-up per row), the account features too', async () => {
    await created(ctx.post('/api/loans', { date: '2026-09-01', borrowerName: 'أحمد', walletId: egp, principal: '700' }));
    const inEgp = await monthly({ currency: 'EGP', rates: AT_48_5 });
    // 500 × 48.5 = 24,250; 100 × 48.5 = 4,850; 10.01 × 48.5 = 485.485 → 485.49
    expect(inEgp.summary).toMatchObject({ totalIncome: '34250.00', totalExpenses: '7335.49', net: '26914.51' });
    // 108,000 − 700 (the loan) + 1,389.99 × 48.5 (67,414.515 → 67,414.52)
    expect(inEgp.money.totalWalletBalance).toBe('174714.52');
    expect(inEgp.loans.outstanding).toBe('700.00');
    expect(inEgp.view).toEqual({ currency: 'EGP', rates: [{ base: 'USD', quote: 'EGP', rate: '48.5' }], currencies: ['EGP', 'USD'], account: 'EGP' });

    // Into dollars: 10,000 ÷ 50 = 200; 2,000 ÷ 50 = 40; the loan 700 ÷ 50 = 14.
    const inUsd = await monthly({ currency: 'USD', rates: 'USD/EGP:50' });
    expect(inUsd.summary).toMatchObject({ totalIncome: '700.00', totalExpenses: '150.01', net: '549.99' });
    expect(inUsd.loans.outstanding).toBe('14.00');
  });

  it('a consolidated view without the rate of a currency in use is refused, never assumed', async () => {
    const res = await ctx.get(`/api/reports/monthly?${q({ currency: 'EGP', rates: 'EUR/EGP:52' })}`);
    expect(rule(res)).toEqual({ status: 422, rule: 'EXCHANGE_RATE_REQUIRED' });
    expect(res.body.error.message).toContain('USD/EGP');
    expect((await ctx.get(`/api/reports/monthly?${q({ currency: 'EGP', rates: 'USD/EGP:abc' })}`)).status).toBe(400);
    expect(rule(await ctx.get(`/api/reports/monthly?${q({ currency: 'JPY' })}`))).toEqual({ status: 422, rule: 'INVALID_INPUT' });
  });

  it('the dashboard: the view’s figures, and each currency’s own headline, never converted', async () => {
    const o = (await ctx.get(`/api/dashboard/overview?${q()}`)).body.data;
    expect(o.kpis).toMatchObject({ monthlyIncome: '10000.00', monthlyExpenses: '2000.00', net: '8000.00', totalWalletBalance: '108000.00' });
    expect(o.byCurrency).toEqual([
      expect.objectContaining({ currency: 'EGP', walletBalance: '108000.00', income: '10000.00', expenses: '2000.00', net: '8000.00' }),
      { currency: 'USD', walletBalance: '1389.99', cardDebt: '0.00', income: '500.00', expenses: '110.01', net: '389.99', wallets: 1 }, // no credit card in USD
    ]);
    expect(o.wallets.map((w: { currency: string }) => w.currency)).not.toContain('USD');

    const c = (await ctx.get(`/api/dashboard/overview?${q({ currency: 'EGP', rates: AT_48_5 })}`)).body.data;
    expect(c.kpis).toMatchObject({ monthlyIncome: '34250.00', monthlyExpenses: '7335.49', totalWalletBalance: '175414.52' });
    expect(c.wallets.find((w: { walletId: number }) => w.walletId === usd)).toMatchObject({ balance: '67414.52', currency: 'USD', originalBalance: '1389.99' });
    // The headlines stay each currency's own.
    expect(c.byCurrency).toEqual(o.byCurrency);
  });

  it('annual, financial and summary reports follow the same view', async () => {
    const month = async (view?: { currency?: string; rates?: string }) =>
      (await ctx.get(`/api/reports/annual?year=2026${view?.currency ? `&currency=${view.currency}` : ''}${view?.rates ? `&rates=${encodeURIComponent(view.rates)}` : ''}`)).body.data.months.find(
        (m: { month: number }) => m.month === 9,
      );
    expect(await month()).toMatchObject({ totalIncome: '10000.00', totalExpenses: '2000.00' });
    expect(await month({ currency: 'USD' })).toMatchObject({ totalIncome: '500.00', totalExpenses: '110.01' });
    expect(await month({ currency: 'EGP', rates: AT_48_5 })).toMatchObject({ totalIncome: '34250.00', totalExpenses: '7335.49' });

    for (const [view, incomeTotal, consumption] of [
      [{}, '10000.00', '2000.00'],
      [{ currency: 'USD' }, '500.00', '110.01'],
      [{ currency: 'EGP', rates: AT_48_5 }, '34250.00', '7335.49'],
    ] as const) {
      const f = (await ctx.get(`/api/reports/financial?${q(view)}`)).body.data;
      expect(f.headline.income, JSON.stringify(view)).toBe(incomeTotal);
      expect(f.consumption.total, JSON.stringify(view)).toBe(consumption);
      expect(f.cashFlow.reconciliation.difference, JSON.stringify(view)).toBe('0.00');
    }

    expect((await ctx.get(`/api/expenses/summary?${q({ currency: 'USD' })}`)).body.data.total).toBe('110.01');
    expect((await ctx.get(`/api/income/summary?${q({ currency: 'USD' })}`)).body.data.total).toBe('500.00');
    expect((await ctx.get(`/api/expenses/summary?${q()}`)).body.data.total).toBe('2000.00');
  });

  it('budgets are in the account’s currency: spending in another currency is listed apart, never counted or converted', async () => {
    await ctx.put(`/api/budgets/${food}`, { year: 2026, month: 9, scope: 'default', amount: '3000' });
    const b = (await ctx.get('/api/budgets?year=2026&month=9')).body.data;
    expect(b.lines.find((l: { categoryId: number }) => l.categoryId === food)).toMatchObject({ budget: '3000.00', actual: '2000.00' });
    expect(b.currency).toBe('EGP');
    expect(b.otherCurrencies).toEqual([{ currency: 'USD', amount: '110.01', count: 2 }]);
  });

  it('the CSV names the currency and the rate of a consolidated view', async () => {
    const csv = async (view?: { currency?: string; rates?: string }) => (await ctx.inject({ method: 'GET', url: `/api/reports/monthly/export.csv?${q(view)}` })).body;
    expect(await csv()).toContain('عملة الأرقام,EGP');
    const consolidated = await csv({ currency: 'EGP', rates: AT_48_5 });
    expect(consolidated).toContain('سعر التحويل للعرض الموحد,1 USD = 48.5 EGP');
    expect(consolidated).toContain('34250.00');
  });
});

// ======================================================================= import

const BOM = '﻿';
const csvFile = (lines: string[]) => Buffer.from(BOM + lines.join('\r\n'), 'utf8');
async function prepareImport(lines: string[], fileName: string, dataset: string) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/imports/analyze?fileName=${encodeURIComponent(fileName)}`,
    payload: csvFile(lines),
    headers: { cookie: ctx.user.cookie, 'content-type': 'application/octet-stream' },
  });
  expect(res.statusCode, res.body).toBe(200);
  const analysis = res.json().data;
  const sheet = analysis.sheets[0];
  const { suggestMapping } = await import('@pfm/shared');
  return { analysis, sheet, body: { dataset, mapping: suggestMapping(dataset as never, sheet.headers), rows: sheet.rows, options: { duplicates: 'skip', createMissing: false, mode: 'partial' } } };
}

describe('import and export', () => {
  it('a transfer between two currencies needs its rate, and a received amount must agree with it', async () => {
    await createWallet(ctx, 'خزنة', '0.00', '2026-01-01');
    // The wallet's own conversion settings never apply to imported history: only the rate (and fee) the file gives.
    expect((await ctx.put(`/api/wallets/${egp}/conversion-settings`, { settings: [{ baseCurrency: 'USD', quoteCurrency: 'EGP', buyRate: '40', sellRate: '41', feePercent: '2' }] })).status).toBe(200);
    const p = await prepareImport(
      [
        'التاريخ,المبلغ,من محفظة,إلى محفظة,سعر الصرف,المبلغ المستلم',
        '2026-09-05,4850,البنك,دولار,48.5,',
        '2026-09-06,1000,البنك,دولار,,',
        '2026-09-07,1000,البنك,دولار,48.5,20.60',
        '2026-09-08,500,البنك,خزنة,48.5,',
        '2026-09-09,700,البنك,خزنة,,',
      ],
      'transfers.csv',
      'transfers',
    );
    expect(p.body.mapping).toMatchObject({ exchangeRate: 4, toAmount: 5 });
    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview).toMatchObject({ total: 5, errors: 3, toImport: 2 });
    const errors = preview.rows.filter((r: { status: string }) => r.status === 'error').map((r: { messages: { field: string }[] }) => r.messages.map((m) => m.field));
    expect(errors).toEqual([expect.arrayContaining(['exchangeRate']), expect.arrayContaining(['toAmount']), expect.arrayContaining(['exchangeRate'])]);

    const res = await ctx.post('/api/imports', { ...p.body, file: p.analysis.file, sheetName: p.sheet.name });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ imported: 2 });
    const rows = (await ctx.rawDb.query<Record<string, unknown>>('SELECT amount::text, to_amount::text, exchange_rate::numeric::text AS rate, rate_side FROM wallet_transfers ORDER BY date')).rows;
    expect(rows).toEqual([
      { amount: '4850.00', to_amount: '100.00', rate: '48.500000', rate_side: 'custom' },
      { amount: '700.00', to_amount: null, rate: null, rate_side: null },
    ]);
    expect(await balanceOf(ctx, usd)).toBe('1100.00');
    expect((await ctx.rawDb.query('SELECT fee_amount::text AS fee, rate_wallet_id FROM wallet_transfers WHERE to_amount IS NOT NULL')).rows).toEqual([{ fee: '0.00', rate_wallet_id: null }]);
  });

  it('an amount’s currency column, when given, must be its wallet’s', async () => {
    const p = await prepareImport(['التاريخ,المبلغ,التصنيف,المحفظة,العملة,الوصف', '2026-09-01,10,أكل,دولار,USD,قهوة', '2026-09-02,20,أكل,دولار,EGP,خطأ', '2026-09-03,30,أكل,البنك,,غداء'], 'expenses.csv', 'expenses');
    expect(p.body.mapping).toMatchObject({ currency: 4 });
    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview).toMatchObject({ total: 3, errors: 1, toImport: 2 });
  });

  it('an export of an account in several currencies says which currency each amount is in', async () => {
    await created(expense('12.50', '2026-09-06', usd));
    await created(expense('300', '2026-09-06', egp));
    const res = await ctx.inject({ method: 'GET', url: '/api/exports?format=csv&scope=everything&range=all' });
    expect(res.statusCode).toBe(200);
    const zip = await JSZip.loadAsync(res.rawPayload);
    const lines = (await zip.file('expenses.csv')!.async('string')).trim().split('\r\n');
    expect(lines[0]).toContain('العملة');
    expect(lines.some((l) => l.includes('12.50') && l.includes('USD'))).toBe(true);
    expect(lines.some((l) => l.includes('300.00') && l.includes('EGP'))).toBe(true);
  });
});

// ======================================================================= one currency: as before

describe('an account in one currency', () => {
  it('sees exactly what it saw before: no currency rows, the wallet fee rule, every total in its currency', async () => {
    const solo = await createTestContext();
    try {
      const a = await createWallet(solo, 'البنك', '5000.00', '2026-01-01');
      const b = await createWallet(solo, 'خزنة', '0.00', '2026-01-01');
      const food1 = await idOf(solo, 'expense_categories', 'أكل');
      const salary1 = await idOf(solo, 'income_sources', 'مرتب');
      await solo.patch(`/api/wallets/${a}`, { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '5' });
      const t = (await solo.post('/api/transfers', { date: '2026-09-10', amount: '1000', fromWalletId: a, toWalletId: b })).body.data;
      expect(t).toMatchObject({ amount: '1000.00', feeAmount: '5.00', feePayer: 'source', toAmount: null, exchangeRate: null, fromCurrency: 'EGP', toCurrency: 'EGP' });
      await solo.post('/api/income', { date: '2026-09-01', amount: '1000', walletId: a, incomeSourceId: salary1 });
      await solo.post('/api/expenses', { date: '2026-09-02', amount: '200', walletId: a, categoryId: food1 });
      expect(await balanceOf(solo, a)).toBe('4795.00');
      expect(await balanceOf(solo, b)).toBe('1000.00');

      expect((await solo.get('/api/currencies')).body.data).toEqual({ account: 'EGP', available: ['EGP', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'QAR'], inUse: ['EGP'] });
      const r = (await solo.get('/api/reports/monthly?year=2026&month=9')).body.data;
      expect(r.summary).toMatchObject({ totalIncome: '1000.00', totalExpenses: '205.00' });
      expect(r.view).toEqual({ currency: 'EGP', rates: null, currencies: ['EGP'], account: 'EGP' });
      const o = (await solo.get('/api/dashboard/overview?year=2026&month=9')).body.data;
      expect(o.kpis).toMatchObject({ monthlyIncome: '1000.00', monthlyExpenses: '205.00', totalWalletBalance: '5795.00' });
      expect(o.byCurrency).toHaveLength(1);
      const list = (await solo.get('/api/expenses?year=2026&month=9')).body.data;
      expect(list).toMatchObject({ total: 2, totalAmount: '205.00', totals: [{ currency: 'EGP', amount: '205.00', count: 2 }] });
      const csv = (await solo.inject({ method: 'GET', url: '/api/reports/monthly/export.csv?year=2026&month=9' })).body;
      expect(csv).not.toContain('عملة الأرقام');
      expect((await solo.get('/api/budgets?year=2026&month=9')).body.data.otherCurrencies).toEqual([]);
    } finally {
      await solo.close();
    }
  });
});

// ======================================================================= migration

describe('migrations 0090 and 0091 on existing data', () => {
  it('every existing wallet and card is in its account’s currency; no balance, amount or record changes', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, schemaBefore('0090'));
    // As createTestContext: the Free plan's limits don't apply here.
    await db.query(`UPDATE billing_settings SET free_limits = (SELECT jsonb_object_agg(key, null) FROM jsonb_each(free_limits))`);
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const register = async (email: string) => {
      const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
      return { cookie: String(reg.headers['set-cookie']).split(';')[0]!, id: reg.json().data.user.id as number };
    };
    const call = async (cookie: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const a = await register('m90.a@example.com');
    const bank = (await call(a.cookie, 'POST', '/api/wallets', { name: 'البنك', type: 'bank', openingBalance: '20000', openingDate: '2026-01-01' })).body.data.id;
    const cash = (await call(a.cookie, 'POST', '/api/wallets', { name: 'خزنة', type: 'cash', openingBalance: '500', openingDate: '2026-01-01' })).body.data.id;
    const cats = (await call(a.cookie, 'GET', '/api/categories')).body.data;
    const foodA = cats.find((c: { name: string }) => c.name === 'أكل').id;
    // Recorded as the old schema holds it (the API's expense reads need the new one).
    await db.query(`INSERT INTO expense_transactions (user_id, date, amount, wallet_id, category_id, description) VALUES ($1, '2026-09-02', 1250.75, $2, $3, 'بقالة')`, [a.id, bank, foodA]);
    expect((await call(a.cookie, 'POST', '/api/transfers', { date: '2026-09-03', amount: '3000', fromWalletId: bank, toWalletId: cash })).status).toBe(201);
    // An account kept in another currency (its settings, as before multi-currency).
    const b = await register('m90.b@example.com');
    await db.query(`UPDATE settings SET currency_code = 'SAR' WHERE user_id = $1`, [b.id]);
    const bWallet = (await call(b.cookie, 'POST', '/api/wallets', { name: 'محفظة', type: 'cash', openingBalance: '700', openingDate: '2026-01-01' })).body.data.id;

    const snapshot = async () => ({
      wallets: (await db.query('SELECT id, user_id, name, opening_balance::text FROM wallets ORDER BY id')).rows,
      movements: (await db.query('SELECT kind, source_id, wallet_id, date::text, amount::text FROM wallet_movements ORDER BY kind, source_id, wallet_id')).rows,
      transfers: (await db.query('SELECT id, amount::text, fee_amount::text, from_wallet_id, to_wallet_id FROM wallet_transfers ORDER BY id')).rows,
      expenses: (await db.query('SELECT id, amount::text, wallet_id FROM expense_transactions ORDER BY id')).rows,
    });
    const before = await snapshot();

    // 0091 (each wallet's conversion settings) adds a table and an empty column: nothing existing changes either.
    expect((await runMigrations(db)).applied).toEqual(['0090_multi_currency', '0091_conversion_settings', '0092_mcp', '0093_association_collection_income', '0094_financial_goals', '0095_life_events', '0096_life_event_entry_edits', '0097_market_news_integrity', '0098_price_history', '0099_strategy_lab', '0100_price_reading_time', '0101_investment_decisions', '0102_transaction_tags', '0104_request_ids_and_definer_search_path', '0105_association_twice_a_month', '0106_monitoring', '0107_market_data', '0108_reference_rates', '0109_fundamentals_calendar', '0110_trade_reviews', '0111_dividends_settlement_alerts', '0112_public_avatars', '0113_salary_postponements', '0114_asset_payment_plans', '0115_timeshare_years', '0116_investment_prices_asset_date', '0117_investment_price_request_ids', '0118_gamification_lock_order', '0119_association_half_turns', '0120_freelance_client_delete', '0121_login_known_devices', '0122_security_log_key', '0123_audit_log_integrity', '0124_runtime_role', '0125_mfa', '0126_security_log_key_default', '0127_calendar_tasks', '0128_investment_orders_fees_performance', '0129_insights_net_worth_alerts', '0130_mobile_push_devices', '0131_payment_instruments', '0132_wallet_consolidations', '0133_expense_refunds', '0134_sms_templates', '0135_gold_calculator_karats', '0136_instrument_fees', '0137_reading_seconds', '0138_zakat_extra', '0139_uncle_money', '0140_expense_subcategories', '0141_app_banners', '0142_expense_foreign_currency', '0143_fx_auto_rates', '0144_metal_auto_prices', '0145_stock_auto_prices', '0146_egx_stock_list', '0147_price_source_checks', '0148_ai_usage', '0149_assistant_pro_daily_reminder']);
    expect(await snapshot()).toEqual(before);
    const currencies = (await db.query<{ user_id: number; currency: string; n: number }>('SELECT user_id, currency, count(*)::int AS n FROM wallets WHERE user_id IN ($1, $2) GROUP BY 1, 2 ORDER BY 1', [a.id, b.id])).rows;
    expect(currencies.map((r) => [r.user_id === a.id ? 'a' : 'b', r.currency])).toEqual([
      ['a', 'EGP'],
      ['b', 'SAR'],
    ]);
    expect((await call(a.cookie, 'GET', `/api/wallets/${bank}`)).body.data.balance.balance).toBe('15749.25');
    expect((await call(a.cookie, 'GET', `/api/wallets/${cash}`)).body.data.balance.balance).toBe('3500.00');
    expect((await call(b.cookie, 'GET', `/api/wallets/${bWallet}`)).body.data).toMatchObject({ currency: 'SAR', openingBalance: '700.00' });
    // New wallets default to the account's currency.
    expect((await call(b.cookie, 'POST', '/api/wallets', { name: 'جديدة', type: 'cash', openingBalance: '0', openingDate: '2026-01-01' })).body.data.currency).toBe('SAR');
    expect((await call(b.cookie, 'GET', '/api/currencies')).body.data).toEqual({ account: 'SAR', available: ['SAR', 'EGP', 'USD', 'EUR', 'GBP', 'AED', 'QAR'], inUse: ['SAR'] });
    // The reports of an account in one currency are as before.
    const r = (await call(a.cookie, 'GET', '/api/reports/monthly?year=2026&month=9')).body.data;
    expect(r.summary).toMatchObject({ totalIncome: '0.00', totalExpenses: '1250.75' });
    expect(r.view.currencies).toEqual(['EGP']);
    expect((await db.query('SELECT count(*)::int AS n FROM exchange_rates')).rows[0]).toEqual({ n: 0 });
    await app.close();
  });
});
