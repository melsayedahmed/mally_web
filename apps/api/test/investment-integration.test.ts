/**
 * The stock market inside the whole financial picture (illustrative data,
 * TST* symbols):
 * - the dashboard's investments and net position include stock portfolios
 *   and savings clouds exactly once, with the stock page's own figures;
 *   moving money from a wallet into a portfolio or a cloud never changes net
 *   worth; unrealized profit is value, never income;
 * - money put in a cloud or a portfolio from a wallet must be in the wallet
 *   (several clouds on one wallet, duplicate submissions, release back).
 */
import { addDays, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildExport } from '../src/import-export/export-data';
import { type TestContext, balanceOf, count, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);
const [year, month] = today().split('-').map(Number) as [number, number];
const position = async () => (await ctx.get(`/api/reports/monthly?year=${year}&month=${month}`)).body.data.money;
const overview = async () => (await ctx.get(`/api/dashboard/overview?year=${year}&month=${month}`)).body.data;

async function setup(balance = '50000.00') {
  ctx = await createTestContext();
  open = ctx;
  return createWallet(ctx, 'البنك', balance, '2025-01-01');
}
const portfolio = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة الأسهم', initialDate: d(30), ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.portfolio.id as number;
};
const cloud = (body: Record<string, unknown>) => ctx.post('/api/investments/clouds', { name: 'سحابة', apy: '12', startDate: d(10), ...body });

describe('dashboard: stocks are investments, counted once', () => {
  it('reconciles with the stock page; moving money from a wallet into stocks or a cloud leaves net worth unchanged', async () => {
    const bank = await setup();
    const before = await position();
    expect(before).toMatchObject({ totalWalletBalance: '50000.00', stocksValue: '0.00', cloudsValue: '0.00', netFinancialPosition: '50000.00' });

    // 10,000 from the bank into a linked portfolio: the wallet falls, the investments rise by the same amount.
    const p = await portfolio({ fundingMode: 'linked', initialCapital: '10000', initialWalletId: bank });
    expect(await balanceOf(ctx, bank)).toBe('40000.00');
    let m = await position();
    expect(m).toMatchObject({ totalWalletBalance: '40000.00', stocksValue: '10000.00', netFinancialPosition: '50000.00' });

    // Buy 100 at 50 and price them at 60: the 1,000 unrealized profit is value, not income.
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم تجريبي', symbol: 'TSTD' })).body.data.assetId;
    expect((await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', assetId: a, quantity: '100', unitPrice: '50', tradeDate: d(20) })).status).toBe(201);
    expect((await ctx.put(`/api/investments/assets/${a}/price`, { price: '60', priceDate: d(1) })).status).toBe(200);
    const stockPage = (await ctx.get('/api/investments')).body.data.totals;
    const o = await overview();
    expect(o.investments.stocks).toMatchObject({ portfolios: 1, value: stockPage.value, holdingsValue: stockPage.holdingsValue, costBasis: stockPage.costBasis, unrealized: stockPage.unrealized, cash: stockPage.cash, latestPriceDate: d(1) });
    expect(o.investments.stocks).toMatchObject({ value: '11000.00', unrealized: '1000.00', unpricedHoldings: 0 });
    expect(o.kpis.monthlyIncome).toBe('0.00');
    m = await position();
    expect(m).toMatchObject({ stocksValue: '11000.00', investmentValue: '11000.00', netFinancialPosition: '51000.00' });

    // A cloud funded from the bank: wallet −2,000, clouds +2,000 (its simulated return is an estimate, not counted).
    const c = await cloud({ portfolioId: p, startingBalance: '2000', walletId: bank });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('38000.00');
    const o2 = await overview();
    expect(o2.investments.stocks.clouds.value).toBe('2000.00');
    expect(Number(o2.investments.stocks.clouds.estimatedReturns)).toBeGreaterThan(0);
    m = await position();
    expect(m).toMatchObject({ totalWalletBalance: '38000.00', cloudsValue: '2000.00', netFinancialPosition: '51000.00' });

    // The export's financial position states the same net worth, with the stocks and the clouds on their own lines.
    const bundle = await buildExport(ctx.db, { datasets: [], range: { from: null, to: null, label: 'كل الفترات' }, owner: { name: 'QA', email: 'user.a@example.com' }, summary: true });
    const lines = bundle.summary.flatMap((s) => s.lines);
    const line = (label: string) => lines.find((l) => l.label === label)?.value;
    expect(line('محافظ البورصة (القيمة الحالية)')).toBe('11000.00');
    expect(line('سحابات الادخار (الرصيد الفعلي)')).toBe('2000.00');
    expect(line('صافي الثروة')).toBe(m.netFinancialPosition);
  });

  it('an unpriced holding counts at cost and is reported; a manually valued portfolio without a valuation is left out and reported', async () => {
    await setup();
    const p = await portfolio({ initialCapital: '5000' });
    const a = (await ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'بلا سعر', symbol: 'TSTU' })).body.data.assetId;
    await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', assetId: a, quantity: '10', unitPrice: '100', tradeDate: d(5) });
    await portfolio({ name: 'تقييم يدوي', initialCapital: '3000', valuationMode: 'manual' });
    const s = (await overview()).investments.stocks;
    expect(s).toMatchObject({ value: '5000.00', unpricedHoldings: 1, unpricedCost: '1000.00', latestPriceDate: null, unvaluedPortfolios: 1 });
  });
});

describe('savings clouds and wallets: money is reserved once, never spent twice', () => {
  it('a deposit larger than the wallet holds is refused; several clouds share one wallet; a release frees it again', async () => {
    const bank = await setup('3000.00');
    const p = await portfolio({ fundingMode: 'linked' });
    const tooMuch = await cloud({ portfolioId: p, name: 'كبيرة', startingBalance: '3000.01', walletId: bank });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error.rule).toBe('INSUFFICIENT_FUNDS');
    expect(await count(ctx, 'investment_clouds')).toBe(0);

    const rid = randomUUID();
    const a = await cloud({ portfolioId: p, name: 'الطوارئ', startingBalance: '2000', walletId: bank, requestId: rid });
    expect(a.status).toBe(201);
    // The same submission again: one cloud, one deposit.
    expect((await cloud({ portfolioId: p, name: 'الطوارئ', startingBalance: '2000', walletId: bank, requestId: rid })).status).toBe(200);
    expect(await count(ctx, 'investment_cloud_transactions')).toBe(1);
    expect(await balanceOf(ctx, bank)).toBe('1000.00');

    // A second cloud on the same wallet can only take what is left.
    const b = await cloud({ portfolioId: p, name: 'السفر', startingBalance: '500', walletId: bank });
    expect(b.status).toBe(201);
    const id = b.body.data.cloud.cloud.id;
    expect((await ctx.post(`/api/investments/clouds/${id}/transactions`, { type: 'deposit', amount: '501', date: today(), walletId: bank })).status).toBe(422);
    expect((await ctx.post(`/api/investments/clouds/${id}/transactions`, { type: 'deposit', amount: '500', date: today(), walletId: bank })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('0.00');

    // Release 300 back to the wallet: it can be used again.
    expect((await ctx.post(`/api/investments/clouds/${id}/transactions`, { type: 'withdrawal', amount: '300', date: today(), walletId: bank })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('300.00');
    const m = await position();
    expect(m).toMatchObject({ totalWalletBalance: '300.00', cloudsValue: '2700.00', netFinancialPosition: '3000.00' });
  });

  it('a linked capital deposit into a portfolio is also limited to what the wallet holds', async () => {
    const bank = await setup('1000.00');
    expect((await ctx.post('/api/investments/portfolios', { name: 'كبيرة', initialDate: d(5), fundingMode: 'linked', initialCapital: '1500', initialWalletId: bank })).status).toBe(422);
    const p = await portfolio({ fundingMode: 'linked', initialCapital: '600', initialWalletId: bank });
    expect((await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'deposit', amount: '401', tradeDate: today(), walletId: bank })).status).toBe(422);
    expect((await ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'deposit', amount: '400', tradeDate: today(), walletId: bank })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('0.00');
  });
});
