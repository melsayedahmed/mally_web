/**
 * EGX stock portfolios end to end: stand-alone tracking never touches
 * wallets, income or expenses; linked funding only when asked for (atomic,
 * once per request id); weighted average cost, realized / unrealized,
 * dividends, fees and taxes; manual prices and valuations (audited);
 * reversals and corrections; validation and isolation between accounts.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'البنك', '100000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const portfolio = async (body: Record<string, unknown> = {}) => {
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة البورصة', initialDate: '2026-01-01', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const asset = async (portfolioId: number, name: string, symbol?: string) => {
  const res = await ctx.post(`/api/investments/portfolios/${portfolioId}/assets`, { name, symbol });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.assetId as number;
};
const record = (portfolioId: number, body: Record<string, unknown>) => ctx.post(`/api/investments/portfolios/${portfolioId}/transactions`, body);
const ok = async (portfolioId: number, body: Record<string, unknown>) => {
  const res = await record(portfolioId, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const detail = async (id: number) => (await ctx.get(`/api/investments/portfolios/${id}`)).body.data;

/** Everything the rest of the system sees: wallet balances and ordinary records. */
async function ledger() {
  return {
    bank: await balanceOf(ctx, bank),
    income: await count(ctx, 'income_transactions'),
    expenses: await count(ctx, 'expense_transactions'),
    transfers: await count(ctx, 'wallet_transfers'),
    movements: (await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM wallet_movements')).rows[0]!.n,
  };
}

describe('stand-alone tracking (default)', () => {
  it('starting capital, purchases, prices, sales and dividends never touch wallets, income or expenses', async () => {
    const before = await ledger();
    const p = await portfolio({ initialCapital: '50000' });
    expect(p.portfolio).toMatchObject({ fundingMode: 'standalone', valuationMode: 'holdings', currency: 'EGP' });
    expect(p.figures).toMatchObject({ contributions: '50000.00', cash: '50000.00', value: '50000.00', totalReturn: '0.00' });

    const comi = await asset(p.portfolio.id, 'البنك التجاري الدولي', 'comi');
    await ok(p.portfolio.id, { type: 'buy', tradeDate: '2026-02-01', assetId: comi, quantity: '500', unitPrice: '80', fees: '40' });
    expect((await ctx.put(`/api/investments/assets/${comi}/price`, { price: '95.5', priceDate: '2026-03-01' })).status).toBe(200);
    await ok(p.portfolio.id, { type: 'sell', tradeDate: '2026-03-05', assetId: comi, quantity: '100', unitPrice: '96', fees: '10' });
    await ok(p.portfolio.id, { type: 'dividend', tradeDate: '2026-04-01', assetId: comi, amount: '400', taxes: '40' });

    expect(await ledger()).toEqual(before);
    const d = await detail(p.portfolio.id);
    expect(d.linkedWallets).toEqual([]);
    expect(d.assets[0].symbol).toBe('COMI');
  });

  it('start with EGP 50,000, later record a value of EGP 70,000 — no buy or sell is invented', async () => {
    const p = await portfolio({ initialCapital: '50000', valuationMode: 'manual' });
    expect(p.figures).toMatchObject({ value: null, valueSource: 'none' });
    const res = await ctx.put(`/api/investments/portfolios/${p.portfolio.id}/valuations`, { valuationDate: '2026-06-30', value: '70000', note: 'كشف حساب الشركة' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.figures).toMatchObject({
      value: '70000.00',
      valueSource: 'manual_valuation',
      valuationDate: '2026-06-30',
      netInvested: '50000.00',
      totalReturn: '20000.00',
      returnPercent: '40.00',
      unrealized: null,
    });
    expect(res.body.data.transactions).toHaveLength(1);
    expect(res.body.data.holdings).toEqual([]);
    expect(res.body.data.performance.at(-1)).toEqual({ date: '2026-06-30', value: '70000.00', netInvested: '50000.00' });
  });

  it('a manual valuation is refused in holdings mode (the two methods are never mixed)', async () => {
    const p = await portfolio({ initialCapital: '1000' });
    const res = await ctx.put(`/api/investments/portfolios/${p.portfolio.id}/valuations`, { valuationDate: '2026-02-01', value: '1200' });
    expect(res.status).toBe(422);
    expect(res.body.error.rule).toBe('INVALID_STATE');
  });
});

describe('trades and figures', () => {
  it('weighted average cost, partial sale, realized and unrealized profit, dividends, fees and taxes', async () => {
    const p = await portfolio({ initialCapital: '50000' });
    const id = p.portfolio.id;
    const a = await asset(id, 'سهم أ', 'AAA');
    await ok(id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '100', unitPrice: '50', fees: '10' });
    await ok(id, { type: 'buy', tradeDate: '2026-02-05', assetId: a, quantity: '200', unitPrice: '65', fees: '20' });
    await ok(id, { type: 'sell', tradeDate: '2026-03-01', assetId: a, quantity: '120', unitPrice: '70', fees: '15', taxes: '8.40' });
    await ok(id, { type: 'dividend', tradeDate: '2026-04-01', assetId: a, amount: '360', taxes: '36' });
    await ok(id, { type: 'fee', tradeDate: '2026-04-02', amount: '25', notes: 'رسوم حفظ مركزي' });
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '72', priceDate: '2026-04-10' });

    const d = await detail(id);
    expect(d.holdings[0]).toMatchObject({ quantity: '180', averageCost: '60.1000', costBasis: '10818.00', marketValue: '12960.00', unrealized: '2142.00', realized: '1164.60', dividends: '324.00' });
    expect(d.holdings[0].price).toMatchObject({ price: '72.0000', date: '2026-04-10', source: 'manual', dataType: 'manual' });
    // cash: 50000 − 5010 − 13020 + 8376.60 + 324 − 25 = 40645.60; value = cash + 12960
    expect(d.figures).toMatchObject({ cash: '40645.60', value: '53605.60', realized: '1164.60', unrealized: '2142.00', dividends: '324.00', totalReturn: '3605.60', returnPercent: '7.21', feesPaid: '70.00', taxesPaid: '44.40' });
    const tx = d.transactions.find((t: { type: string }) => t.type === 'sell');
    expect(tx).toMatchObject({ quantity: '120.0000', unitPrice: '70.0000', grossAmount: '8400.00', fees: '15.00', taxes: '8.40', netAmount: '8376.60', assetName: 'سهم أ' });
  });

  it('selling more than held, or spending cash the portfolio does not have, is refused', async () => {
    const p = await portfolio({ initialCapital: '1000' });
    const id = p.portfolio.id;
    const a = await asset(id, 'سهم أ');
    await ok(id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '10', unitPrice: '50' });
    const oversell = await record(id, { type: 'sell', tradeDate: '2026-01-06', assetId: a, quantity: '11', unitPrice: '50' });
    expect(oversell.status).toBe(422);
    expect(oversell.body.error).toMatchObject({ rule: 'INSUFFICIENT_SHARES', fields: { quantity: expect.stringContaining('10') } });
    // A sale dated before the purchase.
    expect((await record(id, { type: 'sell', tradeDate: '2026-01-04', assetId: a, quantity: '1', unitPrice: '50' })).body.error.rule).toBe('INSUFFICIENT_SHARES');
    const overspend = await record(id, { type: 'buy', tradeDate: '2026-01-07', assetId: a, quantity: '20', unitPrice: '50' });
    expect(overspend.body.error.rule).toBe('INSUFFICIENT_CASH');
    // Funding the purchase with new capital records a visible deposit first.
    const funded = await ok(id, { type: 'buy', tradeDate: '2026-01-07', assetId: a, quantity: '20', unitPrice: '50', fundFromNewCapital: true });
    const types = funded.portfolio.transactions.map((t: { type: string; netAmount: string }) => `${t.type}:${t.netAmount}`);
    expect(types).toEqual(expect.arrayContaining(['deposit:1000.00', 'buy:1000.00']));
    expect(funded.portfolio.figures).toMatchObject({ contributions: '2000.00', cash: '500.00' });
  });

  it('a retried request (same request id) records the transaction once', async () => {
    const p = await portfolio({ initialCapital: '1000' });
    const requestId = randomUUID();
    const first = await record(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-01', amount: '500', requestId });
    const again = await record(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-01', amount: '500', requestId });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.data).toMatchObject({ transactionId: first.body.data.transactionId, created: false });
    expect(again.body.data.portfolio.figures.contributions).toBe('1500.00');
  });

  it('dates in the future and malformed quantities are rejected', async () => {
    const p = await portfolio();
    const a = await asset(p.portfolio.id, 'سهم أ');
    const future = await record(p.portfolio.id, { type: 'deposit', tradeDate: '2099-01-01', amount: '10' });
    expect(future.status).toBe(422);
    const bad = await record(p.portfolio.id, { type: 'buy', tradeDate: '2026-01-01', assetId: a, quantity: '1.23456', unitPrice: '10' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields.quantity).toBeTruthy();
    expect((await ctx.put(`/api/investments/assets/${a}/price`, { price: '0', priceDate: '2026-01-01' })).status).toBe(400);
  });
});

describe('reversals, corrections and audit', () => {
  it('a reversed purchase is kept with its reason and ignored; a correction replaces it atomically', async () => {
    const p = await portfolio({ initialCapital: '10000' });
    const id = p.portfolio.id;
    const a = await asset(id, 'سهم أ');
    const buy = await ok(id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '100', unitPrice: '50' });
    const corrected = await ctx.post(`/api/investments/transactions/${buy.transactionId}/correct`, {
      reason: 'السعر الصحيح 45',
      transaction: { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '100', unitPrice: '45' },
    });
    expect(corrected.status, JSON.stringify(corrected.body)).toBe(201);
    const d = corrected.body.data.portfolio;
    const original = d.transactions.find((t: { id: number }) => t.id === buy.transactionId);
    expect(original).toMatchObject({ reversalReason: 'السعر الصحيح 45' });
    expect(original.reversedAt).toBeTruthy();
    expect(d.transactions.find((t: { correctsId: number | null }) => t.correctsId === buy.transactionId)).toMatchObject({ unitPrice: '45.0000', reversedAt: null });
    expect(d.figures.cash).toBe('5500.00');
    expect(d.holdings[0]).toMatchObject({ quantity: '100', costBasis: '4500.00' });
    // Reversing twice is refused; the reversal is in the audit history.
    expect((await ctx.post(`/api/investments/transactions/${buy.transactionId}/reverse`, { reason: 'مرة أخرى' })).status).toBe(422);
    const history = (await ctx.get(`/api/investments/transactions/${buy.transactionId}/history`)).body.data;
    expect(history[0]).toMatchObject({ action: 'UPDATE' });
  });

  it('a reversal that would break later history is refused', async () => {
    const p = await portfolio({ initialCapital: '10000' });
    const a = await asset(p.portfolio.id, 'سهم أ');
    const buy = await ok(p.portfolio.id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '100', unitPrice: '50' });
    await ok(p.portfolio.id, { type: 'sell', tradeDate: '2026-02-05', assetId: a, quantity: '50', unitPrice: '60' });
    const res = await ctx.post(`/api/investments/transactions/${buy.transactionId}/reverse`, { reason: 'خطأ' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('عمليات لاحقة');
  });

  it('transactions cannot be edited or deleted directly, even with database access as the app role', async () => {
    const p = await portfolio({ initialCapital: '1000' });
    await expect(ctx.db.query('UPDATE investment_transactions SET net_amount = 1 WHERE portfolio_id = $1', [p.portfolio.id])).rejects.toThrow(/permission denied/);
    await expect(ctx.db.query('DELETE FROM investment_transactions WHERE portfolio_id = $1', [p.portfolio.id])).rejects.toThrow(/permission denied/);
  });

  it('editing a manual price keeps the earlier value in the audit trail; prices never change transactions', async () => {
    const p = await portfolio({ initialCapital: '1000' });
    const a = await asset(p.portfolio.id, 'سهم أ');
    await ok(p.portfolio.id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '10', unitPrice: '50' });
    const txBefore = (await detail(p.portfolio.id)).transactions;
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '55', priceDate: '2026-02-01' });
    const fixed = await ctx.put(`/api/investments/assets/${a}/price`, { price: '56.25', priceDate: '2026-02-01', note: 'تصحيح' });
    const d = fixed.body.data;
    expect(d.prices).toHaveLength(1);
    expect(d.holdings[0]).toMatchObject({ marketValue: '562.50', unrealized: '62.50' });
    expect(d.transactions).toEqual(txBefore);
    const history = (await ctx.get(`/api/investments/prices/${d.prices[0].id}/history`)).body.data;
    expect(history[0]).toMatchObject({ action: 'UPDATE', oldData: expect.objectContaining({ price: 55 }) });
  });
});

describe('linked wallet funding (explicit)', () => {
  it('funding is chosen per transaction: any portfolio takes a wallet on a deposit or none; the old portfolio setting still needs an explicit confirmation', async () => {
    const p = await portfolio();
    // Created without a funding choice (the stored default no longer restricts anything).
    const funded = await record(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-01', amount: '1000', walletId: bank });
    expect(funded.status, JSON.stringify(funded.body)).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('99000.00');
    expect((await record(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-02', amount: '500' })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('99000.00');
    expect((await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/funding-mode`, { fundingMode: 'linked' })).status).toBe(400);
    const switched = await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/funding-mode`, { fundingMode: 'linked', confirm: true });
    expect(switched.body.data.portfolio.fundingMode).toBe('linked');
  });

  it('funding from a wallet deducts once (retries included), returning money is explicit, and a reversal gives it back', async () => {
    const p = await portfolio({ fundingMode: 'linked', initialCapital: '20000', initialWalletId: bank, requestId: randomUUID() });
    expect(await balanceOf(ctx, bank)).toBe('80000.00');
    expect(p.linkedWallets).toEqual([{ id: bank, name: 'البنك' }]);
    // The movement is an investment, never an expense.
    expect(await count(ctx, 'expense_transactions')).toBe(0);
    const kinds = (await ctx.db.query<{ kind: string; amount: string }>('SELECT kind, amount FROM wallet_movements WHERE wallet_id = $1', [bank])).rows;
    expect(kinds).toEqual([{ kind: 'investment_funding', amount: '20000.00' }]);

    const requestId = randomUUID();
    const body = { type: 'deposit', tradeDate: '2026-02-01', amount: '5000', walletId: bank, requestId };
    await Promise.all([record(p.portfolio.id, body), record(p.portfolio.id, body)]);
    await record(p.portfolio.id, body);
    expect(await balanceOf(ctx, bank)).toBe('75000.00');

    // A deposit without a wallet stays stand-alone even in linked mode.
    await ok(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-02', amount: '1000' });
    expect(await balanceOf(ctx, bank)).toBe('75000.00');

    const back = await ok(p.portfolio.id, { type: 'withdrawal', tradeDate: '2026-03-01', amount: '3000', walletId: bank });
    expect(await balanceOf(ctx, bank)).toBe('78000.00');
    expect(back.portfolio.figures).toMatchObject({ contributions: '26000.00', withdrawals: '3000.00', cash: '23000.00' });

    const reversed = await ctx.post(`/api/investments/transactions/${back.transactionId}/reverse`, { reason: 'لم يتم التحويل' });
    expect(reversed.status).toBe(200);
    expect(await balanceOf(ctx, bank)).toBe('75000.00');

    // History with a wallet cannot be deleted away silently.
    const del = await ctx.del(`/api/investments/portfolios/${p.portfolio.id}`);
    expect(del.status).toBe(422);
    expect(del.body.error.rule).toBe('LINKED_RECORD');
    expect(await balanceOf(ctx, bank)).toBe('75000.00');
  });

  it('a credit card cannot fund investments; wallet rules (opening date) apply', async () => {
    const card = await ctx.post('/api/credit-cards', { name: 'بطاقة', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2025-01-01' });
    const p = await portfolio({ fundingMode: 'linked' });
    const res = await record(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-01', amount: '100', walletId: card.body.data.walletId });
    expect(res.status).toBe(422);
    const late = await createWallet(ctx, 'محفظة جديدة', '0', '2026-06-01');
    expect((await record(p.portfolio.id, { type: 'deposit', tradeDate: '2026-02-01', amount: '100', walletId: late })).status).toBe(422);
  });

  it('a stand-alone portfolio can be deleted with all of its history; wallets are untouched', async () => {
    const p = await portfolio({ initialCapital: '1000' });
    await asset(p.portfolio.id, 'سهم أ');
    expect((await ctx.del(`/api/investments/portfolios/${p.portfolio.id}`)).status).toBe(204);
    expect(await count(ctx, 'investment_transactions')).toBe(0);
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
  });
});

describe('isolation between accounts', () => {
  it("another account cannot read, change or use anything of this account's portfolios or wallets", async () => {
    const p = await portfolio({ fundingMode: 'linked', initialCapital: '1000' });
    const a = await asset(p.portfolio.id, 'سهم أ');
    const buy = await ok(p.portfolio.id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '1', unitPrice: '10' });
    const other = await ctx.registerUser('user.b@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);

    expect((await as('GET', '/api/investments')).body.data.portfolios).toEqual([]);
    expect((await as('GET', `/api/investments/portfolios/${p.portfolio.id}`)).status).toBe(404);
    expect((await as('POST', `/api/investments/portfolios/${p.portfolio.id}/transactions`, { type: 'deposit', tradeDate: '2026-02-01', amount: '1' })).status).toBe(404);
    expect((await as('POST', `/api/investments/portfolios/${p.portfolio.id}/assets`, { name: 'x' })).status).toBe(404);
    expect((await as('PUT', `/api/investments/assets/${a}/price`, { price: '1', priceDate: '2026-02-01' })).status).toBe(404);
    expect((await as('POST', `/api/investments/transactions/${buy.transactionId}/reverse`, { reason: 'x' })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/portfolios/${p.portfolio.id}`)).status).toBe(404);

    // Their own linked portfolio cannot name this account's wallet.
    const theirs = await as('POST', '/api/investments/portfolios', { name: 'محفظتي', fundingMode: 'linked', initialDate: '2026-01-01' });
    const steal = await as('POST', `/api/investments/portfolios/${theirs.body.data.portfolio.id}/transactions`, { type: 'deposit', tradeDate: '2026-02-01', amount: '1', walletId: bank });
    expect(steal.status).toBe(422);
    expect(steal.body.error.rule).toBe('INVALID_REFERENCE');
    expect(await balanceOf(ctx, bank)).toBe('100000.00');
    // Nor attach this account's asset to their portfolio.
    expect((await as('POST', `/api/investments/portfolios/${theirs.body.data.portfolio.id}/transactions`, { type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '1', unitPrice: '1' })).status).toBe(422);
    expect((await detail(p.portfolio.id)).transactions).toHaveLength(2);
  });

  it('requires a session', async () => {
    expect((await ctx.request('GET', '/api/investments')).status).toBe(401);
    expect((await ctx.request('POST', '/api/investments/portfolios', { name: 'x', initialDate: '2026-01-01' })).status).toBe(401);
  });
});

describe('multiple portfolios', () => {
  it('each keeps its own holdings and history; the combined totals add them once and wallets stay untouched', async () => {
    const before = await ledger();
    const long = await portfolio({ name: 'استثمار طويل الأجل', initialCapital: '50000' });
    const short = await portfolio({ name: 'تداول قصير الأجل', initialCapital: '20000' });
    // The same company held in both portfolios is two separate positions.
    const a = await asset(long.portfolio.id, 'البنك التجاري الدولي', 'COMI');
    const b = await asset(short.portfolio.id, 'البنك التجاري الدولي', 'COMI');
    await ok(long.portfolio.id, { type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '100', unitPrice: '80' });
    await ok(short.portfolio.id, { type: 'buy', tradeDate: '2026-02-01', assetId: b, quantity: '50', unitPrice: '90' });
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '100', priceDate: '2026-03-01' });
    await ctx.put(`/api/investments/assets/${b}/price`, { price: '100', priceDate: '2026-03-01' });

    // Shares held in one portfolio cannot be sold from another.
    const oversell = await record(short.portfolio.id, { type: 'sell', tradeDate: '2026-03-02', assetId: b, quantity: '60', unitPrice: '100' });
    expect(oversell.status).toBe(422);

    const dl = await detail(long.portfolio.id);
    const ds = await detail(short.portfolio.id);
    expect(dl.figures).toMatchObject({ value: '52000.00', costBasis: '8000.00', holdingsValue: '10000.00', totalReturn: '2000.00', returnPercent: '4.00' });
    expect(ds.figures).toMatchObject({ value: '20500.00', costBasis: '4500.00', holdingsValue: '5000.00', totalReturn: '500.00', returnPercent: '2.50' });
    expect(dl.holdings.map((h: { asset: { id: number }; quantity: string }) => [h.asset.id, h.quantity])).toEqual([[a, '100']]);
    expect(ds.holdings.map((h: { asset: { id: number }; quantity: string }) => [h.asset.id, h.quantity])).toEqual([[b, '50']]);
    expect(dl.transactions.every((t: { portfolioId: number }) => t.portfolioId === long.portfolio.id)).toBe(true);
    expect(ds.transactions.every((t: { portfolioId: number }) => t.portfolioId === short.portfolio.id)).toBe(true);

    const overview = (await ctx.get('/api/investments')).body.data;
    expect(overview.portfolios.map((s: { portfolio: { name: string } }) => s.portfolio.name).sort()).toEqual(['استثمار طويل الأجل', 'تداول قصير الأجل'].sort());
    expect(overview.totals).toMatchObject({
      portfolios: 2,
      value: '72500.00',
      costBasis: '12500.00',
      holdingsValue: '15000.00',
      openHoldings: 2,
      netInvested: '70000.00',
      totalReturn: '2500.00',
    });
    // Archived portfolios leave the combined totals.
    await ctx.post(`/api/investments/portfolios/${short.portfolio.id}/status`, { status: 'archived' });
    expect((await ctx.get('/api/investments')).body.data.totals).toMatchObject({ portfolios: 1, value: '52000.00', costBasis: '8000.00' });
    expect(await ledger()).toEqual(before);
  });
});

describe('AI assistant snapshot (read only)', () => {
  it("includes the user's own portfolios with every price's date and source, nothing of another account", async () => {
    const p = await portfolio({ initialCapital: '5000' });
    const a = await asset(p.portfolio.id, 'سهم أ', 'AAA');
    await ok(p.portfolio.id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '10', unitPrice: '100' });
    await ctx.put(`/api/investments/assets/${a}/price`, { price: '120', priceDate: '2026-03-01' });
    const snap = (await ctx.get('/api/ai/snapshot')).body.data;
    expect(snap.investments).toEqual([
      expect.objectContaining({
        portfolio: 'محفظة البورصة',
        valuationMethod: 'holdings',
        value: '5200.00',
        holdings: [expect.objectContaining({ name: 'سهم أ', symbol: 'AAA', quantity: '10', price: '120.0000', priceDate: '2026-03-01', priceSource: 'manual', priceType: 'manual', marketValue: '1200.00' })],
      }),
    ]);
    const other = await ctx.registerUser('user.c@example.com', testPhone());
    expect((await ctx.request('GET', '/api/ai/snapshot', undefined, other.cookie)).body.data.investments).toEqual([]);
  });
});

describe('without a market-data provider', () => {
  it('prices are manual: status says so, symbol search is empty and provider pricing is refused', async () => {
    const overview = (await ctx.get('/api/investments')).body.data;
    expect(overview.market).toMatchObject({ state: 'not_configured', provider: null, securities: 0 });
    expect((await ctx.get('/api/investments/securities?q=COMI')).body.data.results).toEqual([]);
    const p = await portfolio();
    const res = await ctx.post(`/api/investments/portfolios/${p.portfolio.id}/assets`, { name: 'سهم', priceSource: 'provider', securityId: 1 });
    expect(res.status).toBe(422);
    // An unpriced holding counts at cost and is reported.
    const a = await asset(p.portfolio.id, 'سهم بدون سعر');
    const d = (await ok(p.portfolio.id, { type: 'buy', tradeDate: '2026-01-05', assetId: a, quantity: '10', unitPrice: '10', fundFromNewCapital: true })).portfolio;
    expect(d.holdings[0]).toMatchObject({ price: null, marketValue: '100.00', unrealized: null });
    expect(d.figures).toMatchObject({ unpricedHoldings: 1, value: '100.00' });
  });
});
